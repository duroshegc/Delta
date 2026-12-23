use axum::{Json, http::StatusCode};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

/// A job that has not worked for this long needs someone to look at it.
const STALE: Duration = Duration::from_secs(180);

#[derive(Clone)]
pub struct Health {
    environment: String,
    started: Instant,
    jobs: Arc<Mutex<BTreeMap<&'static str, Job>>>,
}

#[derive(Default)]
struct Job {
    last_success: Option<Instant>,
    last_error: Option<String>,
    handled: u64,
}

impl Health {
    pub fn new(environment: String, jobs: &[&'static str]) -> Self {
        let jobs = jobs.iter().map(|name| (*name, Job::default())).collect();
        Self { environment, started: Instant::now(), jobs: Arc::new(Mutex::new(jobs)) }
    }

    pub fn record(&self, name: &'static str, result: &anyhow::Result<u64>) {
        let mut jobs = self.jobs.lock().unwrap();
        let job = jobs.entry(name).or_default();
        match result {
            Ok(count) => {
                job.last_success = Some(Instant::now());
                job.last_error = None;
                job.handled += count;
            }
            // The full error is in the logs; this page may be public.
            Err(_) => job.last_error = Some("failed, see the logs".into()),
        }
    }

    pub fn report(&self) -> (StatusCode, Json<Value>) {
        let jobs = self.jobs.lock().unwrap();
        let healthy =
            jobs.values().all(|job| job.last_success.unwrap_or(self.started).elapsed() < STALE);
        let details: BTreeMap<_, _> = jobs
            .iter()
            .map(|(name, job)| {
                let details = json!({
                    "secondsSinceSuccess": job.last_success.map(|at| at.elapsed().as_secs()),
                    "lastError": job.last_error,
                    "handled": job.handled,
                });
                (*name, details)
            })
            .collect();
        let status = if healthy { StatusCode::OK } else { StatusCode::SERVICE_UNAVAILABLE };
        let body = json!({
            "status": if healthy { "ok" } else { "degraded" },
            "worker": "delta-worker",
            "environment": self.environment,
            "jobs": details,
        });
        (status, Json(body))
    }
}
