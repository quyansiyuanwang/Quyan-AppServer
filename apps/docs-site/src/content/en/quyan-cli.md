# Quyan CLI

Quyan CLI lets you inspect your account, manage Relay tokens, configure local AI tools, and access JSON Endpoints from a terminal. It requires no Node.js runtime. Account credentials, Relay tokens, and product keys serve separate purposes and are stored in the operating system keychain.

## Install and check your CLI

1. Select a CLI release, tagged `quyan-v<version>`, from [Quyan project Releases](https://github.com/quyansiyuanwang/Quyan-AppServer/releases). Download the executable for your system and architecture, plus its matching `.sha256` file. Targets are Windows x64, Linux x64/ARM64, and macOS Intel/Apple Silicon. These are executable files, not archives.
2. Verify SHA-256 before renaming. On Windows, run `Get-FileHash -Algorithm SHA256 -LiteralPath '<downloaded-file-path>'` and compare with the first column of the checksum file. On Linux, use `sha256sum -c <checksum-file>`; on macOS, use `shasum -a 256 -c <checksum-file>`. Download again if the values differ; do not run that file.
3. Rename the verified file to `quyan.exe` on Windows or `quyan` on Linux/macOS. Put it in your executable directory and add that directory to `PATH`. On Linux/macOS, also run `chmod +x ./quyan`. For an initial check from the current directory, use `.\quyan.exe --help` on Windows or `./quyan --help` on Linux/macOS.
4. Run these read-only checks to confirm the version, available commands, and service addresses.

```bash
quyan --version
quyan --help
quyan config get
```

The client setup and launch workflows below require a build with the corresponding `apply` and `launch` commands. Downloaded artifacts may predate these features. Check `quyan launch --help` first. If the command is unavailable, use a CLI release that includes it or manage resources in the web console meanwhile. A missing command is not a login failure.

macOS artifacts are not yet code signed or notarized. If the system blocks execution, verify the source, architecture, and checksum before following your organization's software installation rules.

## Choose services and credentials

Inspect addresses with `quyan config get` first. Defaults connect to Quyan's API, authentication site, and AI Relay. For another deployment, set all three before signing in or importing credentials:

```bash
quyan config set apiBaseUrl <api-url>
quyan config set authBaseUrl <auth-url>
quyan config set relayBaseUrl <relay-url>
```

Replace angle-bracket placeholders with actual values. Use HTTPS; HTTP is allowed only for loopback development. URLs cannot include a username, password, query, or fragment. All three addresses should belong to the same trusted deployment.

| Task                                                 | Required credential                                                                         |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Account profile, balance, and Relay token management | Device login, browser OAuth login, or an account `sk-ak-` AccessKey (legacy `ak_` accepted) |
| Launch local AI tools to make Relay requests         | `sk-rlt-` Relay token (legacy `rlt_` accepted)                                              |
| Read or update a JSON Endpoints instance             | That instance's `sk-dpk-` product API key (legacy `dpk_` accepted)                          |

Import one key with `quyan credential import --stdin`: supply its full value from a trusted standard input source, then end the input. Interactive terminals typically use `Ctrl+D` on Linux/macOS or `Ctrl+Z` followed by Enter on Windows. The command saves only after end of input, not after a single Enter. Do not supply multiple keys at once or put keys in command arguments, public scripts, or tickets. Successful import confirms local storage, not server authorization.

Importing replaces the local credential of that type. When the keychain is readable, other types are preserved; browser sign-in also preserves previously imported keys. Account APIs prefer a saved OAuth access token, so importing an AccessKey does not switch the account identity automatically. To change accounts or deployments, clear local state as described below, then configure addresses and import new credentials.

Ordinary configuration is in `quyan/config.json` under the platform configuration directory. `QUYAN_CONFIG_DIR` changes that directory. **Keychain credentials use one shared record for the current operating system user, without separation by configuration directory or service address.** Changing an address leaves old credentials in place; changing the configuration directory does not isolate accounts.

## Device login and session renewal

```bash
quyan login
quyan login --device
quyan login --no-browser
```

Device login is the default for the CLI and interactive console. The terminal displays an `XXXX-XXXX` verification code and the authentication website. Press Enter to open it, or open the displayed address on another device and enter the code. `--no-browser` skips opening a browser, which works over SSH without a loopback callback. Browser launch failure still allows manual authorization.

Sign in on the website, complete any required security verification or 2FA, and check the code, client, device name, and requested permissions before explicitly approving or denying. Opening a link or previewing permissions does not approve access. Only official clients enabled by this deployment can use device login.

The code expires after 10 minutes. The CLI polls every 5 seconds initially and waits longer if the server requests it. The TUI shows the code, address, remaining time, and cancellation hint; Esc cancels. After denial, expiry, or cancellation, start a new login. With `--json`, prompts go to stderr and stdout contains only the final JSON result.

Device access tokens last 15 minutes. Successful renewal rotates the refresh token and starts a new 180-day idle period, so continued use can keep the device signed in. Account requests renew credentials shortly before expiry. Only an explicit token-expired response permits one renewal and retry. Revoked or disabled sessions require a new login; the CLI does not switch to an imported AccessKey after an OAuth failure.

Credentials remain in the system keychain. Concurrent CLI processes coordinate renewal and reuse the latest saved credentials. Account credentials saved by new logins are bound to the configured API server. Older credentials remain compatible but do not automatically become device sessions.

In **Settings → Account security → Signed-in devices**, browse devices and confirm revocation for one device. Revocation immediately blocks its account access and renewal. Changing or resetting the password also revokes device sessions. This list is separate from trusted devices used for 2FA.

### Explicit browser and QR login

```bash
quyan login --browser
quyan login --qrcode
quyan account
quyan relay token list
```

`quyan relay token list` returns only the first page, up to 50 tokens. Use the TUI's AI Relay pagination to find more.

`quyan login --browser` opens the system OAuth consent page. The `quyan-cli` system client uses `http://127.0.0.1:40016/callback` and waits up to five minutes for the callback. The browser must reach that loopback address on the machine running the CLI. With remote SSH or containers, another machine's `127.0.0.1` is not the CLI host. Start a new login after a port conflict, cancellation, or timeout.

The consent page shows requested permissions, warns about high-risk permissions, and marks revoked permissions as unavailable. Approve only after checking the client, account, and scope.

Browser login requests fixed scopes: profile and balance read, plus Relay token read, create, update and delete, channel read, and usage read. The command line cannot select a subset. Review the actual permissions before approving. Client configuration and account authorization may limit what can be granted; contact an administrator if you need narrower authorization rather than editing the authorization URL.

After approval, the CLI exchanges the code and saves credentials to the system keychain before redirecting to the identity site's result page. No authorization code or token is sent to that page; it displays the result reported by the CLI. Close the tab and return to the terminal. The TUI returns to its menu on success and retains errors on failure. If the callback is unavailable, ensure the CLI is still waiting and start a new login instead of reusing an old authorization URL.

The authenticated state in `quyan status` only indicates locally stored account credentials; it does not check expiry or revocation. Use `quyan account` to check actual server access. That command reads profile, balance, and usage together, so insufficient permission for any part can also cause failure. Browser OAuth and QR JWT credentials use their corresponding renewal interfaces when a refresh token is available; they retain their existing server lifetimes.

## Use the interactive console

Run `quyan` without a subcommand to open the customer console. Home shortcuts `1`–`7` open sign-in, account, AI Relay, AI clients, JSON Endpoints, diagnostics, and local routing. Select with arrows or `j`/`k`, open with `Enter`, return with `Esc`, and quit with `q`. The banner and complete key guide live under `?`; addresses, configuration paths, and events live in diagnostics.

Wide terminals show lists beside details. Narrow terminals use `Enter` to open details and `Esc` to return. Long content supports arrows, `PageUp`/`PageDown`, and `Home`/`End`. Profile, balance, and usage load independently; one failure does not clear the others.

In AI Relay, `/` searches every authorized token by name or ID. Pages load progressively; a failed scan retains partial results and marks them incomplete. Outside search, `Left`/`Right` changes pages. Use `r` to refresh, `Enter` for usage, `c` to create with a name, `e` to rename, `d` to delete, and `u` to select local credentials. Writes show the target first: `y` confirms and `n` or `Esc` cancels. Deletion is irreversible; selecting local credentials does not change server channels, quota, or permissions.

While entering names or searches, character shortcuts such as `q`, `j`, and `k` become text. Confirmed writes run in the background and cannot be submitted twice; quitting waits for them. Explicit command-line create and delete commands continue to submit directly. Check the result before retrying after a timeout.

Human command output uses compact fields or tables. `--json` preserves machine-readable JSON; `quyan --json` alone returns local status. `--lang zh-CN` / `--lang en-US` temporarily overrides the saved locale. `--no-color` or `NO_COLOR` disables colors. Use subcommands or `--json` with redirected output; the TUI will not open there.

## Configure local AI tools

1. Select an existing token in **AI Relay**, press `u`, check its name, and press `y` to store the local Relay credential. Alternatively, run `quyan relay token use <token-id>`. The token must be enabled and unexpired; your account must be able to read both details and the secret. With IAM enforcement, listing or detail access alone is insufficient: you also need `quyan:relay:RevealToken` for that token. If only metadata is visible, request the necessary scoped authorization or securely import a Relay token from an authorized source.
2. Open **AI clients**. Use `Tab` / `Shift+Tab` for fields and left/right to choose Claude Code, Codex, or pi and a direct or Router connection. Press `m` for a searchable protocol-compatible model picker, or `i` for manual entry. Press `a` to preview paths, address, and model; `y` writes with backup and `n` / `Esc` cancels. If the client file or Router configuration changes after preview, preview again.
3. Press `l` to launch, or run `quyan launch --client <client>`. Exiting the tool returns to the TUI. Direct credentials enter only the child environment; Router clients use a public local placeholder. Imported Relay tokens lack a token ID: enter models manually when the catalog is unavailable, or select the token again in AI Relay.

```bash
# Without a client, list adapters without modifying files
quyan apply
quyan relay token use <token-id>
quyan apply --client claude-code --dry-run
quyan apply --client claude-code
quyan launch --client claude-code

quyan apply --client codex --model <model-id> --dry-run
quyan apply --client codex --model <model-id>
quyan launch --client codex

quyan apply --client pi --model <model-id>
quyan launch --client pi --model <model-id>
```

URLs come from `relayBaseUrl`, set with `quyan config set relayBaseUrl <https-url>`. OpenAI-compatible tools use `/v1`; Claude Code uses the service root. Install tools yourself; Quyan does not install them or change system environment variables.

| Tool        | Configuration target                                      | Credential handling                                     |
| ----------- | --------------------------------------------------------- | ------------------------------------------------------- |
| Claude Code | `~/.claude/settings.json`, honoring `CLAUDE_CONFIG_DIR`   | `ANTHROPIC_AUTH_TOKEN` injected at launch               |
| Codex       | `~/.codex/config.toml`, honoring `CODEX_HOME`             | Custom provider `env_key` reference, injected at launch |
| pi          | `~/.pi/agent/models.json`, honoring `PI_CODING_AGENT_DIR` | Provider environment reference, injected at launch      |

Merges preserve unrelated fields, other providers, and existing pi models; Codex TOML comments are preserved. Unreadable or malformed configuration is rejected rather than treated as empty. Unique `.bak` files do not overwrite old backups. Backups can contain existing secrets and should be protected accordingly. To restore, close the tool and replace its configuration with the reported backup.

`--dry-run` previews paths and changes without writing or testing upstream models. `apply --client ...` without it writes immediately without another confirmation. Backups are created only when changing an existing file, not for unchanged or new files. `--no-backup` disables them. Writing configuration does not require a Relay token; launching and making requests do.

`launch` injects credentials only into that child, without changing the parent terminal's environment. Starting a tool directly after `apply` does not retrieve credentials from Quyan's keychain. Claude Code uses Anthropic, Codex uses Responses, and pi uses Chat Completions. Check that the token's channels and conversion rules support the chosen protocol and model. Requests remain subject to server billing rules.

### Other harnesses and tools

For tools that explicitly support these environment variables, use an environment-only adapter:

```bash
quyan launch --client openai -- <program> <arguments>
quyan launch --client anthropic -- <program> <arguments>
```

These provide `OPENAI_API_KEY` / `OPENAI_BASE_URL` or `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_BASE_URL`. Check the tool's protocol and configuration precedence. Existing configuration, login state, or supplied arguments can override the environment. `launch` hands over the terminal and cannot be combined with `--json`.

File adapters support only the three tools in the table. For Cursor, Windsurf, Cline, Continue, Aider, or other tools, follow their documentation and supported protocol and configuration format.

## Local model routing

Home action `7` manages the local Router and never edits platform channels. Profiles use Relay tokens you can read and select, with protocol catalogs, model bindings, aliases, priorities, and Stack models. Physical channel selection and billing remain on the server.

```bash
quyan router profile add --token-id <token-id> --yes
quyan router models
quyan router start --yes
quyan router apply --client codex --model <responses-model-id> --dry-run
quyan router apply --client codex --model <responses-model-id> --yes
quyan launch --router --client codex --model <responses-model-id>
quyan router status
quyan router stop --yes
```

The default address is `http://127.0.0.1:15721`, bound only to loopback. Router runs independently: exiting the TUI does not stop it, and it is not installed as a login service. Stopping interrupts connected tools; listening-address changes require stop/start. Invalid configuration or unavailable credentials retain the last valid running snapshot.

Use `Tab` / `Shift+Tab` for Profiles, Tokens, Models, Routes, Clients, and Status, `/` to filter the current list, `s` to start, `x` to stop, and `f` to refresh catalogs. On Profiles, `a` adds, Space enables/disables, `+`/`-` changes priority, and `d` removes. On Tokens, `Enter` adds a profile and arrows change pages. On Models, `p` changes protocol, `t` changes target, `Enter` binds, `a` creates an alias, and Space selects a client model. `Enter` on Clients opens the shared configuration form. Writes require confirmation.

`quyan router stack enable --yes` enables profile-scoped model IDs, `disable --yes` disables them, and `status` inspects them; the TUI shortcut is `v`. Scoped model IDs stay pinned to their profile without fallback to another profile. Ordinary model IDs retain automatic compatible-profile routing.

This iteration supports Claude Code, Codex, and pi, with no desktop takeover entry. Each profile secret uses a separate OS-keychain entry; `router.json` and client files contain no real Relay secret. Removing a profile deletes its local credential and associated routes, not its server token. `logout` / `config reset` do not clear Router profiles: stop Router and remove obsolete profiles separately before switching deployments.

The selected model determines pi's Router protocol and its available models. When switching to a model with another protocol, preview and save the configuration again before launching. Other providers are preserved.

## Access JSON Endpoints

Browser login does not provide a product key. Create a key for the target instance in [Developer products]({{DOCS_BASE_URL}}/en/developer-products-overview), import it through stdin, then run:

```bash
quyan product json-endpoints get
quyan product json-endpoints usage
quyan product json-endpoints update --file ./content.json
quyan product json-endpoints clear
```

Reading, updating, clearing, and viewing usage require their respective product key permissions. The key determines the instance. `update` reads a complete valid JSON value and replaces the content, rather than applying a merge patch. `clear` clears content without deleting the product instance. Write commands submit immediately without a local backup or further confirmation; save needed data yourself before changing it.

## Sign out, reset, and troubleshoot

`quyan logout` attempts to revoke the current account session and clears local account login credentials. Imported AccessKeys, Relay tokens, product keys, local configuration, and Router profiles are preserved. If remote revocation fails, the CLI reports it even though local account credentials have been cleared; revoke the device from the website if needed.

`quyan config reset` removes the current configuration and all credentials in the shared main keychain record, without server revocation. Subsequent use falls back to default addresses. Router profiles remain separate. When switching deployments, sign out, configure all three addresses, and check or replace imported keys and Router profiles. These commands do not restore AI tool configuration, delete backups, or clear logs. Revoke imported server keys through their respective web management pages.

| Symptom                                                  | What to check                                                                                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `quyan` or the AI tool cannot be found                   | Check architecture, executable permissions, and `PATH`. Quyan does not install AI tools.                                             |
| Keychain unavailable or storage fails                    | Check the OS keychain is unlocked and accessible to the current user session. Browser approval alone does not prove login succeeded. |
| Credentials are shown locally but account requests fail  | Verify addresses, account, expiry, revocation, and permissions; sign in again if needed.                                             |
| Tokens are listed but cannot be selected for tools       | Check enabled status, expiry, detail access, and secret access.                                                                      |
| Configuration writes succeed but requests fail           | Check the launched tool, model, protocol, quota, and IP whitelist. Writing configuration is not a connectivity test.                 |
| A write times out or reports authorization or 2FA errors | Check server state first; complete the operation through the web workflow if needed instead of repeatedly submitting writes.         |

Use `quyan config set locale en-US` or `zh-CN` to set the saved language. Add `--debug` for diagnostics; default errors stay brief and `--debug` errors report the log location. Before sharing, check for personal information, product content, or sensitive values from old configurations.

## Related pages

- [Developer products]({{DOCS_BASE_URL}}/en/developer-products-overview)
- [JSON Endpoints]({{DOCS_BASE_URL}}/en/developer-product-json-endpoint)
- [Relay token management]({{DOCS_BASE_URL}}/en/relay-token-management)
