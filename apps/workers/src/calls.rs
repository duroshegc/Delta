//! Searches nobody answered, calls nobody joined, and delts held for too long.

use crate::{
    livekit::LiveKit,
    store::{Store, Tally},
};
use anyhow::Result;
use futures::TryStreamExt;
use mongodb::bson::{DateTime, Document, doc};
use std::time::Duration;

const BATCH: i64 = 500;
const NOT_STARTED: [&str; 2] = ["created", "waiting"];

/// Ends searches that ran out of time and gives the delts back.
pub async fn expire_tickets(store: &Store, now: DateTime) -> Result<u64> {
    let due = doc! { "status": "searching", "expiresAt": { "$lte": now } };
    let mut tally = Tally::default();
    for ticket in find(store, "live_match_tickets", due).await? {
        let id = ticket.get_object_id("_id")?;
        let result = store
            .atomically(async |work| {
                // The API may have just found someone for them.
                let claimed = store
                    .claim(
                        &mut *work,
                        "live_match_tickets",
                        doc! { "_id": id, "status": "searching" },
                        doc! { "$set": { "status": "expired", "updatedAt": now } },
                    )
                    .await?;
                let Some(ticket) = claimed else { return Ok(false) };
                // Random calls are free, so they hold nothing.
                if let Ok(reservation) = ticket.get_object_id("reservationId") {
                    store.release_reservation(work, reservation, now).await?;
                }
                Ok(true)
            })
            .await;
        tally.add(&ticket, result);
    }
    tally.finish()
}

/// Ends calls that someone never joined, and refunds both people.
pub async fn time_out_calls(
    store: &Store,
    livekit: &LiveKit,
    join_timeout: Duration,
    now: DateTime,
) -> Result<u64> {
    let cutoff = DateTime::from_millis(now.timestamp_millis() - join_timeout.as_millis() as i64);
    let due = doc! { "status": { "$in": NOT_STARTED.as_slice() }, "createdAt": { "$lte": cutoff } };
    let mut tally = Tally::default();
    for call in find(store, "live_sessions", due).await? {
        let result = time_out_call(store, livekit, &call, now).await;
        tally.add(&call, result);
    }
    tally.finish()
}

async fn time_out_call(
    store: &Store,
    livekit: &LiveKit,
    call: &Document,
    now: DateTime,
) -> Result<bool> {
    let joined = call.get_array("joinedParticipants")?;
    if joined.len() >= call.get_array("participants")?.len() {
        return Ok(false); // Everyone is there; the API is about to start it.
    }
    let joined: Vec<String> =
        joined.iter().filter_map(|id| id.as_object_id()).map(|id| id.to_hex()).collect();
    let id = call.get_object_id("_id")?;
    let mut changes = doc! {
        "status": "timeout",
        "endReason": "join_timeout",
        "endedAt": now,
        "updatedAt": now,
    };
    if call.get_str("billingStatus").is_ok_and(|status| status == "reserved") {
        changes.insert("billingStatus", "refunded");
    }

    let ended = store
        .atomically(async |work| {
            let claimed = store
                .claim(
                    &mut *work,
                    "live_sessions",
                    doc! { "_id": id, "status": { "$in": NOT_STARTED.as_slice() } },
                    doc! { "$set": changes.clone() },
                )
                .await?;
            if claimed.is_none() {
                return Ok(false);
            }
            for reservation in call.get_array("reservationIds")? {
                if let Some(reservation) = reservation.as_object_id() {
                    store.release_reservation(&mut *work, reservation, now).await?;
                }
            }
            store
                .collection("live_match_tickets")
                .update_many(
                    doc! { "_id": { "$in": call.get_array("ticketIds")?.clone() } },
                    doc! { "$set": { "status": "expired", "updatedAt": now } },
                )
                .session(&mut *work)
                .await?;
            let event = doc! {
                "sessionId": call.get_str("sessionId")?,
                "type": "join_timeout",
                "payload": { "joined": joined.clone() },
                "createdAt": now,
            };
            store.insert(work, "live_session_events", event).await?;
            Ok(true)
        })
        .await?;
    if ended {
        livekit.close_room(call.get_str("roomName")?).await;
    }
    Ok(ended)
}

/// Safety net: gives back delts whose search or call vanished halfway.
pub async fn release_expired_reservations(store: &Store, now: DateTime) -> Result<u64> {
    let due = doc! { "status": "active", "expiresAt": { "$lte": now } };
    let mut tally = Tally::default();
    for reservation in find(store, "token_reservations", due).await? {
        let id = reservation.get_object_id("_id")?;
        let result =
            store.atomically(async |work| store.release_reservation(work, id, now).await).await;
        tally.add(&reservation, result);
    }
    tally.finish()
}

async fn find(store: &Store, collection: &str, filter: Document) -> Result<Vec<Document>> {
    let rows = store.collection(collection).find(filter).limit(BATCH).await?;
    Ok(rows.try_collect().await?)
}
