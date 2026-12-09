# rust-core notes

Branch `migration/ws-rust-core`. Cargo workspace, `src-tauri` (crate `tabby-app`), `crates/tabby-stream`,
`crates/tabby-pty`, `crates/tabby-system`.

## Deviations from CONTRACTS / Electron (read first)

### Streams and IPC

- **Stream ids are `u32`**, not UUID strings. They are allocated by `StreamRegistry` and shared by
  every stream kind (pty, and later ssh, tcp and serial).
- **`stream_write` comes in two forms.**
  - The fast path is a raw binary body (`invoke('stream_write', bytes, {headers: {'x-stream-id': id}})`).
  - JSON `{id, data: number[] | string}` is also accepted.
  - Tauri may run concurrent invokes out of order, so the TS side should await or serialize writes
    per stream.
- **Stream events** arrive on `onEvent` as `{event, data}`, in this order:
  - `exit` `{code, signal}` (pty), or `error` `{kind, message}`.
  - Then always `closed` last.
  - Late listeners can re-bind with `stream_attach(id, onData, onEvent)`.
- **Command errors are `{kind, message}`.** `kind` is one of: `notFound`, `invalidArgument`,
  `unsupported`, `closed`, `io`, `spawnFailed`, `invalidConfig`, `keychain`, …
- **Extra commands** beyond 2.2:
  - Streams: `stream_exists`, `stream_attach`.
  - pty: `pty_exists`, `pty_get_true_pid`, `pty_get_children`, `pty_graceful_kill`.
  - fs: `fs_rename`, `fs_realpath`.
  - Other: `config_dir`, `fonts_list_detailed`, `uac_available`, `registry_*` (Windows registry,
    replaces `windows-native-registry`).

### pty

- `pty_spawn.env` is the **full** environment, as in node-pty; it is not merged.
- `true_pid` is resolved 2 s after spawn, as in Electron.

### App startup, CLI and deep links

- **`app_ready` returns the bootstrap**, replacing Electron's `start` message:
  - Fields: `{executable, windowID, isMainWindow, userPluginsPath, cli, openPreferences}`; the
    config is read separately (`config_read`).
  - `windowID` is the window *label* (`main`, `window-2`, …).
  - `cli` holds the startup argv for that window.
  - Later invocations (a second instance, a `tabby://` URL) arrive as the event `cli`, with payload
    `{argv, cwd, secondInstance}`.
- **CLI (port of yargs `cli.ts`):**
  - `/k` is normalized to `run`.
  - `recent` also sets `profileNumber`.
  - Unknown `--foo-bar` options become `fooBar`.
  - `--help` and `--version` print to stdout and exit.

### Window events and app commands

- **Backend→window events keep Electron's names:**
  - `host:window-shown`, `host:window-focused`, `host:window-moved` (debounced 250 ms).
  - `host:window-(un)maximized`, `host:window-enter/leave-full-screen`.
  - `host:window-close-request`: the close button was intercepted. The frontend answers with
    `window_close`.
  - `host:became-main-window`, `host:display-metrics-changed`, `host:preferences-menu` (macOS),
    `host:config-change` (sent to the *other* windows after `config_write`).
- **App and window commands** (in `src-tauri/src/commands.rs`):
  - `app_ready`, `app_new_window(hidden?)`, `app_register_global_hotkey(specs) -> failed[]`, `app_quit`.
  - `window_close`, `window_set_vibrancy(enabled, kind?)`, `window_set_disable_vibrancy_while_dragging`,
    `window_set_dark_mode`.
  - `window_set_progress(value)`: a value below 0 clears it.
  - `window_flash`, `window_bring_to_front`.
  - `docking_dock`, `docking_get_screens`, `docking_reposition`.
  - Everything else (minimize, bounds, title, always-on-top) should use `@tauri-apps/api/window`.

### Docking, shells and window state

- **`appearance.dockScreen` ids are monitor names** (Electron used numeric display ids). An unknown
  id falls back to the screen under the cursor, then the first screen.
- **`shells_detect` returns icon keys**, not SVG strings:
  - Examples: `wsl:ubuntu`, `vs2022`, `fas fa-terminal`.
  - The frontend maps the keys to assets.
- **Window state** is handled by `tauri-plugin-window-state`, in its default file. Electron's
  `window-state.json` is not migrated.

### Not ported

- `appearance.opacity`.
- macOS traffic-light position.
- Touch Bar.
- Dock menu.
- Windows title-bar-overlay colour (`window-set-window-controls-color`).
- The error dialog on startup failure: errors are printed and logged instead.

### Platform specifics

- **Linux `hacks.disableGPU`** sets `WEBKIT_DISABLE_COMPOSITING_MODE=1`.
- **Windows `electronFlags`** are passed to WebView2 as browser arguments. They are ignored on other
  platforms.
