# w3-polish notes

Branch `migration/ws-w3-polish`. Scope: close the gaps that stop a person from testing the app.
Every item was exercised in the real app (debug build of `tabby-app` with `custom-protocol`, under
its own Xvfb + openbox, real X input through xdotool), not only in jsdom.

## Real-app harness

`frontend/scripts/polish/`:

- `run.py [section ...] [--shots DIR]`: runs sections (default: all), prints PASS/FAIL per check,
  writes `report.json` in each section's work dir (`$POLISH_WORK` or `/tmp/tabby-polish/<section>-*`).
- `harness.py`: Xvfb on a free display, dbus, openbox, xdotool input, ImageMagick screenshots,
  the app with `TABBY_POLISH_PROBE`, and fixtures (non-root sshd with TCP/agent/X11 forwarding and
  internal-sftp, an asyncssh password/keyboard-interactive server, an echo server, ssh-agent).
- `frontend/src/polishProbe.ts`: env-gated remote control (`TABBY_POLISH_PROBE=<dir>`); the harness
  drops `cmd-N.js` files that run with `(injector, h)` and reads `cmd-N.json`. It is inert without
  the variable, like the other probes.
- Sections: `sections.py` (keys, cli), `sec_ssh.py`, `sec_terminal.py` (terminal, toolbar),
  `sec_app.py` (recovery, vault, plugins, network), `sec_sidebar.py`, `sec_visual.py` (not in the
  default list; writes window screenshots).
