# gaps notes

Branch `migration/ws-gaps`, based on `migration/tauri-solid` at `08154f84` (deadcode sweep merged).
Scope: Electron behaviour the port lost, found by the deadcode sweep as Rust commands nothing
called (`../sweeps/deadcode.md` R12, R14, R15, R16). Each fix follows the old implementation
(`git show master:app/lib/window.ts`, `tabby-electron/src/...`). No Rust changed: the commands
already matched Electron; the frontend did not call them.

## Deviations (read first)

- **`disableVibrancyWhileDragging` is Windows-only**, as in Electron: the old window only acted
  when the effect was fluent/acrylic (`isFluentVibrancy`, never set on macOS). The task said
  "Windows/macOS"; on macOS it stays a no-op, as it was in Electron.
- **Windows vibrancy now goes through `window_set_vibrancy`** (the Rust port of Electron's
  `window-set-vibrancy`) instead of the JS `setEffects`. Needed for the dragging hack (the app
  shell must know the current effect to turn it off and back on) and it also makes the Windows 11
  "re-apply acrylic on focus change" use the current setting rather than the one from startup.
  macOS keeps `setEffects(UnderWindowBackground)`; Linux keeps no effect. Values are only sent when
  they change, so an unrelated config save no longer clears and re-applies acrylic.
