# Tabby on Tauri: release notes (draft)

_Draft for the first release built with Tauri and SolidJS. Collected from the workstream notes in
`docs/migration/notes/`. Version number, dates and download links are filled in at release time._

## What changed

Tabby no longer ships its own copy of Chromium and Node.js. The app is now built with
[Tauri 2](https://tauri.app): the native side (terminals, SSH, SFTP, serial, telnet, config,
keychain, plugin installation) is written in Rust, and the interface runs in the web view your
operating system already has: WebView2 on Windows, WKWebView on macOS and WebKitGTK on Linux.
The interface itself was rewritten from Angular to SolidJS.

What you should notice:

- **Much smaller downloads and installs** (the Linux .deb is about 25 MB, down from about 100 MB), and
  less memory use.
- **Faster startup.**
- **WebSocket terminals.** A new connection type attaches a tab to a shell served over a WebSocket:
  raw (xterm.js `addon-attach` servers), ttyd, and Kubernetes exec/attach, in the app and in Tabby Web.
  Quick connect opens `ws://` and `wss://` URLs ([websocket.md](../websocket.md)).
- **Its own settings folder.** This Tabby keeps `config.yaml`, plugins and logs in a `tabby-rs`
  folder, apart from the Electron app's `tabby` folder. On first start it finds the Electron app's
  `config.yaml` and asks which profiles and settings to bring over (an encrypted config asks for
  its vault passphrase first). Settings → Config file → Import from Tabby (Electron) asks again
  later. The folders:
  - Windows: `%APPDATA%\tabby-rs` (was `%APPDATA%\tabby`)
  - macOS: `~/Library/Application Support/tabby-rs` (was `.../tabby`)
  - Linux: `~/.config/tabby-rs` or `$XDG_CONFIG_HOME/tabby-rs` (was `~/.config/tabby`)
  - Portable mode (Windows): the `data` folder next to the executable
  - `TABBY_CONFIG_DIRECTORY` still overrides the config folder.
- **Saved passwords stay where they were.** Passwords in the system keychain (Windows Credential
  Manager, macOS Keychain, Secret Service on Linux) are read under the same names as before.
- **New app identity.** The app identifier is now `com.silentspud.tabby` instead of `org.tabby`, so
  Windows taskbar pins and jump lists and macOS notification and keychain permissions have to be
  set up again after the update.

## Updating from an Electron version

The Electron app's built-in updater does not offer this version: install it yourself.

- **Windows:** the installer leaves an Electron-based Tabby alone unless you answer Yes when it
  asks (or pass `/REPLACEELECTRON` to a silent install). It then installs over the old one, in the
  same folder: shortcuts, the taskbar pin, the Explorer "Open Tabby here" entries and your settings
  are kept, and the old entry disappears from "Apps & features". Left alone, both need their own
  folder: the installer stops if you pick the Electron one.
  - The installer needs no administrator rights for a per-user install, into
    `%LOCALAPPDATA%\Programs\SilentSpud.Tabby`. Only "for all users"
    (`%ProgramFiles%\SilentSpud.Tabby`) asks for them, as do updates and uninstalling of such an
    install. An install in the earlier `Tabby-Plus` folder is updated where it is.
  - "Apps & features" lists it as "SilentSpud.Tabby" by SilentSpud, so that winget no longer
    takes it for the Electron-based Tabby and offers that as an upgrade.
- **macOS:** install the new `Tabby.app` from the .dmg.
- **Linux, Debian/Ubuntu and RPM packages:** update through the packagecloud repository as usual.
  The package is still called `tabby`. The program now lives in `/usr/bin/tabby` (it was
  `/opt/Tabby`).
- **Linux AppImage:** download the new AppImage.
- **Portable (Windows):** unpack the new zip and move your `data` folder next to `tabby.exe`.

## New requirements

- **Windows:** Windows 10 or later with the Microsoft Edge WebView2 Runtime. It comes with Windows
  11 and current Windows 10; the installer downloads it if it is missing. The portable build needs it
  installed already.
- **macOS:** macOS 10.15 or later.
- **Linux:** WebKitGTK 4.1 (`libwebkit2gtk-4.1-0`), for example Ubuntu 22.04 / Debian 12 or later.
  32-bit ARM (armv7) builds are no longer provided.

## Things that work differently

- **Plugins.** Plugins written for the Angular-based Tabby do not load any more; Tabby skips them
  and lists them as incompatible. Plugin authors need to publish a new version (ES module with a
  `definePlugin()` default export, see HACKING.md). Themes that are plain CSS keep working, but
  class names in the interface changed in places.
- **Message boxes** are drawn inside the window instead of as system dialogs.
- **Docking to a screen** (`appearance.dockScreen`) now remembers the screen by its name; you may
  need to choose the screen again once.
- **Window size and position** are remembered in a new place and are reset once after the update.
- **Web view data is new.** Things Tabby kept in the browser storage of the Electron app start
  empty once: recently used profiles, the restored tabs from your last session, collapsed groups in
  the profile list and the sidebar layout. Your profiles and settings themselves are in
  `config.yaml` and are not affected.
