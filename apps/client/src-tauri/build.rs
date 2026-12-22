fn main() {
    for name in [
        "QUYAN_AUTH_BASE_URL",
        "QUYAN_API_BASE_URL",
        "QUYAN_ANDROID_REDIRECT_URI",
    ] {
        println!("cargo:rerun-if-env-changed={name}");
    }
    tauri_build::build()
}
