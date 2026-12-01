use anyhow::{ensure, Context, Result};
use hmac::{Hmac, Mac};
use serde::Deserialize;
use serde_json::Value;
use sha2::Sha256;
use uuid::Uuid;

/// Sign account refresh/logout without using the API layer's renewal path recursively.
pub async fn signed_account_json(
    client: &reqwest::Client,
    base: &str,
    path: &str,
    locale: &str,
    body: &Value,
) -> Result<reqwest::RequestBuilder> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Material {
        #[serde(alias = "session_id")]
        session_id: String,
        #[serde(alias = "signing_key")]
        signing_key: String,
    }
    let base = base.trim_end_matches('/');
    let response = client
        .get(format!("{base}/v1/auth/replay-signing-session"))
        .header("X-Locale", locale)
        .send()
        .await?;
    ensure!(
        response.status().is_success(),
        "Account signing session is unavailable"
    );
    let value: Value = response.json().await?;
    let material: Material = serde_json::from_value(value.get("data").unwrap_or(&value).clone())
        .context("Invalid account signing session")?;
    let nonce = Uuid::new_v4().to_string();
    let timestamp = chrono::Utc::now().timestamp().to_string();
    let payload = format!("{nonce}{timestamp}{path}{body}");
    let mut mac = Hmac::<Sha256>::new_from_slice(material.signing_key.as_bytes())?;
    mac.update(payload.as_bytes());
    Ok(client
        .post(format!("{base}{path}"))
        .header("X-Locale", locale)
        .header("X-Nonce", nonce)
        .header("X-Timestamp", timestamp)
        .header("X-Sign", hex::encode(mac.finalize().into_bytes()))
        .header("X-Replay-Session-Id", material.session_id)
        .json(body))
}
