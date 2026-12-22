# Quyan Android client

The Quyan Android client lets you review your account, balance, and Relay tokens on a phone and manage the session for the current device. The first version uses Tauri 2, Vue 3, and Rust. Account credentials stay in the native layer; Vue never writes access or refresh tokens to browser storage.

## Sign-in options

The client offers two sign-in methods. Both create a separate, revocable device session in **Signed-in devices** on the website.

1. **Sign in with this device's browser**: the client opens the authentication site and uses Authorization Code + PKCE with mandatory S256. An Android App Link returns the authorization result to the app. Your password and 2FA code stay in the browser.
2. **Sign in with a device code**: the app displays a code that you can confirm on this or another device. Use this when App Links are not deployed, the browser cannot return to the same app, or you need cross-device authorization.

Review the client name, requested permissions, and account before approving. Closing or canceling the browser flow does not create a session. Authorization codes, PKCE verifiers, and device codes expire; restart sign-in if one expires.

## Review and management

After sign-in, you can review account details, balance, usage, and the Relay token list. Confirm the name and target account before creating or deleting a token. If two-factor authentication is enabled, the client asks for a current code and retries the original write once after successful verification. A canceled, expired, or invalid challenge does not write anything.

The current client cannot list or revoke other devices, and it does not replace account security, role-session, or AccessKey management on the website. To revoke another device, open **Signed-in devices** in [Account settings]({{DOCS_BASE_URL}}/en/account-settings).

## Device security and sign-out

Android encrypts the local session with an AES-GCM key in the system Keystore and stores the ciphertext in the app-private directory. Cloud backup and device transfer exclude the session. Lock changes, reinstallation, an OS key reset, or an upgrade may require you to sign in again. Sign-out attempts to revoke the current device session and always clears local credentials; if the network is unavailable, confirm the remote session in the website later.

Access tokens are short-lived. The client refreshes before expiry or after the server reports an expired session. If refresh fails, the device session is revoked, the account state changes, or permissions no longer allow the operation, sign in again or resolve the issue on the website. Never share access tokens, refresh tokens, or full Relay tokens, and do not paste them into tickets or chats.

## Permissions and scope

The client requests the minimum scopes needed for its first version: profile, balance, Relay token read/create/delete, channel read, and usage read. The server still checks account state, the current device session, scopes, IAM policy, and two-factor verification for each operation. A visible button does not guarantee server authorization.

This release is an Android device-testing preview. Chat, product consoles, desktop Agent features, management of other devices, and automatic updates are outside this page's scope. They require separate permissions and acceptance criteria.

## Related pages

- [Account settings and signed-in devices]({{DOCS_BASE_URL}}/en/account-settings)
- [Relay token management]({{DOCS_BASE_URL}}/en/relay-token-management)
- [Quyan CLI]({{DOCS_BASE_URL}}/en/quyan-cli)
