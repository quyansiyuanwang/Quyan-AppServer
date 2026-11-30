# Quyan Native CLI

`quyan` is the native Rust CLI for Quyan. It uses Ratatui for the TUI and does
not require Node.js at runtime. GitHub Releases provide Windows, Linux and
macOS binaries with SHA-256 checksum files.

The generated API client is produced by Progenitor from
`apps/backend/src/build/swagger.json` during `cargo build`; generated code is
written to Cargo's `OUT_DIR` and must not be edited.

```bash
pnpm run openapi:gen
pnpm run check:cli:native
pnpm run package:cli:native
```

Supported targets are `windows-x64`, `linux-x64`, `linux-arm64`, `macos-x64`
and `macos-arm64`. Credentials use `sk-ak-` for account APIs (legacy `ak_` is accepted), `sk-rlt-` for AI Relay (legacy `rlt_` is accepted), and `sk-dpk-` for JSON Endpoints (legacy `dpk_` is accepted). Secrets are stored in
the OS keychain.

Run `quyan` without a subcommand for the compact customer console. Home
shortcuts `1`–`7` open sign-in, account, Relay, AI clients, JSON Endpoints,
diagnostics and local routing. Use arrows or j/k, Enter, Esc and q. `?` opens
contextual help and the shared banner. Addresses, paths and events stay in
diagnostics. Wide lists show details beside them; narrow lists open details
with Enter. Results support Home/End and PageUp/PageDown.

Relay supports `/` search across all authorized pages, c to create with a name,
e to rename, d to delete and u to select local credentials. Writes preview the
target and require y; n/Esc cancels. Partial searches are marked incomplete.
Network and configuration jobs keep the UI responsive; quitting waits for writes.
Token values are never rendered or written to events.

AI clients supports Claude Code, Codex and pi. Tab selects fields; left/right
changes the client or direct/Router connection. m opens the model picker,
i accepts a manual model, a previews configuration and l launches the client.
Configuration writes use backups and reject changes made after preview.
The child gets a normal terminal; the console resumes when it exits.

Human subcommands use compact output without banners. `--json` preserves
machine output, and `quyan --json` returns local status. `--lang` overrides the
saved locale for one run; `--no-color` or `NO_COLOR` disables colors. Redirected
sessions use explicit subcommands instead of opening a TUI.

`quyan login` and the TUI use device authorization by default. The terminal shows
an `XXXX-XXXX` code and the authentication website; press Enter to open it, or use
`quyan login --no-browser` and authorize from another device. Codes last ten minutes.
The website requires sign-in, applicable 2FA, and explicit consent. The TUI shows
remaining time and supports cancellation. `--json` sends prompts to stderr.

Device access tokens last 15 minutes. Successful refresh rotates the refresh token
and extends the 180-day idle period. Requests renew shortly before expiry and retry
once only for the server's explicit token-expired error. A process mutex and shared
`fs2` file lock coordinate keychain updates across CLI instances. Tests use local
mock servers and memory credentials instead of the user's keychain.

Manage and revoke devices in account security, separately from 2FA trusted devices.
Revocation and password changes invalidate device sessions immediately. `quyan logout`
attempts remote revocation, clears account login credentials, and preserves imported
AccessKeys, Relay tokens, product keys, configuration, and Router profiles. Remote
revocation failures are reported explicitly. Existing credentials remain compatible
and are not automatically upgraded to device sessions.

Explicit `quyan login --browser` opens the identity site at `/oauth/authorize` (normally
`https://auth.qysyw.cn`) and exchanges the returned code through the API at
`/v1/oauth/token`. The API authorization endpoint is protected and is not a
browser page. The CLI uses the pre-registered loopback callback
`http://127.0.0.1:40016/callback`. While waiting for the callback the control
center shows a waiting state and a cancel hint;
`Esc` or `q` aborts the login and returns to the menu. Success automatically
returns to the menu and updates credential status. The loopback response redirects
to the configured identity site's `/oauth/result` only after code exchange and
keychain storage finish. The redirect never includes code, state or tokens.

Client URLs derive from `relayBaseUrl`; models are explicit or preserved, never
guessed. Malformed configuration is rejected without overwriting. Codex uses
`config.toml` with a custom provider and `env_key`; pi uses `models.json`.
Environment-only `openai` and `anthropic` launch adapters support explicitly
compatible external harnesses: `quyan launch --client openai -- <program>`.
Unverified legacy editor configuration fields are no longer written.

See `apps/docs-site/src/content/en/quyan-cli.md` for the complete workflow and
configuration/backup boundaries.

Every invocation writes diagnostics to the platform data directory under
`Quyan/logs`. Add `--debug` to mirror detailed, redacted request lifecycle
information to stderr. Logs record only HTTP method, path, request ID, status
and duration; they never include tokens, Authorization headers, signing data,
request bodies or response bodies. With `--json`, stdout remains JSON only.

## Local router

The seventh home action is the local routing workspace: combine saved Relay
profiles, inspect protocol-specific model catalogs, bind aliases to profiles,
preview client configuration and hot-switch future requests. Writes require an
explicit confirmation; command-line automation uses `--yes`.

```bash
quyan router profile add --token-id <token-id> --yes
quyan router models
quyan router start --yes

# Publish provider-scoped Stack model IDs (ccswitch-style exact binding)
quyan router stack enable --yes
quyan router stack status
quyan router apply --client codex --model <responses-model-id> --dry-run
quyan router apply --client codex --model <responses-model-id> --yes
quyan launch --router --client codex
quyan router status
quyan router stop --yes
```

The loopback-only Router defaults to `http://127.0.0.1:15721`. Relay secrets use
separate system-keychain entries; ordinary config files contain only metadata
and the public local compatibility placeholder. The `quyan-router` Codex/pi
provider is separate from the existing direct Relay provider. SSE is forwarded
without buffering the entire response, and profile failover never replays a
response after forwarding starts. Invalid edits retain the last valid snapshot.

Router adapters support Claude Code, Codex and pi; desktop takeover is outside
this release. The Router runs independently of the TUI and is not an OS login
service. Use `router stop --yes` to stop it. Local profile removal clears its
keychain entry and routes, not the server token. Account logout does not remove
Router profiles. See the bilingual `quyan-cli` docs-site page for all keys and
credential boundaries.

### Server-side composite profiles

A Router Profile may reference a composite Relay Token created in token management.
The server owns nested member selection, per-path restrictions and single settlement;
the CLI stores only the entry token in its existing profile keychain entry. Changing
members or their order affects subsequent requests without restarting the Agent.
Refresh catalog changes with `quyan router models --refresh`.

Updated Relay APIs return an authoritative `responses` array alongside the other
protocol catalogs. The CLI uses those incoming-protocol catalogs directly, including
composite aliases, without inferring physical channels or applying conversions twice.
An empty Responses array means no Responses models. Older servers retain the existing
routing-catalog fallback.
