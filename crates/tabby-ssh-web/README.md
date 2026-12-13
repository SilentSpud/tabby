# tabby-ssh-web

The desktop SSH client for the browser build ([tabby-web](https://github.com/SilentSpud/tabby-web)): russh compiled to
WebAssembly. It answers the same `ssh_*`, `sftp_*` and `stream_*` commands as `crates/tabby-ssh` does over Tauri IPC,
so the russh shim (`plugins/tabby-tauri/src/russh`) and the whole tabby-ssh plugin (auth flow, host key prompt, known hosts,
keyboard-interactive and one-time codes, SFTP panel) run unchanged in the browser. tabby-web plugs it in with
`setSSHBackend` from `tabby-ssh`.

The SSH session runs in the page: keys, passwords and plaintext never leave it. Its TCP connection goes through
tabby-web's connection gateway (a WebSocket-to-TCP relay), which only sees the encrypted stream.

## What works in the browser

| Feature | Browser |
| --- | --- |
| Password, public key (keys from the vault), keyboard-interactive, multi-step logins | yes |
| Host key verification against the known hosts in the config | yes |
| Shells, exec, PTY resize, signals, environment | yes |
| SFTP (the panel; downloads and uploads go through the browser) | yes |
| Jump hosts; SOCKS5 and HTTP CONNECT proxies (reached through the gateway) | yes |
| Keepalives, connection timeout | yes (timers are the page's) |
| Agent authentication, agent forwarding, X11 forwarding | no: `unsupported` |
| Local, remote and dynamic port forwards; proxy commands | no: `unsupported` |

The profile editor hides what is unsupported on the web platform. A profile synced from the desktop that uses forwards
connects with a notice that they were skipped; one with a proxy command fails with that reason.

## Layout

- `src/client.rs`: `WebSsh`, the command dispatcher and connection state. Target-independent: the page supplies a
  `Host` (callbacks and gateway sockets).
- `src/channel.rs`: an activated channel, emitting the `tabby-stream` event format the shim reads.
- `src/wasm.rs`: the wasm-bindgen API, `SshWasm` and `SocketSink`.
- `keys.rs`, `algorithms.rs`, `sftp.rs` and `tunnel.rs` are compiled from `crates/tabby-ssh/src` (`#[path]`), so the
  two builds parse keys, pick algorithms and talk SFTP the same way.

It is a workspace of its own, excluded from the root one: it builds russh on `ring` (aws-lc-rs does not build for
`wasm32-unknown-unknown`) with `panic = "abort"`, which must not leak into the desktop build. The algorithm lists are
the desktop's; `algorithms::tests::ts_shim_lists_match` checks that here too.

## Building and testing

```sh
cargo test --manifest-path crates/tabby-ssh-web/Cargo.toml     # against /usr/sbin/sshd and an in-process russh server
cargo clippy --manifest-path crates/tabby-ssh-web/Cargo.toml --all-targets -- -D warnings
cargo clippy --manifest-path crates/tabby-ssh-web/Cargo.toml --target wasm32-unknown-unknown --lib -- -D warnings
```

The WebAssembly build needs the `wasm32-unknown-unknown` target, clang with the wasm32 backend (ring's C code) and
`wasm-bindgen-cli` at the version pinned in `Cargo.toml`. tabby-web's `webapp/scripts/ssh-wasm.mjs` runs it:
`cargo build --release --target wasm32-unknown-unknown`, `wasm-bindgen --target web`, then `wasm-opt -Os`. The result is
about 1.8 MB (700 kB gzipped), loaded on the first SSH connection.

Pages that set a Content Security Policy must allow `'wasm-unsafe-eval'` in `script-src` to compile it.
