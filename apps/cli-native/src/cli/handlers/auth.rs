use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::{IsTerminal, Read},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};
use url::Url;
use uuid::Uuid;

use crate::core::{
    credentials::{self, AuthType, Credentials},
    session::{self, CLI_CLIENT_ID},
};

const OAUTH_CALLBACK_HOST: &str = "127.0.0.1";
const OAUTH_CALLBACK_PORT: u16 = 40016;
const OAUTH_TIMEOUT_SECS: u64 = 300;
const OAUTH_SCOPES: &str = "profile relay:token:read relay:token:create relay:token:update relay:token:delete relay:channel:read relay:usage:read balance:read";
const CODE_CHALLENGE_METHOD: &str = "S256";

pub(crate) struct DeviceLoginSession {
    pub authorization: crate::generated::types::OAuthDeviceAuthorizationResponseDto,
    pub api_base: String,
    pub deadline: tokio::time::Instant,
}

/// OAuth endpoints answer with `{ error, error_description }`, while wrapped
/// business errors answer with `{ code, message, error }` where `error` carries
/// server-internal diagnostics. Surface the protocol error, but only the
/// user-facing `message` of an envelope.
fn describe_failure(status: reqwest::StatusCode, body: &Value) -> String {
    if body.get("code").is_none() {
        if let Some(error) = body.get("error").and_then(Value::as_str) {
            return match body.get("error_description").and_then(Value::as_str) {
                Some(description) if !description.trim().is_empty() => {
                    format!("HTTP {status}: {error} ({description})")
                }
                _ => format!("HTTP {status}: {error}"),
            };
        }
    }
    match body.get("message").and_then(Value::as_str) {
        Some(message) if !message.trim().is_empty() => format!("HTTP {status}: {message}"),
        _ => format!("HTTP {status}"),
    }
}

