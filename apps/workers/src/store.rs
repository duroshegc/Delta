use anyhow::{Context, Result};
use mongodb::{
    Client, ClientSession, Collection, Database,
    bson::{Bson, DateTime, Document, doc, oid::ObjectId},
    options::ReturnDocument,
};

/// The database, and whether it can run transactions.
#[derive(Clone)]
pub struct Store {
    client: Client,
    db: Database,
    transactions: bool,
}

/// One unit of work: everything in it is saved, or nothing is.
pub type Work<'a> = &'a mut ClientSession;

impl Store {
    pub async fn connect(uri: &str, name: &str) -> Result<Self> {
        let client = Client::with_uri_str(uri).await?;
        let hello = client
            .database("admin")
            .run_command(doc! { "hello": 1 })
            .await
            .context("Could not reach MongoDB")?;
        // Atlas and other replica sets can. A lone local server cannot.
        let transactions =
            hello.contains_key("setName") || hello.get_str("msg").is_ok_and(|m| m == "isdbgrid");
        if !transactions {
            tracing::warn!("MongoDB is not a replica set: changes are saved one by one");
        }
        let db = client.database(name);
        Ok(Self { client, db, transactions })
    }

    pub fn collection(&self, name: &str) -> Collection<Document> {
        self.db.collection(name)
    }

    /// Runs `work` in a transaction, trying again when another process got in
    /// the way. `work` must be safe to repeat.
    pub async fn atomically<T>(
        &self,
        mut work: impl AsyncFnMut(Work<'_>) -> Result<T>,
    ) -> Result<T> {
        const ATTEMPTS: u32 = 5;
        let mut session = self.client.start_session().await?;
        if !self.transactions {
            return work(&mut session).await;
        }

        for attempt in 1.. {
            session.start_transaction().await?;
            let result = match work(&mut session).await {
                Ok(value) => session.commit_transaction().await.map(|()| value).map_err(Into::into),
                Err(error) => {
                    session.abort_transaction().await.ok();
                    Err(error)
                }
            };
            match result {
                Err(error) if attempt < ATTEMPTS && is_transient(&error) => {
                    tokio::time::sleep(std::time::Duration::from_millis(50 * u64::from(attempt)))
                        .await;
                }
                other => return other,
            }
        }
        unreachable!()
    }

    /// Changes one document and returns it as it is afterwards, or None when
    /// nothing matched: someone else got there first.
    pub async fn claim(
        &self,
        work: Work<'_>,
        collection: &str,
        filter: Document,
        update: Document,
    ) -> Result<Option<Document>> {
        Ok(self
            .collection(collection)
            .find_one_and_update(filter, update)
            .return_document(ReturnDocument::After)
            .session(work)
            .await?)
    }

    pub async fn insert(&self, work: Work<'_>, collection: &str, row: Document) -> Result<()> {
        self.collection(collection).insert_one(row).session(work).await?;
        Ok(())
    }

    /// Gives held delts back. False when the hold was already used or released.
    pub async fn release_reservation(
        &self,
        work: Work<'_>,
        reservation_id: ObjectId,
        now: DateTime,
    ) -> Result<bool> {
        let Some(reservation) = self
            .claim(
                &mut *work,
                "token_reservations",
                doc! { "_id": reservation_id, "status": "active" },
                doc! { "$set": { "status": "released", "releasedAt": now, "updatedAt": now } },
            )
            .await?
        else {
            return Ok(false);
        };

        let user_id = reservation.get_object_id("userId")?;
        let amount = whole(&reservation, "amount")?;
        let wallet = self
            .claim(
                &mut *work,
                "wallets",
                doc! { "userId": user_id, "reservedBalance": { "$gte": amount } },
                doc! {
                    "$inc": { "reservedBalance": -amount, "balance": amount },
                    "$set": { "updatedAt": now },
                },
            )
            .await?
            .with_context(|| format!("Reservation {reservation_id} is not held in the wallet"))?;

        let mut entry = doc! {
            "userId": user_id,
            "type": "refund",
            "status": "completed",
            "amount": amount,
            "balanceAfter": whole(&wallet, "balance")?,
            "idempotencyKey": format!("reservation-release:{reservation_id}"),
            "reservationId": reservation_id,
            "metadata": { "action": reservation.get("action").cloned().unwrap_or(Bson::Null) },
            "createdAt": now,
            "updatedAt": now,
        };
        if let Ok(session_id) = reservation.get_str("sessionId") {
            entry.insert("referenceId", session_id);
        }
        self.insert(work, "wallet_transactions", entry).await?;
        Ok(true)
    }
}

/// Delts are whole numbers, whichever number type MongoDB kept them in.
pub fn whole(row: &Document, field: &str) -> Result<i32> {
    match row.get(field) {
        Some(Bson::Int32(value)) => Ok(*value),
        Some(Bson::Int64(value)) => Ok(i32::try_from(*value)?),
        Some(Bson::Double(value)) if value.fract() == 0.0 => Ok(*value as i32),
        other => anyhow::bail!("{field} is not a whole number: {other:?}"),
    }
}

/// Counts a batch. One bad row is logged and skipped, so it can't hold up the
/// rest, but the batch still reports a failure.
#[derive(Default)]
pub struct Tally {
    done: u64,
    failed: u64,
}

impl Tally {
    pub fn add(&mut self, row: &Document, result: Result<bool>) {
        match result {
            Ok(done) => self.done += u64::from(done),
            Err(error) => {
                let id = row.get_object_id("_id").map(|id| id.to_hex()).unwrap_or_default();
                tracing::error!(row = id, error = format!("{error:#}"), "Skipped a row");
                self.failed += 1;
            }
        }
    }

    pub fn finish(self) -> Result<u64> {
        anyhow::ensure!(self.failed == 0, "{} done, {} rows failed", self.done, self.failed);
        Ok(self.done)
    }
}

fn is_transient(error: &anyhow::Error) -> bool {
    error.downcast_ref::<mongodb::error::Error>().is_some_and(|error| {
        error.contains_label(mongodb::error::TRANSIENT_TRANSACTION_ERROR)
            || error.contains_label(mongodb::error::UNKNOWN_TRANSACTION_COMMIT_RESULT)
    })
}
