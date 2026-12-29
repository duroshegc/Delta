//! Free delts: 30 to start with, then 10 every week, up to 30 free.
//!
//! The API opens wallets with the first 30, so keep these numbers in step with
//! `apps/backend/src/types/wallet.ts`.

use crate::store::{Store, Tally, whole};
use anyhow::Result;
use futures::{StreamExt, TryStreamExt, stream};
use mongodb::bson::{DateTime, Document, doc};

pub const WELCOME: i32 = 30;
pub const WEEKLY: i32 = 10;
pub const MAXIMUM: i32 = 30;
pub const WEEK_MS: i64 = 7 * 24 * 60 * 60 * 1000;

const BATCH: i64 = 2000;
const AT_ONCE: usize = 8;

// Spend free grants first. Held funds still belong to the member until settlement.
// Store the lifetime spend at which the current grants will be exhausted.
fn weekly_amount(free: i32) -> i32 {
    (MAXIMUM - free).clamp(0, WEEKLY)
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
    let spent = whole(wallet, "lifetimeSpent")?;
    let owned = balance + held;
    let free = if wallet.contains_key("freeSpendThreshold") {
        whole(wallet, "freeSpendThreshold")? - spent
    } else {
        // Older wallets had no allocation history. Preserve all existing funds.
        owned - whole(wallet, "lifetimePurchased")?
    }
    // Below zero when a store refunded delts that were already spent.
    .clamp(0, owned.max(0));
    let (amount, next, key, reason) = match wallet.get_datetime("nextAllowanceAt") {
        // Counting from the planned day, not from today, means a worker that was
        // down for two weeks still gives both.
        Ok(due) => (
            weekly_amount(free),
            due.timestamp_millis() + WEEK_MS,
            format!("allowance:{user_id}:{}", due.timestamp_millis()),
            "weekly_allowance",
        ),
        Err(_) => (
            (WELCOME - free).max(0),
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
            for field in [
                "balance",
                "reservedBalance",
                "lifetimeSpent",
                "lifetimePurchased",
                "freeSpendThreshold",
                "nextAllowanceAt",
            ] {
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
                            "freeSpendThreshold": spent + free + amount,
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
        assert_eq!(weekly_amount(0), 10);
        assert_eq!(weekly_amount(25), 5);
        assert_eq!(weekly_amount(30), 0);
        assert_eq!(weekly_amount(100), 0);
    }
}
