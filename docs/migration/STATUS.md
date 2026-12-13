# Migration status

Orchestrated from the coordinator session on branch `migration/tauri-solid`. Workstreams run as
parallel local agents in separate git worktrees (rules: `WORKER_RULES.md`), each on
`migration/ws-<name>`, and the coordinator merges them into the integration branch. Contracts: `CONTRACTS.md`. Background: `PLAN.md`.

Each workstream records its decisions, deviations from the contracts and anything left undone in
`docs/migration/notes/<name>.md` on its branch.

## Wave 1: foundations (parallel)

| Workstream | Branch | Scope | State |
|---|---|---|---|
| rust-core | `migration/ws-rust-core` | Cargo workspace, `src-tauri` app shell (multi-window, single instance, deep link, CLI, global shortcut, tray, window state, vibrancy, docking, updater config), `tabby-stream`, `tabby-pty`, `tabby-system` (config, keychain, fonts, shells, OS info, fs, process, portable mode) | merged |
| rust-ssh | `migration/ws-rust-ssh` | `crates/tabby-ssh` on russh + Tauri commands, TS `russh` API shim in `plugins/tabby-tauri/src/russh/` | merged |
| rust-io | `migration/ws-rust-io` | `tabby-net` (TCP connect/listen), `tabby-serial`, `tabby-plugins` (registry, install, `tabby-plugin://` scheme), native drag-out | merged |
| ts-backend | `migration/ws-ts-backend` | `Backend` API in tabby-core, `tabby-tauri` platform services, async platform API, Buffer→Uint8Array, vault on WebCrypto, sessions (local/serial/telnet/ssh) on `BackendStream` | merged |
| solid-foundation | `migration/ws-solid-foundation` | DI container, `definePlugin`, Vite `frontend/`, Solid UI primitives (modal, dropdown, nav, tooltip, typeahead, toasts, i18n, drag and drop, directive refs), RxJS bridge, porting guide `docs/migration/SOLID_PORTING.md` | merged |

## Wave 2a: core-api (critical path)

| Workstream | Branch | Scope | State |
|---|---|---|---|
| core-api | `migration/ws-core-api` | DI swap of all non-component code, ConfigService on Solid 2, tab model and "Views and tabs" contract, `definePlugin` modules, frontend wiring of built-ins, real boot under Tauri | merged |
| stream-unify | `migration/ws-stream-unify` | One stream registry (tabby-stream) for pty/net/serial/ssh, delete tabby-io-stream, one command naming scheme, TauriBackend invokes matched to registered commands | merged |

## Wave 2b: Solid UI ports (running; shared brief in `WAVE2B_BRIEF.md`)

| Workstream | Scope |
|---|---|
| ui-core | tabby-core components: app root, tab bar and headers, split layout, selector, modals, welcome, transfers | merged |
| ui-terminal | tabby-terminal + tabby-local: base tab/session classes, xterm frontend, xterm frontend, decorators, color scheme editor, search | merged |
| ui-settings | tabby-settings, plugin manager | merged |
| ui-connections | tabby-ssh, tabby-telnet, tabby-serial, tabby-local UIs | merged |
| ui-sidebar | tabby-better-sidebar | merged |
| ui-misc | linkifier, auto-sudo-password, community color schemes, tabby-web, tabby-web-demo | merged |

## Wave 3: integration

| Workstream | Branch | Scope | State |
|---|---|---|---|
| app-shell | `migration/ws-app-shell` | Missing window/app commands, plugin permissions, CLI args, relaunch, UAC design, command-name checker | merged |
| w3-cleanup | `migration/ws-w3-cleanup` | Delete Electron/Angular/webpack/old web entry; single workspace install; TS 5.9 everywhere; lint; root scripts; Tauri CLI; plugin typings | merged |
| w3-polish | `migration/ws-w3-polish` | Fix open UI bugs; exercise forwarding, auth, context menus, zmodem, drop, links, plugin install, vault, sync, recovery in the real app; hotkeys in WebKitGTK; visual parity | merged |
| w3-packaging | `migration/ws-w3-packaging` | Bundles for Windows/macOS/Linux, identity and data-path continuity, UAC.exe, updater, CI workflows, docs | merged |
| final | `migration/ws-final` | Config sync over a Rust HTTP command, dark native menus on Linux, shell/serial duplicates, fresh-clone verification, hand-off (`TESTING.md`) | done, ready to merge |


