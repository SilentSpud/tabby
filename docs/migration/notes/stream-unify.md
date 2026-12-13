# stream-unify

Branch `migration/ws-stream-unify`, based on `migration/tauri-solid` at `a9ca7404`.

## Decisions

- **One registry.** `tabby-stream`'s `StreamRegistry` holds every byte stream: pty, ssh channels,
  ssh agent, tcp and serial. `tabby-io-stream` is deleted. AsyncRead/AsyncWrite backends (tcp,
  serial, ssh agent) use `tabby_stream::io::spawn_io(reader, writer, sink, IoOptions)`. It waits
  for credit before each read and queues writes in order. Half-close works both ways. `closed` is
  sent only after both halves are dropped and `on_close` has run, so a serial port can be reopened
  straight away.
- **One ordering guarantee: `position`.** Every `StreamEvent` carries `position`, the number of
  bytes sent on the data channel before it. Clients hold an event back until they have received
  that many bytes. `stream_attach` restarts the count. This is documented in CONTRACTS 2.1.
  - The old tabby-io-stream `data.bytes` on `end`/`closed` is gone.
  - The ssh `eof` event is now `end`, shared by every backend.
- **`stream_end(id)`** half-closes the write side. `stream_write` is async and resolves once the
  backend has accepted the bytes. `StreamBackend` gained `write_async` and `end`. The default `end`
  rejects with `unsupported`, as it does for a pty.
- **SSH has no per-channel flow control.** russh adjusts the window as soon as data arrives, and
  `chan.send().await` blocks its session loop (see russh 0.66.1 `client/encrypted.rs`). So SSH
  channels and agent streams register with flow control off. Their pump uses `try_push`, and acks
  are ignored, so one unread channel cannot stall the connection. This is covered by the test
  `unacked_channel_does_not_stall_the_connection`.
  - Channel data, EOF, resize and close go through a per-channel ordered op queue.
  - `ssh_channel_activate` and `ssh_agent_connect` now return the registry stream id.
- **Naming: unprefixed app commands everywhere.** tabby-ssh, tabby-net, tabby-serial,
  tabby-plugins and tabby-dragout are no longer Tauri plugins. Each exports `command_set()`, merged
  into the app's `CommandRouter`. tabby-plugins also exports `setup(builder, dir)` for its state and
  the `tabby-plugin://` scheme. Their `build.rs`, `permissions/` and capability entries are removed;
  app commands are not ACL-restricted.
- **One TS client.** `plugins/tabby-tauri/src/streamClient.ts`:
  - It handles position ordering, writes and `end` serialized until the id is known, deferred
    close, and acks coalesced per microtask.
  - `TauriStream`, `TauriBackend`, the `net` shim and the russh `StreamReceiver` are all built on
    it, over `ipc.ts` (`getIPC`/`setIPC` for the shims).
  - `TauriStream` gained `end()`. The `Backend` interface is unchanged.
- **Error kinds:** `invalidArgs` became `invalidArgument` in tabby-net and tabby-serial.
  tabby-plugins still uses `invalidArgs`.

## Removed dead TS paths

- `src/io/transport.ts` and `src/io/stream.ts`: their second stream client and the
  `plugin:x|y` naming. `io/events.ts` moved to `net/events.ts`.
- `src/serial` (Backend.streams covers it).
- `src/dragout` (the sidebar calls `drag_out_start` directly).
- The plugins shim helpers other than `searchPlugins`. `pluginUrl` duplicated the frontend's
  `pluginFileUrl`.
- `test/serial.test.ts`.

## Bugs found and fixed

- `TauriBackend.fs.writeFile` sent `x-fs-path` / `x-fs-append` / `x-fs-mode` headers, with the
  mode in decimal. tabby-system reads `x-path` / `x-append` / `x-mode`, with the mode in octal.
  The real-app e2e found this. The ts-backend notes still mention `x-fs-*`.
- telnet now treats `end` as connection closed, so it no longer hangs on a server FIN.
- tabby-serial listens for `end` instead of `eof`.

## Shared files touched

- Root `Cargo.toml`: added `tokio-util`.
- `src-tauri/src/lib.rs`: router, managed state and the `tabby_plugins::setup` call. The `.plugin()`
  calls are removed.
- `src-tauri/Cargo.toml` and `src-tauri/capabilities/default.json`.
- tabby-telnet `session.ts` and tabby-serial `api.ts`: one line each.
- Not touched: tabby-core, tabby-pty, `plugins/tabby-tauri/src/services/*`, `plugins/tabby-tauri/src/index.ts`.

## Verified

- `cargo build -p tabby-app`, `cargo test --workspace` (needs sshd and socat) and
  `cargo clippy --workspace --all-targets -- -D warnings` all pass.
- tabby-stream has 37 unit tests, including io tests with a 1 MB TCP echo.
- tabby-net, tabby-serial (socat pty pair) and tabby-ssh against a non-root sshd (ssh, forward and
  sftp) all pass.
- `cd tabby-tauri && npm test`: 72 pass. This includes TauriBackend ordering, `end`, serialized
  writes, failed opens, and TCP echo plus serial over the emulated app (`test/mockBackend.ts`),
  as well as the russh and net shims.
- `npm run test:unit` at the root: 207/208. The one failure is the known
  tabby-auto-sudo-password `ansi-colors` issue.
- `npx tsc -p <pkg> --noEmit` is clean for tabby-tauri, tabby-ssh, tabby-local, tabby-serial,
  tabby-telnet and tabby-plugin-manager, and so is `tsc -p plugins/tabby-tauri/tsconfig.russh.json`.
  This needs `yarn --ignore-scripts` in `app/` and in each package.
- **Real app:** `plugins/tabby-tauri/e2e/run.sh` writes an e2e page to `frontend/dist`, builds with
  `--features custom-protocol`, and runs the app under `xvfb-run`. Through the real IPC it:
  - Round-trips a PTY: input, output, `exit` code 3, and `end` → `unsupported`.
  - Echoes 1 MiB over TCP via the `net` shim and socat, with `end` and `close` at the right
    positions.

## invoke() audit (plugins/tabby-tauri/src, frontend/src, packages)

Every invoked command is registered, except these four, which live in `plugins/tabby-tauri/src/services`
(core-api's scope) and have no Rust command yet:

- `app_set_dock_menu` and `app_set_jump_list`.
- `window_set_opacity` and `window_set_traffic_light_position`.

The TS code also uses the `os`, `process`, `cli` and `global-shortcut` plugin JS APIs, but the
capabilities file has no permission entries for them. Check this when the app boots for real.

## How to test

```sh
CARGO_BUILD_JOBS=6 cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cd tabby-tauri && npm test && cd ..
plugins/tabby-tauri/e2e/run.sh          # needs xvfb-run, dbus-run-session, socat; overwrites frontend/dist
```

Debugging the webview under xvfb: set `WEBKIT_INSPECTOR_HTTP_SERVER=127.0.0.1:<port>`, then list
targets at `http://127.0.0.1:<port>/`. You can drive a target with the WebKit inspector protocol
over `ws://…/socket/1/1/WebPage`, using `Target.sendMessageToTarget` and `Runtime.evaluate`.

## Left

- Change tabby-plugins `invalidArgs` to `invalidArgument`.
- The four missing app-shell commands above.
- Backpressure for SSH has to come from the SSH window, if ever. Today a slow consumer buffers in
  the webview.
