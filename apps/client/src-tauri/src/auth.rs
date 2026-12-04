use serde::Serialize;
use serde_json::Value;
use std::{fs, path::PathBuf, sync::Mutex};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatus {
    signed_in: bool,
    username: Option<String>,
    server_origin: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceLoginStart {
    device_code: String,
    user_code: String,
    verification_uri: String,
    verification_uri_complete: String,
    expires_in: u64,
    interval: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PkceLoginStart {
    authorize_url: String,
    state: String,
    expires_in: u64,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Credentials {
    access_token: String,
    refresh_token: String,
    server_origin: String,
    expires_at: i64,
    username: Option<String>,
}

pub struct ClientState {
    credentials: Mutex<Option<Credentials>>,
}

impl ClientState {
    pub fn new() -> Self {
        Self {
            credentials: Mutex::new(None),
        }
    }
}

fn credentials_path() -> Result<PathBuf, String> {
    let base = std::env::var_os("QUYAN_CLIENT_DATA_DIR")
        .map(PathBuf::from)
        .or_else(|| dirs::data_local_dir().map(|path| path.join("QuyanClient")))
        .ok_or_else(|| "Cannot locate client data directory".to_string())?;
    fs::create_dir_all(&base).map_err(|error| error.to_string())?;
    Ok(base.join("session.json"))
}

fn save_credentials(credentials: &Credentials) -> Result<(), String> {
    let path = credentials_path()?;
    let temporary = path.with_extension("tmp");
    let payload = serde_json::to_vec(credentials).map_err(|error| error.to_string())?;
    fs::write(&temporary, payload).map_err(|error| error.to_string())?;
    fs::rename(&temporary, &path).map_err(|error| error.to_string())
}

fn load_credentials() -> Result<Option<Credentials>, String> {
    let path = credentials_path()?;
    if !path.exists() {
        return Ok(None);
    }
    let payload = fs::read(path).map_err(|error| error.to_string())?;
    serde_json::from_slice(&payload)
        .map(Some)
        .map_err(|error| error.to_string())
}

fn api_base() -> String {
    std::env::var("QUYAN_API_BASE_URL")
        .unwrap_or_else(|_| "http://127.0.0.1:10001".to_string())
        .trim_end_matches('/')
        .to_string()
}

fn auth_base() -> String {
    std::env::var("QUYAN_AUTH_BASE_URL")
        .unwrap_or_else(|_| "http://localhost:5173".to_string())
        .trim_end_matches('/')
        .to_string()
}

#[tauri::command]
pub fn auth_status(state: tauri::State<'_, ClientState>) -> Result<AuthStatus, String> {
    let mut guard = state
        .credentials
        .lock()
        .map_err(|_| "Credential lock unavailable")?;
    if guard.is_none() {
        *guard = load_credentials()?;
    }
    let credentials = guard.as_ref();
    Ok(AuthStatus {
        signed_in: credentials.is_some(),
        username: credentials.and_then(|value| value.username.clone()),
        server_origin: credentials.map(|value| value.server_origin.clone()),
    })
}

#[tauri::command]
pub fn begin_pkce_login() -> Result<PkceLoginStart, String> {
    let state = random_hex(24);
    let verifier = random_hex(32);
    let challenge = base64url(&sha256(verifier.as_bytes()));
    let redirect_uri = std::env::var("QUYAN_ANDROID_REDIRECT_URI")
        .unwrap_or_else(|_| format!("{}/oauth/android/callback", auth_base()));
    let mut url = reqwest::Url::parse(&format!("{}/oauth/authorize", auth_base()))
        .map_err(|error| error.to_string())?;
    url.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", "quyan-android")
        .append_pair("redirect_uri", &redirect_uri)
        .append_pair("scope", OAUTH_SCOPES)
        .append_pair("state", &state)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256");
    // The verifier is persisted before the browser leaves the app.
    save_pending_pkce(&state, &verifier, &redirect_uri)?;
    Ok(PkceLoginStart {
        authorize_url: url.to_string(),
        state,
        expires_in: 300,
    })
}

#[tauri::command]
pub async fn complete_pkce_callback(
    state: tauri::State<'_, ClientState>,
    callback_url: String,
) -> Result<AuthStatus, String> {
    let callback = reqwest::Url::parse(&callback_url).map_err(|error| error.to_string())?;
    let state_value = callback
        .query_pairs()
        .find(|(key, _)| key == "state")
        .map(|(_, value)| value.to_string());
    let code = callback
        .query_pairs()
        .find(|(key, _)| key == "code")
        .map(|(_, value)| value.to_string());
    let error = callback
        .query_pairs()
        .find(|(key, _)| key == "error")
        .map(|(_, value)| value.to_string());
    if let Some(error) = error {
        return Err(format!("Authorization failed: {error}"));
    }
    let (code, state_value) = (
        code.ok_or("Missing authorization code")?,
        state_value.ok_or("Missing state")?,
    );
    let pending = take_pending_pkce(&state_value)?;
    let token = exchange_pkce(&code, &pending.verifier, &pending.redirect_uri).await?;
    finish_login(state, token).await
}

#[tauri::command]
pub async fn begin_device_login(device_name: String) -> Result<DeviceLoginStart, String> {
    let response = reqwest::Client::new()
        .post(format!("{}/v1/oauth/device/authorization", api_base()))
        .form(&[
            ("client_id", "quyan-android"),
            ("scope", OAUTH_SCOPES),
            ("device_name", &device_name),
        ])
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let value: Value = response.json().await.map_err(|error| error.to_string())?;
    if !value.get("error").is_none() {
        return Err(value.to_string());
    }
    Ok(DeviceLoginStart {
        device_code: value["device_code"]
            .as_str()
            .ok_or("Missing device code")?
            .to_string(),
        user_code: value["user_code"].as_str().unwrap_or_default().to_string(),
        verification_uri: value["verification_uri"]
            .as_str()
            .unwrap_or_default()
            .to_string(),
        verification_uri_complete: value["verification_uri_complete"]
            .as_str()
            .unwrap_or_default()
            .to_string(),
        expires_in: value["expires_in"].as_u64().unwrap_or(600),
        interval: value["interval"].as_u64().unwrap_or(5),
    })
}

#[tauri::command]
pub async fn poll_device_login(
    state: tauri::State<'_, ClientState>,
    device_code: String,
) -> Result<AuthStatus, String> {
    let response = reqwest::Client::new()
        .post(format!("{}/v1/oauth/token", api_base()))
        .form(&[
            ("grant_type", DEVICE_GRANT),
            ("client_id", "quyan-android"),
            ("device_code", &device_code),
        ])
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let value: Value = response.json().await.map_err(|error| error.to_string())?;
    if let Some(error) = value.get("error").and_then(Value::as_str) {
        return Err(error.to_string());
    }
    finish_login(state, value).await
}

#[tauri::command]
pub fn cancel_device_login() -> Result<(), String> {
    Ok(())
}

#[tauri::command]
pub async fn refresh_session(state: tauri::State<'_, ClientState>) -> Result<AuthStatus, String> {
    let credentials = state
        .credentials
        .lock()
        .map_err(|_| "Credential lock unavailable")?
        .clone()
        .or(load_credentials()?)
        .ok_or("Not signed in")?;
    let response = reqwest::Client::new()
        .post(format!("{}/v1/oauth/token", api_base()))
        .form(&[
            ("grant_type", "refresh_token"),
            ("client_id", "quyan-android"),
            ("refresh_token", &credentials.refresh_token),
        ])
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let value: Value = response.json().await.map_err(|error| error.to_string())?;
    if let Some(error) = value.get("error").and_then(Value::as_str) {
        return Err(error.to_string());
    }
    finish_login(state, value).await
}

#[tauri::command]
pub async fn sign_out(state: tauri::State<'_, ClientState>) -> Result<(), String> {
    let credentials = state
        .credentials
        .lock()
        .map_err(|_| "Credential lock unavailable")?
        .take();
    if let Some(credentials) = credentials {
        let _ = reqwest::Client::new()
            .post(format!("{}/v1/oauth/revoke", api_base()))
            .form(&[
                ("token", credentials.refresh_token.as_str()),
                ("client_id", "quyan-android"),
                ("token_type_hint", "refresh_token"),
            ])
            .send()
            .await;
    }
    let path = credentials_path()?;
    if path.exists() {
        fs::remove_file(path).map_err(|error| error.to_string())?;
    }
    Ok(())
}

async fn finish_login(
    state: tauri::State<'_, ClientState>,
    value: Value,
) -> Result<AuthStatus, String> {
    let access = value["access_token"]
        .as_str()
        .ok_or("Missing access token")?
        .to_string();
    let refresh = value["refresh_token"]
        .as_str()
        .ok_or("Missing refresh token")?
        .to_string();
    let expires_at = chrono::Utc::now().timestamp() + value["expires_in"].as_i64().unwrap_or(900);
    let profile = reqwest::Client::new()
        .get(format!("{}/v1/users/me", api_base()))
        .bearer_auth(&access)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let profile_value: Value = profile.json().await.map_err(|error| error.to_string())?;
    let username = profile_value
        .get("data")
        .and_then(|data| data.get("username"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let credentials = Credentials {
        access_token: access,
        refresh_token: refresh,
        server_origin: api_base(),
        expires_at,
        username: username.clone(),
    };
    save_credentials(&credentials)?;
    *state
        .credentials
        .lock()
        .map_err(|_| "Credential lock unavailable")? = Some(credentials);
    Ok(AuthStatus {
        signed_in: true,
        username,
        server_origin: Some(api_base()),
    })
}

const OAUTH_SCOPES: &str = "profile relay:token:read relay:token:create relay:token:update relay:token:delete relay:channel:read relay:usage:read balance:read";
const DEVICE_GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";

#[derive(serde::Serialize, serde::Deserialize)]
struct PendingPkce {
    verifier: String,
    redirect_uri: String,
}
fn pending_path(state: &str) -> Result<PathBuf, String> {
    Ok(credentials_path()?.with_file_name(format!("pkce-{state}.json")))
}
fn save_pending_pkce(state: &str, verifier: &str, redirect_uri: &str) -> Result<(), String> {
    fs::write(
        pending_path(state)?,
        serde_json::to_vec(&PendingPkce {
            verifier: verifier.into(),
            redirect_uri: redirect_uri.into(),
        })
        .map_err(|error| error.to_string())?,
    )
    .map_err(|error| error.to_string())
}
fn take_pending_pkce(state: &str) -> Result<PendingPkce, String> {
    let path = pending_path(state)?;
    let bytes = fs::read(&path).map_err(|_| "Authorization state expired")?;
    let _ = fs::remove_file(path);
    serde_json::from_slice(&bytes).map_err(|error| error.to_string())
}
async fn exchange_pkce(code: &str, verifier: &str, redirect_uri: &str) -> Result<Value, String> {
    let response = reqwest::Client::new()
        .post(format!("{}/v1/oauth/token", api_base()))
        .form(&[
            ("grant_type", "authorization_code"),
            ("client_id", "quyan-android"),
            ("code", code),
            ("redirect_uri", redirect_uri),
            ("code_verifier", verifier),
        ])
        .send()
        .await
        .map_err(|error| error.to_string())?;
    response.json().await.map_err(|error| error.to_string())
}
fn random_hex(bytes: usize) -> String {
    let mut data = vec![0u8; bytes];
    getrandom::fill(&mut data).expect("secure random unavailable");
    data.iter().map(|byte| format!("{byte:02x}")).collect()
}
fn sha256(data: &[u8]) -> [u8; 32] {
    use sha2::Digest;
    sha2::Sha256::digest(data).into()
}
fn base64url(data: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(data)
}
