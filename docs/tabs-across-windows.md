# Moving tabs between windows

Upstream requests: Eugeny/tabby#581, #4264, #3870, #10702; upstream PR #11921 ("drag tabs between
windows") and #11999 ("detach by dragging"). Upstream's implementation is Electron-specific (PTYs in
the main process, SSH in the renderer, relayed over `MessagePort`s); none of it ports. This is the
design for the Tauri fork.

## What the user gets

- **Drag a tab out of the tab bar** and release it outside the window: the tab opens in a new
  window at the drop point. Released over another Tabby window: the tab moves there (appended to
  its tabs and selected).
- **Tab context menu → "Move to window"**: "New window" and one entry per other window. This is
  also the way to move tabs where dragging can't reach (Wayland, see below), and from the keyboard.
- Split tabs move as a whole, with every pane.
- Nothing restarts: local shells, SSH sessions and their output keep running; the screen,
  scrollback, alternate screen (vim, htop) and terminal modes come along.
- A tab that can't move live is never silently restarted: the move is refused with a notification
  saying why (see "Which tabs move").

Not in this round: inserting at a given position of the target tab bar (the tab is appended),
dragging a single pane out of a split into another window, the drag preview following the cursor
outside the window, and moving the whole window when its only tab is dragged out.

## Moving parts

```
 source window S                      Rust (src-tauri)                 target window T
 ───────────────                      ────────────────                 ───────────────
 tab.prepareTransfer()
   stream_hold(id) ─────────────────▶ output → hold buffer
   ◀──────────── position P            (returns bytes sent to S)
   wait until P bytes received,
   xterm writes flushed, serialize
 tab_transfer_send(T|new, token) ───▶ store token for T,
                                      emit "tab-transfer" to T  ─────▶ tab_transfer_take()
                                      (or create T, which takes          recoverTab(token)
                                       it once it booted)               stream_attach(id) ─▶ replay
                                                                         hold buffer, then live
                                      ◀───────────────────────────────── tab_transfer_done(ok)
 ◀──── "tab-transfer-result" ok
 transfer.commit(): let go of the
 session without ending it, close tab
```

### 1. Handing a stream over without losing output (`tabby-stream`)

Every terminal session lives in Rust behind a stream id (`tabby-stream`); `stream_attach` already
points a live stream at a new window's channels (used for window reloads). What was missing is the
window of time between the source serializing the terminal and the target attaching: output in that
window went to the source's channel and was lost.

- `stream_hold(id) -> position`: from now on output and events of the stream go into a hold buffer
  instead of the current sink. Returns how many bytes were sent to the current sink, so the source
  knows when it has received and rendered everything that went out before the hold.
- `stream_attach(id, channels)`: if the stream is held, the held output and events are replayed into
  the new sink first, in order, before live output continues. Event `position`s stay consistent
  because the replay counts toward the new sink's byte count.
- The pump sends to the sink and updates the byte count under one lock, so a hold or attach never
  lands between a chunk and its count.
- Flow control: credit isn't reset by a hold, so a PTY producer pauses at `MAX_UNACKED` while held:
  a held PTY buffers at most ~that much. SSH channel streams run without credit (the SSH window is
  the backpressure), so their hold buffer is capped (16 MiB; beyond that the oldest output is
  dropped and logged). A hold lasts as long as the window handoff, normally well under a second.
- If the move fails, the source re-attaches its own channels (`stream_attach` again, after resetting
  its received-byte count) and gets the held output.

### 2. Serializing the tab (tabby-core)

A new hook on `BaseTabComponent`:

```ts
prepareTransfer (): Promise<TabTransfer|null>
interface TabTransfer {
    token: RecoveryToken        // recreates the tab live in the other window
    commit (): Promise<void>    // the other window took over: let go without ending sessions
    cancel (): Promise<void>    // the move failed: carry on as before
}
```

- Default (any tab that isn't a terminal: settings, plugins' tabs): the tab's recovery token;
  nothing to commit or cancel. Tabs without a recovery token return `null` and can't move.
- `BaseTerminalTabComponent`: `null` by default. Terminal tab types opt in.
- `SplitTabComponent`: prepares every pane; if one refuses, the others are cancelled and the split
  refuses. The token is the split's recovery token built from the panes' transfer tokens.
- Recreating uses the existing `TabRecoveryService.recoverTab()` and recovery providers; the token
  carries `liveTransfer: true`, so a provider restores the saved screen as live state.

`TabTransferService` (tabby-core) drives a move: selects the tab (so its terminals are attached and
can serialize), calls `prepareTransfer()`, sends the token through `HostWindowService`, waits for
the result (with a timeout after which it cancels unless the target already took the token), then
commits and removes the tab, or cancels. The receiving side is the same service: it recovers the
token, opens the tab, and reports success once the tab is open, or the error.

