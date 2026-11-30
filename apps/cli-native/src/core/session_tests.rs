use super::credentials::{AuthType, CredentialStore, Credentials};
use super::session::*;
use anyhow::{bail, Result};
use serde_json::json;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, Mutex,
};

pub(crate) struct MemoryStore {
    pub value: Mutex<Credentials>,
    pub fail_save: bool,
}
impl CredentialStore for MemoryStore {
    fn load(&self) -> Result<Credentials> {
        Ok(self.value.lock().unwrap().clone())
    }
    fn save(&self, value: &Credentials) -> Result<()> {
        if self.fail_save {
            bail!("fixture keychain unavailable");
        }
        *self.value.lock().unwrap() = value.clone();
        Ok(())
    }
}
pub(crate) fn account(base: &str) -> Credentials {
    Credentials {
        access_token: Some("oat_fixture-old".into()),
        refresh_token: Some("ort_fixture-old".into()),
        auth_type: Some(AuthType::Device),
        server_origin: Some(base.into()),
        expires_at: Some(0),
        access_key: Some("sk-ak-fixture".into()),
        relay_token: Some("sk-rlt-fixture".into()),
        product_key: Some("sk-dpk-fixture".into()),
        ..Default::default()
    }
}
async fn refresh_server(jwt: bool) -> (String, Arc<AtomicUsize>, tokio::task::JoinHandle<()>) {
    let calls = Arc::new(AtomicUsize::new(0));
    let count = calls.clone();
    let app = axum::Router::new()
        .route("/v1/auth/replay-signing-session", axum::routing::get(|| async { axum::Json(json!({"code":0,"message":"ok","data":{"sessionId":"fixture-session","signingKey":"fixture-signing-key"}})) }))
        .fallback(axum::routing::post(move |uri: axum::http::Uri, headers: axum::http::HeaderMap, body: String| {
        let count = count.clone();
        async move {
            count.fetch_add(1, Ordering::SeqCst);
            assert_eq!(uri.path(), if jwt { "/v1/auth/refresh" } else { "/v1/oauth/token" });
            assert!(body.contains("ort_fixture-old"));
            if jwt {
                use hmac::{Hmac, Mac};
                use sha2::Sha256;
                let nonce = headers["x-nonce"].to_str().unwrap();
                let timestamp = headers["x-timestamp"].to_str().unwrap();
                let payload = format!("{nonce}{timestamp}{}{body}",uri.path());
                let mut mac = Hmac::<Sha256>::new_from_slice(b"fixture-signing-key").unwrap();
                mac.update(payload.as_bytes());
                assert_eq!(headers["x-sign"],hex::encode(mac.finalize().into_bytes()));
                assert_eq!(headers["x-replay-session-id"], "fixture-session");
            }
            axum::Json(if jwt { json!({"code":0,"message":"ok","data":{"access_token":"fixture-new-jwt","expires_in":900}}) }
                else { json!({"access_token":"oat_fixture-new","refresh_token":"ort_fixture-new","expires_in":900,"token_type":"Bearer","scope":"profile"}) })
        }
    }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (base, calls, task)
}
#[tokio::test]
async fn concurrent_refreshes_reread_the_store_after_taking_the_file_lock() {
    let (base, calls, task) = refresh_server(false).await;
    let previous = account(&base);
    let store = MemoryStore {
        value: Mutex::new(previous.clone()),
        fail_save: false,
    };
    let temp = tempfile::tempdir().unwrap();
    let lock = temp.path().join("account.lock");
    let (one, two) = tokio::join!(
        refresh_with_lock(&previous, &base, "en", true, &store, &lock),
        refresh_with_lock(&previous, &base, "en", true, &store, &lock)
    );
    assert_eq!(one.unwrap().refresh_token, two.unwrap().refresh_token);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    let saved = store.load().unwrap();
    assert_eq!(saved.relay_token, previous.relay_token);
    assert_eq!(saved.access_key, previous.access_key);
    assert_eq!(saved.product_key, previous.product_key);
    task.abort();
}
#[tokio::test]
async fn jwt_refresh_uses_its_own_endpoint_and_keeps_the_nonrotating_refresh_token() {
    let (base, calls, task) = refresh_server(true).await;
    let mut previous = account(&base);
    previous.auth_type = Some(AuthType::Jwt);
    let store = MemoryStore {
        value: Mutex::new(previous.clone()),
        fail_save: false,
    };
    let result = refresh_with_store(&previous, &base, "en", true, &store)
        .await
        .unwrap();
    assert_eq!(result.refresh_token, previous.refresh_token);
    assert_eq!(result.auth_type, Some(AuthType::Jwt));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    task.abort();
}
#[tokio::test]
async fn save_failure_never_claims_success_or_replaces_the_previous_account() {
    let (base, _, task) = refresh_server(false).await;
    let previous = account(&base);
    let store = MemoryStore {
        value: Mutex::new(previous.clone()),
        fail_save: true,
    };
    assert!(refresh_with_store(&previous, &base, "en", true, &store)
        .await
        .is_err());
    assert_eq!(store.load().unwrap().access_token, previous.access_token);
    assert!(save_account_with_store(Credentials::default(), &store).is_err());
    task.abort();
}
#[tokio::test]
async fn the_file_lock_serializes_independent_handles_without_blocking_the_runtime() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("fixture.lock");
    let first = lock_at(&path).await.unwrap();
    let other_path = path.clone();
    let second = tokio::spawn(async move { lock_at(&other_path).await.unwrap() });
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert!(!second.is_finished());
    drop(first);
    drop(second.await.unwrap());
}
#[test]
fn old_credentials_remain_readable_and_logout_preserves_independent_keys() {
    let mut saved: Credentials = serde_json::from_value(json!({"access_token":"oat_fixture","refresh_token":"ort_fixture","access_key":"sk-ak-fixture","relay_token":"sk-rlt-fixture","product_key":"sk-dpk-fixture"})).unwrap();
    assert!(saved.is_oauth());
    saved.clear_account();
    assert!(saved.access_token.is_none() && saved.refresh_token.is_none());
    assert_eq!(saved.access_key.as_deref(), Some("sk-ak-fixture"));
    assert_eq!(saved.relay_token.as_deref(), Some("sk-rlt-fixture"));
    assert_eq!(saved.product_key.as_deref(), Some("sk-dpk-fixture"));
    assert!(check_origin(
        &account("https://one.example.test"),
        "https://two.example.test"
    )
    .is_err());
}
#[test]
fn selecting_relay_credentials_never_restores_a_rotated_account_snapshot() {
    let stale = account("https://fixture.example.test");
    let mut current = stale.clone();
    current.refresh_token = Some("ort_fixture-rotated".into());
    current.access_token = Some("oat_fixture-rotated".into());
    let store = MemoryStore {
        value: Mutex::new(current.clone()),
        fail_save: false,
    };
    let saved = save_relay_with_store(&stale, &store).unwrap();
    assert_eq!(saved.refresh_token, current.refresh_token);
    assert_eq!(saved.access_token, current.access_token);
    assert_eq!(saved.relay_token, stale.relay_token);
}