- **Linux:** the tray icon needs `libayatana-appindicator3-1` (recommended by the package).
- **Linux:** `hacks.disableGPU` now turns off WebKit's compositing mode.
- **Windows:** `electronFlags` in the config are passed to WebView2 as browser arguments.
- **Command line:** to pass options to the program you start with `tabby run`, put them after `--`
  (`tabby run -- htop -d`).
- **SFTP in the sidebar:** dragging a file out of the panel copies it; the same drag can no longer
  also move it within the panel.
- **Built-in profiles on Linux:** shells listed twice in `/etc/shells` (`/bin/bash` and
  `/usr/bin/bash` on merged-`/usr` systems) appear once, and the 8250 serial ports the kernel
  creates without hardware (`/dev/ttyS0`..`ttyS31` with no UART) are no longer listed. Serial
  ports without a description are named after their device (`Serial: /dev/ttyUSB0`).
- **Linux context menus** follow Tabby's light/dark setting (GTK's dark variant). If the GTK theme
  configured on the system is not installed, Tabby uses GTK's built-in Adwaita.
- **Config sync** requests are sent by the app itself rather than the web view, so sync servers
  need no CORS headers. A sync host must use HTTPS, except on this machine (`http://localhost`,
  `127.0.0.1`, `[::1]`). With a Tabby Web server that supports it, automatic sync sends single setting
  changes and merges other machines' changes to other settings instead of overwriting them; encrypted
  configs, and older or upstream servers, still sync whole documents ([config-sync.md](../config-sync.md)).
- **Logs:** the web view's log is `log.txt` in the config folder and starts over above 5 MiB instead
  of rotating; native logs are in `logs/`.
- **Windows: "Use bundled ConPTY"** is now off by default and downloads the newer ConPTY from
  Windows Terminal (Microsoft's NuGet package, about 1.7 MB) when you turn it on, after asking. It
  is checked against a pinned checksum and stored per user in
  `%LOCALAPPDATA%\com.silentspud.tabby\conpty`. Terminals run as administrator use the ConPTY
  built into Windows ([conpty.md](../conpty.md)).

## For plugin authors

- `tabby-core` exports a fixed list of names (`plugins/tabby-core/src/index.ts`) instead of whole
  modules. Internals that leaked out are gone: the command palette's component, model and fuzzy
  matching (`CommandPalette`, `fuzzyMatch`, `highlightSegments`, `buildCommandPaletteSections`,
  `parseCommandPaletteQuery`, `scoreCommandPaletteItem` and their types), `filterSelectorOptions`,
  and the DI helpers `getConstructorDependencies`, `getInjectableOptions`, `isInjectable`,
  `flattenPlugins`, `stringifyToken` and `Dependency`. Use `CommandPaletteService` and
  `SelectorService` instead.
- Removed aliases: `SelectorModalComponent` and `ProfileIconComponent` (use `SelectorModal` and
  `ProfileIcon`) and `EnvironmentInjector` (use `Injector`).
- Deprecated, still exported: `PromptModalComponent` (use `PromptModal`), `IToolbarButton`
  (`ToolbarButton`), `IHotkeyDescription` (`HotkeyDescription`), `InjectFlags` (an `InjectOptions`
  object), `@Host()` (`@Self()`) and `wrapPromise()`.
- Tabs and components have `onInit()` and `onDestroy()`; override them and call `super`. The Angular
  names `ngOnInit()` and `ngOnDestroy()` still work and call the new ones, but are deprecated.

## Removed

- macOS Touch Bar support.
- The colour of the Windows title bar buttons no longer follows the theme.
- The error dialog shown when Tabby fails to start: the error is written to the log
  (`main-process-errors.log` in the config folder) instead.
- Hyper colour scheme import.
- Windows: the sidebar no longer remembers the application picked in the "Open with" dialog; set an
  editor in the sidebar settings instead.
- 1.5 stop bits and mark/space parity for serial ports.

## Leftovers you can delete

The Electron app kept browser data next to your config. After updating you can remove these
folders from the config folder listed above; Tabby does not use them any more: `Cache`,
`Code Cache`, `GPUCache`, `DawnCache`, `Local Storage`, `Session Storage`, `IndexedDB`,
`blob_storage`, `Network`, `Crashpad`, `Preferences`, `window-state.json`.

The new version keeps its own web view data and window positions in folders named `com.silentspud.tabby`:

| | Web view data | Window positions |
|---|---|---|
| Windows | `%LOCALAPPDATA%\com.silentspud.tabby` | `%APPDATA%\com.silentspud.tabby` |
| macOS | `~/Library/WebKit/com.silentspud.tabby`, `~/Library/Caches/com.silentspud.tabby` | `~/Library/Application Support/com.silentspud.tabby` |
| Linux | `~/.local/share/com.silentspud.tabby` | `~/.config/com.silentspud.tabby` |

In portable mode the web view data goes to `data/webview` instead.
