//! Runs the jobs against a real MongoDB. Set TEST_MONGODB_URI to a throwaway
//! server; without it these tests are skipped.

use anyhow::Result;
use delta_worker::{
    allowance::{WEEK_MS, top_up_wallets},
    calls::{expire_tickets, release_expired_reservations, time_out_calls},
    livekit::LiveKit,
    store::{Store, whole},
    use_ring,
};
use mongodb::{
    Client,
    bson::{Bson, DateTime, Document, doc, oid::ObjectId},
};
use std::time::Duration;

struct Test {
    store: Store,
    client: Client,
    name: String,
    now: DateTime,
}

impl Test {
    /// A fresh database with the same unique indexes as the API creates.
    async fn new() -> Result<Option<Self>> {
        use_ring();
        let Ok(uri) = std::env::var("TEST_MONGODB_URI") else {
            eprintln!("Skipped: TEST_MONGODB_URI is not set");
            return Ok(None);
        };
        let name = format!("worker_test_{}", ObjectId::new());
        let client = Client::with_uri_str(&uri).await?;
        for (collection, key) in [("wallets", "userId"), ("wallet_transactions", "idempotencyKey")]
        {
            let index = mongodb::IndexModel::builder()
                .keys(doc! { key: 1 })
                .options(mongodb::options::IndexOptions::builder().unique(true).build())
                .build();
            client.database(&name).collection::<Document>(collection).create_index(index).await?;
        }
        for collection in ["live_match_tickets", "live_sessions", "live_session_events"] {
            client.database(&name).create_collection(collection).await?;
        }
        let store = Store::connect(&uri, &name).await?;
        Ok(Some(Self { store, client, name, now: DateTime::now() }))
    }

    async fn finish(self) -> Result<()> {
        Ok(self.client.database(&self.name).drop().await?)
    }

    fn at(&self, seconds: i64) -> DateTime {
        DateTime::from_millis(self.now.timestamp_millis() + seconds * 1000)
    }

    async fn add(&self, collection: &str, row: Document) -> Result<ObjectId> {
        let result = self.store.collection(collection).insert_one(row).await?;
        Ok(result.inserted_id.as_object_id().unwrap())
    }

    async fn get(&self, collection: &str, filter: Document) -> Result<Document> {
        Ok(self.store.collection(collection).find_one(filter).await?.expect("a row"))
    }

    async fn wallet(&self, balance: impl Into<Bson>, held: i32, next: Bson) -> Result<ObjectId> {
        let user = ObjectId::new();
        let row = doc! {
            "userId": user, "balance": balance.into(), "bonusBalance": 0,
            "reservedBalance": held, "nextAllowanceAt": next,
            "lifetimePurchased": 0, "lifetimeSpent": 0,
        };
        self.add("wallets", row).await?;
        Ok(user)
    }

    /// A member with 90 delts and 10 held.
    async fn holding(&self, expires_in: i64) -> Result<(ObjectId, ObjectId)> {
        let user = self.wallet(90, 10, self.at(WEEK_MS / 1000).into()).await?;
        let reservation = doc! {
            "userId": user, "amount": 10, "status": "active", "action": "live_match",
            "expiresAt": self.at(expires_in),
        };
        Ok((user, self.add("token_reservations", reservation).await?))
    }

    async fn balance(&self, user: ObjectId) -> Result<(i32, i32)> {
        let wallet = self.get("wallets", doc! { "userId": user }).await?;
        Ok((whole(&wallet, "balance")?, whole(&wallet, "reservedBalance")?))
    }