### 3. Terminal state

`Frontend.saveState({ live: true })` serializes with the alternate buffer and terminal modes and the
configured scrollback (the 30 s recovery snapshot keeps excluding them, as before). Before
serializing, the source waits until it has received the held position and `Frontend.waitForWrites()`
resolves, so the serialized screen and the replayed output line up byte for byte. The target writes
the state before the first replayed byte (`savedStateIsLive`, no "History restored" banner).

### 4. Window handoff (src-tauri `tab_transfer.rs`)

App commands (not ACL-restricted, like every Tabby command):

- `tab_transfer_windows()`: the other windows (label, title) for the context menu.
- `tab_transfer_window_at()`: the Tabby window under the mouse cursor (`AppHandle::cursor_position`
  and window bounds), or `null`.
- `tab_transfer_send(target|null, token)`: stores the token for the target and notifies it
  (`tab-transfer` event); with no target it creates a window, placed at the cursor, that picks the
  token up once it booted. Returns the transfer id.
- `tab_transfer_take()`: the target's pending tokens; taking one marks it taken.
- `tab_transfer_cancel(id)`: withdraws a token not yet taken (`false` if taken: the source then
  keeps waiting for the result instead of resuming a stream the target is attaching).
- `tab_transfer_done(id, ok, error)`: relays the result to the source (`tab-transfer-result`).

The tokens hold no secrets: profile options as tab recovery stores them, terminal screen contents,
stream and SSH client ids. They stay in memory and never touch disk.

### 5. Which tabs move, and how

| Tab | How |
| --- | --- |
| Local shell | Live: PTY stream held and re-attached (`restoreFromPTYID`, as tab recovery after a reload) |
| SSH | Live, when the connection is this tab's alone (below); otherwise refused |
| Split | Live if every pane can move |
| Settings and other non-terminal tabs | Recreated from their recovery token |
| Telnet, serial, other terminal tabs | Refused for now (their protocol state lives in the page) |

### 6. SSH

The SSH connection lives in Rust (`crates/tabby-ssh`, one client id per connection); the page holds
an `SSHSession` (auth state, port-forward bookkeeping, handlers for server-opened channels) and the
shell channel, which is a `tabby-stream` stream like a PTY.

Handover:

- `ssh_client_hold(clientId)` / `ssh_client_attach(clientId, onEvent)`: the client's event channel
  (disconnect, X11 / agent / forwarded-connection channel opens, native forward events) is held and
  replayed exactly like a stream's.
- The shell channel stream is held and attached like a PTY.
- The token carries the profile, auth user name, the client id, the shell's stream id, whether X11
  was requested, and the port forwards.
- In the target, `SSHSession.adopt()` builds an authenticated session around the existing client id
  (no connect, no auth, no host key prompt) and wires the same handlers as after a fresh login;
  `SSHShellSession.adopt()` wraps the existing shell channel.
- Port forwards: remote forwards stay bound on the server; their incoming connections now arrive in
  the target, which has the forward list. Local and dynamic forwards listen in the page's process
  through the `net` shim, so the source closes its listeners when it holds the client and the target binds
  them again (cancel rebinds them in the source) (a failure is reported like any forward failure). Connections already forwarded keep running
  in the source window while it stays open.
- SFTP: the panel's session belongs to the tab's view; it closes with the source tab and the target
  opens a new one when the panel is opened again. A transfer running in the panel is cut.
- In the source, commit releases the session: it leaves the multiplexer, stops its listeners and
  drops its handlers, without disconnecting.

Refused (notification) when the connection is shared: another tab reuses it (`reuseSession`), or it
runs through a jump host (the jump host's own connection, which other tabs may share too, would have
to move along). Moving those would mean moving several tabs' state at once; reconnecting would lose
the remote shell. Both are possible follow-ups.

### 7. Window placement and Wayland

On drop outside the window, the source asks Rust for the window under the cursor and otherwise
creates a new window positioned so its tab bar is under the cursor. On Wayland, clients can neither
read global cursor/window positions nor place windows: `cursor_position` and window bounds are
meaningless there. Under Wayland (`WAYLAND_DISPLAY` set and GDK not forced to X11) `window_at`
always answers `null` and new windows aren't positioned: a drag out of the window always opens a new
window wherever the compositor puts it, and "Move to window" in the context menu reaches existing
windows.

### 8. Tabby Web

`HostWindowService`'s defaults report no support; the drag-out and the menu entries don't appear.