- **UAC:** `UAC.exe` is not bundled yet; packaging (CI) must add it next to the exe.
- **Windows installer:** NSIS `currentUser`; the install path differs from electron-builder's.
- **Deep links:** `tabby://` is registered at runtime on Linux and Windows, in release builds only.
  On macOS it comes from the bundle.

### Build settings

- **Updater:** placeholder endpoint and pubkey in `tauri.conf.json`. `createUpdaterArtifacts` is
  `false`.
- **Dev builds** load `devUrl` (`http://localhost:1420`). Build with `--features custom-protocol`
  (or use `tauri build`) to serve `frontend/dist`.

## Shared files touched

- Root `Cargo.toml` (new workspace) and `Cargo.lock`.
- `.gitignore`: added `/target` and `src-tauri/gen/schemas`.

## Done and verified

- **tabby-stream** (26 tests):
  - Registry, `StreamOutput` (64 KiB / 16 ms coalescing, UTF-8 boundary splitting with a 500 ms tail
    flush) and credit flow control (4 MiB / 1 MiB).
  - `StreamBackend` trait, `CommandSet` / `command_set!` / `CommandRouter`.
  - Includes a mock-IPC test of the raw-body `stream_write` path.
- **tabby-pty** (10 tests): spawn, I/O, resize, exit codes, cwd, children, graceful kill, and
  12 MiB of output under backpressure.
- **tabby-system** (35 tests, plus 2 opt-in keychain tests):
  - Paths: Electron `userData`, portable `data/`, `TABBY_CONFIG_DIRECTORY`, legacy `terminus`
    migration.
  - Config: atomic write that keeps permissions, `.backup`.
  - keytar naming per OS.
  - Fonts.
  - Shell providers, with Windows/WSL/MSYS/Cygwin/VS logic tested against a fake registry.
  - fs, process, OS info.
- **tabby-app** (21 tests):
  - CLI parser parity cases and `tabby://` URL parsing.
  - Dock-bounds math.
  - Accelerator mapping: checked against the `global-hotkey` 0.8 parser.
  - Plasma version gate.
  - Router contains every contract command once.
- **Commands pass on Linux:**
  - `cargo build -p tabby-app`, `cargo test --workspace` and `cargo clippy --workspace --all-targets`
    (0 warnings).
  - `cargo check --target x86_64-pc-windows-gnu` passes for tabby-stream, tabby-pty and tabby-system.
    That target found and fixed a sysinfo 0.40 API mismatch in the non-Linux code.
- **Smoke test under `xvfb-run` + `dbus-run-session`**, with a placeholder `frontend/dist/index.html`:
  - The app starts, and `app_ready`, `shells_detect`, `os_info` and `config_write` all work from the
    webview.
  - A second instance (`tabby open /tmp`) exits 0, and the first window receives the `cli` event.
  - `tabby://run?command=htop` is delivered exactly once.

## How to test

```sh
CARGO_BUILD_JOBS=6 cargo test --workspace
CARGO_BUILD_JOBS=6 cargo clippy --workspace --all-targets
# GUI smoke test (needs frontend/dist/index.html; the dist folder is git-ignored)
cargo build -p tabby-app --features custom-protocol
XDG_CONFIG_HOME=$(mktemp -d) xvfb-run -a dbus-run-session -- ./target/debug/tabby --debug
# keytar interop: needs gnome-keyring + libsecret on Linux, npm installs keytar into a temp dir
scripts/test-keychain-compat.sh
```

## Left / not verified

- **Keychain interop** has not been run here: gnome-keyring isn't installed on this machine.
  `scripts/test-keychain-compat.sh` is written but has not been run. On macOS and Windows,
  keytar-compatible naming is implemented but untested.
- **tabby-app on Windows** (vibrancy, `electronFlags`, registry, UAC) was not compiled. A cross check
  of the app crate needs a mingw C compiler, because `ring` comes in through the updater.
  tabby-app on macOS (menu, dock visibility, vibrancy) was not compiled either.
- **Tray, global hotkey, docking and vibrancy** are implemented but were only exercised in unit
  tests. They need a real desktop to verify.
- **A `tabby://` URL that starts the app on macOS** goes through `on_open_url`. If the first window
  hasn't loaded yet, the `cli` event may arrive before the frontend listens.
- **Registration points**: uncomment one line each in `src-tauri/Cargo.toml` and in
  `src-tauri/src/lib.rs` `router()`, for tabby-ssh, tabby-net, tabby-serial, tabby-plugins and
  tabby-dragout. Each crate exposes `pub fn command_set<R: Runtime>() -> tabby_stream::CommandSet<R>`.
  If a crate needs state, add `.manage(...)` next to the others in `run()`.
- **Sentry** (`--features sentry`, `SENTRY_DSN`) is off by default. With the feature it builds and
  lints clean, but it has not been exercised.
