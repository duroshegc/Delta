use anyhow::{Context, Result, bail};
use std::{env, time::Duration};

/// The same variables the API reads, so both can share one set of secrets.
#[derive(Clone)]
pub struct Config {
    pub environment: String,
    pub mongodb_uri: String,
    pub mongodb_name: String,
    pub port: u16,
    pub join_timeout: Duration,
    /// None when calls are not set up, which is only allowed in development.
    pub livekit: Option<LiveKitConfig>,
}

#[derive(Clone)]
pub struct LiveKitConfig {
    pub url: String,
    pub api_key: String,
    pub api_secret: String,
}

impl Config {
    pub fn from_env() -> Result<Self> {
        let environment = optional("APP_ENV").unwrap_or_else(|| "development".into());
        let livekit = match (
            optional("LIVEKIT_URL"),
            optional("LIVEKIT_API_KEY"),
            optional("LIVEKIT_API_SECRET"),
        ) {
            (Some(url), Some(api_key), Some(api_secret)) => {
                Some(LiveKitConfig { url, api_key, api_secret })
            }
            _ if environment == "production" => {
                bail!("LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET are required")
            }
            _ => None,
        };
        Ok(Self {
            environment,
            mongodb_uri: optional("MONGODB_URI").context("MONGODB_URI is required")?,
            mongodb_name: optional("MONGODB_DB_NAME").unwrap_or_else(|| "delta".into()),
            port: number("WORKER_PORT", 3003)?,
            join_timeout: Duration::from_secs(number("JOIN_TIMEOUT_SECONDS", 45)?),
            livekit,
        })
    }
}

fn optional(name: &str) -> Option<String> {
    env::var(name).ok().filter(|value| !value.trim().is_empty())
}

fn number<T: std::str::FromStr>(name: &str, default: T) -> Result<T> {
    match optional(name) {
        None => Ok(default),
        Some(value) => value.parse().ok().with_context(|| format!("{name} must be a number")),
    }
}
