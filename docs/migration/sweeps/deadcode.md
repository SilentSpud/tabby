# Sweep: deadcode

Branch `migration/ws-sweep-deadcode`. Scope: remove what nothing uses, proven by tools and tests.

## Method

- **TS**: `bunx knip@5` with a config that names the real entry points (`frontend/src/entry.tsx`, each
  package's `src/index.ts`, `plugins/tabby-tauri/src/integrations.ts` (dynamically imported by `entry.tsx`
  through a relative path knip cannot follow), every `*.test.*`, `test/`, `scripts/`, `e2e/`). For
  each reported export, a whole-repo text search (tests that transpile sources in a `vm`, Python
  probes and scripts read names as text). Then `tsc --noUnusedLocals` (on in `tsconfig.base.json`)
  after dropping `export`, to find what is dead outright.
- **Rust**: `cargo machete --with-metadata` (no nightly `cargo-udeps` installed); the registered app
  commands (`tests::print_registered_commands`) diffed against `check:commands --verbose` (what TS
  invokes), then a text search for each leftover name in TS, tests, probes and CONTRACTS; clippy
  `-D warnings` after each removal to surface what became dead. Every `#[allow(dead_code|unused)]`
  and `cfg` target reviewed.
- **Repo**: every file in `scripts/`, `build/`, `extras/`, root dotfiles, CI, probes, stylesheets and
  icon/locale data checked for a referrer (package scripts, CI, `tauri*.conf.json`, other scripts,
  docs). Sidebar translation tables checked with its own `scripts/lint-i18n.js` (script since removed;
  sidebar strings are in `locale/`).

Counts: **59 findings**: 29 fixed, 17 deferred, 13 not an issue (kept or report only).

## Findings

Confidence: H = proven by tool plus search, M = strong evidence, L = judgement.

### Rust