    async fn entries(&self, user: ObjectId) -> Result<u64> {
        let ledger = self.store.collection("wallet_transactions");
        Ok(ledger.count_documents(doc! { "userId": user }).await?)
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn expires_searches_and_refunds_them_once() -> Result<()> {
    let Some(test) = Test::new().await? else { return Ok(()) };
    let (user, reservation) = test.holding(60).await?;
    let ticket = |status: &str, expires: i64| {
        doc! { "userId": user, "status": status, "expiresAt": test.at(expires) }
    };
    let mut paid = ticket("searching", -1);
    paid.insert("reservationId", reservation);
    let paid = test.add("live_match_tickets", paid).await?;
    let free = test.add("live_match_tickets", ticket("searching", -1)).await?;
    let current = test.add("live_match_tickets", ticket("searching", 60)).await?;
    let matched = test.add("live_match_tickets", ticket("matched", -1)).await?;

    // Two workers at the same time.
    let (a, b) =
        tokio::join!(expire_tickets(&test.store, test.now), expire_tickets(&test.store, test.now));
    assert_eq!(a? + b?, 2);

    for (id, status) in
        [(paid, "expired"), (free, "expired"), (current, "searching"), (matched, "matched")]
    {
        let ticket = test.get("live_match_tickets", doc! { "_id": id }).await?;
        assert_eq!(ticket.get_str("status")?, status);
    }
    assert_eq!(test.balance(user).await?, (100, 0));
    assert_eq!(test.entries(user).await?, 1);
    test.finish().await
}

#[tokio::test(flavor = "multi_thread")]
async fn ends_calls_nobody_joined() -> Result<()> {
    let Some(test) = Test::new().await? else { return Ok(()) };
    let (alice, held_a) = test.holding(60).await?;
    let (bob, held_b) = test.holding(60).await?;
    let ticket = test.add("live_match_tickets", doc! { "status": "matched" }).await?;
    let call = |name: &str, billing: &str, joined: Vec<ObjectId>, age: i64, held: Vec<ObjectId>| {
        doc! {
            "sessionId": name, "roomName": format!("delta-live-{name}"), "status": "waiting",
            "billingStatus": billing, "participants": [alice, bob], "joinedParticipants": joined,
            "ticketIds": [ticket], "reservationIds": held, "createdAt": test.at(-age),
        }
    };
    test.add("live_sessions", call("paid", "reserved", vec![alice], 60, vec![held_a, held_b]))
        .await?;
    test.add("live_sessions", call("free", "free", vec![], 60, vec![])).await?;
    test.add("live_sessions", call("new", "reserved", vec![], 10, vec![])).await?;
    test.add("live_sessions", call("starting", "reserved", vec![alice, bob], 60, vec![])).await?;

    let livekit = LiveKit::new(None)?;
    let limit = Duration::from_secs(45);
    assert_eq!(time_out_calls(&test.store, &livekit, limit, test.now).await?, 2);
    assert_eq!(time_out_calls(&test.store, &livekit, limit, test.now).await?, 0);

    for (name, status, billing) in [
        ("paid", "timeout", "refunded"),
        ("free", "timeout", "free"),
        ("new", "waiting", "reserved"),
        ("starting", "waiting", "reserved"),
    ] {
        let call = test.get("live_sessions", doc! { "sessionId": name }).await?;
        assert_eq!((call.get_str("status")?, call.get_str("billingStatus")?), (status, billing));
    }
    assert_eq!(test.balance(alice).await?, (100, 0));
    assert_eq!(test.balance(bob).await?, (100, 0));
    let ticket = test.get("live_match_tickets", doc! { "_id": ticket }).await?;
    assert_eq!(ticket.get_str("status")?, "expired");
    test.finish().await
}

#[tokio::test(flavor = "multi_thread")]
async fn a_broken_row_does_not_hold_up_the_rest() -> Result<()> {
    let Some(test) = Test::new().await? else { return Ok(()) };
    // Points at a wallet that does not exist.
    let broken = doc! {
        "userId": ObjectId::new(), "amount": 10, "status": "active", "expiresAt": test.at(-9),
    };
    test.add("token_reservations", broken).await?;
    let (user, _) = test.holding(-1).await?;

    assert!(release_expired_reservations(&test.store, test.now).await.is_err());
    assert_eq!(test.balance(user).await?, (100, 0));
    test.finish().await
}

#[tokio::test(flavor = "multi_thread")]
async fn adds_the_weekly_delts() -> Result<()> {
    let Some(test) = Test::new().await? else { return Ok(()) };
    let due = Bson::from(test.at(-60));
    let regular = test.wallet(5, 0, due.clone()).await?;
    let nearly_full = test.wallet(Bson::Double(25.0), 0, due.clone()).await?;
    let had_more = test.wallet(100, 0, due.clone()).await?;
    // A store refunded delts that were already spent.
    let owing = test.wallet(-25, 0, due.clone()).await?;
    let not_yet = test.wallet(5, 0, test.at(60).into()).await?;
    let older_account = test.wallet(20, 0, Bson::Null).await?;
    // Spent the 30 welcome delts and 10 more, out of 700 bought.
    let bought = test.wallet(690, 0, due.clone()).await?;
    test.store
        .collection("wallets")
        .update_one(
            doc! { "userId": bought },
            doc! { "$set": { "lifetimePurchased": 700, "lifetimeSpent": 40, "freeSpendThreshold": 30 } },
        )
        .await?;
    let missed_three_weeks = test.wallet(0, 0, test.at(-WEEK_MS * 2 / 1000 - 60).into()).await?;

    // Two workers at the same time, then enough rounds to catch up.
    let (a, b) =
        tokio::join!(top_up_wallets(&test.store, test.now), top_up_wallets(&test.store, test.now));
    a?;
    b?;
    for _ in 0..3 {
        top_up_wallets(&test.store, test.now).await?;
    }

    for (user, balance, entries) in [
        (regular, 15, 1),
        (nearly_full, 30, 1),
        (had_more, 100, 0),
        (owing, -15, 1),
        (not_yet, 5, 0),
        (older_account, 30, 1),
        (bought, 700, 1),
        (missed_three_weeks, 30, 3),
    ] {
        assert_eq!(test.balance(user).await?, (balance, 0));
        assert_eq!(test.entries(user).await?, entries);
    }
    let wallet = test.get("wallets", doc! { "userId": regular }).await?;
    let next = wallet.get_datetime("nextAllowanceAt")?.timestamp_millis();
    assert_eq!(next, test.at(-60).timestamp_millis() + WEEK_MS);
    test.finish().await
}
