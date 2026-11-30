use super::api::{ApiClient, AuthKind};
use super::session_tests::{account, MemoryStore};
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, Mutex,
};

#[derive(Clone)]
struct Fixture {
    refreshes: Arc<AtomicUsize>,
    calls: Arc<AtomicUsize>,
    signs: Arc<Mutex<Vec<String>>>,
    code: i64,
}
async fn setup(
    code: i64,
) -> (
    ApiClient,
    Fixture,
    tokio::task::JoinHandle<()>,
    tempfile::TempDir,
) {
    let state = Fixture {
        refreshes: Arc::new(AtomicUsize::new(0)),
        calls: Arc::new(AtomicUsize::new(0)),
        signs: Arc::new(Mutex::new(Vec::new())),
        code,
    };
    let app = Router::new()
        .route("/v1/oauth/token",post(|State(s): State<Fixture>| async move {
            s.refreshes.fetch_add(1,Ordering::SeqCst);
            Json(json!({"access_token":"oat_fixture-new","refresh_token":"ort_fixture-new","expires_in":900,"scope":"profile","token_type":"Bearer"}))
        }))
        .route("/v1/auth/replay-signing-session",get(|| async { Json(json!({"code":0,"message":"ok","data":{"sessionId":"fixture-session","signingKey":"fixture-signing-key"}})) }))
        .route("/fixture",post(|State(s):State<Fixture>, headers: HeaderMap| async move {
            s.calls.fetch_add(1,Ordering::SeqCst);
            let nonce = headers["x-nonce"].to_str().unwrap();
            s.signs.lock().unwrap().push(nonce.into());
            if headers["authorization"] == "Bearer oat_fixture-old" {
                (StatusCode::UNAUTHORIZED,Json(json!({"code":s.code,"message":"fixture rejected"})))
            } else { (StatusCode::OK,Json(json!({"code":0,"message":"ok","data":{"saved":true}}))) }
        })).with_state(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let mut credentials = account(&base);
    credentials.expires_at = Some(chrono::Utc::now().timestamp() + 900);
    let store = Arc::new(MemoryStore {
        value: Mutex::new(credentials.clone()),
        fail_save: false,
    });
    let temp = tempfile::tempdir().unwrap();
    let mut client = ApiClient::with_endpoints(credentials, "en", &base, &base).unwrap();
    client.use_test_store(store, temp.path().join("fixture.lock"));
    (client, state, server, temp)
}
#[tokio::test]
async fn expiration_retries_once_with_a_new_signature() {
    let (client, state, server, _temp) = setup(super::session::TOKEN_EXPIRED_CODE).await;
    let result: Value = client
        .request(
            reqwest::Method::POST,
            "/fixture",
            Some(json!({"value":1})),
            AuthKind::OAuth,
            false,
        )
        .await
        .unwrap();
    assert_eq!(result["saved"], true);
    assert_eq!(state.refreshes.load(Ordering::SeqCst), 1);
    assert_eq!(state.calls.load(Ordering::SeqCst), 2);
    let signs = state.signs.lock().unwrap();
    assert_ne!(signs[0], signs[1]);
    server.abort();
}
#[tokio::test]
async fn unexpired_revoked_or_forbidden_errors_never_refresh_or_replay_writes() {
    let (client, state, server, _temp) = setup(-1).await;
    let result: anyhow::Result<Value> = client
        .request(
            reqwest::Method::POST,
            "/fixture",
            None,
            AuthKind::OAuth,
            false,
        )
        .await;
    assert!(result.is_err());
    assert_eq!(state.refreshes.load(Ordering::SeqCst), 0);
    assert_eq!(state.calls.load(Ordering::SeqCst), 1);
    server.abort();
}
#[tokio::test]
async fn near_expiry_refreshes_before_sending_the_write() {
    let (mut client, state, server, temp) = setup(super::session::TOKEN_EXPIRED_CODE).await;
    client.credentials.expires_at = Some(0);
    client.use_test_store(
        Arc::new(MemoryStore {
            value: Mutex::new(client.credentials.clone()),
            fail_save: false,
        }),
        temp.path().join("fixture.lock"),
    );
    let result: Value = client
        .request(
            reqwest::Method::POST,
            "/fixture",
            None,
            AuthKind::OAuth,
            false,
        )
        .await
        .unwrap();
    assert_eq!(result["saved"], true);
    assert_eq!(state.refreshes.load(Ordering::SeqCst), 1);
    assert_eq!(state.calls.load(Ordering::SeqCst), 1);
    server.abort();
}
