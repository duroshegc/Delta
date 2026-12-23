//! Free delts: 100 to start with, then 50 every week, up to 200.
//!
//! The API opens wallets with the first 100, so keep these numbers in step with
//! `apps/backend/src/types/wallet.ts`.

use crate::store::{Store, Tally, whole};
use anyhow::Result;
use futures::{StreamExt, TryStreamExt, stream};
use mongodb::bson::{DateTime, Document, doc};

pub const WELCOME: i32 = 100;
pub const WEEKLY: i32 = 50;
pub const MAXIMUM: i32 = 200;
pub const WEEK_MS: i64 = 7 * 24 * 60 * 60 * 1000;

const BATCH: i64 = 2000;
const AT_ONCE: usize = 8;

/// How much to add this week. Bought delts can take someone past the maximum;
/// that is never taken away, they just get nothing extra.
pub fn weekly_amount(balance: i32, held: i32) -> i32 {
    (MAXIMUM - balance - held).clamp(0, WEEKLY)
}

/// Adds the weekly delts to every wallet that is due.
pub async fn top_up_wallets(store: &Store, now: DateTime) -> Result<u64> {
    // Also finds wallets from before the allowance, which have no date yet.
    let due = doc! { "$or": [
        { "nextAllowanceAt": { "$lte": now } },
        { "nextAllowanceAt": null },
    ] };
    let wallets = store.collection("wallets").find(due).limit(BATCH).await?;
    let wallets: Vec<Document> = wallets.try_collect().await?;
    let results: Vec<_> = stream::iter(&wallets)
        .map(async |wallet| (wallet, top_up(store, wallet, now).await))
        .buffer_unordered(AT_ONCE)
        .collect()
        .await;
    let mut tally = Tally::default();
    for (wallet, result) in results {
        tally.add(wallet, result);
    }
    tally.finish()
}

async fn top_up(store: &Store, wallet: &Document, now: DateTime) -> Result<bool> {
    let user_id = wallet.get_object_id("userId")?;
    let balance = whole(wallet, "balance")?;
    let held = whole(wallet, "reservedBalance")?;
    let (amount, next, key, reason) = match wallet.get_datetime("nextAllowanceAt") {
        // Counting from the planned day, not from today, means a worker that was
        // down for two weeks still gives both.
        Ok(due) => (
            weekly_amount(balance, held),
            due.timestamp_millis() + WEEK_MS,
            format!("allowance:{user_id}:{}", due.timestamp_millis()),
            "weekly_allowance",
        ),
        Err(_) => (
            (WELCOME - balance - held).max(0),
            now.timestamp_millis() + WEEK_MS,
            format!("welcome:{user_id}"),
            "welcome",
        ),
    };

    store
        .atomically(async |work| {
            // Matching on everything we read makes this safe to run twice, or
            // while the member is spending. If it misses, the next round gets it.
            let mut same = doc! { "_id": wallet.get_object_id("_id")? };
            for field in ["balance", "reservedBalance", "nextAllowanceAt"] {
                same.insert(field, wallet.get(field).cloned().unwrap_or(mongodb::bson::Bson::Null));
            }
            let updated = store
                .claim(
                    &mut *work,
                    "wallets",
                    same,
                    doc! {
                        "$inc": { "balance": amount, "bonusBalance": amount },
                        "$set": {
                            "nextAllowanceAt": DateTime::from_millis(next),
                            "updatedAt": now,
                        },
                    },
                )
                .await?;
            if updated.is_none() || amount == 0 {
                return Ok(false);
            }
            let entry = doc! {
                "userId": user_id,
                "type": "bonus",
                "status": "completed",
                "amount": amount,
                "bonusAmount": amount,
                "balanceAfter": balance + amount,
                "idempotencyKey": &key,
                "metadata": { "reason": reason },
                "createdAt": now,
                "updatedAt": now,
            };
            store.insert(work, "wallet_transactions", entry).await?;
            Ok(true)
        })
        .await
}

#[cfg(test)]
mod tests {
    use super::weekly_amount;

    #[test]
    fn stops_at_the_maximum() {
        assert_eq!(weekly_amount(100, 0), 50);
        assert_eq!(weekly_amount(170, 0), 30);
        assert_eq!(weekly_amount(150, 10), 40); // Held delts may come back.
        assert_eq!(weekly_amount(200, 0), 0);
        assert_eq!(weekly_amount(600, 0), 0); // Bought more: keeps it all.
    }
}