Remove Electron, Angular and Webpack; wire built-ins into `frontend/`; Tauri bundling for
Windows/macOS/Linux; CI; full test pass; docs.

## Log

- 2026-12-08: Tauri build dependencies installed system-wide; Wave 1 launched as local agents.
- 2026-12-08: integration branch created from `feature/builtin-better-sidebar` (built-in sidebar, commit 1125513c).
- 2026-12-08: rust-ssh merged (56 ssh/sftp commands, russh shim; tabby-ssh imports `../russh`). ts-backend merged (Backend API, tabby-tauri services, Node removed outside tabby-electron). Open follow-ups: tabby-ssh forwards/X11/socket channel still use Node `net` (port to shim `bridge()`/`startForward()`); `ssh_stream_*` to move onto `stream_*` once tabby-stream lands; stream events should adopt `position`; app-shell commands `window_set_opacity`, `window_set_traffic_light_position`, `app_set_dock_menu`, `app_set_jump_list`, `drag_out_start` and the `cli`/`host:preferences-menu` events; `uac_spawn` contract mismatch; DI swap not done.
- 2026-12-08: rust-core merged (workspace, tabby-stream/pty/system, app shell; tabby-ssh registered as a plugin). solid-foundation merged (DI, UI primitives, Vite frontend, porting guide). core-api launched ahead of the UI ports so they build against a settled tab/view contract.
- 2026-12-08: rust-io merged (net, serial, plugins + scheme, dragout; all registered as Tauri plugins in the app). Three stream registries and mismatched command names remain; stream-unify launched to fix that alongside core-api.
- 2026-12-08: core-api merged (tabby-core/tabby-tauri on new DI, reactive config, CONTRACTS 3.6, real Tauri boot proof). Wave 2b launched: ui-core, ui-terminal, ui-settings, ui-connections, ui-sidebar, ui-misc, in parallel with stream-unify.
- 2026-12-08: stream-unify (`migration/ws-stream-unify`): tabby-stream is the only stream registry (`position` on every event, `stream_end`, `io::spawn_io`); tabby-io-stream deleted; net/serial/ssh/plugins/dragout are unprefixed app commands; `ssh_stream_*` removed; one TS stream client (`plugins/tabby-tauri/src/streamClient.ts`). Fixed TauriBackend `fs_write_file` headers (`x-path`/`x-append`/`x-mode`). Real-app xvfb e2e (`plugins/tabby-tauri/e2e/run.sh`) passes. Still missing app commands: `window_set_opacity`, `window_set_traffic_light_position`, `app_set_dock_menu`, `app_set_jump_list`. See notes/stream-unify.md.
- 2026-12-08: stream-unify merged (single tabby-stream registry with `position` ordering and `stream_end`; net/serial/ssh/plugins/dragout as unprefixed app commands; one TS stream client; real-app e2e `plugins/tabby-tauri/e2e/run.sh`). ui-core merged (real AppRoot, title bar, window buttons, tab headers, full split view, selector, start page; tabby-core free of Angular; `APP_ROOT_SLOT` for sidebar/docks). Open app-shell gaps: `window_set_opacity`, `window_set_traffic_light_position`, `app_set_dock_menu`, `app_set_jump_list`; os/process/cli/global-shortcut plugin permissions; relaunch; CLI args; tabby-plugins `invalidArgs` error kind.
- 2026-12-08: ui-misc merged (linkifier, community color schemes via Vite glob, auto-sudo ported but registered only once tabby-ssh lands, tabby-web on Solid with `vite build --mode web` → `frontend/dist-web`, i18n extraction fixed for `.tsx`; unit tests fully green). Note: each package needs `yarn install --ignore-scripts` for frontend tests (e.g. `@xterm/addon-web-links`). Wave 3: delete `web/`, webpack configs; decide on tabby-web-demo.
- 2026-12-08: ui-settings merged (tabby-settings + plugin manager on Solid; per-profile settings components get `{ profile, update, onSave }`; reactive `restartRequested`; screenshots). Saving keeps unknown keys already in config.yaml (raw store is written); only new writes to keys of unloaded packages are dropped. Open: real plugin install untested in the app; config sync/release notes fetch may hit CORS; an unhandled "Injector(root) has been destroyed" from coreBoot.test.tsx teardown.
- 2026-12-08: ui-terminal merged (tabby-terminal + tabby-local on Solid; xterm WebGL works in WebKitGTK; ligatures addon loads without Node). Coordinator re-ran the terminal probe on the integration branch (core + terminal + local + settings + misc together): ok (type/read back, resize, split, close). Open: DOM renderer pane background black; context menus, zmodem and file drop not exercised in the real app.
- 2026-12-08: ui-connections merged (ssh/telnet/serial on Solid, all registered incl. auto-sudo-password and tauriIntegrationsPlugin) plus its two Rust fixes (async `ssh_channel_activate`; ranged `fs_read_file`, with a test). ui-sidebar merged (APP_ROOT_SLOT/AppChromeService mount, plain `drag_out_start`). Wave 2b complete. Coordinator re-ran on the integration branch: frontend vitest 210/210, unit 212/212, ssh-term 31/31, connections probe ok (SSH key auth + host key modal, SFTP list/upload/download/mkdir, telnet, serial), sidebar probe ok (steps 1 and 2), terminal probe ok. Every `tabby-*` package needs `yarn install --ignore-scripts` before frontend checks. Open: ui-core `.content` rule leaks into the terminal toolbar; DOM renderer black background; port/X11/agent forwarding not exercised in the real app; dropped sidebar features (OS clipboard paste, drag-out moving files in panel, editor picker output).
- 2026-12-08: app-shell merged (opacity, traffic lights, dock menu, jump list, `app_relaunch`; unused Tauri JS plugins dropped in favour of Rust commands; one CLI path for startup argv and `cli` events, `tabby://` at startup; UAC via `pty_spawn` + detached `uac_spawn`; `npm run check:commands` passes). Not run on macOS/Windows. Open: CLI open/run/paste handlers not wired to tabs in the Solid build; `tabby run htop -d` needs `--`.
- 2026-12-08: w3-cleanup merged (Electron, Angular, webpack, Pug, old `web/` and electron-builder removed; single yarn workspace; TS 5.9; ESLint 10 + eslint-plugin-solid; typings build; `npm run dev/build/test/typecheck/lint`). On the integration branch: one root install, typecheck clean, lint 0 errors, `npm test` green (vitest 212, unit 219, ssh-term 31, cargo). Left for packaging: `build/`, `snap/`, `.mergify.yml`, CI build jobs.
- 2026-12-08: w3-packaging merged (deb/rpm/AppImage, app/dmg, NSIS with per-user/per-machine and Electron-install takeover hook; version from Cargo.toml via `scripts/version.mjs`; UAC.exe built in CI and bundled; AppUserModelID `org.tabby`; updater verified against a local server; CI rewritten, actionlint clean; README/HACKING/release-notes draft). Verified: .deb and AppImage boot probe ok; existing `~/.config/tabby` read. Needs the user: update host + updater signing key, handover feed, raise version above 1.0.238 before release; macOS/Windows/arm64/signing untested. Electron localStorage (recent profiles, restored tabs) not migrated.
- 2026-12-08: yarn replaced with bun (user request): `bun.lock` migrated from `yarn.lock` (same resolved versions), zmodem.js patch moved from patch-package to bun `patchedDependencies`, scripts/Tauri hooks/CI/dependabot/docs use `bun install` / `bun run`. Node stays for `node --test` and build scripts. Verified: typecheck, lint (0 errors), vitest 212, unit 219, ssh-term 31, frontend + web builds, check:commands, actionlint, `bun run tauri build --debug --bundles deb`, boot probe ok (17 plugins).
- 2026-12-08: w3-polish merged (CLI open/run/paste/profile/quickConnect/recent + `tabby://` open tabs; real-X-input harness `frontend/scripts/polish/run.py` 99/99; fixed third-party plugin discovery, vault unlock focus, zmodem keyboard, keyboard-interactive re-prompts, tab bar beside sidebar, hotkeys layout, plugin manager on built-ins; sidebar OS clipboard file paste via `clipboard_read_files`). Integration branch: typecheck clean, lint 0 errors, `bun run test` green (vitest 217, unit 219, ssh-term 31, cargo). Remaining: config sync blocked by CORS (needs a Rust HTTP path); native context menu light-themed; sidebar duplicate shells / many Serial entries; editor-picker output command.
- 2026-12-08: final (`migration/ws-final`): `Backend.http` / `http_request` (Rust, no CORS) used by config sync and release notes, verified in the real app against api.tabby.sh and a mock sync API; Linux native context menus follow light/dark (GTK fell back to light Adwaita for an uninstalled theme); merged-`/usr` shell duplicates and hardware-less `ttyS*` removed from built-in profiles; updater fallback compares semver. Fresh-clone results in `notes/final.md`; hand-off in `TESTING.md`.

