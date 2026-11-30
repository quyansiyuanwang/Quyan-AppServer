use std::{
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};

use anyhow::{anyhow, Context, Result};
use hmac::{Hmac, Mac};
use reqwest::{Method, Url};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use sha2::Sha256;
use uuid::Uuid;

use crate::core::credentials::{CredentialStore, Credentials, SystemCredentialStore};

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Deserialize)]
pub struct Envelope<T> {
    pub code: i64,
    pub message: String,
    pub data: Option<T>,
}

#[derive(Clone)]
pub struct ApiClient {
    pub api_base_url: String,
    pub relay_base_url: String,
    pub locale: String,
    pub credentials: Credentials,
    /// Swagger-generated endpoint client. Domain services use the wrapper
    /// below when they need custom auth/signing, while this remains the typed
    /// contract surface for generated operations.
    pub typed: crate::generated::Client,
    client: reqwest::Client,
    credential_store: Arc<dyn CredentialStore>,
    refresh_lock_path: PathBuf,
}

impl ApiClient {
    #[cfg(test)]
    pub(crate) fn use_test_store(&mut self, store: Arc<dyn CredentialStore>, path: PathBuf) {
        self.credential_store = store;
        self.refresh_lock_path = path;
    }
    pub fn new(credentials: Credentials, locale: &str) -> Result<Self> {
        let defaults = crate::core::config::Config::default();
        let api_base_url = std::env::var("QUYAN_API_URL").unwrap_or(defaults.api_base_url);
        let relay_base_url = std::env::var("QUYAN_RELAY_URL").unwrap_or(defaults.relay_base_url);
        Self::with_endpoints(credentials, locale, &api_base_url, &relay_base_url)
    }

