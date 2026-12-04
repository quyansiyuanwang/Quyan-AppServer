mod auth;
mod client;

use auth::ClientState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(ClientState::new())
        .invoke_handler(tauri::generate_handler![
            auth::auth_status,
            auth::begin_pkce_login,
            auth::begin_device_login,
            auth::poll_device_login,
            auth::cancel_device_login,
            auth::complete_pkce_callback,
            auth::refresh_session,
            auth::sign_out,
            client::account_overview,
            client::list_relay_tokens,
            client::create_relay_token,
            client::delete_relay_token,
            client::list_relay_channels,
            client::relay_usage,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Quyan client");
}