- Helpers: `dragsource.py` (GTK XDND source), `cliphold.py` (owns the X clipboard with a
  `text/uri-list`, like a file manager's Copy), `authserver.py`, `explore.py` (ad-hoc scripts),
  `fixtures/tabby-polish-probe-plugin` (an ESM `definePlugin()` plugin).

Needs: `xvfb openbox xdotool imagemagick x11-utils x11-apps lrzsz socat openssh-server
python3-gi gir1.2-gtk-3.0 python3-asyncssh`.

```sh
bun install
bun run build:frontend && CARGO_BUILD_JOBS=6 cargo build -p tabby-app --features custom-protocol
python3 frontend/scripts/polish/run.py                 # all sections, ~10 min
python3 frontend/scripts/polish/run.py visual --shots docs/migration/screenshots/w3-polish
POLISH_FRONTEND=xterm python3 frontend/scripts/polish/run.py terminal   # DOM renderer
```

Unit and build checks (after merging bun + w3-cleanup): `bun run typecheck`, `bun run lint`
(0 errors, the 54 reviewed warnings), `bun run test:frontend` (217), `bun run test:unit` (219),
`bun run test:ssh-term` (31), `bun run build:frontend`, `cargo test --workspace`: all green.

## Results per item

Final run on the last build: 99 checks pass across all sections (`terminal` also with the DOM
renderer); config sync is reported, not checked (see "Left open"). Existing probes:
`plugins/tabby-tauri/e2e/app-shell.sh` ok (cli + shell, relaunch), `frontend/scripts/connectionsProbe.sh`
ok, `scripts/check-commands.mjs` ok.

| Item | Result |
|---|---|
| `.content` rule leaking into the terminal toolbar | Fixed: scoped to `.content.main` (`appRoot.component.scss`) |
| DOM renderer black background | Fixed: the old `div[style]:last-child { background: black }` rule is gone; checked in the app with `frontend: xterm` |
| Hotkey chips overflow | Fixed: chips wrap inside a wider column (`col-7`/`col-5`; `col-4 pe-5` was narrower than one chip); "Add..." never wraps alone (that misaligned the rows) |
| Window buttons pushed out of narrow windows | Fixed: the persistent drag spacer was 138px (room for the Windows Controls Overlay), 72px now; beside the sidebar, `.content.main` lacked `min-width: 0`, so the tab bar pushed the close button out even at 1000px. Checked at 560px, and 640px with the sidebar |
| SSH local / remote / dynamic forwards | PASS: data through each; 300 KB through a local forward with half-close; remove and add in the port forwarding modal by mouse |
| X11 forwarding | PASS: `xdpyinfo` and an `xclock` window through the tunnel |
| Agent forwarding | PASS: agent auth, and the server lists the local agent's key |
| Password and keyboard-interactive auth | PASS: password modal; KI panel with two prompts. The KI panel is now remounted per prompt (`<Show keyed>`) |
| Terminal context menu | PASS: native GTK menu, "Paste" via keyboard |
| Linkifier click | PASS: clicking a URL in the terminal opens it (`openExternal`) |
| zmodem | PASS: `sz` (native save dialog) and `rz` (native open dialog), byte-identical. Fixed: the transfers dropdown took the keyboard from the terminal |
| OS file drop | PASS: XDND drop from a GTK window types the quoted path |
| Plugin install / uninstall | PASS: `tabby-quick-buttons` from npm through Settings > Plugins, and uninstall. **Fixed: no user plugin was ever loaded** (see below) |
| Vault | PASS: set passphrase by mouse, encrypted config, saved SSH password, restart, unlock modal, login. Fixed: the unlock modal focused its dropdown toggle, so the typed passphrase went nowhere |
| Release notes | PASS: GitHub API answers with `access-control-allow-origin: *` |
| Config sync | **Blocked by CORS**, see "Left open" |
| Tab recovery | PASS: split (2 local panes), SSH, telnet, serial come back in order; the local tab in its last cwd; all connect |
| Sidebar SFTP | PASS: profile double-click connects, SFTP view, typed path, folder double-click, paste of files copied in the file manager |
| Default hotkeys in WebKitGTK | PASS: new tab, split right/down, pane navigation, next/prev tab, Alt-1, zoom, copy/paste, search, command selector, rename, Ctrl-C, close, F11 |
| CLI (`open`/`run`/`paste`/`profile`/`quickConnect`/`recent`) | PASS, first instance and second instance: `tabby open /tmp`, `tabby run ...` (with the confirmation), `paste`, `profile`, `quickConnect ssh`, `tabby://` URL, `recent 0`; no extra windows. Fixed: `paste` did nothing when the active tab was a split |

Screenshots: `docs/migration/screenshots/w3-polish/` (terminal, split, SSH, settings pages,
hotkeys, command palette, narrow window, sidebar). Compared with `docs/readme*.png` and the
ui-* screenshots: same structure (tab bar, toolbar, settings nav, Bootstrap dark theme).

## Fixes in this branch

- `frontend/src/boot/discovery.ts`: `plugins_list_installed` returns PluginInfo (`name` is the
  short name, `packageName` the npm name); discovery read `name` as the npm name, dropped every
  package for missing the `tabby-` prefix, and so **no third-party plugin ever loaded**. A vitest
  case covers it.
- `frontend/src/entry.tsx`: plugins that fail to load (every Angular-era plugin on npm fails,
  `Can't find variable: exports`) are reported with an error toast instead of only the log.
- Plugin manager: built-in plugins (version `''`) made `semverGt` throw when the Available list
  loaded.
- Modals: focus goes back to the element focused before the modal; `focusLater` elements get
  the initial focus (Kobalte focused the first tabbable element).
- Transfers dropdown: keeps the terminal's focus when it opens for a zmodem transfer.
- CLI `paste`: pastes into the focused pane of a split (upstream bug).
- `crates/tabby-system`: new command `clipboard_read_files` (arboard `file_list`:
  `text/uri-list`, CF_HDROP, NSFilenames). The sidebar's "paste files copied in the file
  manager" uses it under Tauri. Registered through tabby-system's `command_set`, so
  `src-tauri/` is untouched. One line in `Cargo.lock` (arboard was already in the tree).
- Lint: the 54 eslint-plugin-solid warnings were reviewed. One was a real bug (the KI panel read
  its prompt once while `<Show>` was not keyed); the rest read props once on purpose (tab views
  keyed by tab, modal inputs, `For` items keyed by identity, ids and handlers) and are left.

## Sidebar behaviours ui-sidebar dropped

- **Paste of files copied in the file manager**: restored (above).
- **Drag-out that also moves files inside the panel**: not restored. `drag_out_start` hands the
  drag to the OS (GTK/AppKit/OLE) and the webview gets no more drag events until the drop ends,
  so the panel cannot also be a drop target for the same gesture. Moving inside the panel works
  with cut/paste (`sftpClipboard`).
- **Editor picker features that read child-process output**: not restored. The process API has
  detached spawn only (`process_spawn_detached`), no captured output; a `process_output`
  command would be needed (app-shell area). Not exercised further here.

## Left open

- **Config sync**: `fetch('https://api.tabby.sh/...')` with an `Authorization` header needs a
  CORS preflight; api.tabby.sh answers 403 to OPTIONS for any origin (checked with curl), so the
  webview gets `TypeError: Load failed`. Electron did not enforce CORS for this. Needs a Rust
  HTTP command (or `tauri-plugin-http` with a scope for `api.tabby.sh` and the configured
  sync host) in `src-tauri/`: **missing app command**, for app-shell.
- The native GTK context menu follows the GTK theme (light by default), as Electron on Linux.
- WebKitGTK draws number input spinners light in dark modals (cosmetic).
- The sidebar lists every `/etc/shells` entry and every serial port as profiles, so a Linux
  machine shows duplicates (`/bin/bash`, `/usr/bin/bash`) and many `ttyS*`.
- A recovered split's title is `" | User default"` until its panes report titles.
- Background tabs start their session when first shown (upstream behaviour, kept).
