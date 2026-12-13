# rust-io: notes

Branch `migration/ws-rust-io`. Crates: `tabby-io-stream`, `tabby-net`, `tabby-serial`, `tabby-plugins`,
`tabby-dragout`. TS shims: `plugins/tabby-tauri/src/{io,net,serial,plugins,dragout}`.

## Deviations from CONTRACTS.md (read first)

1. **Commands are plugin-namespaced.** Each crate is a Tauri plugin (`tauri::plugin::Builder`). From
   JS, `tcp_connect` is invoked as `plugin:tabby-net|tcp_connect`. The other plugins follow the same
   pattern: `plugin:tabby-serial|…`, `plugin:tabby-plugins|…`, `plugin:tabby-dragout|…` and
   `plugin:tabby-io-stream|…`. The command names themselves are exactly as in the contract. The shims
   build the names with `command(plugin, name)` in `plugins/tabby-tauri/src/io/transport.ts`.
2. **Stand-in for `tabby-stream`.** rust-core owns `crates/tabby-stream`, so `crates/tabby-io-stream`
   provides a minimal local version: `StreamSink` trait, `StreamRegistry`, and the commands
   `stream_write`, `stream_ack`, `stream_end`, `stream_close`, `stream_kill` and `stream_resize`. It is
   shaped so the swap is mechanical: implement `StreamSink` for the tabby-stream channel type, or
   replace the registry. Extras beyond what the contract implies:
   - `stream_end` (half-close).
   - an `end` event.
   - `end`/`closed` events carry `{bytes}`, the total output bytes sent so far. The data `Channel`
     and the event `Channel` are not ordered relative to each other, so the TS side holds back
     end/close until it has received that many bytes.
   - an `on_close` hook.

   Error shape is `{kind, message}`. Binary output goes over `Channel<InvokeResponseBody::Raw>`
   (ArrayBuffer). `stream_write` takes a raw body plus an `x-stream-id` header. Backpressure is
   credit-based: at most 4 MiB unacked, resuming below 1 MiB.
3. **net**:
   - Additions:
     - `tcp_accept(pendingId, onData, onEvent)` and `tcp_reject(pendingId)`: `onConnection` announces
       `{pendingId, remoteAddress, remotePort, targetAddress?, targetPort?}`, and the frontend then
       accepts it as a stream. Pending connections that aren't accepted are dropped after 30 s.
     - `tcp_listen` takes `protocol: "tcp" | "socks5"`. The built-in SOCKS5 server (no auth,
       CONNECT only) replaces `@luminati-io/socksv5` for SSH dynamic forwarding. That dependency is
       removed from `plugins/tabby-ssh/package.json`.
     - `tcp_connect` also accepts `path` (unix socket) and `timeoutMs`.
   - A SOCKS *client* was not needed: tabby-ssh has no SOCKS-client use.
4. **serial**:
   - Adds `serial_update(id, baudRate)`, which `serialTab.component.ts` needs for live baud
     changes.
   - `serial_list` returns
     `{path, manufacturer, serialNumber, product, vendorId, productId, portType}`.
   - 1.5 stop bits and mark/space parity are rejected with `kind: "unsupported"`, because serialport-rs
     can't do them.
   - xon/xoff/xany are applied through termios on unix. On Windows they are ignored apart from what
     serialport-rs offers.