pub(crate) async fn begin_device_login(api_base: &str) -> Result<DeviceLoginSession> {
    crate::core::endpoints::validate_endpoint(api_base)?;
    let response = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()?
        .post(format!(
            "{}/v1/oauth/device/authorization",
            api_base.trim_end_matches('/')
        ))
        .form(&[
            ("client_id", CLI_CLIENT_ID),
            ("scope", OAUTH_SCOPES),
            ("device_name", "Quyan CLI"),
        ])
        .send()
        .await?;
    let status = response.status();
    let body: Value = response.json().await.unwrap_or(Value::Null);
    ensure!(
        status.is_success(),
        "Device sign-in could not be started ({})",
        describe_failure(status, &body)
    );
    let authorization: crate::generated::types::OAuthDeviceAuthorizationResponseDto =
        serde_json::from_value(body).context("Invalid device authorization response")?;
    ensure!(
        authorization.expires_in.is_finite()
            && authorization.interval.is_finite()
            && authorization.expires_in > 0.0
            && authorization.interval > 0.0
            && authorization.interval <= authorization.expires_in
            && authorization.interval <= 3600.0
            && !authorization.device_code.is_empty(),
        "Invalid device authorization response"
    );
    let mut verification = Url::parse(&authorization.verification_uri_complete)?;
    verification.set_query(None);
    crate::core::endpoints::validate_endpoint(verification.as_str())?;
    let lifetime = Duration::from_secs_f64(authorization.expires_in.min(3600.0));
    Ok(DeviceLoginSession {
        authorization,
        api_base: api_base.trim_end_matches('/').into(),
        deadline: tokio::time::Instant::now() + lifetime,
    })
}
pub(crate) async fn complete_device_login(session: DeviceLoginSession) -> Result<Credentials> {
    let account = poll_device_login(session).await?;
    session::save_account(account).await
}
pub(crate) async fn poll_device_login(session: DeviceLoginSession) -> Result<Credentials> {
    poll_device_login_with_backoff(session, Duration::from_secs(1), Duration::from_secs(5)).await
}
async fn poll_device_login_with_backoff(
    session: DeviceLoginSession,
    minimum: Duration,
    slowdown: Duration,
) -> Result<Credentials> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let mut interval = Duration::from_secs_f64(session.authorization.interval).max(minimum);
    loop {
        ensure!(
            tokio::time::Instant::now() + interval < session.deadline,
            "Device code expired; run quyan login again"
        );
        tokio::time::sleep(interval).await;
        let request = client
            .post(format!("{}/v1/oauth/token", session.api_base))
            .form(&[
                ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
                ("client_id", CLI_CLIENT_ID),
                ("device_code", session.authorization.device_code.as_str()),
            ])
            .send();
        let response = match tokio::time::timeout_at(session.deadline, request).await {
            Ok(Ok(response)) => response,
            Ok(Err(error)) if error.is_timeout() || error.is_connect() => {
                interval = interval.saturating_mul(2);
                continue;
            }
            Ok(Err(error)) => bail!("Device authorization request failed: {error}"),
            Err(_) => bail!("Device code expired; run quyan login again"),
        };
        let status = response.status();
        let body: Value = response
            .json()
            .await
            .context("Invalid device authorization response")?;
        if status.is_success() && body.get("access_token").is_some() {
            return session::credentials_from_response(&body, &session.api_base, AuthType::Device);
        }
        match body.get("error").and_then(Value::as_str) {
            Some("authorization_pending") => {}
            Some("slow_down") => interval = interval.saturating_add(slowdown),
            Some("access_denied") => {
                bail!("Device authorization denied; run quyan login to try again")
            }
            Some("expired_token") => bail!("Device code expired; run quyan login again"),
            _ => bail!(
                "Device authorization failed ({}); run quyan login again",
                describe_failure(status, &body)
            ),
        }
    }
}
async fn device_login(base: &str, no_browser: bool) -> Result<Credentials> {
    let login = begin_device_login(base).await?;
    eprintln!(
        "One-time code: {}\nOpen {}",
        login.authorization.user_code, login.authorization.verification_uri
    );
    if !no_browser {
        if std::io::stdin().is_terminal() {
            eprintln!("Press Enter to open the browser, or Ctrl+C to cancel.");
            tokio::task::spawn_blocking(|| {
                let mut line = String::new();
                std::io::stdin().read_line(&mut line)
            })
            .await??;
        }
        if open::that_detached(&login.authorization.verification_uri_complete).is_err() {
            eprintln!("Could not open the browser. Open the verification URL manually and enter the code.");
        }
    }
    tokio::select! {
        result = complete_device_login(login) => result,
        _ = tokio::signal::ctrl_c() => bail!("Device sign-in cancelled"),
    }
}

pub async fn handle_login(
    login_args: super::super::LoginArgs,
    api_base: &str,
    auth_base: &str,
    json_output: bool,
) -> Result<()> {
    if login_args.browser {
        browser_login(api_base, auth_base).await?;
    } else if login_args.qrcode {
        qr_login(api_base, "zh-CN").await?;
    } else {
        device_login(api_base, login_args.no_browser).await?;
    };
    super::common::print_value(json!({"loggedIn":true}), json_output)
}

pub async fn handle_logout(api_base: &str, json_output: bool) -> Result<()> {
    let _lock = session::account_lock().await?;
    let mut saved = credentials::load()?;
    let remote = revoke_account(&saved, api_base).await;
    saved.clear_account();
    credentials::save(&saved)?;
    if remote.is_err() {
        eprintln!("Local account credentials cleared. Remote revocation did not complete; revoke this device from account security settings.");
    }
    super::common::print_value(
        json!({"loggedOut":true,"remoteRevoked":remote.is_ok()}),
        json_output,
    )
}

