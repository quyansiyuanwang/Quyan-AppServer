use super::credentials::{AuthType, CredentialStore, Credentials, SystemCredentialStore};
use anyhow::{bail, ensure, Context, Result};
use fs2::FileExt;
use serde_json::{json, Value};
use std::{
    fs::{File, OpenOptions},
    path::Path,
    time::Duration,
};
use tokio::sync::Mutex;

include!(concat!(env!("OUT_DIR"), "/auth_constants.rs"));
pub const CLI_CLIENT_ID: &str = "quyan-cli";
const REFRESH_MARGIN_SECONDS: i64 = 30;
const LOCK_POLL: Duration = Duration::from_millis(50);
const LOCK_TIMEOUT: Duration = Duration::from_secs(60);
static REFRESH_MUTEX: Mutex<()> = Mutex::const_new(());

pub fn needs_refresh(value: &Credentials) -> bool {
    value.refresh_token.is_some()
        && value
            .expires_at
            .is_some_and(|exp| exp <= chrono::Utc::now().timestamp() + REFRESH_MARGIN_SECONDS)
}
pub fn check_origin(value: &Credentials, base: &str) -> Result<()> {
    let endpoint = super::endpoints::validate_endpoint(base)?;
    if let Some(origin) = &value.server_origin {
        let saved = super::endpoints::validate_endpoint(origin)?;
        ensure!(
            saved.as_str().trim_end_matches('/') == endpoint.as_str().trim_end_matches('/'),
            "Account credentials belong to a different API server; sign in to this server first"
        );
    }
    Ok(())
}
pub async fn lock_at(path: &Path) -> Result<File> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)?;
    let deadline = tokio::time::Instant::now() + LOCK_TIMEOUT;
    loop {
        match file.try_lock_exclusive() {
            Ok(()) => return Ok(file),
            Err(error)
                if error.kind() == std::io::ErrorKind::WouldBlock
                    || error.raw_os_error() == fs2::lock_contended_error().raw_os_error() =>
            {
                ensure!(
                    tokio::time::Instant::now() < deadline,
                    "Timed out waiting for account credential lock"
                );
                tokio::time::sleep(LOCK_POLL).await;
            }
            Err(error) => return Err(error).context("Cannot lock account credentials"),
        }
    }
}
pub fn account_lock_path() -> Result<std::path::PathBuf> {
    // The keychain entry is shared across config directories, so its lock must be too.
    let dir = dirs::data_local_dir()
        .context("Cannot locate account lock directory")?
        .join("Quyan");
    Ok(dir.join("account-session.lock"))
}
pub async fn account_lock() -> Result<File> {
    lock_at(&account_lock_path()?).await
}
pub async fn save_account(account: Credentials) -> Result<Credentials> {
    let _lock = account_lock().await?;
    save_account_with_store(account, &SystemCredentialStore)
}
pub async fn save_relay(selected: &Credentials) -> Result<Credentials> {
    let _lock = account_lock().await?;
    save_relay_with_store(selected, &SystemCredentialStore)
}
pub fn save_relay_with_store(
    selected: &Credentials,
    store: &dyn CredentialStore,
) -> Result<Credentials> {
    let mut latest = store.load()?;
    latest.relay_token = selected.relay_token.clone();
    latest.relay_token_id = selected.relay_token_id.clone();
    store.save(&latest)?;
    Ok(latest)
}
pub fn save_account_with_store(
    account: Credentials,
    store: &dyn CredentialStore,
) -> Result<Credentials> {
    let mut saved = store.load()?;
    saved.replace_account(&account);
    store.save(&saved)?;
    Ok(saved)
}
pub async fn refresh(
    previous: &Credentials,
    base: &str,
    locale: &str,
    force: bool,
) -> Result<Credentials> {
    refresh_with_lock(
        previous,
        base,
        locale,
        force,
        &SystemCredentialStore,
        &account_lock_path()?,
    )
    .await
}
pub async fn refresh_with_lock(
    previous: &Credentials,
    base: &str,
    locale: &str,
    force: bool,
    store: &dyn CredentialStore,
    path: &Path,
) -> Result<Credentials> {
    let _local = REFRESH_MUTEX.lock().await;
    let _file = lock_at(path).await?;
    refresh_with_store(previous, base, locale, force, store).await
}
pub async fn refresh_with_store(
    previous: &Credentials,
    base: &str,
    locale: &str,
    force: bool,
    store: &dyn CredentialStore,
) -> Result<Credentials> {
    check_origin(previous, base)?;
    let mut saved = store.load()?;
    check_origin(&saved, base)?;
    ensure!(
        saved.access_token.is_some() && saved.refresh_token.is_some(),
        "Account is signed out; sign in again"
    );
    // Another process already rotated the credentials while this one waited.
    if saved.refresh_token != previous.refresh_token || saved.access_token != previous.access_token
    {
        return Ok(saved);
    }
    if !force && !needs_refresh(&saved) {
        return Ok(saved);
    }
    let refresh = saved
        .refresh_token
        .as_deref()
        .context("Missing refresh token")?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let request = if saved.is_oauth() {
        client
            .post(format!("{}/v1/oauth/token", base.trim_end_matches('/')))
            .form(&[
                ("grant_type", "refresh_token"),
                ("client_id", CLI_CLIENT_ID),
                ("refresh_token", refresh),
            ])
    } else {
        super::replay::signed_account_json(
            &client,
            base,
            "/v1/auth/refresh",
            locale,
            &json!({ "refresh_token": refresh }),
        )
        .await?
    };
    let response = request
        .header("X-Locale", locale)
        .send()
        .await
        .context("Account renewal request failed")?;
    let status = response.status();
    let body: Value = response
        .json()
        .await
        .context("Invalid account renewal response")?;
    if !status.is_success()
        || body.get("error").is_some()
        || body
            .get("code")
            .and_then(Value::as_i64)
            .is_some_and(|c| c != 0 && c != 200)
    {
        bail!("Account renewal was rejected; sign in again (HTTP {status})");
    }
    let mut data = body.get("data").unwrap_or(&body).clone();
    if !saved.is_oauth() && data.get("refresh_token").is_none() {
        data["refresh_token"] = json!(refresh);
    }
    let account = credentials_from_response(
        &data,
        base,
        saved.auth_type.unwrap_or(if saved.is_oauth() {
            AuthType::OAuth
        } else {
            AuthType::Jwt
        }),
    )?;
    saved.replace_account(&account);
    store
        .save(&saved)
        .context("Renewed credentials could not be saved; sign in again")?;
    Ok(saved)
}
pub fn credentials_from_response(body: &Value, base: &str, kind: AuthType) -> Result<Credentials> {
    let access = body
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .context("Missing access_token")?;
    let refresh = body
        .get("refresh_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .context("Missing refresh_token")?;
    let expiry = body
        .get("expires_in")
        .and_then(Value::as_i64)
        .map(|seconds| chrono::Utc::now().timestamp() + seconds)
        .or_else(|| jwt_expiry(access));
    Ok(Credentials {
        access_token: Some(access.into()),
        refresh_token: Some(refresh.into()),
        auth_type: Some(kind),
        server_origin: Some(base.trim_end_matches('/').into()),
        expires_at: expiry,
        ..Default::default()
    })
}

pub fn jwt_expiry(token: &str) -> Option<i64> {
    use base64::Engine;
    let claims = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(token.split('.').nth(1)?)
        .ok()?;
    serde_json::from_slice::<Value>(&claims)
        .ok()?
        .get("exp")?
        .as_i64()
}
