# tmux control mode (`tmux -CC`)

Upstream request: [Eugeny/tabby#5030](https://github.com/Eugeny/tabby/issues/5030). Running `tmux -CC` (or
`tmux -CC attach`) in a local or SSH tab turns that tmux session into native Tabby UI: each tmux window becomes a
tab, its panes become splits, and closing Tabby (or detaching) leaves everything running on the server. iTerm2 is
the reference client; two third-party Tabby plugins exist (`ruanimal/tabby-tmux`, `dmarcelino/tabby-tomux`).

This page is the design and records what the first slice does. Protocol facts below were checked against tmux 3.6
(transcripts in `plugins/tabby-terminal/src/tmux/fixtures.ts`, sanitised).

## Why built in, not a plugin

Control mode has to sit in the session's middleware stack before anything else parses the stream, open tabs that
look and behave like ordinary terminal panes, and size them from the split layout. All of that is `tabby-terminal`
and `tabby-core` internals. Both existing plugins reimplement parts of it against the old Angular API. The protocol
is small and stable (unchanged in substance since tmux 2.x, `%extended-output`/per-window sizes added in 3.2), so
keeping it in-tree is cheap.

## Protocol summary

- `-CC` puts the tty in raw mode and prints DCS `ESC P 1000 p`. Everything after it is line-based control output
  until `%exit [reason]`, then ST (`ESC \`), then the shell resumes. Line ends are `\n`, or `\r\n` when the pty
  still has `ONLCR` (seen under `script(1)` and over SSH); a trailing `\r` is stripped.
- Each command produces `%begin <time> <number> <flags>` ... `%end|%error <time> <number> <flags>`. Notifications
  never appear inside a block. `flags` is `1` for a command this client sent and `0` for the one on tmux's command
  line (the initial `new-session`/`attach`), which is why responses are matched to our queue only when `flags & 1`.
- Notifications used: `%output %pane data`, `%extended-output %pane age : data` (after `pause-after`),
  `%window-add @w`, `%window-close @w`, `%unlinked-window-close @w` (also sent for a window of this session killed
  right after a `%session-window-changed`), `%window-renamed @w name`, `%layout-change @w layout visible flags`,
  `%window-pane-changed @w %pane`, `%session-changed $s name`, `%sessions-changed`, `%session-window-changed $s @w`,
  `%pause %p`/`%continue %p`, `%exit [reason]`. Unknown ones are ignored.
- `%output` data: bytes below 0x20 and `\` are octal (`\134`, `\015\012`); everything else, including UTF-8 and
  arbitrary 8-bit bytes, is raw. The parser works on bytes, never on decoded strings.
- Layout: `csum,WxH,X,Y` then `,paneid` (leaf), `{...}` (children side by side) or `[...]` (stacked), children
  comma-separated. Neighbouring panes are separated by one cell of border.
- Commands are one line each. Input goes as `send-keys -t %p -H 61 62 ...` (hex, no quoting problems, any byte).
  Size: `refresh-client -C @w:WxH` sets the size this client wants for one window (3.2+), `refresh-client -C WxH`
  for all. An empty line detaches.

## Architecture

```
host tab (local/SSH)                       tmux windows
 session.middleware                         ┌──────────── SplitTab "editor" ────────────┐
 ├─ TmuxControlMiddleware ──lines──► TmuxGateway ──► TmuxPaneTab %0 │ TmuxPaneTab %1  │
 │   (DCS detection, swallows      (command queue,  └─────────────────────────────────────┘
 │    control output, host keys)    window/pane map) ┌──── SplitTab "logs" ────┐
 └─ OSC, login scripts, ...          ▲    │          │  TmuxPaneTab %2         │
                                     │    └─────────►└─────────────────────────┘
          send-keys / refresh-client └── TmuxPaneSession.write()/resize()
```

`plugins/tabby-terminal/src/tmux/`:

| File | Role |
| --- | --- |
| `protocol.ts` | Pure: line splitter, `%begin` block assembly, notification parsing, `%output` unescape, layout parser, command builders. No DOM, no DI; unit-tested against transcripts |
| `middleware.ts` | `TmuxControlMiddleware`: finds the DCS across chunk boundaries, hands later bytes to the parser, gives output back to the terminal after ST, and turns keys typed in the host tab into detach/force-quit |
| `gateway.ts` | `TmuxGateway`: one per control connection. Sends commands, matches responses, keeps `@window → SplitTab` and `%pane → pane tab`, applies layouts, sizes windows, tears down on `%exit` |
| `paneTab.ts` | `TmuxPaneSession` (a `BaseSession` whose output is fed by the gateway and whose `write`/`resize` go back to it) and `TmuxPaneTabComponent` |
| `decorator.ts` | `TmuxDecorator`: puts the middleware on every terminal tab's session when `terminal.tmuxIntegration` is on |

### Detection

The middleware is first in the stack (`unshift`), so it sees raw session bytes before OSC processing and login
scripts. It keeps the last 6 bytes of each chunk to catch a DCS split across chunks. Bytes before the DCS go to the
terminal as usual. While control mode is active nothing from the session reaches the host terminal, which instead
shows a short status line. It works the same for local, SSH, telnet and serial tabs since it only looks at the byte
stream; Tabby Web gets it for free.

Only the exact `ESC P 1000 p` introducer triggers it. A remote can print that sequence (e.g. `cat` of a file), the
same way it can start ZMODEM; the effect is a few new tabs showing that server's own tmux, which can't be steered to
anything else, so there is no confirmation prompt. `terminal.tmuxIntegration: false` turns it off and then the
sequence passes through to xterm.js, which ignores unknown DCS.

### Windows, panes and layout

- One tmux window → one top-level `SplitTabComponent`, titled with the window name. One pane → one
  `TmuxPaneTabComponent` using the host tab's profile (colours, font, behaviour).
- The tmux layout tree maps directly: `{}` → a `SplitContainer` with orientation `h`, `[]` → `v`, ratios from cell
  sizes, each child's share including the border cell next to it. On `%layout-change` the gateway rebuilds the
  container tree, reusing pane tabs that still exist, adding new ones and dropping vanished ones
  (`SplitTabComponent.setLayout`, the one addition to `tabby-core`).
- `%window-add` → `display -p -t @w` for its layout and name, then a new tab. `%window-close` / `%unlinked-window-close`
  → the tab closes. `%window-pane-changed` → focus that pane.
- New pane content: on creation the pane's `%output` is held back, `capture-pane -p -e -N -t %p` and
  `display -p '#{cursor_x} #{cursor_y}'` fill the screen, then live output continues. Output older than the capture
  response is already in the capture and is dropped. History (`-S -`) is a later step.

### Input and resize

- Pane tab input → `send-keys -t %p -H ...`, chunked at 256 bytes per command. Bracketed paste, mouse reports and
  focus events are plain bytes and go the same way.
- Window size: the gateway derives the window's cell size from its panes' fitted sizes along the layout tree
  (side by side: sum of widths plus one border per gap, max of heights; stacked: the reverse) and sends
  `refresh-client -C @w:WxH` when it changes (debounced). Panes are then laid out by tmux and the ratios follow
  `%layout-change`. To keep rounding from ping-ponging, a size equal to one of the last two sent is not resent.
- Dragging a Tabby splitter (`splitAdjusted$`) → `resize-pane -t %p -x|-y` for the pane before the spanner.
- Pane xterms fit their pixel box; their cell size may differ from tmux's by a column or row after rounding. Pinning
  each xterm to tmux's exact size is a later step.

### Host tab keys while attached

`q`, `Esc` or `Ctrl-C` → detach (empty line). `X` → force quit (`kill-server` is too strong; we send `detach-client`
and leave control mode locally even without `%exit`). Everything else is swallowed so stray typing doesn't become
tmux commands.

### Detach and exit

- `%exit`: every tab of this gateway closes (the tmux side keeps running), the host tab prints the reason and the
  terminal gets the bytes after ST. Same when the host session closes (SSH drops): tabs close, tmux lives on.
- Closing one pane tab → `kill-pane`; closing a window tab → `kill-window`. Closing the host tab detaches. A future
  option could make closing a window tab only hide it, like iTerm2's "hide" button.
- Closing Tabby: tabs are not recovered (they have no recovery token); re-running `tmux -CC attach` brings them back.

## Later

- `capture-pane -S -` scrollback, `%pause`/`%continue` flow control with `pause-after`, pinned pane sizes.
- Tabby actions mapped to tmux: new tab → `new-window`, split → `split-window`, rename → `rename-window`.
- Session switching (`%session-changed` currently resyncs every window), multiple clients sizing, recovering a
  control connection after Tabby restarts (needs the host tab to reattach first), `%subscription-changed` for
  titles/cwd.

## Status of the first slice

The parser is covered by `plugins/tabby-terminal/src/tmux/protocol.test.ts` (recorded transcripts, every chunking down to
1 byte). The middleware and the wire commands were driven against tmux 3.6 (WSL) by a throwaway harness: DCS
detection after shell output, `display`/`list-windows` round trips, `send-keys -H` with escapes, UTF-8 and
backslashes, `split-window` → `%layout-change`, `refresh-client -C @w:WxH`, `capture-pane` + cursor in one line,
`resize-pane`, nothing leaking to the host terminal, detach by empty line, and shell output after ST.

Not yet exercised in the running app: the gateway's tab/split handling, sizing convergence, focus and closing
tabs. That needs a manual run (`tmux -CC` in a local WSL tab and over SSH) before this ships.