5. **plugins**:
   - The install layout is `<userPluginsDir>/node_modules/<name>`, matching today's layout so existing
     installs are found.
   - `plugin_install` rejects packages whose runtime `dependencies` are not in `bundledDependencies`,
     unless they are host-provided (`HOST_PROVIDED`: tabby-*, @angular/*, rxjs, …), which only warn.
   - Integrity is checked against the registry's SRI `integrity`, falling back to `shasum`.
   - `plugins_search` merges the `tabby-plugin` and `terminus-plugin` keywords and filters the
     blacklist. Ranking stays in TS (`sortPluginsByRelevance`).
   - The scheme URL is `tabby-plugin://localhost/<package>/<path>` on macOS and Linux, and
     `http://tabby-plugin.localhost/<package>/<path>` on Windows (Tauri convention). `pluginUrl()`
     in the shim builds these.
6. **dragout**:
   - `drag_out_start({paths, icon?, mode?})` returns `{result: "dropped" | "cancelled"}`.
   - It uses the `drag` crate directly, pinned to drag-rs git rev `7b5a0ee`. The crates.io 2.1.1
     release uses gtk 0.18, which conflicts with Tauri 2.13's gtk 0.19 (`links = "gdk-3"`).
   - `tauri-plugin-drag` is a thin wrapper over the same crate with the same pin problem, so it isn't
     used.
7. **BackendError** is defined locally in `plugins/tabby-tauri/src/io/transport.ts` (`{kind, message}` →
   `Error` with `.kind` and `.code`). Merge it with rust-core's version when both land.

## Shared files touched

- `Cargo.toml` (new root workspace: `members = ["crates/*"]`). rust-core will likely add `src-tauri`
  as a member.
- `.gitignore`: `+ /target`.
- `plugins/tabby-tauri/` (new package: package.json, tsconfig, test config).
- `plugins/tabby-ssh/package.json` and `yarn.lock`: removed `@luminati-io/socksv5`.

## Done and verified

- Rust, run in this worktree:
  - `cargo build --workspace`.
  - `cargo test --workspace`, all passing:

    | Crate | Tests |
    |---|---|
    | dragout | 3 |
    | io-stream | 7 |
    | net | 8 |
    | plugins | 15 |
    | serial | 6 |

  - `cargo clippy --workspace --all-targets -- -D warnings` is clean.
  - Cross `cargo check` passes for x86_64-pc-windows-msvc and aarch64-apple-darwin on io-stream, net,
    serial and dragout. The plugins crate is blocked by the aws-lc-sys C cross-build, which is
    environmental.
- Tests cover:
  - net:
    - TCP echo, refused connect, and listen/accept/unlisten.
    - Unix socket.
    - SOCKS5 accept, reject, IPv4, IPv6 and an unsupported command.
    - JSON event shapes.
  - serial:
    - Round-trip over a `socat` pty pair.
    - Baud update.
    - Reopen after close.
    - Device disappearing.
  - plugins:
    - Install from local tarball fixtures served by a loopback mock registry (no network).
    - Integrity mismatch, unbundled deps, and blacklisted packages.
    - Malicious tarball entries (`..`, absolute paths, symlinks).
    - Scheme path traversal (encoded `..`, `%2f`, symlink escape), MIME types, HEAD/OPTIONS.
  - dragout: path validation and icon decoding.
- TS:
  - The `tabby-tauri` shim tests pass (17). They run against a Node-backed mock of the plugins.
  - TS 4.9 `tsc --noEmit` passes for tabby-telnet, tabby-ssh, tabby-serial, tabby-plugin-manager and
    tabby-better-sidebar.
  - eslint is clean on all touched packages.
  - `npm run test:ssh-term` gives 31/31.
- Call sites switched:
  - The telnet session, and the ssh socket channel, x11 and forwards (both TCP and SOCKS listeners)
    → `plugins/tabby-tauri/src/net`.
  - tabby-serial (`SerialService.createConnection`) → `plugins/tabby-tauri/src/serial`. The web platform
    still uses WSABinding.
  - The plugin manager's `listAvailable` → `searchPlugins`.
  - Sidebar drag-out → `dragOutStart` when Electron isn't present.

## Not verified

- The native drag on a real display, Windows and macOS (no display here, and no drop target under
  xvfb).
- The Windows serial control-handle path is compile-checked only.
- The switched call sites need the Tauri runtime. They are not exercised end to end until the app
  crate registers the plugins.

## How to test

```sh
CARGO_BUILD_JOBS=6 cargo test --workspace          # needs socat for the serial test
cargo clippy --workspace --all-targets -- -D warnings
cd tabby-tauri && yarn && npm test                 # shim tests against plugins/tabby-tauri/test/mockBackend.ts
npm run test:ssh-term                              # repo root
```

## Left / for integration

- App crate wiring, one line each:
  ```rust
  .plugin(tabby_io_stream::init())
  .plugin(tabby_net::init())
  .plugin(tabby_serial::init())
  .plugin(tabby_plugins::init(user_plugins_dir))
  .plugin(tabby_dragout::init())
  ```
- Capabilities: `tabby-io-stream:default`, `tabby-net:default`, `tabby-serial:default`,
  `tabby-plugins:default` and `tabby-dragout:default`.
- CSP: allow `tabby-plugin:` and `http://tabby-plugin.localhost` for script, style, img and font
  sources.
- Swap `tabby-io-stream` for rust-core's `tabby-stream`. On the TS side, `plugins/tabby-tauri/src/io/stream.ts`
  is the only consumer.
- Remove the sidebar's HTTP/DownloadURL drag server and the Electron `startDrag` path once Electron is
  gone (wave 3).
- `app/lib/pluginManager.ts` (main process) still exists. Its job is now covered by `tabby-plugins`.
  Delete it in wave 3.
- Check drag-out by hand on Linux (X11 and Wayland), macOS and Windows.
