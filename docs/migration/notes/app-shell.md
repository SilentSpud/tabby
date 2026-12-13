# app-shell notes

Branch `migration/ws-app-shell`, based on `migration/tauri-solid` at `0f573f47`. Scope: the
app-shell gaps left by rust-core, ts-backend, core-api, stream-unify and ui-core.

## Decisions and deviations (read first)

- **Rust commands instead of more JS plugins.** The TS side no longer imports
  `@tauri-apps/plugin-cli`, `-os`, `-process` or `-deep-link`. None of them is registered, and
  their packages were removed from `plugins/tabby-tauri/package.json`:
  - Startup CLI comes from `app_ready().cli`.
  - Later CLI arrives as the `cli` event.
  - OS facts come from `os_info`/`app_info`.
  - Relaunch is `app_relaunch`.
  - Deep links arrive through the `cli` event.
  - `deep-link:default` was dropped from the capabilities. The Rust plugin still handles
    `tabby://` (single-instance argv on Linux and Windows, `on_open_url` on macOS).
- **CLI payload.** `cli` events and `app_ready().cli` carry `{argv, cwd, secondInstance}`:
  - `argv` is the argv object Rust already parsed (`cli.rs` / `url_handler.rs`), not a string
    array. ts-backend's notes assumed a string array.
  - `normalizeCLIEvent` (`plugins/tabby-tauri/src/cli.ts`) accepts both forms.
  - Rust sends the event to one window, the last one, as Electron did. So every window now
    listens, not only the main one.
  - `cliMatchesToArgv` (plugin-cli) is gone.
- **Startup `tabby://` URLs** (`tabby tabby://run?...` as the first instance) are parsed the
  same way as second-instance ones: `cli::parse_args_or_url`. Before, they became a plain
  positional.
- **`run` arguments.** The Rust parser treats flags after `run` as Tabby flags (`run htop -d`
  gives `command: ["htop"], debug: true`), as rust-core's tests say. Use `run -- htop -d`. The
  TS fallback parser keeps everything after `run`.
- **UAC: one design.** (Superseded on 2026-12-12: elevated tabs now run through the app's own
  executable, `tabby --uac-host`, and `UAC.exe` is gone. See `crates/tabby-pty/src/elevated.rs`.)
  At the time, elevated tabs worked as in Electron: `TauriUACService` patches the session
  so `pty_spawn` runs `UAC.exe <command> <args>`.
  - The helper path comes from Rust: `app_info().uacHelperPath`, resolved with the same lookup as
    `uac_available`.
  - `uac_spawn({command, args, cwd})` is now the detached elevated spawn behind
    `ProcessAPI.uacSpawn`, matching CONTRACTS 2.2. Before, it was a second PTY-spawn variant
    with a different signature.
  - `app_info` also gained `resourcesDir` and `dataDir`, which TS `AppInfo` already declared.
  - tabby-system no longer depends on tabby-pty.
  - **Wave 3 packaging:** `UAC.exe` must be bundled as a resource at `extras/UAC.exe`
    (`uac_helper_candidates`). Without it, `uac_available` is false.
- **New windows** use `app_new_window` (Rust labels, docking, pending CLI) instead of creating a
  `WebviewWindow` in TS. That also needed no `core:webview:allow-create-webview-window`.
- **macOS Preferences with no window open** creates a window, and `app_ready` returns
  `openPreferences: true`. `TauriHostAppService.emitReady` then opens the settings. Electron
  sent `host:preferences-menu` after creating the window.
- **`open_path` instead of opener `openPath`.** `PlatformService.openPath`, confirmed
  app-specific URLs in `openExternal`, and SFTP "Edit locally" use `open_path` (tabby-system).
  The opener plugin's path and URL scope would have needed widening. `openUrl` (http, https,
  mailto, tel) and `revealItemInDir` stay on the opener plugin.
- **Error kind:** `invalidArgs` became `invalidArgument` in tabby-plugins, and also in
  tabby-dragout, which had the same kind.
- **CONTRACTS.md 2.2:** the window and process rows now list these commands.

## Commands added (src-tauri)

| Command | Linux | macOS | Windows |
|---|---|---|---|
| `window_set_opacity({opacity})` | `gtk_widget_set_opacity` (visible only with a compositor) | `NSWindow.alphaValue` | `WS_EX_LAYERED` + `SetLayeredWindowAttributes`; the style is removed again at 1.0 |
| `window_set_traffic_light_position({x,y})` | no-op | buttons moved like tao's `inset_traffic_lights`, re-applied on resize and focus | no-op |
| `app_set_dock_menu({items:[{id,label}]})` | no-op | muda menu returned from an `applicationDockMenu:` method added to tao's app delegate; clicks reach `on_menu_event` as `dock-menu:<id>` and are emitted as `dock-menu-click {id}` to the main window (a new window if none) | no-op |
| `app_set_jump_list({categories:[{name,items:[{title,args}]}]})` | no-op | no-op | `ICustomDestinationList` with `IShellLinkW` tasks running the exe with `args`; categories the user removed are skipped |
| `app_relaunch()` | `AppHandle::restart()` | same | same |

- Code lives in `src-tauri/src/platform/{mod,macos,windows}.rs`.
- `macos.rs` and `windows.rs` use only objc2, muda and windows, with no Tauri types, so
  `scripts/check-platform-modules.sh` can type-check and clippy them for their targets from
  Linux.
- Tauri 2.13 has a builder-only `traffic_light_position`. Setting it would make tao re-apply the
  builder value on every `drawRect:`, which would undo runtime changes, so it isn't set.

## Command and permission check

`scripts/check-commands.mjs` (`npm run check:commands`):

