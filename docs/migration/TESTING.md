# Testing Tabby on Tauri + SolidJS

This is the hand-off for the person who tests the migrated app by hand. It covers how to run the
app, what to check, what is known to be different or missing, and what only the repository owner
can do.

Branch: `migration/tauri-solid` (merged from `migration/ws-final`). The automated results from a
fresh clone are in `docs/migration/notes/final.md`. Background: `STATUS.md`, `RELEASE_NOTES.md`,
and the notes of each workstream in `notes/`.

## 1. Running the app

### From source

You need Rust (stable, 1.92 or newer), [bun](https://bun.sh), Node 22 or newer, and the system
libraries for your OS (`HACKING.md`, "Prerequisites"). On Debian or Ubuntu:

```sh
sudo apt install build-essential file libwebkit2gtk-4.1-dev libayatana-appindicator3-dev \
  librsvg2-dev libdbus-1-dev libfontconfig1-dev libsecret-1-dev libssl-dev xdg-utils
```

Then:

```sh
bun install
bun run dev            # Vite on :1420 + the app with hot reload (debug build)
bun run build          # release binary only: target/release/tabby
bun run tauri build --bundles deb,appimage    # Linux packages in target/release/bundle/
```

- `bun run dev` loads the frontend from the dev server. Use a release build or a bundle to test
  startup speed, the embedded frontend and the updater.
- To keep your real settings safe, point the app at a scratch config. On Linux use
  `XDG_CONFIG_HOME=/tmp/tabby-test/cfg XDG_DATA_HOME=/tmp/tabby-test/data target/release/tabby`
  (absolute paths only, or the app falls back to `~/.config`). On every OS,
  `TABBY_CONFIG_DIRECTORY=/some/folder` moves only `config.yaml`, the plugins and the logs.
- To test migration from Electron, do the opposite: run against a copy of a real Electron-era
  `~/.config/tabby` (or `%APPDATA%\tabby`, `~/Library/Application Support/tabby`).

### From the built packages (Linux)

- **.deb:** `sudo apt install ./target/release/bundle/deb/Tabby_*_amd64.deb`, then run `tabby`
  or use the "Tabby" desktop entry. It upgrades an installed Electron `tabby` package in place.
  Without installing: `dpkg-deb -x Tabby_*.deb /tmp/t && /tmp/t/usr/bin/tabby`.
- **AppImage:** `chmod +x Tabby_*.AppImage && ./Tabby_*.AppImage` (needs FUSE 2; otherwise
  `APPIMAGE_EXTRACT_AND_RUN=1 ./Tabby_*.AppImage`).
- `scripts/probe-bundle.sh <bundle>` starts a bundle headless with an empty home and checks that it
  boots, that a PTY works and that the config lands in `~/.config/tabby`.

### Logs

- Web view log: `log.txt` in the config folder (`~/.config/tabby/log.txt`).
- Native log: `logs/` in the config folder.
- Startup failures: `main-process-errors.log` in the config folder.
- Settings > Application > Debugging > "Open DevTools" opens the web inspector (all builds).

### Automated real-app checks you can re-run

All are Linux and headless (Xvfb). Build the frontend and app first
(`bun run build:frontend && cargo build -p tabby-app --features custom-protocol`), or point
`TABBY_BIN` at a release binary where supported.

| Script | What it covers |
|---|---|
| `python3 frontend/scripts/polish/run.py [section ...]` | real mouse and keyboard input: hotkeys, CLI, SSH (forwards, X11, agent, auth prompts), terminal (context menu, links, zmodem, file drop), recovery, vault, plugins, release notes and config sync, sidebar. `TABBY_BIN` selects the binary. `--shots DIR` saves screenshots |
| `frontend/scripts/connectionsProbe.sh` | SSH key auth and host key prompt, SFTP, telnet, serial |
| `tabby-tauri/e2e/run.sh` | PTY and TCP streams through the real IPC (builds its own page into a debug binary) |
| `tabby-tauri/e2e/app-shell.sh` | CLI, second instance, `tabby://` URLs, window commands, relaunch |
| `TABBY_BOOT_PROBE`, `TABBY_TERMINAL_PROBE`, `TABBY_SIDEBAR_PROBE` | environment-gated self-tests |
| `frontend/scripts/realAppProbes.sh <repo> <log-dir>` | all of the above plus the bundle probes, against `target/release/tabby` |

## 2. Manual test checklist

Tick each item on every OS you test. Items marked **(never run)** have never been run on that OS.
They are configured and type-checked, but nobody has seen them work there.

### Start-up and migration

- [ ] First start with an existing Electron config: profiles, hotkeys, color scheme, theme and
      vault are all there. The config file is still in the old folder.
- [ ] Saved passwords from the Electron version work without asking again (keychain).
- [ ] Recent profiles and restored tabs start empty once (expected, see section 3).
- [ ] Window size and position are remembered from now on.
- [ ] Second launch focuses the running instance instead of opening a second app.
- [ ] Portable mode (Windows): a `data` folder next to `tabby.exe` holds the config.
      **(never run)**

### Terminal

- [ ] Local shell opens. Typing, `htop`, `vim`, mouse in `mc`, Unicode and emoji, ligatures (with a
      ligature font and the setting on).
- [ ] WebGL renderer (default) and the DOM renderer (Settings > Terminal > "Frontend"): same colors,
      background, cursor.
- [ ] Copy on select, paste (Ctrl-Shift-V, middle click on Linux), bracketed paste, multi-line paste
      warning.
- [ ] Search (Ctrl-Shift-F), zoom in/out/reset, clear, scrollback.
- [ ] Context menu (right click): items work and the menu follows light/dark mode.
- [ ] Links: clicking a URL opens the browser, clicking a path opens it.
- [ ] Drop a file on the terminal: the quoted path is typed.
- [ ] zmodem: `sz file` saves, `rz` uploads.
- [ ] Notify on activity / process completion.
- [ ] Shell integration: a new tab or split opens in the current directory.
- [ ] Elevated tab ("Run as administrator" profile option) on Windows. **(never run)**
- [ ] Shells offered on Windows: PowerShell, pwsh, cmd, Git Bash, WSL distros, MSYS2, Cygwin,
      VS prompts, Clink. **(never run)**
- [ ] On macOS, the login shell is the user's shell (`dscl`). **(never run)**

### Tabs and splits

- [ ] New tab, close, reopen closed, rename, color, pin, drag to reorder, drag between windows.
- [ ] Split right/down/left/up, resize by dragging, focus panes with hotkeys and the mouse,
      maximize a pane, drag a tab into a split.
- [ ] Tab bar on top, bottom, left and right; tab width settings.
- [ ] Quit with open tabs and start again: tabs, splits and their directories are restored
      (local, SSH, telnet, serial).
- [ ] New window (Ctrl-Shift-N), several windows with their own tabs.
- [ ] Docked mode (Settings > Window > Dock): show/hide with the global hotkey.

### SSH, SFTP and forwarding

- [ ] Password, key (with and without passphrase), agent (ssh-agent, Pageant on Windows, 1Password /
      Bitwarden agents), keyboard-interactive (2FA) logins.
- [ ] Host key prompt on first connect, and the warning when it changes.
- [ ] Jump host and proxy command profiles; SOCKS and HTTP proxies.
- [ ] Local, remote and dynamic (SOCKS) forwards from the profile and from the port-forwarding
      dialog while connected.
- [ ] X11 forwarding (`xclock`), agent forwarding (`ssh -A`).
- [ ] SFTP panel (tab toolbar): browse, upload, download, drag and drop, mkdir, rename, delete,
      permissions, "Edit locally" round trip.
- [ ] Import from `~/.ssh/config`.
- [ ] Reconnect after the network drops; keepalive settings.

### Serial and telnet

- [ ] Serial: a USB adapter shows as `Serial: <description>` (or `Serial: /dev/ttyUSB0`), opens,
      baud-rate change while connected, line ending and input mode settings.
- [ ] Serial on Windows (`COM3`) and macOS (`/dev/cu.*`). **(never run)**
- [ ] Telnet to a host, including option negotiation (e.g. a router or `telnet towel.blinkenlights.nl`).

### Settings

- [ ] Every settings page opens and saves; changes apply without restart where they did before.
- [ ] Profiles & connections: create, edit, duplicate, delete, groups, default profile.
- [ ] Appearance: themes, custom CSS, font (font list is populated), color scheme mode
      (light/dark/auto), vibrancy (Windows and macOS), opacity (Linux needs a compositor).
- [ ] Hotkeys: record a hotkey, chord hotkeys, conflict marks.
- [ ] Config file page: edit the YAML, save, restart.
- [ ] Language switch.

### Plugins

- [ ] Settings > Plugins lists available plugins from npm and installs one; Tabby restarts and the
      plugin is loaded.
- [ ] Uninstall works.
- [ ] Angular-era plugins are listed as incompatible and do not break start-up.

### Sidebar (Better Sidebar)

- [ ] Profile tree: groups, drag to reorder, favourites, workspaces, filter (Ctrl-F), notes.
- [ ] Built-in profiles: no duplicate shells, no dead `ttyS*` serial entries.
- [ ] Double-click connects; active sessions are marked.
- [ ] SFTP view: browse, typed path, double-click folders, copy/cut/paste between servers, paste
      files copied in the file manager, drag files out to the desktop (copies them).
- [ ] Remote edit with the configured editor; the file is uploaded on save.
- [ ] Snippets and tunnels panels.

### Vault

- [ ] Set a passphrase, store an SSH password in the vault, restart: the unlock dialog appears and
      the login works.
- [ ] Encrypt the config with the vault; change the passphrase; an empty passphrase does not loop.

### Config sync

- [ ] Settings > Config sync with a Tabby Web account (your own
      instance): the token shows a check mark, the configs are listed.
- [ ] Upload as a new config; Upload to an existing one; Download (local config replaced, sync
      settings kept); Delete.
- [ ] Automatic sync: change a setting on machine A, it arrives on machine B within a minute.

### Command line

- [ ] `tabby open <dir>`, `tabby run -- <command> <args>`, `tabby paste "text"`, `tabby profile
      <name>`, `tabby quickConnect ssh user@host`, `tabby recent 0`, with and without a running
      instance.
- [ ] `tabby://` links from a browser (Linux and Windows after install, macOS through the bundle).
- [ ] `tabby --version`, `tabby --help`.

### Updates

- [ ] Settings > Application > "Check for updates" with a build that has updater artifacts
      (needs the owner's update host and key, section 4).
- [ ] An Electron install updates itself to the Tauri build (the handover). **(never run on
      Windows or macOS)**
- [ ] Builds without updater artifacts (portable, .deb, .rpm) only link to the releases page.

### Platform-specific (never run: no macOS or Windows hardware was available)

macOS:

- [ ] App and DMG install, signing and notarization (Gatekeeper accepts it), arm64 and x86_64.
- [ ] Traffic-light buttons position, also after resize, full screen and theme change.
- [ ] Dock menu items, Preferences from the app menu with no window open.
- [ ] Window opacity (`alphaValue`) and vibrancy.
- [ ] Keychain access to passwords saved by the Electron app.
- [ ] Global hotkey and docked mode; touch ID / secure input not affected.

Windows:

- [ ] NSIS installer: "for me" and "for all users", the UAC prompt, install over an Electron
      install (shortcuts, taskbar pin and Explorer integration kept, old entry removed from Apps).
- [ ] Jump list and taskbar grouping (AppUserModelID `org.tabby`).
- [ ] Acrylic and blur vibrancy, opacity with WebView2.
- [ ] Elevated tabs: the UAC prompt appears, the shell runs as administrator (`net session`
      succeeds), typing, resizing, closing the tab and cancelling the prompt all behave.
- [ ] Credential Manager passwords from the Electron app.
- [ ] arm64 build, portable zip, signed binaries.
- [ ] `electronFlags` in the config passed to WebView2.

## 3. Known limitations and dropped features

Collected from `RELEASE_NOTES.md` and the workstream notes.

**Different by design**

- Plugins written for the Angular app do not load; authors must publish an ES-module
  `definePlugin()` build (`HACKING.md`). CSS-only themes keep working, but some class names changed.
- Electron's browser storage is not migrated: recent profiles, restored tabs, collapsed groups and
  the sidebar layout start empty once.
- Window positions and web view data live in new `org.tabby` folders next to the config folder.
- `tabby run` options for the program go after `--` (`tabby run -- htop -d`).
- Message boxes have at most three buttons.
- Docking remembers the screen by name: pick it again once.
- `hacks.disableGPU` turns off WebKit compositing on Linux; `electronFlags` become WebView2
  arguments on Windows.
- Config sync to plain `http://` is refused except for `localhost`, `127.0.0.1` and `[::1]`.
- Linux native context menus follow the app's light/dark setting through GTK's dark variant. A
  GTK theme without a dark variant keeps them light; if the configured GTK theme isn't installed,
  Tabby switches the app to GTK's built-in Adwaita.
- Windows context menus follow the system theme, as in the Electron app.
- The Linux .deb installs to `/usr/bin/tabby` (was `/opt/Tabby`). There is no snap, pacman or
  tar.gz package, and no 32-bit ARM build.

**Removed**

- macOS Touch Bar.
- Windows title bar button colors following the theme.
- The start-up error dialog (errors are logged).
- Hyper color scheme import.
- 1.5 stop bits and mark/space parity on serial ports.
- Sidebar: a drag out of the SFTP panel copies to the OS; the same drag can't also move files
  inside the panel (use cut/paste).
- Sidebar on Windows: the app picked in the "Open with" dialog is no longer remembered as the
  editor (needs a command that captures a child process's output).
- Sentry crash reporting and symbol upload are not wired up.

**Known cosmetic issues**

- WebKitGTK may draw number-input spinner buttons light inside dark modals.
- A restored split's title is `" | User default"` until its panes report their titles.
- Background tabs start their session when first shown (as before).
- The sidebar's translation tables have 36 unused keys from dropped features and miss
  "Filter results" and "Ungrouped" (`node tabby-better-sidebar/scripts/lint-i18n.js`).

## 4. What needs the repository owner

- **Update host and updater signing key.** `tauri.conf.json` has a placeholder public key and the
  endpoint `https://updates.tabby.invalid/...`. Generate a key (`bun run tauri signer generate -w
  tabby-updater.key`), store `TAURI_SIGNING_PRIVATE_KEY` (and `_PASSWORD`) as secrets, and set
  the repository variables `TAURI_UPDATER_PUBKEY` and `TAURI_UPDATER_ENDPOINT` (for GitHub
  releases: `https://github.com/Eugeny/tabby/releases/latest/download/latest.json`).
- **Version.** `Cargo.toml` `[workspace.package] version` is the placeholder `1.0.0-alpha.1`. The
  first Tauri release must be higher than the last Electron release (`1.0.238`), or neither updater
  offers it. CI derives the version from the tag (`scripts/version.mjs --from-git`).
- **Electron → Tauri handover feed.** Publish electron-updater files for the first Tauri release on
  the feed the Electron app reads (keygen, channel `stable`, and GitHub `latest-<arch>`):
  `scripts/electron-bridge-feed.mjs --file <bundle> --out <name>.yml`, uploaded with keygen's
  API or dashboard (`KEYGEN_TOKEN`). Optionally ship one last Electron release first. Details:
  `notes/w3-packaging.md`, "Electron → Tauri bridge".
- **Signing secrets in CI.** macOS: `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`,
  `APPLE_TEAM_ID`, `APPLE_ID`, `APPLE_PASSWORD` (the old `CSC_LINK`, `CSC_KEY_PASSWORD` and
  `APPSTORE_*` values). Windows (DigiCert KeyLocker): `SM_CLIENT_CERT_FILE_B64`, `SM_API_KEY`,
  `SM_CLIENT_CERT_PASSWORD` and the variables `SM_HOST`, `SM_KEYPAIR_ALIAS`,
  `SM_CODE_SIGNING_CERT_SHA1_HASH`. Linux: `PACKAGECLOUD_TOKEN`.
- **tabby-web (separate repository).** This repository no longer builds a web flavour: the
  `tabby-web` package and `vite build --mode web` were removed on 2026-12-09, and the tabby-web
  repository owns the browser build.
- **Translated READMEs** still describe the Electron portable layout.
