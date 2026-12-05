use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fmt, time::Duration};

use crate::auth::{current_credentials, needs_refresh, refresh_credentials};

const REQUEST_TIMEOUT_SECONDS: u64 = 30;
const TOKEN_EXPIRED: i64 = 1013;
const REQUIRE_REPLAY_PROTECTION: i64 = 1016;
const REPLAY_PROTECTION_FAILED: i64 = 1017;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountOverview {
    username: String,
    name: Option<String>,
    balance: f64,
    used: f64,
    total: f64,
}

#[derive(Debug, Deserialize)]
struct ReplaySigningMaterial {
    #[serde(rename = "sessionId")]
    session_id: String,
    #[serde(rename = "signingKey")]
    signing_key: String,
}

#[derive(Default)]
struct ApiClient {
    client: reqwest::Client,
}

#[derive(Debug)]
struct ApiFailure {
    value: Value,
}

impl fmt::Display for ApiFailure {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}", self.value)
    }
}

#[tauri::command]
pub async fn account_overview() -> Result<AccountOverview, String> {
    let profile = get_json("/v1/users/me").await?;
    let balance = get_json("/v1/balance/account").await?;
    let usage = get_json("/v1/balance/usage").await?;
    Ok(AccountOverview {
        username: profile["username"].as_str().unwrap_or_default().into(),
        name: profile["name"].as_str().map(str::to_string),
        balance: balance["balance"].as_f64().unwrap_or_default(),
        used: usage["used"].as_f64().unwrap_or_default(),
        total: usage["total"].as_f64().unwrap_or_default(),
    })
}

#[tauri::command]
pub async fn list_relay_tokens(page: Option<u64>, page_size: Option<u64>) -> Result<Value, String> {
    let page = page.unwrap_or(1).max(1);
    let page_size = page_size.unwrap_or(20).clamp(1, 50);
    get_json(&format!(
        "/v1/relay/tokens?page={page}&pageSize={page_size}"
    ))
    .await
}

#[tauri::command]
pub async fn create_relay_token(
    name: String,
    two_factor_code: Option<String>,
) -> Result<Value, String> {
    signed_json(
        reqwest::Method::POST,
        "/v1/relay/tokens",
        Some(json!({ "name": name })),
        two_factor_code,
    )
    .await
}

#[tauri::command]
pub async fn delete_relay_token(
    id: String,
    two_factor_code: Option<String>,
) -> Result<Value, String> {
    signed_json(
        reqwest::Method::DELETE,
        &format!("/v1/relay/tokens/{id}"),
        None,
        two_factor_code,
    )
    .await
}

#[tauri::command]
pub async fn verify_two_factor(challenge_token: String, code: String) -> Result<Value, String> {
    let client = ApiClient::default();
    let material = client.replay_material().await?;
    let credentials = current_credentials()?;
    let body = json!({ "challengeToken": challenge_token, "code": code });
    let path = "/v1/auth/verify-2fa";
    let mut builder = client
        .client
        .post(format!("{}{path}", api_base()?))
        .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECONDS))
        .bearer_auth(credentials.access_token)
        .json(&body);
    builder = add_replay_headers(builder, &material, path, Some(&body));
    let response = builder.send().await.map_err(|error| error.to_string())?;
    let status = response.status();
    let value: Value = response.json().await.map_err(|error| error.to_string())?;
    if !status.is_success()
        || value
            .get("code")
            .and_then(Value::as_i64)
            .is_some_and(|code| code != 0 && code != 200)
    {
        return Err(value.to_string());
    }
    Ok(value.get("data").cloned().unwrap_or(value))
}

#[tauri::command]
pub async fn list_relay_channels() -> Result<Value, String> {
    get_json("/v1/relay-channels/options").await
}

#[tauri::command]
pub async fn relay_usage() -> Result<Value, String> {
    get_json("/v1/balance/usage").await
}

async fn get_json(path: &str) -> Result<Value, String> {
    ApiClient::default()
        .request(reqwest::Method::GET, path, None)
        .await
}

async fn signed_json(
    method: reqwest::Method,
    path: &str,
    body: Option<Value>,
    two_factor_code: Option<String>,
) -> Result<Value, String> {
    let client = ApiClient::default();
    let material = client.replay_material().await?;
    client
        .request_signed(method, path, body, &material, two_factor_code)
        .await
}

