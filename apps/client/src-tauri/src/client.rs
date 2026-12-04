use serde::Serialize;
use serde_json::{json, Value};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountOverview {
    username: String,
    name: Option<String>,
    balance: f64,
    used: f64,
    total: f64,
}

#[tauri::command]
pub async fn account_overview() -> Result<AccountOverview, String> {
    let profile = get_json("/v1/users/me").await?;
    let balance = get_json("/v1/balance/account").await?;
    let usage = get_json("/v1/balance/usage").await?;
    let data = |value: &Value| value.get("data").cloned().unwrap_or_else(|| value.clone());
    let profile = data(&profile);
    let balance = data(&balance);
    let usage = data(&usage);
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
pub async fn create_relay_token(name: String) -> Result<Value, String> {
    post_json("/v1/relay/tokens", json!({ "name": name })).await
}

#[tauri::command]
pub async fn delete_relay_token(id: String) -> Result<Value, String> {
    delete_json(&format!("/v1/relay/tokens/{id}")).await
}

#[tauri::command]
pub async fn list_relay_channels() -> Result<Value, String> {
    get_json("/v1/relay-channels/options").await
}

#[tauri::command]
pub async fn relay_usage() -> Result<Value, String> {
    get_json("/v1/balance/usage").await
}

async fn access_token() -> Result<String, String> {
    let path = std::env::var_os("QUYAN_CLIENT_DATA_DIR")
        .map(std::path::PathBuf::from)
        .or_else(|| dirs::data_local_dir().map(|path| path.join("QuyanClient")))
        .ok_or("Cannot locate client data directory")?
        .join("session.json");
    let bytes = std::fs::read(path).map_err(|_| "Not signed in")?;
    let value: Value = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    value["accessToken"]
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| "Not signed in".into())
}

fn api_base() -> String {
    std::env::var("QUYAN_API_BASE_URL")
        .unwrap_or_else(|_| "http://127.0.0.1:10001".into())
        .trim_end_matches('/')
        .into()
}
async fn request(
    method: reqwest::Method,
    path: &str,
    body: Option<Value>,
) -> Result<Value, String> {
    let token = access_token().await?;
    let mut builder = reqwest::Client::new()
        .request(method, format!("{}{path}", api_base()))
        .bearer_auth(token);
    if let Some(body) = body {
        builder = builder.json(&body);
    }
    let response = builder.send().await.map_err(|error| error.to_string())?;
    let value: Value = response.json().await.map_err(|error| error.to_string())?;
    if let Some(code) = value.get("code").and_then(Value::as_i64) {
        if code != 0 && code != 200 {
            return Err(value.to_string());
        }
    }
    Ok(value)
}
async fn get_json(path: &str) -> Result<Value, String> {
    request(reqwest::Method::GET, path, None).await
}
async fn post_json(path: &str, body: Value) -> Result<Value, String> {
    request(reqwest::Method::POST, path, Some(body)).await
}
async fn delete_json(path: &str) -> Result<Value, String> {
    request(reqwest::Method::DELETE, path, None).await
}
