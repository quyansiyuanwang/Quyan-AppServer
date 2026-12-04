use serde::Serialize;
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};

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
pub(crate) struct Credentials {
    pub(crate) access_token: String,
    pub(crate) refresh_token: String,
    pub(crate) server_origin: String,
    pub(crate) expires_at: i64,
    pub(crate) username: Option<String>,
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

static DATA_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

pub fn configure_data_dir(path: PathBuf) -> Result<(), String> {
    fs::create_dir_all(&path)
        .map_err(|error| format!("Cannot create client data directory: {error}"))?;
    DATA_DIR
        .set(path)
        .map_err(|_| "Client data directory is already configured".to_string())
}

fn data_dir() -> Result<PathBuf, String> {
    if let Some(path) = std::env::var_os("QUYAN_CLIENT_DATA_DIR").map(PathBuf::from) {
        return Ok(path);
    }
    DATA_DIR
        .get()
        .cloned()
        .or_else(|| dirs::data_local_dir().map(|path| path.join("QuyanClient")))
        .ok_or_else(|| "Cannot locate client data directory".to_string())
}

fn credentials_path() -> Result<PathBuf, String> {
    let base = data_dir()?;
    fs::create_dir_all(&base).map_err(|error| error.to_string())?;
    Ok(base.join("session.json"))
}

#[cfg(target_os = "android")]
fn android_context() -> Result<jni::JavaVM, String> {
    let context = ndk_context::android_context();
    unsafe { jni::JavaVM::from_raw(context.vm().cast()) }.map_err(|error| error.to_string())
}

#[cfg(target_os = "android")]
fn android_secret(mode: u8, payload: &[u8]) -> Result<Vec<u8>, String> {
    use jni::objects::{JByteArray, JObject, JValue};
    let vm = android_context()?;
    let mut env = vm
        .attach_current_thread()
        .map_err(|error| error.to_string())?;
    let helper_class = env
        .find_class("com/quyan/client/QuyanCrypto")
        .map_err(|error| error.to_string())?;
    let input = env
        .byte_array_from_slice(payload)
        .map_err(|error| error.to_string())?;
    let result = env
        .call_static_method(
            helper_class,
            "quyanCrypt",
            "(I[B)[B",
            &[
                JValue::Int(mode as i32),
                JValue::Object(&JObject::from(input)),
            ],
        )
        .map_err(|error| error.to_string())?;
    let bytes = result.l().map_err(|error| error.to_string())?;
    let bytes = JByteArray::from(bytes);
    env.convert_byte_array(&bytes)
        .map_err(|error| error.to_string())
}

fn save_credentials(credentials: &Credentials) -> Result<(), String> {
    let path = credentials_path()?;
    let payload = serde_json::to_vec(credentials).map_err(|error| error.to_string())?;
    #[cfg(target_os = "android")]
    let payload = android_secret(1, &payload)?;
    write_atomic(&path, &payload)
}

fn load_credentials() -> Result<Option<Credentials>, String> {
    let path = credentials_path()?;
    if !path.exists() {
        return Ok(None);
    }
    let payload = fs::read(&path).map_err(|error| error.to_string())?;
    #[cfg(target_os = "android")]
    let payload = android_secret(0, &payload)?;
    match serde_json::from_slice(&payload) {
        Ok(credentials) => Ok(Some(credentials)),
        Err(_) => {
            let _ = fs::remove_file(path);
            Ok(None)
        }
    }
}

fn write_atomic(path: &Path, payload: &[u8]) -> Result<(), String> {
    let temporary = path.with_extension(format!("tmp-{}", random_hex(8)));
    fs::write(&temporary, payload).map_err(|error| error.to_string())?;
    fs::rename(&temporary, path).map_err(|error| {
        let _ = fs::remove_file(&temporary);
        error.to_string()
    })
}

fn normalize_origin(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.trim_end_matches('/').to_string())
}

fn configured_api_base() -> Option<String> {
    normalize_origin(option_env!("QUYAN_API_BASE_URL"))
}

fn configured_auth_base() -> Option<String> {
    normalize_origin(option_env!("QUYAN_AUTH_BASE_URL"))
}