## Final summary

The migration is complete on Linux: Electron, Angular and webpack are gone; the app is Tauri 2 +
SolidJS 2 with every built-in plugin ported, bundled as .deb, .rpm and AppImage, and verified from
a fresh clone with the unit suites, the builds and every real-app probe and harness
(`notes/final.md`). macOS and Windows builds are configured and type-checked (and the Windows
installer was exercised under Wine) but have never run on real hardware.

For the human tester: `TESTING.md` (how to run from source and from the packages, a checklist by
area, known limitations, dropped features). Before a release the owner must: choose the update
host and generate the updater key, raise the version above 1.0.238, publish the Electron handover
feed, and set the macOS/Windows signing secrets (`TESTING.md`, section 4).
- 2026-12-08: final merged. Coordinator verification on the integration branch (fa636dbd): typecheck clean, lint 0 errors, `bun run test` green (vitest 219, unit 223, ssh-term 31, cargo), check:commands ok; release build + `.deb` + AppImage built; `frontend/scripts/realAppProbes.sh` all PASS (bundle boot probes for .deb and AppImage, boot, terminal, sidebar 1+2, connections, app-shell, polish harness, tabby-web e2e, demo e2e, tauri e2e). Migration complete and ready for human testing: see `TESTING.md`.

## Sweeps (after completion; brief in `SWEEP_BRIEF.md`, reports in `sweeps/<name>.md`)

