mod auth;
mod client;

use auth::ClientState;
#[cfg(any(target_os = "android", target_os = "ios", target_os = "macos"))]
use tauri::Emitter;
use tauri::{plugin::Builder as PluginBuilder, Manager, Runtime};

#[cfg(any(target_os = "android", target_os = "ios", target_os = "macos"))]
fn oauth_callback_plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    PluginBuilder::new("oauth-callback")
        .on_event(|app, event| {
            if let tauri::RunEvent::Opened { urls } = event {
                for url in urls {
                    let callback = url.to_string();
                    auth::queue_deep_link(callback.clone());
                    let _ = app.emit("oauth-callback", callback);
                }
            }
        })
        .build()
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_os = "macos")))]
fn oauth_callback_plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    PluginBuilder::new("oauth-callback").build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(oauth_callback_plugin())
        .manage(ClientState::new())
        .setup(|app| {
            let data_dir = std::env::var_os("QUYAN_CLIENT_DATA_DIR")
                .map(std::path::PathBuf::from)
                .or_else(|| app.path().app_data_dir().ok())
                .ok_or_else(|| std::io::Error::other("Cannot resolve client data directory"))?;
            auth::configure_data_dir(data_dir)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            auth::auth_status,
            auth::begin_pkce_login,
            auth::begin_device_login,
            auth::poll_device_login,
            auth::cancel_device_login,
            auth::complete_pkce_callback,
            auth::take_deep_link,
            auth::refresh_session,
            auth::sign_out,
            client::account_overview,
            client::list_relay_tokens,
            client::create_relay_token,
            client::delete_relay_token,
            client::verify_two_factor,
            client::list_relay_channels,
            client::relay_usage,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Quyan client");
}