    pub fn with_endpoints(
        credentials: Credentials,
        locale: &str,
        api_base_url: &str,
        relay_base_url: &str,
    ) -> Result<Self> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(concat!("quyan/", env!("CARGO_PKG_VERSION")))
            .build()
            .context("failed to initialize HTTP client")?;
        Ok(Self {
            api_base_url: api_base_url.trim_end_matches('/').into(),
            relay_base_url: relay_base_url.trim_end_matches('/').into(),
            locale: locale.into(),
            credentials,
            typed: crate::generated::Client::new(api_base_url.trim_end_matches('/')),
            client,
            credential_store: Arc::new(SystemCredentialStore),
            refresh_lock_path: super::session::account_lock_path()?,
        })
    }

    pub async fn request<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<serde_json::Value>,
        auth: AuthKind,
        relay: bool,
    ) -> Result<T> {
        let account_auth =
            matches!(auth, AuthKind::OAuth) && self.credentials.access_token.is_some();
        let mut credentials = self.credentials.clone();
        if account_auth {
            super::session::check_origin(&credentials, &self.api_base_url)?;
            if super::session::needs_refresh(&credentials) {
                credentials = super::session::refresh_with_lock(
                    &credentials,
                    &self.api_base_url,
                    &self.locale,
                    false,
                    self.credential_store.as_ref(),
                    &self.refresh_lock_path,
                )
                .await?;
            }
        }
        for attempt in 0..2 {
            let base = if relay {
                &self.relay_base_url
            } else {
                &self.api_base_url
            };
            let url = Url::parse(&format!("{}{}", base, normalize_path(path)))?;
            let request_id = Uuid::new_v4().to_string();
            let started = Instant::now();
            tracing::debug!(
                method = %method,
                path,
                request_id = %request_id,
                relay,
                "sending API request"
            );
            let mut request = self
                .client
                .request(method.clone(), url)
                .header("Accept", "application/json")
                .header("X-Locale", &self.locale)
                .header("X-Request-Id", &request_id);
            if let Some(token) = auth.token(&credentials) {
                request = request.bearer_auth(token);
            }
            if !matches!(method, Method::GET | Method::HEAD | Method::OPTIONS)
                && !path.contains("replay-signing-session")
            {
                if let Some(material) = self.replay_material(&credentials).await? {
                    tracing::debug!(path, "applying replay signing session");
                    let nonce = Uuid::new_v4().to_string();
                    let timestamp = chrono::Utc::now().timestamp().to_string();
                    let body_text = body.as_ref().map(ToString::to_string).unwrap_or_default();
                    let payload = format!("{nonce}{timestamp}{path}{body_text}");
                    let mut mac = HmacSha256::new_from_slice(material.signing_key.as_bytes())
                        .map_err(|_| anyhow!("invalid replay signing key"))?;
                    mac.update(payload.as_bytes());
                    request = request
                        .header("X-Nonce", nonce)
                        .header("X-Timestamp", timestamp)
                        .header("X-Sign", hex::encode(mac.finalize().into_bytes()))
                        .header("X-Replay-Session-Id", material.session_id);
                }
            }
            if let Some(value) = &body {
                request = request.json(&value);
            }
            let response = request.send().await.context("request failed")?;
            let status = response.status();
            tracing::debug!(
                method = %method,
                path,
                request_id = %request_id,
                status = %status,
                elapsed_ms = started.elapsed().as_millis(),
                "received API response"
            );
            let payload: serde_json::Value =
                response.json().await.context("invalid JSON response")?;
            if account_auth
                && attempt == 0
                && payload.get("code").and_then(serde_json::Value::as_i64)
                    == Some(super::session::TOKEN_EXPIRED_CODE)
            {
                credentials = super::session::refresh_with_lock(
                    &credentials,
                    &self.api_base_url,
                    &self.locale,
                    true,
                    self.credential_store.as_ref(),
                    &self.refresh_lock_path,
                )
                .await?;
                continue;
            }
            if !status.is_success() {
                return Err(anyhow!("API request failed (HTTP {})", status));
            }
            if payload.get("code").is_some() && payload.get("message").is_some() {
                let envelope: Envelope<T> = serde_json::from_value(payload)?;
                if envelope.code != 0 && envelope.code != 200 {
                    return Err(anyhow!("API {}: {}", envelope.code, envelope.message));
                }
                return envelope
                    .data
                    .ok_or_else(|| anyhow!("API response contains no data"));
            }
            return Ok(serde_json::from_value(payload)?);
        }
        Err(anyhow!("Account request failed after renewal"))
    }

    async fn replay_material(&self, credentials: &Credentials) -> Result<Option<ReplayMaterial>> {
        tracing::debug!("requesting replay signing session");
        let token = AuthKind::OAuth.token(credentials);
        let mut request = self.client.get(format!(
            "{}/v1/auth/replay-signing-session",
            self.api_base_url
        ));
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        let response = request.header("X-Locale", &self.locale).send().await?;
        if !response.status().is_success() {
            tracing::debug!(status = %response.status(), "replay signing session is unavailable");
            return Ok(None);
        }
        let value: serde_json::Value = response.json().await?;
        let data = value.get("data").cloned().unwrap_or(value);
        Ok(serde_json::from_value(data).ok())
    }
}

#[derive(Debug, serde::Deserialize)]
struct ReplayMaterial {
    #[serde(alias = "sessionId")]
    session_id: String,
    #[serde(alias = "signingKey")]
    signing_key: String,
}

fn normalize_path(path: &str) -> &str {
    path
}

#[derive(Clone, Copy)]
pub enum AuthKind {
    None,
    OAuth,
    AccessKey,
    RelayToken,
    ProductKey,
}

impl AuthKind {
    fn token(self, credentials: &Credentials) -> Option<&str> {
        match self {
            Self::None => None,
            Self::OAuth => credentials
                .access_token
                .as_deref()
                .or(credentials.access_key.as_deref()),
            Self::AccessKey => credentials.access_key.as_deref(),
            Self::RelayToken => credentials.relay_token.as_deref(),
            Self::ProductKey => credentials.product_key.as_deref(),
        }
    }
}
