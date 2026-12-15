# final notes

Branch `migration/ws-final`, based on `migration/tauri-solid` at `277ddd38`. Scope: the last open
gaps, then a full verification from a fresh clone and the hand-off (`../TESTING.md`).

## Deviations (read first)

- **CONTRACTS 3.1:** `Backend` gained `http: HttpAPI` (`request({method,url,headers,body,timeoutMs})
  -> {status,statusText,headers,body}`). It is a concrete field defaulting to `fetchHttpAPI`, not
  abstract, so existing backends and test doubles keep compiling; `TauriBackend` overrides it with
  `http_request`. Text bodies only (all callers send JSON).
- **`http_request` lives in tabby-system**, so it is registered through tabby-system's existing
  `command_set` and `src-tauri/src/lib.rs` needed no change.
- **Config sync accepts plain `http://` for loopback hosts** (`localhost`, `127.0.0.0/8`, `[::1]`),
  still HTTPS everywhere else. Loopback can't be intercepted on the network, and it lets a local
  Tabby Web instance (and the mock in the harness) be used without a certificate.
- **Context menus stay native** (as in the Electron app, on every OS). See item 2 below.
- **Serial profiles without a description** are named `Serial: <device>` instead of `Serial`.

## Done and verified

### 1. Config sync blocked by CORS

- `crates/tabby-system/src/http.rs`: `http_request` on reqwest (shared client, system proxy,
  rustls with platform roots, 30 s default timeout). Error statuses resolve; failures reject with
  kind `network`, `timeout` or `invalidArgument` (non-http(s) schemes, bad URL or method).
  4 Rust tests against a local HTTP server on a random port: method/headers/body round trip,
  repeated response headers, 404 and empty 204, bad input, refused connection, timeout.
- `plugins/tabby-core/src/api/backend.ts`: `HttpAPI`, `fetchHttpAPI`; `plugins/tabby-tauri/src/backend.ts`:
  `TauriHttpAPI`. The web flavour keeps the `fetch` default.
- `ConfigSyncService` and the release notes tab use `Backend.http`.
- Tests: node `plugins/tabby-tauri/test/backend.test.ts` (payload, error mapping); vitest
  `plugins/tabby-settings/src/settings.test.tsx` (sync host rule; the service through a stubbed
  `Backend.http`: GET/POST/DELETE, 204, error status).
- **Real app:** `frontend/scripts/polish/syncserver.py` is a mock of the sync API (no CORS headers,
  OPTIONS refused, like api.tabby.sh). The polish `network` section now checks: release notes tab;
  api.tabby.sh answers through `Backend.http` (401 for a bad token, no CORS failure); a plain
  web view `fetch` to the mock still fails (`TypeError: Load failed`, reported); Settings > Config
  sync lists the remote configs and shows the token as valid; upload sends the local config
  without `configSync`; download applies the remote config (font size 21 in the store and file)
  and keeps the sync settings; delete; every request carries the token. All pass.
  Screenshot: `../screenshots/final/config-sync.png`.
- `check:commands` passes and lists `http_request` (plugins/tabby-tauri/src/backend.ts).

### 2. Native context menu light on Linux

- Cause: the app already asks GTK for its dark variant (`window.setTheme` from tabby-tauri sets
  `gtk-application-prefer-dark-theme` through tao). GTK ignores that preference when
  `gtk-theme-name` names a theme that isn't installed: this machine's `/etc/gtk-3.0/settings.ini`
  says `Yaru`, which isn't installed, so GTK fell back to light Adwaita. Reproduced with a
  plain python-gi GTK menu: light with `Yaru` + prefer-dark, dark with `Adwaita` + prefer-dark.
- Fix (`src-tauri/src/platform/linux.rs`, called from `windows::set_dark_mode`): if
  `GTK_THEME` is unset and the configured theme is neither built in nor found in the GTK 3 theme
  folders, switch the app to `Adwaita`. `set_dark_mode` now also sets the theme on Linux at window
  creation (it was macOS-only in Rust; the frontend set it later). Windows keeps following the
  system, as the Electron app did.
- Why native rather than the in-app menu of the web flavour: the Electron app used native menus
  on all OSes (keyboard navigation, menus can leave the window, platform look on macOS and
  Windows). With an installed theme that has a dark variant (Adwaita, Yaru, Breeze...) the GTK
  menu follows light/dark; a theme without one stays light, as with Electron.
- Verified in the real app: dark in dark mode, light with `colorSchemeMode: light`
  (`../screenshots/final/context-menu-dark.png`), terminal context menu checks still pass.
  Rust test for the theme lookup.

### 3. Duplicate shells and many Serial entries in the sidebar

- Causes: `/etc/shells` lists `/bin/X` and `/usr/bin/X` on merged-`/usr` systems, and every
  entry became a profile. The kernel registers `ttyS0`..`ttyS31` (8250 driver) without hardware,
  and serialport-rs lists all of them.
- The Electron app did the same: `tabby-electron/src/shells/posix.ts` mapped every line, and
  `@serialport/bindings-cpp` listed every `ttyS*` from `udevadm info -e` (checked in the cached
  11.0.3 source). So "matching the old app" would keep the bug; the fix removes the noise instead.
