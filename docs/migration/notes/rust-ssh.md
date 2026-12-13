# rust-ssh: notes

Branch `migration/ws-rust-ssh`. Scope: `crates/tabby-ssh` (russh 0.66 + russh-sftp 4 Tauri
plugin), `plugins/tabby-tauri/src/russh/` (the npm `russh` API over it), and the switch of
`plugins/tabby-ssh/src` to that shim.

## Deviations from CONTRACTS.md (read first)

1. **Commands are plugin commands.** `crates/tabby-ssh` is a Tauri plugin (`tabby_ssh::init()`), so
   JS calls `invoke('plugin:tabby-ssh|ssh_connect', ...)`. Command names are the
   `ssh_*` / `sftp_*` names from 2.3. The app needs one line,
   `.plugin(tabby_ssh::init())`, plus the `tabby-ssh:default` permission in its capability file.
   I did not edit `src-tauri` because it isn't on this branch.
2. **`ssh_stream_*` instead of `stream_*`.** `tabby-stream` (rust-core) didn't exist yet. Channels
   implement a local trait, `tabby_ssh::stream::ByteStream` (write / resize / eof / close / ack),
   behind `ssh_stream_write|ack|eof|resize|close`. Semantics follow 2.1: raw write body with
   `x-stream-id` or a `{id, data}` fallback, 4 MiB / 1 MiB credit, 64 KiB coalescing. To move
   over, implement tabby-stream's trait for `SshChannel` / `IoStream` and register the streams
   in its registry. In TS only the command names in `stream.ts` change.
3. **Stream events carry `position`.** Every `onEvent` message has `position`: the number of
   `onData` bytes sent before it. The two IPC channels aren't ordered relative to each other, so
   without this, `eof` / `exit` / `closed` can overtake the last output. The shim holds each
   event back until it has received that many bytes. tabby-stream should adopt this.
   Extra events: `eof` and `extendedData {ext, data: base64}` (stderr). `exit` also carries
   `coreDumped` and `errorMessage`.
4. **Errors in TS are plain `Error`s, not `BackendError`.** The `.kind` is kept, and the message
   is unchanged, so `err.toString()` gives `Error: <message>`, as with npm russh. Tabby
   matches on these strings: `Unable to request X11`, `Keys(KeyIsEncrypted)` and
   `Keys(SshKey(Crypto))` (wrong passphrase). All three are reproduced and tested.
5. **Native forwarding and bridging helpers (extras).** Node `net` / `socksv5` aren't available
   in the webview. The plugin adds `ssh_forward_start` / `ssh_forward_stop`, which run local
   (`-L`) and dynamic SOCKS5 (`-D`) listeners natively, and `ssh_channel_bridge`, which
   connects a pending server-opened channel to tcp / unix / the local agent inside Rust.
   `ssh_channel_drop` rejects a pending channel. Pending server-opened channels expire after
   60 s if nothing claims them.
6. **Host key and other callbacks.** `hostKey {requestId, key}` is answered with
   `ssh_reply(clientId, requestId, payload: boolean)`. Keyboard-interactive stays
   request/response (`ssh_auth_keyboard_interactive_start|respond`), as in npm russh, so
   it doesn't need `ssh_reply`. Incoming forwarded, X11 and agent channels arrive as events
   carrying a pending channel id.

## Done and verified