| id | where | what | why it matters | conf. | decision |
|---|---|---|---|---|---|
| R1 | `crates/tabby-{dragout,pty,serial}/Cargo.toml` | `log` dependency never used | build time, lockfile noise | H | fixed (a5f59d79) |
| R2 | `crates/tabby-pty/Cargo.toml` | `serde_json` unused | same | H | fixed (a5f59d79) |
| R3 | `crates/tabby-ssh/Cargo.toml` | `sha2`, `thiserror` unused | same | H | fixed (a5f59d79) |
| R4 | `crates/tabby-stream/Cargo.toml` | `thiserror` unused | same | H | fixed (a5f59d79) |
| R5 | `src-tauri/Cargo.toml:66` | machete: `objc2-foundation` (macOS) unused | probably needed to enable the `NSGeometry` types used through `objc2-app-kit`; cannot build macOS here | L | deferred (needs a macOS build to prove) |
| R6 | `src-tauri/Cargo.toml:19` | machete: `tauri-build` unused | used by `build.rs` (machete false positive) | H | not an issue |
| R7 | `crates/tabby-system/src/commands.rs` | `fonts_list_detailed`, `fs_rename`, `fs_realpath` commands (+ `fs::rename`, `fs::realpath`) never invoked | IPC surface, dead code | H | fixed (ea270ac5) |
| R8 | `crates/tabby-system/src/commands.rs` | `registry_get_value`, `registry_list_subkeys`, `registry_delete_value` (+ `registry::win::delete_value`) never invoked; the Windows shell integration uses `registry_get_key/create_key/set_value/delete_key` | IPC surface (a registry writer nobody needs) | H | fixed (ea270ac5); Windows not compiled here (no MSVC toolchain), helpers kept are still used |
| R9 | `crates/tabby-pty/src/commands.rs` | `pty_get_true_pid`, `pty_exists` never invoked (true pid still drives cwd/children internally) | IPC surface | H | fixed (ea270ac5) |
| R10 | `crates/tabby-ssh/src/commands.rs` | `ssh_supported_algorithms` (TS ships the generated list, kept in sync by `algorithms::tests::ts_shim_lists_match`), `ssh_public_key_parse` (TS parses itself) | IPC surface | H | fixed (ea270ac5); `keys::parse_public_key` stays, the ssh integration tests use it |
| R11 | `src-tauri/src/commands.rs`, `windows.rs`, `state.rs` | `window_close`, `AppState.closing`, the `host:window-close-request` event: the frontend closes with `onCloseRequested` + `destroy()`, so `closing` was never filled | dead protocol; behaviour unchanged (close was always prevented and handed to the frontend) | H | fixed (ea270ac5) |
| R12 | `crates/tabby-pty/src/commands.rs:75` | `pty_get_children` never invoked, but `TauriPtyStream.getChildProcesses()` (`plugins/tabby-tauri/src/backend.ts:252`) calls `pty_has_children` and returns nameless entries, so the "still running" prompt and `getCurrentProcess()` have no process name | a feature gap, not dead code | H | deferred: wire it (behaviour fix, refactor/owner); **fixed in gaps** (`../notes/gaps.md`) |
| R13 | `crates/tabby-pty/src/commands.rs:84` | `pty_graceful_kill` never invoked; `plugins/tabby-local/src/session.ts` reimplements it with a JS timer | duplicate implementation | H | deferred (refactor: pick one) |
| R14 | `src-tauri/src/commands.rs:158` | `window_bring_to_front` never invoked; `TauriHostWindow` does not override `HostWindowService.bringToFront()` (a no-op), so CLI `open`/`run` do not raise the window | feature gap | H | deferred: wire it (behaviour fix); **fixed in gaps** (`../notes/gaps.md`) |
| R15 | `src-tauri/src/commands.rs:115` | `window_set_disable_vibrancy_while_dragging` never invoked although `hacks.disableVibrancyWhileDragging` is a setting (`plugins/tabby-core/src/configDefaults.yaml:58`) | setting has no effect | H | deferred: wire it (behaviour fix); **fixed in gaps** (`../notes/gaps.md`) |
| R16 | `src-tauri/src/commands.rs:124` | `window_set_dark_mode` never invoked; `plugins/tabby-tauri/src/index.ts:191` uses JS `setTheme`, which skips the Linux GTK theme step the Rust path does at startup | possible runtime theme mismatch of native menus | M | deferred (owner of the final workstream's GTK fix); **fixed in gaps** |
| R17 | `src-tauri/src/commands.rs:109-170`, `crates/tabby-serial/src/commands.rs:61` | `window_set_vibrancy`, `window_set_progress`, `window_flash`, `docking_*`, `serial_update` never invoked | named in CONTRACTS 2.2 | H | deferred (contract-listed; drop with a CONTRACTS change) |
| R18 | `crates/tabby-ssh/tests/common/mod.rs:3` | `#![allow(dead_code)]` | shared helper module of several test binaries, each uses a subset | H | not an issue |
| R19 | `src-tauri/src/errors.rs:30-49`, `Cargo.toml:26` | `sentry` feature never enabled by CI | opt-in crash reporting, a product decision | M | deferred (owner) |
| R20 | `crates/tabby-ssh/src/agent.rs:79` | `cfg(any(linux, android))` | harmless, matches upstream socket code | H | not an issue |

### TypeScript

| id | where | what | why it matters | conf. | decision |
|---|---|---|---|---|---|
| T1 | `plugins/tabby-core/src/solid.ts` | re-export shim "for imports that still name it"; nothing imports it | migration leftover; guide pointed at it | H | fixed (cdb7f306), SOLID_PORTING updated |
| T2 | `plugins/tabby-better-sidebar/src/osClipboard.ts` | Electron clipboard reader (`window.require('electron')`), its parsers, `copiedCount`, and the Windows multi-file notice in `sftpBrowser.component.ts` that only it could trigger; `scripts/test-os-clipboard.js` | unreachable in Tauri and the browser | H | fixed (0527fc2d); remaining helpers tested in `osClipboard.test.ts` |
| T3 | root `package.json` | `@solidjs/testing-library`, `@testing-library/dom` never imported | install size | H | fixed (1b8c5d86) |
| T4 | `frontend/package.json` | `@kobalte/core`, `@solid-primitives/i18n`, `solid-sonner` not imported by the frontend; tabby-core declares the same versions | duplicate manifest entries | H | fixed (1b8c5d86) |
| T5 | knip | `bootstrap` (tabby-core), `js-yaml` (tabby-tauri), `typedoc` (root) "unused" | used from SCSS, `sshImporters.ts` (via integrations) and `build-docs.mjs` | H | not an issue (knip false positives) |
| T6 | 53 files (list in 5aaa70bf) | exports nothing imports and no package index re-exports (so plugins cannot see them) | API surface noise | H | fixed (5aaa70bf): `export` dropped |
| T7 | `frontend/src/boot/backend.ts` | `BrowserBootBackend`, `resolveBootBackend`, `__TABBY_DEV_PLUGINS__` | dead since `platform/browser.ts` has its own backend | H | fixed (5aaa70bf) |
| T8 | `frontend/src/boot/importMap.ts` | `SHARED_SPECIFIERS` never read | dead documentation constant | H | fixed (5aaa70bf) |
| T9 | `plugins/tabby-ssh/src/components/*.component.tsx` | six private `@deprecated *Component` aliases no index re-exports | dead | H | fixed (5aaa70bf); exported aliases (`KeyboardInteractiveAuthComponent`, `SSHProfileSettingsComponent`, serial/telnet ones) kept as plugin API |
| T10 | `plugins/tabby-better-sidebar/src/hostCompat.ts` | `hasIdentityMismatch` | dead | H | fixed (5aaa70bf) |
| T11 | `plugins/tabby-tauri/src/backend.ts`, `russh/backend.ts` | `STREAM_ID_HEADER` re-exports | dead | H | fixed (5aaa70bf) |
| T12 | `plugins/tabby-core/src/services/hotkeys.service.ts`, `plugins/tabby-settings/src/services/configSync.service.ts` | `PartialHotkeyMatch`, `User` types unused anywhere | dead | H | fixed (9477aba1) |
| T13 | 87 other exported types (mostly component `*Props`) | used in their own file only | dropping `export` is churn with no gain and collides with the refactor sweep | M | not an issue (left) |
| T14 | `plugins/tabby-tauri/src/russh/*` | knip: `SshKeyPair`, `SshChannel`, `refreshPageantRunning` re-exports unused | the shim mirrors the npm `russh` API (CONTRACTS 2.3) | H | not an issue (kept) |
| T15 | `isPathInside`, sidebar hotkey names, `PLUGIN_BLACKLIST` (plugin manager) | flagged by knip | read by `vm`-based tests / `lint-i18n.js`, or used locally | H | kept |
| T16 | `frontend/src/boot/loader.ts` | "`@angular/*` host-provided list" | no such list exists any more; Angular-era plugins fail with a clear "not a definePlugin() result" error | H | not an issue |
| T17 | `frontend/src/boot/blacklist.ts:32` | `tabby-electron` in `BUILTIN_ONLY_PLUGINS` | keeps an old npm copy from loading | H | not an issue (keep) |
| T18 | `plugins/tabby-tauri/src/index.ts`, `integrations*.ts`, `frontend/src/builtins.ts`, `frontend/vite.config.ts`, `russh/keys.ts` | comments describing migration states that are over (packages "still on Angular", `.ts`/`.tsx` pairs, a removed command) | misleading | H | fixed (c3037491) |
| T19 | `plugins/tabby-better-sidebar/src/i18n/*.ts` | 9 dead keys per table (Electron editor picker, drop-delivery notices) per `scripts/lint-i18n.js` | bundled source, not Crowdin | H | fixed (57865d00) |
| T20 | `plugins/tabby-better-sidebar/src/zone.ts`, `editorLauncher.service.ts:90,160`, `sftpRemoteEdit.ts:124`, `nativeDragOut.ts:11` | NgZone shim and `TODO(migration)` notes | live code paths with documented gaps | M | deferred (refactor: zone shim; owner: gaps) |
| T21 | knip "unlisted dependencies" | packages import `tabby-core`, `solid-js`, `solid-sonner` (sidebar) without declaring them | manifest hygiene, not dead code | H | deferred (refactor) |

### Repository

| id | where | what | why it matters | conf. | decision |
|---|---|---|---|---|---|
| P1 | `build/windows/signtool.exe` | 300 KB binary nothing invokes (`scripts/sign-windows.mjs` uses smctl) | repo weight, unexplained binary | H | fixed (b661ab1d) |
| P2 | `build/windows/squirrel.gif` | Electron Squirrel installer art; NSIS bundle doesn't use it | dead asset | H | fixed (b661ab1d) |
| P3 | `plugins/tabby-core/src/theme.vars.scss` | Bootstrap 4 variables, imported nowhere | dead stylesheet | H | fixed (b661ab1d) |
| P4 | `.env` | commented-out `TABBY_CONFIG_DIRECTORY`; nothing loads `.env` | confusing | H | fixed (b661ab1d) |
| P5 | `theme.new.scss` `uib-tab-heading`, `tabBody.component.scss` `.ps-content`, `sidebarTree.component.scss` `.cdk-drag-animating` | rules for elements/classes nothing renders | dead CSS | H | fixed (b661ab1d) |
| P6 | `.gitignore` | `build/files.wxs`, `*.wixpdb`, `.travis.ssh.key` | Electron/Travis leftovers | H | fixed (b661ab1d) |
| P7 | `frontend/src/styles/global.scss:144` `.hover-reveal-parent`, `theme.new.scss` `.btn-lg`, `.input-group-addon`, `.list-group-flush`, `.nav-justified` | no first-party user | global theme classes a plugin may use | M | deferred (plugin-facing CSS) |
| P8 | `scripts/publish-plugins.mjs` (+ `vars.getVersion`, `allPackages`) | not in CI or package scripts | manual typings publishing tool for plugin authors | M | deferred (release owner) |
| P9 | `scripts/electron-bridge-feed.mjs`, `scripts/test-keychain-compat.sh` | not in CI | documented manual tools (TESTING.md, keychain.rs) | H | not an issue |
| P10 | `scripts/generate-icon-metadata.mjs` | not referenced | regenerates `plugins/tabby-core/src/icons.json` (used by `plugins/tabby-settings/src/components/icons.ts`) | H | kept (manual tool) |
| P11 | `build/icons/icon.svg`, `Icon-MacOS-512x512@2x.png` | not in the Tauri icon list | source art | L | deferred (owner) |
| P12 | `build/test/*` | manual NSIS hook fixture | tests the current `installer-hooks.nsh` | M | kept |
| P13 | `frontend/src/settingsProbe.ts` (`TABBY_SETTINGS_PROBE_TOUR`), `frontend/scripts/polish/explore.py` | not run by `realAppProbes.sh` | manual screenshot tour / REPL helper, not duplicated by any probe | M | deferred (owner; no probe supersedes them) |
| P14 | `.github/stale.yml` | config of the Probot stale app | depends on whether the app is installed | L | deferred (owner) |
| P15 | `locale/*.po` | the template has 0 unused keys; `de-DE.po`/`zh-CN.po` keep 21 msgids no longer in it | translators' call: `bun run i18n:update` marks them obsolete | H | report only |
| P16 | `plugins/tabby-tauri/src/services/platform.service.ts:157` | `translate.instant` with a template literal, so the string is never extracted or translated | i18n bug | H | deferred (not deadcode) |
| P17 | `docs/migration/CONTRACTS.md`, `PLAN.md`, `WAVE2B_BRIEF.md`, `WORKER_RULES.md`, `STATUS.md` log | describe mid-migration states | migration history | M | deferred (coordinator's documents) |
| P18 | `docs/migration/SOLID_PORTING.md:31,39-41,61` | pointed at `solid.ts`, Angular tsconfig excludes, npm commands | HACKING points plugin authors at it | H | fixed (cdb7f306) |

## Verification

On the branch after the last change, merged with `origin/migration/tauri-solid` (incl. the security
and refactor sweeps):

- `bun run typecheck` clean; `bun run lint` 0 errors (warnings all pre-existing `solid/*`).
- vitest 237, unit 213, ssh-term 31, `cargo test --workspace` green. (One run before the merge had
  a timing failure in `widgets.test.tsx` / `plugin.test.ts` while a release build was running;
  green on rerun.)
- `cargo clippy --workspace --all-targets -- -D warnings` clean; `cargo machete` clean apart from R5/R6.
- `bun run check:commands`: OK, 110 app commands used, 124 registered (135 before; the 11 removed in
  R7 to R11 had no caller).
- Before the final merge: `bun run build`, `tauri build --bundles deb,appimage`, `build:web`,
  `build:demo`, then `frontend/scripts/realAppProbes.sh`: all 12 PASS (both bundle probes, boot,
  terminal, sidebar 1+2, connections, app-shell, polish harness, tabby-web e2e, demo e2e, tauri e2e).
  After the merge: `plugins/tabby-tauri/e2e/app-shell.sh` (debug build, boot probe included) PASS.
- Window close (R11): closing was never allowed by `AppState.closing` (nothing called
  `window_close`), so `CloseRequested` was always prevented and handed to the frontend; the new code
  does exactly that without the unused event.

## Second pass (`chore/dead-code`)

From a later review. Same columns; ids take a `D` prefix.

| id | where | what | why it matters | conf. | decision |
|---|---|---|---|---|---|
| D1 | `crates/tabby-dragout/`, `crates/tabby-system/src/clipboard.rs` | `drag_out_start` and `clipboard_read_files` (+ `arboard`), orphaned when SFTP left the sidebar; the polish probe's SFTP and clipboard steps and `cliphold.py` | IPC surface, a crate and a dependency tree | H | fixed (31d04339) |
| D2 | `plugins/tabby-sidebar/src/transfersRegistry.service.ts`, `transfers.component.tsx` | `handover` state, `HANDOVER_*`, `handsOver`; only drag-out set it | dead state machine branch, 2 strings × 4 tables | H | fixed (b0964ce0) |
| D3 | `configDefaults.yaml`, `tabby-terminal/src/config.ts`, `windowSettingsTab.component.tsx` | `enableExperimentalFeatures`, `terminal.searchRegexAlwaysEnabled`, `hacks.disableTouchBar` (and its toggle) never read | a setting that does nothing | H | fixed (fc50a67d); old configs keep the keys, unread |
| D4 | `plugins/tabby-sidebar/src/zone.ts` | `ChangeZone.runOutsideAngular` has no caller | dead API | H | fixed (1d7b9b33) |
| D5 | `plugins/tabby-sidebar/src/components/settingsTab.component.css` | `.two-columns`, `.full-row` | no element has them | H | fixed (ad87f6ff) |
| D6 | `plugins/tabby-sidebar/scripts/lint-i18n.js`, `src/i18n/*.ts` | the lint read `TABLES`' type annotation, found 0 tables and checked nothing; `'Manage this workspace'` dead | a silent check | H | fixed (eee02f20); it now reports 8 untranslated `sidebarTree.*` strings per table (deferred: that file is being reworked) |
| D7 | root `Cargo.toml` | `[workspace.dependencies] thiserror` unused; `workspace.package.repository` warned as unused | lint noise | H | fixed (33006a06): caption buttons inherit `repository` |
| D8 | `plugins/tabby-{serial,telnet}/package.json` | `tabby-settings` peer, never imported | manifest hygiene | H | fixed (b3d8f6ad) |
| D9 | `plugins/tabby-{ssh,serial,telnet}/src/profiles.ts` | used the `@deprecated *ProfileSettingsComponent` aliases | internal use of deprecated names | H | fixed (0ad20fd4); the aliases stay, but no package index re-exports them, so plugins cannot reach them either |
| D10 | `plugins/tabby-core/src/services/hotkeys.service.ts:126-129` | `matchedHotkey.emit()` / `key.next()` reach no observer: both `subscribe`s are replaced to go to `hotkey$` / `keyEvent$` | dead forwarding, not a behaviour bug (subscribers still get every value) | H | report only |
| D11 | `crates/tabby-stream/src/lib.rs:19` | doc comment still lists `dragout` | stale comment | H | deferred (terminal pipeline owner) |
| D12 | `plugins/tabby-local/src/session.ts:115`, `terminalSettingsTab.component.tsx:274` | "Use bundled ConPTY" (`terminal.useConPTY`) is sent as `useConptyDll`, which `pty_spawn` ignores; it still switches the Home/End sequences in `terminalTab.component.ts` | a setting that half works | H | report only (product decision) |
| D13 | `src-tauri/src/commands.rs` | R13/R17 commands still unreached | see R13/R17 | H | kept |