impl ApiClient {
    async fn request(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<Value, String> {
        match self
            .send(method.clone(), path, body.clone(), None, None)
            .await
        {
            Ok(value) => Ok(value),
            Err(error) if self.is_expired(&error) => {
                self.refresh().await?;
                self.send(method, path, body, None, None)
                    .await
                    .map_err(|error| error.to_string())
            }
            Err(error) => Err(error.to_string()),
        }
    }

    async fn request_signed(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<Value>,
        material: &ReplaySigningMaterial,
        two_factor_code: Option<String>,
    ) -> Result<Value, String> {
        match self
            .send(
                method.clone(),
                path,
                body.clone(),
                Some(material),
                two_factor_code.clone(),
            )
            .await
        {
            Ok(value) => Ok(value),
            Err(error)
                if matches!(
                    error.value.get("code").and_then(Value::as_i64),
                    Some(REQUIRE_REPLAY_PROTECTION | REPLAY_PROTECTION_FAILED)
                ) =>
            {
                let refreshed = self.replay_material().await?;
                self.send(method, path, body, Some(&refreshed), two_factor_code)
                    .await
                    .map_err(|error| error.to_string())
            }
            Err(error) => Err(error.to_string()),
        }
    }

    async fn send(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<Value>,
        material: Option<&ReplaySigningMaterial>,
        two_factor_code: Option<String>,
    ) -> Result<Value, ApiFailure> {
        let credentials = current_credentials().map_err(|message| ApiFailure {
            value: json!({ "code": 1001, "message": message }),
        })?;
        let api_base = api_base().map_err(|message| ApiFailure {
            value: json!({ "code": 1005, "message": message }),
        })?;
        let mut builder = self
            .client
            .request(method, format!("{api_base}{path}"))
            .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECONDS))
            .bearer_auth(&credentials.access_token);
        if let Some(body) = body.as_ref() {
            builder = builder.json(body);
        }
        if let Some(material) = material {
            builder = add_replay_headers(builder, material, path, body.as_ref());
        }
        if let Some(code) = two_factor_code {
            builder = builder.header("X-Onetime-Token", code);
        }
        let response = builder.send().await.map_err(|error| ApiFailure {
            value: json!({ "code": 1005, "message": error.to_string() }),
        })?;
        let status = response.status();
        let value: Value = response.json().await.map_err(|error| ApiFailure {
            value: json!({ "code": 1005, "message": error.to_string() }),
        })?;
        if !status.is_success() {
            return Err(ApiFailure { value });
        }
        let code = value.get("code").and_then(Value::as_i64);
        if code.is_some_and(|code| code != 0 && code != 200) {
            return Err(ApiFailure { value });
        }
        Ok(value.get("data").cloned().unwrap_or(value))
    }

    fn is_expired(&self, failure: &ApiFailure) -> bool {
        matches!(
            failure.value.get("code").and_then(Value::as_i64),
            Some(TOKEN_EXPIRED)
        ) || current_credentials().is_ok_and(|credentials| needs_refresh(&credentials))
    }

    async fn refresh(&self) -> Result<(), String> {
        refresh_credentials(true).await.map(|_| ())
    }

    async fn replay_material(&self) -> Result<ReplaySigningMaterial, String> {
        let credentials = current_credentials()?;
        let response = self
            .client
            .get(format!("{}/v1/auth/replay-signing-session", api_base()?))
            .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECONDS))
            .bearer_auth(credentials.access_token)
            .send()
            .await
            .map_err(|error| error.to_string())?;
        let value: Value = response.json().await.map_err(|error| error.to_string())?;
        let data = value.get("data").unwrap_or(&value);
        serde_json::from_value(data.clone()).map_err(|error| error.to_string())
    }
}

fn add_replay_headers(
    builder: reqwest::RequestBuilder,
    material: &ReplaySigningMaterial,
    path: &str,
    body: Option<&Value>,
) -> reqwest::RequestBuilder {
    use hmac::{Hmac, Mac};
    use sha2::Digest;
    let nonce = random_hex(16);
    let timestamp = chrono::Utc::now().timestamp().to_string();
    let body_text = body.map(Value::to_string).unwrap_or_default();
    let payload = format!("{nonce}{timestamp}{path}{body_text}");
    let mut mac = Hmac::<sha2::Sha256>::new_from_slice(material.signing_key.as_bytes())
        .expect("HMAC accepts arbitrary key lengths");
    mac.update(payload.as_bytes());
    let sign = mac
        .finalize()
        .into_bytes()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    let _ = sha2::Sha256::digest(body_text.as_bytes());
    builder
        .header("X-Nonce", nonce)
        .header("X-Timestamp", timestamp)
        .header("X-Sign", sign)
        .header("X-Replay-Session-Id", &material.session_id)
}

fn random_hex(bytes: usize) -> String {
    let mut data = vec![0u8; bytes];
    getrandom::fill(&mut data).expect("secure random unavailable");
    data.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn api_base() -> Result<String, String> {
    option_env!("QUYAN_API_BASE_URL")
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.trim_end_matches('/').to_string())
        .ok_or_else(|| {
            "QUYAN_API_BASE_URL is not configured; rebuild the client with the API origin"
                .to_string()
        })
}
