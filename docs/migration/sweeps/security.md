# Security sweep

Branch `migration/ws-sweep-security`, based on `origin/migration/tauri-solid` (08199d6a).

Threat model (from the brief): a terminal that holds SSH keys, passwords and a vault, runs
third-party plugins with full trust, renders untrusted terminal output and remote file names, and
talks to the network. The web view is the trust boundary that matters most: Tabby's app commands
(`fs_*`, `pty_spawn`, `process_spawn_detached`, ...) are unrestricted, exactly as the Electron
renderer had Node, so script execution in the web view means code execution. Findings therefore
focus on (a) untrusted input that reaches the web view or the file system, (b) remote peers
(SSH/SFTP servers, sync host, registry), (c) other local users, and (d) defence in depth.

Tools used: `bun run check:commands` (110 app commands, 46 plugin commands), `cargo audit`
(cargo-audit 0.23), `bun audit`, grep sweeps for HTML sinks (`innerHTML`, `fastHtmlBind`),
process spawning, size-driven allocations, logging of secrets, temp-file creation, path joins of
remote names; reading every Tauri command in `crates/*/src/commands.rs` and `src-tauri/src`.

## Findings

| id | where | what / why | conf. | decision |
|---|---|---|---|---|
| S1 | `plugins/tabby-better-sidebar/src/remoteTree.ts:44`, `sftpDragOut.ts:199`, `sftpRemoteEdit.ts:166`, `components/sftpBrowser.component.ts:2511`, `localNames.ts:12`; `crates/tabby-ssh/src/sftp.rs` `read_dir` | Local paths were built with `hostPath.join(localDir, entry.name)` from SFTP listings. A malicious server can list `../../.bashrc` (or `..\..\x` on Windows): downloading a folder, dragging out, editing remotely or copying remote-to-remote wrote outside the chosen folder (arbitrary file write in the user's account → code execution). tabby-ssh's own panel already used `resolveInsideBase`. | high | **fixed** (3ae6405e): `resolveInsideBase` at every join; Rust `read_dir` also drops names with `/` or NUL (impossible for real entries). Tests: `remoteTree.test.ts` (fails before), `sftp::tests::listing_names_must_be_plain`. |
| S2 | `plugins/tabby-tauri/src/sftpContextMenu.ts:48`, `plugins/tabby-better-sidebar/src/tempFiles.service.ts:49`, `crates/tabby-system/src/fs.rs` | Local copies of remote files went to temp dirs created 0755 (Electron's `tmp-promise` used 0700): other local users could read them. The sidebar's root `/tmp/tabby-better-sidebar` has a fixed name, so another user could create it first and own the directory our copies land in. | high | **fixed** (3d57ab4b): `fs_mkdir` / `FsAPI.mkdir` get `private: true` (create 0700; an existing dir must be a real dir owned by the user, then tightened to 0700; else error). Both temp roots use it. Tests: `fs::tests::private_directories`, `tempFiles.service.test.ts` (fails before), `backend.test.ts`. CONTRACTS 2.2 row updated (additive). |
| S3 | `plugins/tabby-ssh/src/session/ssh.ts` X11 handler | A server could open an `x11` channel on any connection and Tabby connected it to the local X display (keylogging/screenshots) even with X11 forwarding off. Same in the Electron app. | high | **fixed** (1d052844): accepted only after a shell channel of this connection requested X11 forwarding (OpenSSH behaviour); otherwise closed with a service message. Unchanged for profiles with X11 on. Test: `ssh.x11.test.ts`. |
| S4 | `crates/tabby-system/src/http.rs` | `http_request` buffered any response body whole (memory exhaustion by a sync host or redirect target) and followed HTTPS→HTTP redirects, undoing config sync's HTTPS-only rule (the synced config can define commands). | med | **fixed** (c8a171b1): 32 MiB body cap (`tooLarge`), no HTTPS→HTTP redirects, ≤10 hops. Tests in `http::tests`. |
| S5 | `plugins/tabby-settings/src/services/configSync.service.ts:192` | Every sync request payload was logged at debug level, which `TauriLogService` writes to `log.txt`: on upload that is the whole config (hosts, profiles, encrypted vault, plugin settings). Same in Electron. | high | **fixed** (67adb28b): only method and URL logged. Test in `settings.test.tsx` (fails before). |
| S6 | `crates/tabby-ssh/src/sftp.rs` `read` | `sftp_file_read(id, length)` allocated `length` bytes up front from IPC input; a huge value aborted the process. | high | **fixed** (d8f891ac): clamped to 16 MiB per call. Test in `tests/sftp.rs`. |
| S7 | `src-tauri/tauri.conf.json` `csp: null` | No CSP: any HTML injection (profile icon HTML, release notes, a plugin bug) could run inline script with full IPC. | — | **fixed**, see "CSP" below. |
| S8 | `crates/tabby-plugins/src/scheme.rs` | `tabby-plugin://` scheme: every segment percent-decoded and checked, canonicalized path must stay in the package dir, `nosniff`, explicit JS MIME. | high | not an issue |
| S9 | `crates/tabby-plugins/src/{lib,extract}.rs` | Plugin install: name validated + blacklist, `dist.integrity`/`shasum` verified, tarball size/entry/expansion limits, no links, no `..`/absolute paths. | high | not an issue |
| S10 | `crates/tabby-system/src/{fs,commands}.rs`, `process.rs`, pty | `fs_*`, `pty_spawn`, `process_spawn_detached`, `open_path`, `registry_*` take arbitrary paths/commands. Equivalent to what the Electron renderer could do with Node; plugins are full trust by design. Args go through `Command` (no shell), so no injection beyond the caller's intent. | high | not an issue (by design) |
| S11 | `src-tauri/capabilities/default.json` | No `remote` URLs, so IPC is only available to the app's own origin. Plugin permissions are mostly used (opener, dialog, clipboard text, notification via `window.Notification`, updater, log, webview devtools). `clipboard-manager:allow-{read,write}-image`, `core:tray:default` and `window-state:default` are not used from JS. | high | deferred (low value): app commands are unrestricted anyway, so pruning them gains nothing real and would bind future plugins; left as is. |
| S12 | `plugins/tabby-core/src/services/vault.crypto.ts` | WebCrypto port matches the Node implementation exactly: PBKDF2-SHA512 100k, 8-byte random salt and 16-byte random IV per save (`crypto.getRandomValues`), AES-256-CBC. Unauthenticated (CBC without MAC) and a low iteration count by today's standards — both inherited from the on-disk format. | high | **fixed** (work/secrets): vault format 2 — Argon2id (`@noble/hashes`, OWASP 19 MiB / t=2 / p=1, parameters stored in the vault and bounded on read), AES-256-GCM with a fresh 96-bit nonce per save and the header as additional data. Format 1 vaults still open and are rewritten as format 2 on their next save. See the header of `vault.crypto.ts`. |
| S13 | `plugins/tabby-ssh/src/session/ssh.ts` `verifyHostKey`, `crates/tabby-ssh/src/client.rs:241` | Host key: Rust waits for the frontend's reply; a dropped reply or a thrown callback rejects (`events.ts` maps errors to `false`). Unknown/changed keys open the prompt; `verifyHostKeys: false` is a user setting (default true). | high | not an issue |
| S14 | `plugins/tabby-ssh/src/session/ssh.ts` channel handlers | Forwarded-tcpip channels checked against requested remote forwards; agent channels rejected unless `agentForward` (default off). | high | not an issue |
| S15 | `plugins/tabby-ssh/src/algorithms.ts`, `crates/tabby-ssh/src/algorithms.rs` | Default algorithm lists identical to the Electron app (no `none`/`clear`; `ssh-rsa` and `hmac-sha1` kept as before); strict-kex markers always added. | high | not an issue |
| S16 | `crates/tabby-ssh/src/transport.rs` | Proxy command spawned without a shell (operators refused in TS), HTTP CONNECT header bounded to 16 KiB, SOCKS replies bounded. | high | not an issue |
| S17 | `plugins/tabby-settings/src/sanitize.ts`, `releaseNotesTab` | Release notes: `marked` → allow-list sanitizer (no script/style/svg, URL attributes http(s)/mailto/#); links open through `openExternal`. | high | not an issue |
| S18 | `plugins/tabby-core/src/components/profileIcon.component.tsx`, `ui/refs.ts` `fastHtmlBind` | Profile icons starting with `<` are set as raw HTML (same as Angular's directive). Source is the user's config (or config sync, which can already define commands); sidebar group sharing sanitizes icons (`iconSanitize.ts`). | med | not an issue (by design); the new CSP blocks script in such HTML. |
| S19 | `plugins/tabby-tauri/src/services/platform.service.ts:135`, `plugins/tabby-linkifier/src/links.ts` | `openExternal`: only http/https/ftp/mailto open directly; anything else (incl. `file:`, `javascript:`, custom schemes) needs confirmation. OSC 8 links: http(s) and host-less `file:` only. | high | not an issue |
| S20 | `src-tauri/src/url_handler.rs`, `plugins/tabby-local/src/cli.ts`, `plugins/tabby-terminal/src/cli.ts` | `tabby://` deep links (reachable from any web page): `run` and `paste` ask for confirmation; `profile`/`quickConnect` open connections without asking (host key prompt still applies). Unchanged from Electron. | med | deferred: confirming `quickConnect` from URLs is a behaviour change for users who rely on links; worth a product decision. |
| S21 | `plugins/tabby-terminal/src/middleware/oscProcessing.ts:257` | OSC 52 lets the remote side write (not read) the clipboard. Upstream behaviour, common in terminals. | high | not an issue |
| S22 | zmodem / SFTP panel downloads | zmodem names go through the save dialog; SFTP panel directory downloads use `resolveInsideBase`. | high | not an issue |
| S23 | `crates/tabby-system/src/config.rs` `write_atomic` | New config files are created 0600 (tempfile) and existing permissions are kept: stricter than Electron. `log.txt`/`logs/tabby.log` use default permissions like Electron. | high | not an issue |
| S24 | `src-tauri/src/errors.rs` | Panics go to `main-process-errors.log`; Sentry only with the `sentry` feature and a DSN, default options (no PII). | high | not an issue |
| S25 | `src-tauri/tauri.conf.json` updater, `plugins/tabby-tauri/src/services/updater.service.ts` | `tauri-plugin-updater` always verifies the minisign signature (pubkey still a placeholder, endpoint `.invalid`: updates fail closed until the owner configures them). Fallback only opens the GitHub release page. | high | not an issue (release checklist item in TESTING.md) |
| S26 | `build/windows/installer-hooks.nsh` PREINSTALL | Runs `$LOCALAPPDATA\tabby\Update.exe --uninstall` (old Squirrel install) if present. In a per-machine (elevated) install this runs a binary from a user-writable folder with admin rights. Electron's `customInit` did the same unconditionally (this is already narrower). Electron takeover reads `InstallLocation` from the install scope's registry hive (HKLM is admin-only) and copies the uninstaller to `$PLUGINSDIR` before running it. | med | deferred: restrict the Squirrel step to per-user installs; needs a Windows/Wine run of the hook test to change safely. |
| S27 | `src-tauri/src/windows.rs` | No `on_navigation` guard (Electron had none either; it denied `window.open`). A navigation away from the app loses IPC (capabilities are local-only), and native drag-drop is intercepted, so the impact is cosmetic. | med | deferred (low) |
| S28 | `crates/tabby-plugins/src/scheme.rs:83` | `Access-Control-Allow-Origin: *` on plugin files: only reachable inside the web view, no secrets served. | high | not an issue |
| S29 | `cargo audit` | No vulnerabilities. Warnings: unmaintained `chrono`, `unsafe-libyaml` (via serde_yaml_ng), `zbus_names`/`zvariant`/`zvariant_derive` (no fixed versions); `serde`/`serde_core`/`serde_derive` 1.0.229 yanked. | high | deferred: a `cargo update -p serde` lockfile bump is outside this sweep's rules (lockfiles only change when removing a dependency); recommended to the coordinator. |
| S30 | `bun audit` `shell-quote` 1.10.0 (critical GHSA-pqg4-j6r4-53mv) | `quote()` injection needs a `{ comment }` object token; Tabby only quotes strings (`plugins/tabby-terminal/src/cli.ts:25`, `plugins/tabby-local/.../commandLineEditor.component.tsx:17`). | high | not exploitable; deferred: `bun update shell-quote` (to ≥1.11.0) is a lockfile change, recommended to the coordinator. |
| S31 | `bun audit` `uuid` <11.1.1 | Bounds check in v3/v5/v6 with `buf`; Tabby only uses `v4()`. | high | not exploitable; deferred (lockfile) |
| S32 | `bun audit` `cross-spawn`, `brace-expansion`, `minimatch`, `glob`, `source-map-js` | Build/lint tooling only (eslint, typedoc, gettext-extractor, sass, vite); nothing ships in the app. | high | not an issue for the app; deferred (lockfile) |
| S33 | `plugins/tabby-core/src/services/tabRecovery.service.ts:68` | Logs a recovery token on a provider crash; tokens can hold profile options. Rare, warn level, local log. | low | deferred (low) |
| S34 | `src-tauri/src/url_handler.rs:60` | Logs every `tabby://` URL (may contain `paste` text) at info level. Same as Electron. | low | deferred (low) |

## CSP

Decision: **a CSP is compatible**, and is set in `src-tauri/tauri.conf.json`. Every third-party
plugin has to be rebuilt for Solid 2 + `definePlugin` anyway, so there is no legacy plugin code to
keep working; the policy only has to accommodate what the loader and plugins legitimately do:

- `script-src 'self' blob: tabby-plugin: http://tabby-plugin.localhost 'unsafe-eval' 'wasm-unsafe-eval'`:
  the app bundle, es-module-shims' blob modules and the shared-module import map shims (blob
  URLs), plugin files on macOS/Linux and Windows, and `eval`/`new Function` for plugins (and the
  probes). No `'unsafe-inline'`: inline `<script>` and `on*=` attributes are blocked, which is
  what turns an HTML injection (profile icon, release notes, a plugin bug) into nothing instead of
  code execution with full IPC.
- `style-src ... 'unsafe-inline'` plus `dangerousDisableAssetCspModification: ["style-src"]`:
  Solid templates carry `style="..."` attributes, users have custom CSS, plugins inject `<style>`.
  Without disabling Tauri's nonce injection for `style-src`, the nonce would make browsers ignore
  `'unsafe-inline'`.
- `default-src/img-src/font-src/connect-src` stay open (`*`, `data:`, `blob:`, the plugin scheme,
  `ipc:`/`http://ipc.localhost`): plugins and custom CSS may load from anywhere, the updater
  fallback fetches GitHub.
- `object-src 'none'`, `base-uri 'self'`, `form-action 'none'`.

`devCsp` is not set (Tauri then uses `csp` for injected assets; the Vite dev server serves its own
pages).

Verified on a release build: see "Verification".

## Verification

On this branch: `bun run typecheck` clean; `bun run lint` 0 errors (54 pre-existing warnings);
vitest 226/226, unit 223/223, ssh-term 31/31; `cargo test --workspace` green (incl. the sshd
SFTP integration tests); `cargo clippy --workspace --all-targets -- -D warnings` clean;
`bun run check:commands` ok; `bun run build` (release) ok.

Real app (release build, with the CSP): boot probe ok, terminal probe ok (xterm-webgl),
`connectionsProbe.sh` ok, polish harness 105/105 PASS (SSH auth, forwarding, SFTP, sidebar,
config sync against a mock server, vault, npm plugin install, a Solid plugin loaded from the
plugins folder). An extra in-app check (`app.js` through the polish harness) showed: an appended
inline `<script>` does not run, an `onerror=` attribute does not run, a `blob:` module imports,
`new Function` works, and an inline `style` attribute applies.

Not run: macOS/Windows (WebView2 `http://tabby-plugin.localhost` path is in the policy but
untested), bundle probes, tabby-web/demo e2e (unaffected: the CSP is Tauri-only).

## Summary

34 findings: 7 fixed (S1-S7), 10 deferred (S11, S12, S20, S26, S27, S29-S31 lockfile/format
changes, S33, S34; S32 is tooling-only), the rest not an issue. Behaviour changes users may
notice: X11 channels are refused unless X11 forwarding is on (S3); config sync refuses
HTTPS→HTTP redirects (S4); the sidebar refuses to use a `/tmp/tabby-better-sidebar` owned by
another user (S2); inline scripts are blocked by the CSP (S7). Lane notes: none of the fixes
overlap perf/deadcode/refactor.

## Coordinator follow-up (after merge)

- S29: `cargo update -p serde -p serde_core -p serde_derive` → 1.0.230 (yanked 1.0.229 gone).
- S30: `shell-quote` ranges raised to `^1.12.0` (resolved 1.12.0, advisory fixed).
- S31: `uuid` range raised to `^11.1.1` in tabby-core (only `v4()` is used; API unchanged).
- Remaining `bun audit` items are lint-only dev dependencies (`cross-spawn` 7.0.6 Windows-only advisories, `brace-expansion` via eslint's minimatch) — not shipped in the app; revisit when eslint updates them.