fn configured_redirect_uri() -> Option<String> {
    normalize_origin(option_env!("QUYAN_ANDROID_REDIRECT_URI"))
}

fn api_base() -> Result<String, String> {
    configured_api_base().ok_or_else(|| {
        "QUYAN_API_BASE_URL is not configured; rebuild the client with the API origin".to_string()
    })
}

fn auth_base() -> Result<String, String> {
    configured_auth_base().ok_or_else(|| {
        "QUYAN_AUTH_BASE_URL is not configured; rebuild the client with the authentication origin"
            .to_string()
    })
}

static DEEP_LINKS: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
static DEEP_CREDENTIALS: std::sync::Mutex<Option<Credentials>> = std::sync::Mutex::new(None);
static REFRESH_MUTEX: tauri::async_runtime::Mutex<()> = tauri::async_runtime::Mutex::const_new(());
const REFRESH_MARGIN_SECONDS: i64 = 30;

#[cfg(any(target_os = "android", target_os = "ios", target_os = "macos"))]
pub fn queue_deep_link(url: String) {
    if url.starts_with("https://auth.qysyw.test/oauth/android/callback")
        || configured_auth_base()
            .is_some_and(|base| url.starts_with(&format!("{base}/oauth/android/callback")))
    {
        if let Ok(mut links) = DEEP_LINKS.lock() {
            links.push(url);
        }
    }
}

#[tauri::command]
pub fn take_deep_link() -> Option<String> {
    DEEP_LINKS.lock().ok().and_then(|mut links| links.pop())
}

pub(crate) fn current_credentials() -> Result<Credentials, String> {
    if let Ok(guard) = DEEP_CREDENTIALS.lock() {
        if let Some(credentials) = guard.as_ref() {
            return Ok(credentials.clone());
        }
    }
    if let Some(credentials) = load_credentials()? {
        if let Ok(mut guard) = DEEP_CREDENTIALS.lock() {
            *guard = Some(credentials.clone());
        }
        return Ok(credentials);
    }
    Err("Not signed in".to_string())
}

pub(crate) fn needs_refresh(credentials: &Credentials) -> bool {
    credentials.expires_at <= chrono::Utc::now().timestamp() + REFRESH_MARGIN_SECONDS
}

pub(crate) async fn refresh_credentials(force: bool) -> Result<Credentials, String> {
    let _refresh_guard = REFRESH_MUTEX.lock().await;
    let current = current_credentials()?;
    if !force && !needs_refresh(&current) {
        return Ok(current);
    }
    let response = reqwest::Client::new()
        .post(format!("{}/v1/oauth/token", api_base()?))
        .form(&[
            ("grant_type", "refresh_token"),
            ("client_id", "quyan-android"),
            ("refresh_token", &current.refresh_token),
        ])
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let value: Value = response.json().await.map_err(|error| error.to_string())?;
    if let Some(error) = value.get("error").and_then(Value::as_str) {
        return Err(error.to_string());
    }
    let credentials = credentials_from_token(&value, current.username)?;
    save_credentials(&credentials)?;
    if let Ok(mut guard) = DEEP_CREDENTIALS.lock() {
        *guard = Some(credentials.clone());
    }
    Ok(credentials)
}