- **Rust plugin** (`crates/tabby-ssh`), 56 commands, covering:
  - Connection: connect over socket, proxy command, jump host (a direct-tcpip channel of
    another client), SOCKS5 proxy and HTTP CONNECT proxy; connection timeout (paused once
    key exchange starts); keepalive.
  - Algorithms: preferred lists (unknown names dropped; `ext-info-c` and strict-kex always
    kept); `ssh_supported_algorithms`.
  - Callbacks and events: host key callback, banner, disconnect reason.
  - Auth: none, password, public key (RSA uses the best `rsa-sha2-*` hash; optional explicit
    hash), encrypted keys, agent (unix socket including abstract `@`, Windows named pipe,
    Pageant) with an optional identity filter, keyboard-interactive.
  - Session channels: pty, shell, exec, subsystem, env (returns whether the server accepted),
    window change, signal, X11 request, agent forwarding request; stdout / stderr / eof / exit.
  - Forwards: remote (`tcpip-forward`, including port 0 → actual port), cancel, direct-tcpip,
    local and dynamic forwards, bridges.
  - SFTP: readdir, stat / lstat (full metadata), open / read / write / flush / close, mkdir,
    rmdir, unlink, rename, chmod, readlink, symlink, realpath, and a closed event.
  - Key helpers: `ssh_key_parse` / `ssh_key_free`, `ssh_public_key_parse`,
    `ssh_is_pageant_running`, `ssh_agent_identities` (lists the agent's keys, never signs).
- **Tests: `cargo test -p tabby-ssh`, 47 passing.**
  - 19 unit tests.
  - 28 integration tests against a real `/usr/sbin/sshd`, started per test as non-root on a
    random port with generated host and user keys (`tests/common/mod.rs`):
    - `ssh.rs`: auth (ed25519, RSA, encrypted key with right / wrong / missing passphrase,
      agent, agent identity, rejected host key), exec with stderr and exit status, stdin to
      EOF, shell + pty + env + resize, backpressure, local close, agent stream, agent
      forwarding, X11 forwarding, disconnect, the server going away, connection timeout,
      keepalive / algorithms.
    - `forward.rs`: direct-tcpip, local and dynamic forwards, remote forward (bridged,
      activated, dropped), fixed-port remote forward, jump host, proxy command (`nc`),
      SOCKS5 and HTTP proxies.
    - `sftp.rs`: every SFTP operation with a 1 MiB round trip, closed on disconnect.
  - Tests skip themselves if `/usr/sbin/sshd` is missing.
  - **Not covered by integration tests: password and keyboard-interactive *success*.** A
    non-root sshd can't check passwords without PAM / root, so only their failure paths
    (`PasswordAuthentication no` → `remainingMethods`) run.
- **`cargo clippy -p tabby-ssh --all-targets -- -D warnings`: clean.** `cargo build`: OK.
- **TS shim** (`plugins/tabby-tauri/src/russh/`):
  - Same class, method and type names as npm russh 0.1.38 (`index.d.ts`, `channel.d.ts`,
    `sftp.d.ts`, `agent.d.ts`, `native.d.ts`).
  - Behaviour kept:
    - Channel output is buffered until the first subscription (`ChannelEventBuffer`).
    - `NewChannel.take()` works only once.
    - `Destructible` is honoured.
    - `banner$` is an `AsyncSubject`.
    - `disconnect$` completes everything.
    - `parsePublicKey`, `isPageantRunning` and `getSupported*` are synchronous.
      `parsePublicKey` hashes in pure TS; `isPageantRunning` answers from a cache that
      `refreshPageantRunning()` fills.
    - `KeyPair` frees the Rust key via `FinalizationRegistry`.
  - Extras:
    - `Channel`: `exit$`, `error$`, `requestEnv`, `requestSubsystem`, `signal`.
    - `NewSshChannel`: `bridge`, `drop`.
    - `AuthenticatedSSHClient`: `startForward` / `stopForward` / `forward$`.
    - `SFTP`: `lstat`, `symlink(target, linkPath)`, `realpath`.
    - Constants: `OPEN_EXCLUSIVE`, `setBackend`.
    - `listAgentIdentities(spec)`, for picking a profile's agent key.
  - 20 unit tests with a mocked plugin (`plugins/tabby-tauri/test/`), and `tsc` with
    `strict` + `isolatedModules`: both pass.
- **tabby-ssh switched.** `plugins/tabby-ssh/src/russh.ts` re-exports the shim by relative path; bare
  `russh` and `tabby-*` imports are webpack externals. `session/*.ts`, `algorithms.ts` and
  `components/sshTab.component.ts` import it. Running `tsc -p tabby-ssh` adds no new errors,
  so Tabby's real usage now typechecks against the shim. Before, `russh` didn't resolve, so
  it was `any`. Agent forwarding (`SSHAgentStream`) works unchanged.
- **tabby-better-sidebar** has no `russh` imports (comments only). The stat bug that
  `remoteEntry.ts` works around is fixed: `stat()` now returns uid / permissions / mtime.

## Not switched (non-mechanical): what's left

These parts of `plugins/tabby-ssh/src/session/ssh.ts` still use Node APIs. The ts-backend /
ui-connections porting should replace them:

- **Remote forward handling** (`tcpChannelOpen$` → `net.Socket`): use
  `event.channel.take().bridge({kind:'tcp', host, port})`, or `.drop()` for unknown ports.
- **X11** (`x11ChannelOpen$` → `X11Socket`): use
  `bridge({kind:'unix', path:'/tmp/.X11-unix/X<n>'})` or `{kind:'tcp', host, port: 6000+n}`.
- **Local / dynamic forwards** (`forwards.ts`, `net.Server` + `@luminati-io/socksv5`): use
  `startForward(bindHost, bindPort, {kind:'local', targetHost, targetPort} | {kind:'dynamic'})`,
  `forward$` for logging, and `stopForward`.
- **Other Node APIs** (outside russh; ts-backend's Platform / fs work):
  - `mz/fs` key file reads, `crypto`, `process.env.DISPLAY`.
  - Key files are read in TS and passed as text to `KeyPair.parse`.

## How to test

```sh
CARGO_BUILD_JOBS=6 cargo test -p tabby-ssh        # needs /usr/sbin/sshd, ssh-keygen, ssh-agent; nc optional
CARGO_BUILD_JOBS=6 cargo clippy -p tabby-ssh --all-targets -- -D warnings
cd tabby-tauri && npx yarn@1.22.22 install --ignore-scripts && npx tsc -p . && \
  node --import ../scripts/test-register.mjs --test "test/*.test.ts"
```

`algorithms::tests::ts_shim_lists_match` fails, printing the expected object, if
`plugins/tabby-tauri/src/russh/supportedAlgorithms.ts` drifts from russh's lists.

## Known limitations

- Backpressure: russh delivers all channel data through one session loop. If one channel
  goes unacked past 4 MiB, the whole connection stalls. To reduce the risk, the shim acks
  output as soon as it arrives, even before anyone subscribes, which matches npm russh's
  unbounded buffering.
- `Channel.close()` is final locally: `closed` fires immediately, because OpenSSH doesn't
  confirm CLOSE while the child process is still running.
- Pageant and named-pipe agents compile only on Windows and haven't been run (no Windows
  machine here).
- `ssh_reply` ignores `clientId`; request ids are unique across clients.

## Shared files touched

- `Cargo.toml` (new workspace root: `members = ["crates/*"]`). rust-core will probably add the
  same file. Keep one and merge the `members` lists.
- `Cargo.lock`.
- `.gitignore` (`/target`).
- New `plugins/tabby-tauri/package.json`, `tsconfig.json` and `yarn.lock`. ts-backend shares
  `plugins/tabby-tauri/`; I only added `src/russh/` and `test/russh*.ts`. Merge `package.json`
  dependencies: `@tauri-apps/api`, `rxjs`, plus dev `typescript` and `@types/node`.
- New `plugins/tabby-ssh/src/russh.ts`, and the import lines of 7 tabby-ssh files.
