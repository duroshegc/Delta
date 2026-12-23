use crate::config::LiveKitConfig;
use anyhow::{Result, ensure};
use jsonwebtoken::{EncodingKey, Header, encode, get_current_timestamp};
use serde_json::json;
use std::time::Duration;

#[derive(Clone)]
pub struct LiveKit {
    http: reqwest::Client,
    config: Option<LiveKitConfig>,
}

impl LiveKit {
    pub fn new(config: Option<LiveKitConfig>) -> Result<Self> {
        let http = reqwest::Client::builder().timeout(Duration::from_secs(10)).build()?;
        Ok(Self { http, config })
    }

    /// Disconnects anyone still in the room. The room may already be gone, so a
    /// failure is only logged: LiveKit closes empty rooms by itself.
    pub async fn close_room(&self, room: &str) {
        let Some(config) = &self.config else { return };
        if let Err(error) = self.delete_room(config, room).await {
            tracing::warn!(room, %error, "Could not close LiveKit room");
        }
    }

    async fn delete_room(&self, config: &LiveKitConfig, room: &str) -> Result<()> {
        // Apps connect over ws(s); the room API is on the same host over http(s).
        let host = config.url.trim_end_matches('/');
        let host = match host.strip_prefix("ws") {
            Some(rest) => format!("http{rest}"),
            None => host.to_owned(),
        };
        let now = get_current_timestamp();
        let token = encode(
            &Header::default(),
            &json!({
                "iss": config.api_key,
                "nbf": now - 10,
                "exp": now + 60,
                "video": { "roomCreate": true },
            }),
            &EncodingKey::from_secret(config.api_secret.as_bytes())?,
        )?;
        let response = self
            .http
            .post(format!("{host}/twirp/livekit.RoomService/DeleteRoom"))
            .bearer_auth(token)
            .json(&json!({ "room": room }))
            .send()
            .await?;
        let status = response.status();
        ensure!(status.is_success() || status.as_u16() == 404, "LiveKit answered {status}");
        Ok(())
    }
}