async fn revoke_account(saved: &Credentials, base: &str) -> Result<()> {
    if saved.access_token.is_none() && saved.refresh_token.is_none() {
        return Ok(());
    }
    session::check_origin(saved, base)?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    if saved.is_oauth() {
        for (hint, token) in [
            ("refresh_token", saved.refresh_token.as_deref()),
            ("access_token", saved.access_token.as_deref()),
        ] {
            if let Some(token) = token {
                let response = client
                    .post(format!("{base}/v1/oauth/revoke"))
                    .form(&[
                        ("client_id", CLI_CLIENT_ID),
                        ("token", token),
                        ("token_type_hint", hint),
                    ])
                    .send()
                    .await?;
                ensure!(
                    response.status().is_success(),
                    "Remote OAuth revocation failed"
                );
            }
        }
    } else {
        let response = crate::core::replay::signed_account_json(
            &client,
            base,
            "/v1/auth/logout",
            "en",
            &json!({ "access_token": saved.access_token, "refresh_token": saved.refresh_token }),
        )
        .await?
        .send()
        .await?;
        ensure!(
            response.status().is_success(),
            "Remote account logout failed"
        );
    }
    Ok(())
}

pub async fn handle_credential_import(json_output: bool) -> Result<()> {
    let mut value = String::new();
    std::io::stdin().read_to_string(&mut value)?;
    let value = value.trim();
    let _lock = session::account_lock().await?;
    let mut creds = credentials::load()?;
    match credentials::classify(value) {
        "access-key" => creds.access_key = Some(value.into()),
        "relay-token" => {
            creds.relay_token = Some(value.into());
            creds.relay_token_id = None;
        }
        "product-key" => creds.product_key = Some(value.into()),
        _ => anyhow::bail!("unsupported credential prefix"),
    }
    credentials::save(&creds)?;
    super::common::print_value(
        json!({"imported":true,"type":credentials::classify(value)}),
        json_output,
    )
}

pub(crate) async fn browser_login(api_base: &str, auth_base: &str) -> Result<Credentials> {
    let session = begin_browser_login(api_base, auth_base).await?;
    complete_browser_login(session).await
}

pub(crate) struct BrowserLoginSession {
    pub listener: TcpListener,
    pub state: String,
    pub verifier: String,
    pub redirect_uri: String,
    pub api_base: String,
    pub result_url: Url,
}

pub(crate) async fn begin_browser_login(
    api_base: &str,
    auth_base: &str,
) -> Result<BrowserLoginSession> {
    let result_url = browser_result_url(auth_base)?;
    let listener = TcpListener::bind((OAUTH_CALLBACK_HOST, OAUTH_CALLBACK_PORT))
        .await
        .with_context(|| {
            format!("failed to bind OAuth callback on {OAUTH_CALLBACK_HOST}:{OAUTH_CALLBACK_PORT}")
        })?;
    tracing::debug!("OAuth callback listener bound on {OAUTH_CALLBACK_HOST}:{OAUTH_CALLBACK_PORT}");
    let state = Uuid::new_v4().to_string();
    let verifier = format!("{}{}", Uuid::new_v4(), Uuid::new_v4());
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let redirect_uri = oauth_redirect_uri();
    let url = build_browser_authorization_url(auth_base, &redirect_uri, &state, &challenge)?;
    tracing::debug!("Opening browser for OAuth authorization");

    // Some Windows launchers keep the parent process attached to the browser
    // process. A detached launch keeps the TUI responsive while the callback
    // listener waits for the authorization result.
    open::that_detached(url.as_str())?;
    tracing::debug!("Browser opened, listener ready for callback");
    Ok(BrowserLoginSession {
        listener,
        state,
        verifier,
        redirect_uri,
        api_base: api_base.trim_end_matches('/').to_string(),
        result_url,
    })
}

pub(crate) async fn complete_browser_login(session: BrowserLoginSession) -> Result<Credentials> {
    complete_browser_login_with_store(session, session::save_account).await
}