| Sweep | Branch | State |
|---|---|---|
| security | `migration/ws-sweep-security` | merged |
| perf | `migration/ws-sweep-perf` | merged |
| deadcode | `migration/ws-sweep-deadcode` | merged |
| refactor | `migration/ws-sweep-refactor` | merged |
- 2026-12-08: sweeps complete. security (34 findings: 7 fixed incl. SFTP path traversal, private temp dirs, unrequested X11, CSP), refactor (32: 11 fixed), deadcode (59: 29 fixed, 11 unused commands unregistered), perf (19: 9 fixed — echo latency 20 ms → 3–4 ms, output throughput +25–60%, closed-tab leak, startup bundle −15%), gaps (close prompt names the running process, CLI/URL raises the window, vibrancy-while-dragging, dark mode). Coordinator: dependency advisories (serde, shell-quote, uuid) fixed; terminal tab EmptyError on early close fixed. Verified on the integration branch: typecheck, lint 0 errors, `bun run test` green (vitest 251, unit 216, ssh-term 31, cargo), clippy, check:commands, release build + .deb/AppImage, `realAppProbes.sh` all PASS.
- 2026-12-09: the web flavour (`tabby-web` package, `build:web`, `frontend/dist-web`) was removed; the tabby-web repository is the web build from now on. The tabby.sh demo (`tabby-web-demo`, `--mode demo`) was removed with every other tabby.sh tie: this fork is a separate app.
- 2026-12-12: the C++ UAC helper (`tabby-uac`, `extras/UAC.exe`) was replaced by Rust in the app itself. Elevated tabs open the PTY with `elevated: true`; the app shell runs its own executable as administrator (`tabby --uac-host <pipe> <pid>`), which hosts the ConPTY and relays it over four one-way named pipes that only Administrators can open, with both ends checking each other's process id. `uac_spawn` uses `ShellExecuteEx` "runas" directly. No MSBuild step, resource or extra signing in CI, and `cargo check` of the app works without a built helper.