#[tauri::command]
pub fn auth_status(state: tauri::State<'_, ClientState>) -> Result<AuthStatus, String> {
    let mut guard = state
        .credentials
        .lock()
        .map_err(|_| "Credential lock unavailable")?;
    if guard.is_none() {
        *guard = load_credentials().unwrap_or_else(|error| {
            eprintln!("Unable to load client credentials: {error}");
            None
        });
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
    let auth_base = auth_base()?;
    let redirect_uri =
        configured_redirect_uri().unwrap_or_else(|| format!("{auth_base}/oauth/android/callback"));
    let challenge = base64url(&sha256(verifier.as_bytes()));
    let mut url = reqwest::Url::parse(&format!("{auth_base}/oauth/authorize"))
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
    save_pending_pkce(&state, &verifier, &redirect_uri, 300)?;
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
        .post(format!("{}/v1/oauth/device/authorization", api_base()?))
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
        .post(format!("{}/v1/oauth/token", api_base()?))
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
    let credentials = refresh_credentials(true).await?;
    *state
        .credentials
        .lock()
        .map_err(|_| "Credential lock unavailable")? = Some(credentials.clone());
    Ok(AuthStatus {
        signed_in: true,
        username: credentials.username,
        server_origin: Some(credentials.server_origin),
    })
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
            .post(format!("{}/v1/oauth/revoke", api_base()?))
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
    *DEEP_CREDENTIALS
        .lock()
        .map_err(|_| "Credential lock unavailable")? = None;
    Ok(())
}

fn credentials_from_token(value: &Value, username: Option<String>) -> Result<Credentials, String> {
    let access_token = value["access_token"]
        .as_str()
        .filter(|value| !value.is_empty())
        .ok_or("Missing access token")?
        .to_string();
    let refresh_token = value["refresh_token"]
        .as_str()
        .filter(|value| !value.is_empty())
        .ok_or("Missing refresh token")?
        .to_string();
    let expires_in = value["expires_in"].as_i64().unwrap_or(900).max(1);
    Ok(Credentials {
        access_token,
        refresh_token,
        server_origin: api_base()?,
        expires_at: chrono::Utc::now().timestamp() + expires_in,
        username,
    })
}

async fn finish_login(
    state: tauri::State<'_, ClientState>,
    value: Value,
) -> Result<AuthStatus, String> {
    let access = value["access_token"]
        .as_str()
        .ok_or("Missing access token")?
        .to_string();
    let profile = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|error| error.to_string())?
        .get(format!("{}/v1/users/me", api_base()?))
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
    let credentials = credentials_from_token(&value, username.clone())?;
    save_credentials(&credentials)?;
    *DEEP_CREDENTIALS
        .lock()
        .map_err(|_| "Credential lock unavailable")? = Some(credentials.clone());
    *state
        .credentials
        .lock()
        .map_err(|_| "Credential lock unavailable")? = Some(credentials);
    Ok(AuthStatus {
        signed_in: true,
        username,
        server_origin: Some(api_base()?),
    })
}

const OAUTH_SCOPES: &str = "profile relay:token:read relay:token:create relay:token:update relay:token:delete relay:channel:read relay:usage:read balance:read";
const DEVICE_GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";

#[derive(serde::Serialize, serde::Deserialize)]
struct PendingPkce {
    verifier: String,
    redirect_uri: String,
    expires_at: i64,
}
fn pending_path(state: &str) -> Result<PathBuf, String> {
    Ok(credentials_path()?.with_file_name(format!("pkce-{state}.json")))
}
fn save_pending_pkce(
    state: &str,
    verifier: &str,
    redirect_uri: &str,
    expires_in: i64,
) -> Result<(), String> {
    let payload = serde_json::to_vec(&PendingPkce {
        verifier: verifier.into(),
        redirect_uri: redirect_uri.into(),
        expires_at: chrono::Utc::now().timestamp() + expires_in,
    })
    .map_err(|error| error.to_string())?;
    write_atomic(&pending_path(state)?, &payload)
}
fn take_pending_pkce(state: &str) -> Result<PendingPkce, String> {
    let path = pending_path(state)?;
    let bytes = fs::read(&path).map_err(|_| "Authorization state expired")?;
    let _ = fs::remove_file(path);
    let pending: PendingPkce = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    if pending.expires_at <= chrono::Utc::now().timestamp() {
        return Err("Authorization state expired".to_string());
    }
    Ok(pending)
}
async fn exchange_pkce(code: &str, verifier: &str, redirect_uri: &str) -> Result<Value, String> {
    let response = reqwest::Client::new()
        .post(format!("{}/v1/oauth/token", api_base()?))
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

#[cfg(test)]
mod tests {
    use super::normalize_origin;

    #[test]
    fn normalizes_configured_origins_without_falling_back_to_localhost() {
        assert_eq!(
            normalize_origin(Some(" https://auth.example.test/ ")),
            Some("https://auth.example.test".to_string())
        );
        assert_eq!(normalize_origin(Some("   ")), None);
        assert_eq!(normalize_origin(None), None);
    }
}
