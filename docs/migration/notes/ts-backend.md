# ts-backend notes

Branch `migration/ws-ts-backend`, based on `migration/tauri-solid`. TypeScript only.

## Deviations and assumptions (read first)

Contract additions and changes (`plugins/tabby-core/src/api/backend.ts`):

- **PTY restore uses a token.** `PtyStream.restoreToken: string` and `StreamsAPI.restorePty(token)`.
  Electron passes its PTY UUID; Tauri passes `String(streamId)`, which it checks with
  `stream_exists({id})` and re-attaches with `stream_attach({id, onData, onEvent})`. Both commands
  exist in rust-core's work in progress.
- **`fs_write_file` sends a raw body.** The path, append flag and mode go in the headers
  `x-path` (URI-encoded), `x-append` and `x-mode` (octal) (renamed by core-api to match rust-core). `fs_read_file` takes `{path, offset?, length?}`.
- **`env_vars({refresh?})`.** `refresh: true` rebuilds the Windows environment from the registry.
  This replaces tabby-local's `windowsRefreshEnvironment` code; the Electron copy now lives in
  `tabby-electron/src/environment.ts`.
- **`pty_has_children`** may return either a boolean or a list of `{pid, ppid, command}`.
- **TCP** follows rust-io:
  - `tcp_listen({host, port, protocol: 'tcp'|'socks5', onConnection})` returns `{listenerId, host, port}`.
  - Connections are accepted with `tcp_accept({pendingId, onData, onEvent})` or dropped with `tcp_reject({pendingId})`.
  - `tcp_connect` also takes `{path}` for Unix sockets.
- **`FileStat` has no `isSocket`.** tabby-ssh treats "neither a file nor a directory" as an agent socket.
  The Windows agent-pipe check accepts an `EBUSY` error, `kind === 'busy'` or `os error 231`;
  the error kind needs agreeing with rust-core.
- **`ProcessAPI.uacSpawn`** is a detached spawn in TS, but rust-core's `uac_spawn` is a PTY spawn.
  `TauriUACService` uses neither: it runs the bundled `UAC.exe` helper as the PTY command, like
  Electron does. It also calls `uac_available`.

Commands tabby-tauri calls that are not in CONTRACTS 2.2. App-shell owners need to add them; the frontend ignores failures.

- `window_set_opacity({opacity})` and `window_set_traffic_light_position({x, y})`: Tauri 2 has no JS API for either.
- `app_set_dock_menu({items: [{id, label}]})`. Clicks come back as the `dock-menu-click` event, `{id}`.
- `app_set_jump_list({categories: [{name, items: [{title, args}]}]})`.
- `drag_out_start({paths})`, used by tabby-better-sidebar.
- `registry_get_key`, `registry_create_key`, `registry_set_value` and `registry_delete_key` (already in tabby-system), plus `uac_available`.
- `plugin:webview|internal_toggle_devtools`, used for "open devtools" in debug builds.

Events the app shell is expected to emit:

- `cli` with `{argv: string[], cwd}`, from the single-instance plugin. `argv[0]` is the executable.
- `host:preferences-menu`, from the macOS app menu.
- `host:became-main-window`.

The frontend itself broadcasts `host:config-change` with `{source: windowLabel}`.

The first window's CLI comes from `plugin-cli` `getMatches()`. The CLI config needs the Tabby
subcommands; see `cliMatchesToArgv` in `plugins/tabby-tauri/src/cli.ts`. That launch uses the home directory
as cwd because there is no `cwd` command. Deep links use plugin-deep-link `getCurrent()` and `onOpenUrl`.

Window labels: the first window is `main`. Windows created by "New window" are `main-<timestamp>`
and need `core:webview:allow-create-webview-window` in the capabilities. Only the `main` window
registers the global hotkey and docks.

Behaviour changes:

- **Message boxes:** plugin-dialog has at most three buttons. The default button and the cancel button are always kept; extra buttons are dropped.
- **Log file:** `<dataDir|configDir>/log.txt`, appended through the Backend once a second. It starts over above 5 MiB instead of rotating.
- **Window controls colour:** Electron's WCO colour does not apply. Tabby draws its own controls (`supportsWindowControls = true`).
- **Vibrancy:** uses `setEffects`. macOS gets `UnderWindowBackground`; on Windows `fluent` maps to Acrylic and `blur` to Blur.
- **`PlatformService.isProcessRunning`** always returns false (no process list command), and `exec` doesn't wait for the process to exit.
- **Serial:** a baud-rate change reopens the port, since there is no reconfigure command.
  `serialport-binding-webserialapi` is no longer used; `WebBackend.openSerial` throws not-supported.