async fn complete_browser_login_with_store<F: std::future::Future<Output = Result<Credentials>>>(
    session: BrowserLoginSession,
    save: impl FnOnce(Credentials) -> F,
) -> Result<Credentials> {
    let (mut stream, code) = tokio::time::timeout(
        Duration::from_secs(OAUTH_TIMEOUT_SECS),
        wait_for_oauth_callback(&session.listener, &session.state),
    )
    .await
    .context("OAuth login timed out")??;
    let result = match code {
        Ok(code) => match exchange_browser_code(&session, &code).await {
            Ok(account) => save(account).await,
            Err(error) => Err(error),
        },
        Err(error) => Err(error),
    };
    // Only claim success after both token exchange and durable credential storage.
    // Never forward code/state/token/error text to the hosted result page.
    let mut result_url = session.result_url.clone();
    result_url
        .query_pairs_mut()
        .append_pair("status", if result.is_ok() { "success" } else { "failed" });
    if send_callback_response(&mut stream, "303 See Other", Some(result_url.as_str()))
        .await
        .is_err()
    {
        // A closed browser tab must not turn a successfully saved login into a failure.
        tracing::warn!("Could not deliver OAuth browser result");
    }
    result
}

async fn exchange_browser_code(session: &BrowserLoginSession, code: &str) -> Result<Credentials> {
    let BrowserLoginSession {
        api_base,
        redirect_uri,
        verifier,
        ..
    } = session;
    let response = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()?
        .post(format!("{api_base}/v1/oauth/token"))
        .form(&[
            ("grant_type", "authorization_code"),
            ("client_id", CLI_CLIENT_ID),
            ("code", code),
            ("redirect_uri", redirect_uri.as_str()),
            ("code_verifier", verifier.as_str()),
        ])
        .send()
        .await?;
    let status = response.status();
    let body: Value = response.json().await?;
    if !status.is_success() {
        bail!("OAuth token exchange failed (HTTP {status})");
    }
    let access_token = body
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|token| !token.trim().is_empty())
        .context("OAuth token response did not contain access_token")?;
    Ok(Credentials {
        auth_type: Some(AuthType::OAuth),
        server_origin: Some(api_base.clone()),
        expires_at: body
            .get("expires_in")
            .and_then(Value::as_i64)
            .map(|seconds| chrono::Utc::now().timestamp() + seconds),
        access_token: Some(access_token.to_string()),
        refresh_token: body
            .get("refresh_token")
            .and_then(Value::as_str)
            .map(String::from),
        ..Default::default()
    })
}

pub(crate) fn oauth_redirect_uri() -> String {
    format!("http://{OAUTH_CALLBACK_HOST}:{OAUTH_CALLBACK_PORT}/callback")
}

// Callback limits belong to the loopback HTTP transport, not global configuration.
const CALLBACK_HEADER_LIMIT: usize = 8192;
const CALLBACK_READ_TIMEOUT: Duration = Duration::from_secs(5);

async fn send_callback_response(
    stream: &mut TcpStream,
    status: &str,
    location: Option<&str>,
) -> Result<()> {
    let location = location
        .map(|url| format!("Location: {url}\r\n"))
        .unwrap_or_default();
    let response = format!("HTTP/1.1 {status}\r\n{location}Content-Length: 0\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n");
    tokio::time::timeout(CALLBACK_READ_TIMEOUT, stream.write_all(response.as_bytes())).await??;
    stream.shutdown().await?;
    Ok(())
}

async fn read_callback_target(stream: &mut TcpStream) -> Result<String> {
    let mut request = Vec::new();
    let mut buffer = [0u8; 1024];
    loop {
        let size = stream.read(&mut buffer).await?;
        ensure!(size > 0, "incomplete callback request");
        request.extend_from_slice(&buffer[..size]);
        ensure!(
            request.len() <= CALLBACK_HEADER_LIMIT,
            "callback headers too large"
        );
        if request.windows(4).any(|part| part == b"\r\n\r\n") {
            break;
        }
    }
    let request = std::str::from_utf8(&request)?;
    let mut line = request
        .lines()
        .next()
        .context("missing request line")?
        .split_whitespace();
    ensure!(line.next() == Some("GET"), "callback requires GET");
    let target = line.next().context("missing callback target")?;
    ensure!(target.starts_with("/callback?"), "invalid callback path");
    Ok(target.to_owned())
}