- `shells.rs` `posix`: entries whose folder resolves to the same place are dropped after the
  first (`/usr/bin/bash` after `/bin/bash`). Only the folder is resolved, so `sh`, `dash` and
  `rbash` stay separate even where they are links. Test `posix_skips_merged_usr_duplicates`.
- `tabby-serial` `list()`: skips ports whose `/sys/class/tty/<name>/type` is `0` (PORT_UNKNOWN,
  no UART). USB, ACM, Bluetooth and real UARTs are kept. Test `skips_8250_ports_without_a_uart`.
- Real app: the built-in group shows bash, dash, rbash, screen, sh, tmux, User default, and no
  serial entries on this machine (no serial hardware).

### 4. Other open items fixed

- Updater fallback (GitHub releases) reported an update whenever the versions differed; it now
  compares semver (`plugins/tabby-tauri/src/version.ts`, tested).
- `plugins/tabby-better-sidebar/scripts/lint-i18n.js` scanned `.pug` (gone); it now extracts `t('...')`
  from `.tsx` views and skips tests. It reports 36 unused keys (dropped features) and 2 missing
  ("Filter results", "Ungrouped"); translations were left alone (script since removed; sidebar
  strings are in `locale/`).
- `RELEASE_NOTES.md`: the sidebar clipboard paste was listed as removed but w3-polish restored it;
  added the shell/serial, context menu and config sync changes.
- `frontend/scripts/connectionsProbe.sh` accepts `TABBY_BIN` (to run against a release build).

Not fixed (need Windows/macOS or a design decision): the Windows "Open with" editor learning
(needs a captured-output process command, unverifiable here), Electron localStorage migration,
the stray `org.tabby` folders, recovered split titles, WebKitGTK number spinners.

## Fresh-clone verification

Fresh `git clone --branch migration/ws-final` at `3b211ac9` (all code changes; only docs and the
probe runner came after) into an empty directory, on this Ubuntu 26.04 machine,
`CARGO_BUILD_JOBS=6`.

| Step | Result |
|---|---|
| `bun install --frozen-lockfile` | ok |
| `bun run typecheck` | ok |
| `bun run lint` | ok: 0 errors, the 54 reviewed Solid warnings |
| `bun run test` | ok: vitest 219/219, node unit 223/223, ssh-term 31/31, `cargo test --workspace` all ok |
| `bun run build` | ok (typings + `tauri build --no-bundle`, release) |
| `bun run build:web`, `bun run build:demo` | ok |
| `bun run tauri build --bundles deb,appimage` | ok: `Tabby_1.0.0-alpha.1_amd64.deb` (25 MB), `.AppImage` (104 MB) |
| `git status` after all builds | clean |

Real-app probes against that release build (`frontend/scripts/realAppProbes.sh`, added here;
`TABBY_BIN=target/release/tabby` where a script takes a binary):

| Probe | Result |
|---|---|
| `scripts/probe-bundle.sh` on the .deb and the AppImage (boot probe, PTY, config in `~/.config/tabby`) | PASS, PASS |
| Boot probe (`TABBY_BOOT_PROBE`, with `TABBY_BOOT_PROBE_UI=1`) | PASS |
| Terminal probe (`TABBY_TERMINAL_PROBE`, WebGL) | PASS |
| Sidebar probe step 1 and step 2 (restart) | PASS, PASS. The first run failed because my fixture nested Staging inside Prod; re-run with the documented fixture (Prod > Nested, Staging), which the script now writes |
| `frontend/scripts/connectionsProbe.sh` (SSH key auth + host key, SFTP, telnet, serial) | PASS |
| `plugins/tabby-tauri/e2e/app-shell.sh` (CLI, second instance, `tabby://`, window commands, relaunch) | PASS |
| `frontend/scripts/polish/run.py` (all sections, real X input) | PASS: 105 checks, 0 failures |
| `tabby-web/test/e2e/run.sh` | PASS |
| `tabby-web-demo/test/e2e/run.sh` | PASS |
| `plugins/tabby-tauri/e2e/run.sh` (streams; builds its own page into a debug binary) | PASS |

Not run: anything on macOS or Windows, arm64, signing, the updater against a real host (see
`../TESTING.md`).

## Shared files touched

- `crates/tabby-system` (new `http` module, `shells.rs`), `crates/tabby-serial`, `src-tauri/src/platform/{mod,linux}.rs`,
  `src-tauri/src/windows.rs` (`set_dark_mode`), `Cargo.lock` (reqwest/tempfile already in the tree).
- `plugins/tabby-core/src/api/backend.ts`, `plugins/tabby-tauri/{package.json,src/backend.ts,src/version.ts,src/services/updater.service.ts}`,
  `bun.lock` (one line: semver for tabby-tauri).
- `docs/migration/{CONTRACTS,RELEASE_NOTES,STATUS,TESTING}.md`.
- New harness pieces: `frontend/scripts/polish/syncserver.py`, the `network` section of
  `sec_app.py`, `frontend/scripts/realAppProbes.sh`.