- **Dark mode goes through `window_set_dark_mode`** (Electron's `window-set-dark-mode`) instead of
  the JS `setTheme`. On Linux this also runs the GTK theme fallback from the final workstream when
  the mode changes at runtime; on Windows the native theme now follows the system again, as in
  Electron and as `windows::set_dark_mode` documents (the JS call used to force it there).
- **`TauriHostWindow.bringToFront` uses `tauriIPC.invoke`** (not `invoke` from
  `@tauri-apps/api/core`), so the probes can observe the call; `__TAURI_INTERNALS__.invoke` is
  read-only in the real app.

## Done and verified

### 1. Close prompt names the running process (R12)

- `plugins/tabby-tauri/src/backend.ts`: `TauriPtyStream.getChildProcesses()` calls `pty_get_children`
  (`{pid,ppid,command,arguments?}`, children of the true pid, like Electron's
  `getChildProcesses`); `hasChildren()` calls `pty_has_children`. Before, the list came from
  `pty_has_children` (a boolean), so `TerminalTabComponent.canClose()` asked
  `"" is still running. Close?` and `getCurrentProcess()` (activity notifications, the
  "process name" commands) had no name.
- The rest of the chain was already as in Electron: `TerminalTabComponent.canClose()` (Kill /
  Cancel), `SplitTabComponent.canClose()`, `AppService.closeTab(tab, true)` and
  `closeWindow()` → `closeAllTabs()` on the window manager's close (`onCloseRequested`).
  Local tabs never had a `warnOnClose` setting (that is SSH's, unchanged).
- Tests: node `plugins/tabby-tauri/test/backend.test.ts` (command, names, boolean fallback); vitest
  `plugins/tabby-local/src/components/terminalTab.test.ts` (no prompt when idle; message names the
  process; Kill/Cancel).
- **Real app**: polish section `close` (new, in the default list):
  idle shell closes without a prompt; `sleep 300` is listed by name; closing the tab asks
  `"sleep" is still running. Close?` (native dialog), Escape keeps tab and process; Alt+F4 through
  openbox asks the same, Escape keeps the window; Kill closes the tab and the process ends; Alt+F4
  + Kill closes the window, the app exits and the process ends. All PASS. Screenshots:
  `../screenshots/gaps/close-tab-prompt.png`, `close-window-prompt.png`.
- app-shell e2e: the boot probe (`TABBY_BOOT_PROBE_SHELL=1`) opens a PTY running `sleep` and
  asserts `hasChildren` and one child named `sleep` with a pid. PASS.

### 2. CLI / second instance / URL raise the window (R14)

- `TauriHostWindow.bringToFront()` invokes `window_bring_to_front` (`windows::present`: unminimize,
  show, focus, plus docked styles for the quake window and the tray's show/hide state), as
  Electron's `window-bring-to-front` did (restore + present). The JS show/unminimize/focus is the
  fallback if the command fails. Callers were already in place: `TauriHostAppService` for every
  second-instance / `tabby://` event, the `open`/`run`/`profile`/`recent`/`quickConnect`/`paste`
  CLI handlers, notification clicks.
- The app shell's `handle_second_instance` already presents every window first (Electron's
  `presentAllWindows`), so a second instance raised the window before; what was lost is the
  frontend path (`bringToFront()` from a handler or a notification click didn't apply docked
  styles or update the tray).
- Tests: vitest `plugins/tabby-tauri/src/windowController.test.ts` (command used; fallback).
- **Real app** (openbox): polish `cli` gains: window minimized → second instance `open /tmp` →
  un-minimized and focused, and `window_bring_to_front` was called; `bringToFront()` restores a
  minimized and a hidden window and focuses it. All PASS. app-shell e2e (no WM):
  `TABBY_BOOT_PROBE_CLI_HIDE=1` hides the window before the second instance and the URL; both
  bring it back (visible, not minimized) and `window_bring_to_front` is called twice. PASS.

### 3. `hacks.disableVibrancyWhileDragging` (R15)

- `TauriWindowController.updateVibrancy()` (tabby-tauri `index.ts`): on Windows sends
  `window_set_vibrancy({enabled, kind})` and
  `window_set_disable_vibrancy_while_dragging({value})` with
  `value = fluent-capable build && hacks.disableVibrancyWhileDragging` (Electron: hostApp sent
  `true` on those builds and the window ANDed it with the setting). The app shell
  (`vibrancy::on_bounds_change`, unchanged) then drops acrylic while the window moves/resizes and
  puts it back 50 ms after the last move.
- Tests: vitest `windowController.test.ts`: Windows sends both commands and no JS effects; no
  resend on an unrelated config change; turning it off is forwarded; a pre-fluent build sends
  `false`; macOS/Linux keep JS effects and send nothing for the hack.
- **Not run on Windows** (no Windows machine or MSVC toolchain here); the Rust side was already
  there and is unchanged.

### 4. Dark mode through the app shell (R16)

- `updateDarkMode()` invokes `window_set_dark_mode({mode})` when the mode changes (see
  deviations). Covered by `windowController.test.ts`; on Linux the app-shell e2e and the polish
  runs start in dark mode through it (`GTK theme "Yaru" is not installed; using Adwaita` logged,
  native dialog dark in the screenshots).

## Left (from the sweep reports)

- R13 `pty_graceful_kill` vs the JS timer in `plugins/tabby-local/src/session.ts`: duplicate, no lost
  behaviour; a refactor choice.
- R17 `window_set_progress`, `window_flash`, `docking_*`, `serial_update`: the JS Window API
  versions do the same (progress, attention, docking geometry in `dockGeometry.ts`); dropping
  either side needs a CONTRACTS change.
- T20 sidebar `TODO(migration)`: the editor picker's start folder / filters and `.lnk`
  resolution, learning the "Open with" choice on Windows, `fs.watch` (polling stands in), and
  moving a file inside the SFTP panel by dragging while it is also dragged out. Each needs a new
  Backend API (dialog options, process output, fs watch, combined native+HTML drag); larger than
  this task.
- P16 (`translate.instant` with a template literal): the same in the Electron app, not a lost
  behaviour.

## How to test

```sh
bun install
bun run typecheck && bun run lint && bun run test && bun run check:commands
CARGO_BUILD_JOBS=6 cargo clippy --workspace --all-targets -- -D warnings
bash plugins/tabby-tauri/e2e/app-shell.sh                     # builds frontend + app, xvfb
python3 frontend/scripts/polish/run.py close cli      # needs the build from above
```

Results on this branch: typecheck clean; lint 0 errors (54 existing warnings); vitest, node unit,
ssh-term and `cargo test --workspace` green; clippy clean; `check:commands` OK (115 of 124 app
commands used, was 110); app-shell e2e PASS; polish `close` 9/9 and `cli` 17/17 PASS.

## Shared files touched

None of the listed shared files. `frontend/src/bootProbe.ts`, `frontend/src/polishProbe.ts`
(`h.tauri()`), `frontend/scripts/polish/{sections,sec_app}.py`, `plugins/tabby-tauri/e2e/app-shell.sh`.
Nothing in stream/terminal-output code.
