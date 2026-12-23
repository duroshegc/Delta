//! Delta's background worker. Each job runs on its own clock, so a slow or
//! failing one never holds up the others. Running several copies is safe: every
//! change first claims its row.

use anyhow::Result;
use axum::{Router, routing::get};
use delta_worker::{
    allowance, calls, config::Config, health::Health, livekit::LiveKit, store::Store, use_ring,
};
use mongodb::bson::DateTime;
use std::time::Duration;
use tokio::{net::TcpListener, sync::watch, time::MissedTickBehavior};
use tracing_subscriber::EnvFilter;

const TICKETS: &str = "expireTickets";
const CALLS: &str = "timeOutCalls";
const RESERVATIONS: &str = "releaseReservations";
const ALLOWANCE: &str = "weeklyAllowance";

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let level = std::env::var("LOG_LEVEL").unwrap_or_else(|_| "info".into());
    // pino's "fatal" has no equal here.
    let level = if level == "fatal" { "error".into() } else { level };
    tracing_subscriber::fmt().json().with_env_filter(EnvFilter::new(level)).init();
    use_ring();

    let config = Config::from_env()?;
    let store = Store::connect(&config.mongodb_uri, &config.mongodb_name).await?;
    let livekit = LiveKit::new(config.livekit.clone())?;
    let health =
        Health::new(config.environment.clone(), &[TICKETS, CALLS, RESERVATIONS, ALLOWANCE]);
    let listener = TcpListener::bind(("0.0.0.0", config.port)).await?;
    tracing::info!(port = config.port, environment = config.environment, "Delta worker started");

    let (stop, stopping) = watch::channel(false);
    let (often, minute) = (Duration::from_secs(5), Duration::from_secs(60));
    let page = health.clone();
    let app = Router::new().route("/health", get(move || async move { page.report() }));
    // The jobs spend their time waiting for the network, so one task is plenty.
    let (served, ..) = tokio::join!(
        async {
            let served = axum::serve(listener, app).with_graceful_shutdown(asked_to_stop()).await;
            // Whatever is running gets to finish.
            tracing::info!("Delta worker stopping");
            stop.send(true).ok();
            served
        },
        repeat(TICKETS, often, &health, stopping.clone(), async || {
            calls::expire_tickets(&store, DateTime::now()).await
        }),
        repeat(CALLS, often, &health, stopping.clone(), async || {
            calls::time_out_calls(&store, &livekit, config.join_timeout, DateTime::now()).await
        }),
        repeat(RESERVATIONS, often, &health, stopping.clone(), async || {
            calls::release_expired_reservations(&store, DateTime::now()).await
        }),
        repeat(ALLOWANCE, minute, &health, stopping, async || {
            allowance::top_up_wallets(&store, DateTime::now()).await
        }),
    );
    Ok(served?)
}

async fn repeat(
    name: &'static str,
    every: Duration,
    health: &Health,
    mut stopping: watch::Receiver<bool>,
    job: impl AsyncFn() -> Result<u64>,
) {
    let mut clock = tokio::time::interval(every);
    clock.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = clock.tick() => {}
            _ = stopping.changed() => return,
        }
        let result = job().await;
        match &result {
            Ok(0) => tracing::debug!(job = name, "Nothing to do"),
            Ok(count) => tracing::info!(job = name, count, "Done"),
            Err(error) => tracing::error!(job = name, error = format!("{error:#}"), "Failed"),
        }
        health.record(name, &result);
    }
}

/// Ctrl+C, or the signal hosts send before they replace a container.
async fn asked_to_stop() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut terminate = signal(SignalKind::terminate()).expect("signal handler");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = terminate.recv() => {}
        }
    }
    #[cfg(not(unix))]
    tokio::signal::ctrl_c().await.ok();
}