1. **App commands.** It extracts the command names from `plugins/tabby-*/src` and `frontend/src`. This
   covers `invoke(`, `call(ipc, ...)`, `this.call(`, `this.registry(` and similar calls with
   snake_case strings.
   - It compares them with the router's names, which it gets from the ignored Rust test
     `tests::print_registered_commands` (`--commands <file>` skips cargo).
   - tabby-electron is skipped.
2. **Plugins.** It checks that every `@tauri-apps/plugin-*` import and every `'plugin:x|y'`
   string has its plugin registered in `src-tauri/src/lib.rs`.
3. **Capabilities.** It estimates which plugin commands each TS file reaches, from the
   `@tauri-apps/*` dist JS:
   - top-level functions it imports and calls
   - class methods it calls
   - one to three levels of helper calls

   It then checks those commands against the capabilities, expanded with the generated
   `src-tauri/gen/schemas/acl-manifests.json`. That file exists after `cargo build -p tabby-app`.

Current result: 110 app commands used, all registered (133 in the app), and 46 plugin commands
reached, all allowed. Taking `app_relaunch` out of the registered list makes the check fail and
name both call sites.

## Done and verified

- `cargo build -p tabby-app`, `cargo test --workspace` and
  `cargo clippy --workspace --all-targets -- -D warnings` pass.
  - New Rust tests: `urls_win_over_arguments`, `opacity_is_clamped`,
    `payloads_match_the_frontend`.
  - The router test lists the new commands.
- `scripts/check-platform-modules.sh` passes: clippy with `-D warnings` for
  `aarch64-apple-darwin` and `x86_64-pc-windows-msvc`.
- `node scripts/check-commands.mjs` passes.
- `cd tabby-tauri && npm test`: 74 pass, including the new `normalizeCLIEvent` tests.
- `npm run test:unit`: 214/214. `frontend`: `npx tsc -p . --noEmit` is clean, and
  `npx vitest run` passes 131/131.
- **Real binary, Linux, xvfb + dbus: `plugins/tabby-tauri/e2e/app-shell.sh`** passes. It builds the
  frontend and the app, then:
  - `tabby open /tmp` reaches the frontend as the startup CLI event:
    `directory: /tmp`, `secondInstance: false`.
  - `cd /var && tabby run -- htop -d` exits 0. The running window gets `run`,
    `command: ["htop","-d"]`, `cwd: /var`, `secondInstance: true`.
  - `tabby 'tabby://profile?profileName=Probe%20Profile'` exits 0. The window gets `profile`,
    `profileName: "Probe Profile"`.
  - Each of these commands returns `ok`: `window_set_opacity` 0.8 and 1,
    `window_set_traffic_light_position`, `app_set_dock_menu`, `app_set_jump_list`.
  - `app_relaunch`: the relaunched process passes the boot probe (`relaunched: true`). The
    single-instance lock is released in time.
- The boot probe (`frontend/src/bootProbe.ts`) is extended additively:
  - `TABBY_BOOT_PROBE_SHELL`, `TABBY_BOOT_PROBE_CLI_WAIT` and `TABBY_BOOT_PROBE_RELAUNCH`.
  - The report gains `shell`, `cli` and `relaunched`.
  - `TauriHostAppService.cliEvent$` replays dispatched CLI events.
- `plugins/tabby-tauri/e2e/run.sh` (stream-unify) passes. It failed 3 times out of 3 under load: the
  PTY check called `stream_end` after the shell had already exited. The test now calls `end`
  before writing.

## Shared files touched

- `frontend/src/bootProbe.ts`: additive probe options.
- Root `package.json`: the `check:commands` script.
- `plugins/tabby-core/src/api/backend.ts`: `AppInfo.uacHelperPath`.
- `plugins/tabby-tauri/e2e/streams.ts`: the `end` ordering fix.
- `docs/migration/CONTRACTS.md`: the window and process rows.
- `Cargo.lock`: gtk, objc2, objc2-app-kit, objc2-foundation, muda and windows as target deps of
  tabby-app. They are versions Tauri already uses.

## How to test

```sh
CARGO_BUILD_JOBS=6 cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
scripts/check-platform-modules.sh          # needs the aarch64-apple-darwin and x86_64-pc-windows-msvc targets
node scripts/check-commands.mjs --verbose
(cd tabby-tauri && npm test) && npm run test:unit
plugins/tabby-tauri/e2e/app-shell.sh               # builds frontend/dist + app; xvfb-run, dbus-run-session
```

Use absolute paths for `XDG_CONFIG_HOME`/`XDG_DATA_HOME` in manual runs. A relative path is
ignored, and the app then writes to the real `~/.config/tabby` and `~/.local/share/org.tabby`.

## Left

- **Not run on macOS or Windows.**
  - The platform modules type-check for those targets. The full app crate does not
    cross-compile here: ring and objc2-exception-helper need the macOS SDK or a Windows C
    toolchain.
  - Still to check by hand:
    - macOS: dock menu clicks, traffic-light position after resize, full screen and title
      changes, `alphaValue`, Preferences with no window.
    - Windows: the jump list (also with an AppUserModelID set), layered opacity together with
      WebView2 transparency and acrylic.
- **Linux opacity** needs a compositor. It is invisible under xvfb, where only the command
  result was checked.
- The `cli` event goes to the last window. A second instance with no windows (macOS) opens a
  window, and `LastCLIHandler` then opens another, the same as Electron.
- `open`, `run` and `paste` handlers live in tabby-local and tabby-terminal, which aren't in
  the Solid built-ins yet. The e2e checks the dispatched events, not the tabs they open.
- **Wave 3:** bundle `UAC.exe` as `extras/UAC.exe`, and decide whether to keep
  `tauri-plugin-notification` and `-window-state` permissions now that no JS uses them.
  - `tauri-plugin-window-state` is used from Rust.
  - `notification:default` is still granted.
