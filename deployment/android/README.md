# Android App Links deployment

The official Android client uses the HTTPS callback origin configured by
`ANDROID_APP_LINK_ORIGIN`. Its host must serve
`/.well-known/assetlinks.json` at the site root.

1. Copy `assetlinks.json.example` to the site's static root as
   `.well-known/assetlinks.json`.
2. Replace the placeholder with the SHA-256 fingerprint of the **release**
   signing certificate. Obtain it from the release keystore, not from a debug
   APK. Keep the keystore and passwords outside Git.
3. Serve the file as `application/json` over HTTPS without authentication,
   redirects, or SPA fallback.
4. Verify the deployed file with:

   ```bash
   curl -fsS https://auth.example.com/.well-known/assetlinks.json
   ```

The manifest uses `autoVerify` for `/oauth/android/callback`. If verification
is not complete, use device-code login. Do not commit a production fingerprint,
private key, signing password, or debug certificate as a release substitute.
