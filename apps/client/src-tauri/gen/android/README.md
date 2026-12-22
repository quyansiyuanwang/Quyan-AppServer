# Android host project

Tauri generates this project from `src-tauri/tauri.conf.json` and the Rust mobile entry point.
Keep generated files out of Git except the stable host integration below:

- `app/src/main/AndroidManifest.xml`: App Link intent filter and backup restrictions.
- `app/src/main/java/com/quyan/client/MainActivity.kt`: intent handoff for a running activity.
- `app/src/main/java/com/quyan/client/QuyanCrypto.kt`: Android Keystore AES-GCM bridge.
- `buildSrc/src/main/java/com/quyan/client/kotlin/BuildTask.kt`: Windows-safe Tauri CLI invocation.

Files such as `generated/`, `jniLibs/`, `tauri.settings.gradle`, `tauri.properties`, build outputs,
and local SDK/signing configuration are recreated by Tauri and must remain ignored. Run
`pnpm --filter @quyan/client tauri android build --debug --target aarch64` after changing the Rust
mobile dependencies or the manifest. Release builds read signing values from `android/key.properties` (ignored) or the
`ANDROID_KEYSTORE_FILE`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and
`ANDROID_KEY_PASSWORD` environment variables. They also require a deployed
`/.well-known/assetlinks.json` matching the release signing certificate.