- **Hyper colour schemes** (`tabby-electron/src/colorSchemes.ts`) are not ported to tabby-tauri.
- **tabby-better-sidebar:**
  - The drag-out HTTP server, the drop locator and `electronRemote` are gone, replaced by native `drag_out_start`. A file dragged out is copied; it can't also be moved within the panel on the same drag.
  - The custom download route is gone; downloads use the normal Tabby path.
  - Editor-picker features that needed a child process's output were dropped.
  - Pasting files from the OS clipboard needs clipboard file formats that Tauri lacks.
  - Remote edit checks the file's mtime by polling.
- **`plugin-manager`** always treats tabby-tauri as enabled.

Shared files edited (small, additive):

- `package.json`: the `test:unit` glob gained `tauri` and `local`.
- `scripts/test-hooks.mjs`: the tabby-core stub re-exports the real bytes, hostInfo, paths, api/backend and utfSplitter modules; the electron stub gained `sendSync`, `on`, `off` and `emit`.
- `scripts/vars.mjs`: a new `tauriPlugins` list, included in `allPackages` but not in `builtinPlugins`, so Electron never packages it.

## Done and verified

- **`Backend` and `BackendStream`** (with `BackendError`) in tabby-core, covering every command group:
  - streams: pty, tcp (connect, listen with accept/reject), serial
  - config, keychain, system, fs, process and plugins.
- **Helpers in tabby-core:** `bytes.ts`, `hostInfo.ts` (replaces `process.platform`, `os.release` and the home directory) and `paths.ts` (posix/win32/host path functions in pure JS).
- **Vault on WebCrypto.** PBKDF2-SHA512 with 100k iterations, AES-256-CBC, the same on-disk format. Round-trip tests run against fixtures generated by the Node implementation (`plugins/tabby-core/test/fixtures/vault-node-crypto.json`). Later replaced by vault format 2 (Argon2id + AES-256-GCM); format 1 is still read and upgraded on save.
- **Async platform APIs:** `readClipboard`, `HostWindowService.isMaximized()` plus a cached `maximized`, and `retrieveFile` returning `Uint8Array`. All callers are updated.
- **Node removed outside tabby-electron:**
  - Buffer is gone from tabby-core, terminal, ssh, local, serial, telnet, settings, plugin-manager, linkifier, auto-sudo-password, web-demo and better-sidebar.
  - There is no `fs`, `path`, `os` or `crypto` use left.
  - The only Node use left is `net` in `plugins/tabby-ssh/src/session/{forwards,ssh,socketChannel,x11}.ts`, which belongs to the russh/net agents.
- **Sessions on `BackendStream`:**
  - tabby-local PTY: acks after `emitOutput`; SIGTERM, then SIGKILL after 500 ms.
  - tabby-serial and tabby-telnet sessions.
- **`TauriBackend`:**
  - Output and events are buffered until the first subscriber.
  - Acks are coalesced per microtask and sent after the consumer has handled the data.
  - Raw-body `stream_write`.
- **Tauri services:**
  - host app (CLI, deep links, new window, config broadcast), host window, platform (clipboard, dialogs, menus, chunked file transfers, opener), file provider, log, updater (plugin plus GitHub fallback), docking, dock menu/jump list, global hotkey.
  - shells (from `shells_detect` with icons), path drop, SFTP and terminal context menus, SSH importers and key locator, shell integration, UAC.
  - Config and hotkey providers.
- **`ElectronBackend`** (wrapping the existing Node code and `pty:*` IPC, TCP/serial on Node streams) and **`WebBackend`** (connector config and sockets, everything else not-supported).
- **Checks:**
  - `tsc --noEmit` is clean for all 16 frontend packages.
  - `npm run test:unit` passes 176/176; `npm run test:ssh-term` passes 31/31.
  - `npm run build` (typings plus all webpack bundles, tabby-tauri included) succeeds.

## How to test

```
npx yarn@1.22.22 install --ignore-scripts
npm run test:unit
npm run test:ssh-term
node_modules/.bin/tsc --noEmit -p plugins/tabby-tauri/tsconfig.json   # any package
npm run build      # needs `yarn` on PATH
```

TauriBackend tests (mocked invoke and Channel) are in `plugins/tabby-tauri/test/backend.test.ts`. Vault tests are in `plugins/tabby-core/test/vault.test.ts`.

## What's left

- Nothing has been run inside a real Tauri shell or Electron window. The bundles build and the unit tests pass.
- `plugins/tabby-ssh/src/session/forwards.ts` (with socksv5), `x11.ts` and `socketChannel.ts` still use `net`. Port them to `backend.streams.openTcp` / `listenTcp` (the socks5 protocol) once russh lands.
- The `cli` event, the dock menu, jump list, opacity and traffic-light commands, and the CLI plugin config all need app-shell counterparts.
- The DI swap (CONTRACTS 3.3) isn't done; services keep their Angular decorators.
- `listFonts` and the config-path code are duplicated between `tabby-electron/src/backend.ts` and the Electron platform service.
- More than three message-box buttons would need an in-app dialog.