async fn wait_for_oauth_callback(
    listener: &TcpListener,
    expected_state: &str,
) -> Result<(TcpStream, Result<String>)> {
    loop {
        let (mut stream, _) = listener.accept().await?;
        let target =
            match tokio::time::timeout(CALLBACK_READ_TIMEOUT, read_callback_target(&mut stream))
                .await
            {
                Ok(Ok(target)) => target,
                _ => {
                    let _ = send_callback_response(&mut stream, "400 Bad Request", None).await;
                    continue;
                }
            };
        let url = Url::parse(&format!("http://{OAUTH_CALLBACK_HOST}{target}"))?;
        // Ignore stray requests and invalid states without consuming the login attempt.
        let states: Vec<_> = url
            .query_pairs()
            .filter(|(key, _)| key == "state")
            .collect();
        if states.len() != 1 || states[0].1 != expected_state {
            let _ = send_callback_response(&mut stream, "400 Bad Request", None).await;
            continue;
        }
        return Ok((stream, extract_oauth_code(url.as_str(), expected_state)));
    }
}

pub(crate) fn extract_oauth_code(callback_url: &str, expected_state: &str) -> Result<String> {
    let url = Url::parse(callback_url)?;
    ensure!(url.path() == "/callback", "invalid callback path");
    let mut pairs = HashMap::new();
    for (key, value) in url.query_pairs() {
        ensure!(
            pairs.insert(key.to_string(), value.to_string()).is_none(),
            "duplicate callback parameter"
        );
    }
    ensure!(
        pairs.get("state").map(String::as_str) == Some(expected_state),
        "state mismatch"
    );
    ensure!(
        !pairs.contains_key("error"),
        "OAuth authorization was denied or failed"
    );
    pairs
        .remove("code")
        .filter(|code| !code.trim().is_empty())
        .context("missing code")
}

fn browser_result_url(auth_base: &str) -> Result<Url> {
    let mut url = Url::parse(auth_base)?;
    url.set_path("/oauth/result");
    url.set_query(None);
    url.set_fragment(None);
    crate::core::endpoints::validate_endpoint(url.as_str())
}

fn build_browser_authorization_url(
    auth_base: &str,
    redirect_uri: &str,
    state: &str,
    code_challenge: &str,
) -> Result<Url> {
    let mut url = Url::parse(&format!(
        "{}/oauth/authorize",
        auth_base.trim_end_matches('/')
    ))?;
    url.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", CLI_CLIENT_ID)
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("scope", OAUTH_SCOPES)
        .append_pair("state", state)
        .append_pair("code_challenge", code_challenge)
        .append_pair("code_challenge_method", CODE_CHALLENGE_METHOD);
    Ok(url)
}

async fn qr_login(base: &str, locale: &str) -> Result<Credentials> {
    use crate::core::api::{ApiClient, AuthKind};
    let api = ApiClient::with_endpoints(Credentials::default(), locale, base, base)?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(concat!("quyan/", env!("CARGO_PKG_VERSION")))
        .build()?;
    let session: Value = api
        .request(
            reqwest::Method::POST,
            "/v1/auth/qr-login/session",
            Some(json!({})),
            AuthKind::None,
            false,
        )
        .await?;
    let id = session
        .get("sessionId")
        .and_then(Value::as_str)
        .context("missing sessionId")?;
    if let Some(code) = session.get("qrCodeDataUrl").and_then(Value::as_str) {
        eprintln!("Scan QR:\n{code}");
    }
    let deadline = tokio::time::Instant::now() + Duration::from_secs(180);
    loop {
        if tokio::time::Instant::now() > deadline {
            bail!("QR login timed out");
        }
        let response = client
            .get(format!("{base}/v1/auth/qr-login/status?sessionId={id}"))
            .send()
            .await?;
        ensure!(
            response.status().is_success(),
            "QR login status request failed"
        );
        let cookies = response.headers().clone();
        let status: Value = response.json().await?;
        if let Some(data) = status.get("data") {
            if data.get("status").and_then(Value::as_str) == Some("approved") {
                let auth = data.get("auth").context("missing auth")?;
                let mut auth = auth.clone();
                if auth.get("refresh_token").is_none() {
                    if let Some(cookie) = refresh_cookie(&cookies) {
                        auth["refresh_token"] = json!(cookie);
                    }
                }
                let account = session::credentials_from_response(&auth, base, AuthType::Jwt).context("QR login requires additional verification or did not return credentials; use quyan login")?;
                let saved = session::save_account(account).await?;
                let _: Value = api
                    .request(
                        reqwest::Method::POST,
                        "/v1/auth/qr-login/consume",
                        Some(json!({"sessionId":id})),
                        AuthKind::None,
                        false,
                    )
                    .await?;
                return Ok(saved);
            }
            if matches!(
                data.get("status").and_then(Value::as_str),
                Some("rejected" | "expired" | "consumed")
            ) {
                bail!("QR login ended; run quyan login again");
            }
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

fn refresh_cookie(headers: &reqwest::header::HeaderMap) -> Option<String> {
    // The native client can receive HttpOnly cookies. Accept the JWT cookie by
    // shape rather than duplicating the deployment's configurable cookie name.
    headers
        .get_all(reqwest::header::SET_COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .filter_map(|value| {
            value
                .split(';')
                .next()?
                .split_once('=')
                .map(|(_, token)| token)
        })
        .find(|token| token.split('.').count() == 3 && session::jwt_expiry(token).is_some())
        .map(String::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };

    fn device_fixture(base: &str) -> DeviceLoginSession {
        DeviceLoginSession { api_base: base.into(), deadline: tokio::time::Instant::now() + Duration::from_secs(10), authorization: serde_json::from_value(json!({
            "device_code":"fixture-device-code","user_code":"BCDF-GHJK","verification_uri":"https://auth.example.test/oauth/device","verification_uri_complete":"https://auth.example.test/oauth/device?user_code=BCDF-GHJK","expires_in":600,"interval":0.01
        })).unwrap() }
    }
    #[tokio::test]
    async fn device_polling_waits_backs_off_and_stops_after_success() {
        let calls = Arc::new(std::sync::Mutex::new(Vec::new()));
        let captured = calls.clone();
        let app = axum::Router::new().route("/v1/oauth/token", axum::routing::post(move |body: String| {
            let captured = captured.clone();
            async move {
                assert!(body.contains("fixture-device-code"));
                let mut calls = captured.lock().unwrap();
                calls.push(std::time::Instant::now());
                if calls.len() == 1 { (axum::http::StatusCode::BAD_REQUEST, axum::Json(json!({"error":"authorization_pending"}))) }
                else if calls.len() == 2 { (axum::http::StatusCode::BAD_REQUEST, axum::Json(json!({"error":"slow_down"}))) }
                else { (axum::http::StatusCode::OK, axum::Json(json!({"access_token":"oat_fixture","refresh_token":"ort_fixture","expires_in":900}))) }
            }
        }));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let result = poll_device_login_with_backoff(
            device_fixture(&base),
            Duration::from_millis(10),
            Duration::from_millis(60),
        )
        .await
        .unwrap();
        assert_eq!(result.auth_type, Some(AuthType::Device));
        let calls = calls.lock().unwrap();
        assert_eq!(calls.len(), 3);
        assert!(calls[2].duration_since(calls[1]) >= Duration::from_millis(60));
        server.abort();
    }
    #[tokio::test]
    async fn cancelling_or_expiring_polling_never_saves_credentials() {
        let mut expired = device_fixture("http://127.0.0.1:1");
        expired.deadline = tokio::time::Instant::now();
        assert!(poll_device_login(expired)
            .await
            .unwrap_err()
            .to_string()
            .contains("expired"));
        let pending = tokio::spawn(poll_device_login(device_fixture("http://127.0.0.1:1")));
        pending.abort();
        assert!(pending.await.unwrap_err().is_cancelled());
    }
    #[tokio::test]
    async fn device_denial_is_terminal() {
        let app = axum::Router::new().fallback(axum::routing::post(|| async {
            (
                axum::http::StatusCode::BAD_REQUEST,
                axum::Json(json!({"error":"access_denied"})),
            )
        }));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        assert!(poll_device_login_with_backoff(
            device_fixture(&base),
            Duration::from_millis(10),
            Duration::from_millis(10)
        )
        .await
        .unwrap_err()
        .to_string()
        .contains("denied"));
        server.abort();
    }

    #[test]
    fn server_failures_surface_protocol_detail_but_not_internal_diagnostics() {
        let status = reqwest::StatusCode::BAD_REQUEST;
        assert_eq!(
            describe_failure(
                status,
                &json!({"error":"unauthorized_client","error_description":"Device authorization is not enabled for this client"})
            ),
            "HTTP 400 Bad Request: unauthorized_client (Device authorization is not enabled for this client)"
        );
        assert_eq!(
            describe_failure(status, &json!({"error":"invalid_request"})),
            "HTTP 400 Bad Request: invalid_request"
        );
        // Wrapped envelopes expose a localized message; their `error` field is internal.
        assert_eq!(
            describe_failure(
                status,
                &json!({"code":1002,"message":"Database operation failed","error":"Invalid `this.repository.create()` invocation"})
            ),
            "HTTP 400 Bad Request: Database operation failed"
        );
        assert_eq!(
            describe_failure(status, &json!({"code":1002})),
            "HTTP 400 Bad Request"
        );
    }

    #[test]
    fn callback_validates_state_path_and_duplicates() {
        assert_eq!(
            extract_oauth_code(
                "http://127.0.0.1/callback?state=expected&code=test-code",
                "expected"
            )
            .unwrap(),
            "test-code"
        );
        for query in [
            "state=wrong&code=test",
            "state=expected&code=",
            "state=expected&state=expected&code=test",
            "state=expected&code=test&code=other",
            "state=expected&error=denied",
            "code=test",
        ] {
            assert!(
                extract_oauth_code(&format!("http://127.0.0.1/callback?{query}"), "expected")
                    .is_err()
            );
        }
        assert!(extract_oauth_code(
            "http://127.0.0.1/other?state=expected&code=test",
            "expected"
        )
        .is_err());
    }

    #[test]
    fn result_origin_is_derived_and_never_copies_query_or_fragment() {
        assert_eq!(
            browser_result_url("https://identity.example.test/prefix?secret=no#fragment")
                .unwrap()
                .as_str(),
            "https://identity.example.test/oauth/result"
        );
        assert!(browser_result_url("http://identity.example.test").is_err());
        assert!(browser_result_url("https://user:pass@identity.example.test").is_err());
        assert!(browser_result_url("javascript:alert(1)").is_err());
    }

    #[test]
    fn authorization_url_uses_pkce_and_the_registered_callback() {
        let url = build_browser_authorization_url(
            "https://identity.example.test",
            &oauth_redirect_uri(),
            "test-state",
            "test-challenge",
        )
        .unwrap();
        let query: HashMap<_, _> = url.query_pairs().collect();
        assert_eq!(url.path(), "/oauth/authorize");
        assert_eq!(query["redirect_uri"], oauth_redirect_uri());
        assert_eq!(query["code_challenge_method"], CODE_CHALLENGE_METHOD);
        assert_eq!(query["client_id"], CLI_CLIENT_ID);
    }

    async fn exchange_result(fail_store: bool, fail_exchange: bool) {
        let api = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let callback = format!("http://{}/callback", listener.local_addr().unwrap());
        let session = BrowserLoginSession {
            listener,
            state: "test-state".into(),
            verifier: "test-verifier".into(),
            redirect_uri: callback.clone(),
            api_base: format!("http://{}", api.local_addr().unwrap()),
            result_url: browser_result_url("https://identity.example.test").unwrap(),
        };
        let exchange = tokio::spawn(async move {
            let (mut socket, _) = api.accept().await.unwrap();
            // Consume the complete POST before replying. Closing a Windows socket
            // with unread form bytes can reset the connection and make this fixture flaky.
            let mut request = Vec::new();
            loop {
                let mut buffer = [0u8; 8192];
                let size = socket.read(&mut buffer).await.unwrap();
                assert!(size > 0);
                request.extend_from_slice(&buffer[..size]);
                if let Some(end) = request.windows(4).position(|part| part == b"\r\n\r\n") {
                    let headers = String::from_utf8_lossy(&request[..end]);
                    let length = headers
                        .lines()
                        .filter_map(|line| line.split_once(':'))
                        .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
                        .map(|(_, value)| value.trim().parse::<usize>().unwrap())
                        .unwrap_or(0);
                    if request.len() >= end + 4 + length {
                        break;
                    }
                }
            }
            assert!(String::from_utf8_lossy(&request).starts_with("POST /v1/oauth/token "));
            let status = if fail_exchange {
                "400 Bad Request"
            } else {
                "200 OK"
            };
            let body = if fail_exchange {
                r#"{"error":"test_exchange_rejected"}"#
            } else {
                r#"{"access_token":"test-access","refresh_token":"test-refresh"}"#
            };
            socket.write_all(format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
        });
        let saved = Arc::new(AtomicBool::new(false));
        let saved_in_task = saved.clone();
        let login = tokio::spawn(async move {
            complete_browser_login_with_store(session, |creds| async move {
                ensure!(!fail_store, "test keychain unavailable");
                saved_in_task.store(true, Ordering::SeqCst);
                Ok(creds)
            })
            .await
        });
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        // Invalid-state/stray requests do not consume the listener.
        assert_eq!(
            client
                .get(format!("{callback}?state=wrong&code=untrusted"))
                .send()
                .await
                .unwrap()
                .status(),
            400
        );
        let response = client
            .get(format!("{callback}?state=test-state&code=test-code"))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 303);
        let success = !fail_store && !fail_exchange;
        assert_eq!(saved.load(Ordering::SeqCst), success);
        let location = response.headers()["location"].to_str().unwrap();
        assert_eq!(
            location,
            format!(
                "https://identity.example.test/oauth/result?status={}",
                if success { "success" } else { "failed" }
            )
        );
        for secret in [
            "test-code",
            "test-state",
            "test-access",
            "test-refresh",
            "test-verifier",
        ] {
            assert!(!location.contains(secret));
        }
        assert_eq!(response.headers()["referrer-policy"], "no-referrer");
        assert_eq!(response.headers()["cache-control"], "no-store");
        assert_eq!(login.await.unwrap().is_ok(), success);
        exchange.await.unwrap();
    }

    #[tokio::test]
    async fn redirects_success_only_after_credentials_are_saved() {
        exchange_result(false, false).await;
    }
    #[tokio::test]
    async fn redirects_failure_when_keychain_fails() {
        exchange_result(true, false).await;
    }
    #[tokio::test]
    async fn redirects_failure_when_token_exchange_fails() {
        exchange_result(false, true).await;
    }
}
