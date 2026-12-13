# Tabby → Tauri v2 + SolidJS 2.0 migration plan

Status: proposal, revised after evaluation · Date: 2026-12-08

## 1. Where we are today

| Area | Today | Size |
|---|---|---|
| Shell | Electron 43, `app/lib` main process (windows, PTY host, config, CLI, URL handler, updater, portable mode, Sentry, plugin install) | ~1.7k LOC |
| UI framework | Angular 15 + zone.js, Pug templates, ng-bootstrap 14, `@angular/cdk` drag-drop, ngx-toastr, ngx-translate + messageformat | 74 components, ~80 `.pug` files |
| Plugin API | Angular DI: NgModules with `multi: true` providers (CommandProvider ×12, SettingsTabProvider ×11, ShellProvider ×10, ConfigProvider ×10, HotkeyProvider ×8, ProfileProvider ×6, CLIHandler ×6, TerminalDecorator ×5, TabRecoveryProvider ×5, LinkHandler ×4, …), RxJS Subjects as the public event API (68 in core + terminal) | |
| Plugin loading | `app/src/plugins.ts` patches Node `require`, scans `node_modules` folders, shares Angular/rxjs/ng-bootstrap instances through a module registry; installs via `@npmcli/arborist` in the main process | |
| Platform layer | `plugins/tabby-core/src/api/platform.ts` (`PlatformService`, `HostAppService`, `HostWindowService`, `FileProvider`, …) implemented by `tabby-electron` (Electron) and `tabby-web` (browser) | `tabby-electron` ~3.5k LOC |
| Native/Node in renderer | `russh` NAPI binding (SSH/SFTP/agent/X11/forwards), `net` (telnet, SSH sockets/forwards), `keytar`, `serialport`, `fs`/`mz/fs`, `crypto` (vault), `windows-native-registry`, `fontmanager-redux`, process-tree libs, `@electron/remote`; ~80 `Buffer.` call sites | |
| IPC | `pty:*` (spawn/write/resize/kill/ack-data/get-pid/exists), `app:*`, ~15 `window-*` commands, ~13 `host:*` events, `updater:*` | |
| Terminal | `@xterm/xterm` 6 + fit/image/ligatures/search/serialize/webgl addons; `BaseSession` → middleware stack (`streamProcessing`, `oscProcessing`, `inputProcessing`, `loginScriptProcessing`, `utf8Splitter`) → `XTermFrontend` | `tabby-terminal` ~5.5k LOC |
| Build | Webpack 5 per plugin, electron-builder, `scripts/*.mjs` (native rebuild, per-OS packaging, typings, i18n, plugin publishing), `patches/` | |

Total: about 30k lines of TypeScript across 16 packages.

Things that help:
* The platform abstraction already exists, and a browser build (`tabby-web`) already runs the app with no Node. That build is the template for the Tauri frontend.
* SSH already runs on Rust: the `russh` npm package wraps the `russh` crate. Moving SSH into the Tauri backend means calling the crate directly instead of through NAPI.
* xterm.js 6 and Bootstrap SCSS run in any webview, so neither needs a rewrite.

## 2. Target architecture

```
┌──────────────────────────── WebView (per window) ─────────────────────────────┐
│ Solid 2 app shell (@solidjs/web)                                                │
│  ├─ tabby-core (service container, tabs, split layout, config, themes, i18n)    │
│  ├─ plugins (ESM bundles, loaded through an import map of shared modules)       │
│  ├─ xterm.js 6 frontends                                                        │
│  └─ platform adapter: tabby-tauri (invoke + Channels)  |  tabby-web (browser)   │
└───────────────────────▲──────────────────────────────────┬─────────────────────┘
          Channel<bytes> (output, events)           invoke (commands)
┌───────────────────────┴──────────────────────────────────▼─────────────────────┐
│ src-tauri (Rust, tokio)                                                          │
│  streams: pty (portable-pty) · ssh (russh + russh-sftp) · serial (serialport)    │
│           telnet/tcp (tokio::net) · port forwards · X11 · agent                  │
│  system:  config (atomic YAML IO) · keychain (keyring) · fonts (font-kit)        │
│           process info / cwd (sysinfo + per-OS) · shell discovery (winreg)       │
│           plugin store (npm registry fetch + extract) · UAC helper (Windows)     │
│  plugins: window-state, global-shortcut, deep-link, single-instance, updater,    │
│           dialog, clipboard-manager, opener, notification, cli, log, fs          │
└──────────────────────────────────────────────────────────────────────────────────┘
```

### Core design decisions

1. **One byte-stream abstraction in Rust.** PTY, SSH channel, serial, telnet and forwarded sockets all become a `StreamHandle { id }` with `stream_write(id, bytes)`, `stream_resize`, `stream_close`, and output on a `tauri::ipc::Channel` that sends raw binary (`InvokeResponseBody::Raw`, not JSON). Keep the existing `pty:ack-data` flow control as credit-based backpressure, so a `cat bigfile` can't flood the webview. On the frontend, `BaseSession` subclasses become thin wrappers over this handle, and the middleware stack stays as it is.
2. **No Node in the webview.** Replace `Buffer` with `Uint8Array` plus `TextEncoder`/`TextDecoder`. Use the `buffer` polyfill (already in `web/polyfills.buffer.ts`) only as a temporary bridge. The vault moves to WebCrypto: PBKDF2-SHA512 at 100k iterations and AES-256-CBC are both supported, so the existing vault format stays readable.
3. **Angular DI becomes a small typed service container.** Use `InjectionToken`-style tokens, `provide(token, impl, { multi })`, lazy singletons and constructor injection through `inject(token)`. Expose it to components through a Solid context. This keeps the plugin extension-point model (multi-providers) without Angular.
4. **Keep RxJS in services for now and bridge it to the UI.** Observables are the public plugin API. Components consume them through Solid 2's `from(observable)` inside `createMemo`. Converting service state to signals and stores is a later, optional step.
5. **Rewrite the plugin system.** Plugins ship as ESM bundles built against `tabby-core` plus externals. The host exposes shared singletons (`solid-js`, `@solidjs/web`, `rxjs`, `tabby-core`, `tabby-terminal`, …) through an import map. A custom URI scheme `tabby-plugin://<name>/…` serves plugin files from the user plugins directory. Install and uninstall move to Rust: resolve from the npm registry, verify integrity, extract the tarball. Plugins must ship pre-bundled because there is no `node_modules` resolution.
   **This is a breaking change for third-party plugins:** Angular-based plugins and plugins that need Node will stop working. Publish a "plugin API v2" migration guide and a compatibility list.
   Loader requirements:
   - Exactly one copy of Solid: two copies silently break reactivity.
   - Compiled Solid JSX is tied to the runtime version, so the SDK pins the host's Solid version and the loader rejects a mismatched plugin with a clear message.
   - The import map must exist before the first module loads: generate `index.html` at boot, or use `es-module-shims`.
   - The CSP must allow the `tabby-plugin:` scheme.
   - Tauri capabilities can't isolate plugins that share the webview. Plugins keep full trust, as today; document this.
6. **Keep SSH orchestration in TypeScript; replace only the `russh` layer.** `plugins/tabby-ssh/src/session` is 1,752 lines (`ssh.ts` alone is 1,000) but calls only about 20 `russh` methods: `openSessionChannel`, `activateChannel`, the `authenticateWith*` family, keyboard-interactive, `forwardTCPPort`/`stopForwardingTCPPort`, `openTCPForwardChannel`, `agentChannelOpen`, `activateSFTP`, `disconnect`. A Rust Tauri plugin exposes exactly those as commands plus stream handles, and a TypeScript module keeps the same class shapes. Auth method selection, jump hosts, forwards and known-hosts prompts stay in TypeScript and keep working under both Angular and Solid. Do the same with small shims for `net` (telnet, forwards, X11, proxies), `serialport` and `keytar`. If the Rust source of the existing `russh` npm wrapper is available, lift from it (not checked: `node_modules` was not installed).
7. **tabby-better-sidebar replaces the built-in profile tree.** It is already a built-in package, `tabby-better-sidebar`, and the vanilla sidebar is gone. See section 5a.

## 3. Library mapping

| Today | Replacement | Notes |
|---|---|---|
| Electron main + `@electron/remote` | Tauri 2.13 commands/events + official plugins | |
| `node-pty` (+ conpty) | `portable-pty` 0.9 | ConPTY on Windows |
| `russh` NAPI | `russh` 0.66 + `russh-sftp` + `russh-keys`, behind a JS shim with the same API | About 20 methods used; see design decision 6 |
| `net` (telnet, SSH proxy/jump, forwards, SOCKS) | `tokio::net` + the stream abstraction | |
| `serialport` (Node) | `serialport` 4.10 crate (`tokio-serial`) | |
| `keytar` | `keyring` 4.x | Default entry naming differs from keytar (Windows target `service/account`, Linux secret attributes): set targets and attributes explicitly and test against entries keytar wrote (not yet verified) |
| `fontmanager-redux` | `font-kit` (monospace filtering) | |
| `windows-native-registry` | `winreg` | Shell discovery: Git Bash, Cygwin, MSYS2, VS, PowerShell Core, WSL |
| `windows-process-tree`, `macos-native-processlist`, `native-process-working-directory` | `sysinfo` + `/proc`, `libproc`, NT APIs | "Open in same cwd" and "has running process" prompt |
| `electron-updater` | `tauri-plugin-updater` | Needs signed update manifests and a new release feed; a last Electron release must hand existing users over to the Tauri installer |
| global hotkey (`app:register-global-hotkey`) | `tauri-plugin-global-shortcut` | Quake/docking mode |
| `tabby://` protocol, single instance, CLI (`yargs`) | `tauri-plugin-deep-link`, `-single-instance`, `-cli` | Preserve the existing CLI flags (`open`, `run`, `paste`, `profile`, `quickConnect`, …) |
| `glasstron` / vibrancy / Mica | `window-vibrancy` crate + Tauri `transparent` / `windowEffects` | |
| Touch Bar | Drop | Apple deprecated it; no Tauri support |
| Dock menu, traffic-light position | Tauri `Menu` + macOS `titleBarStyle`/`trafficLightPosition` | |
| `@sentry/electron` | `sentry` crate (Rust) + `@sentry/browser` (webview) | |
| `@npmcli/arborist` | Rust npm fetcher (tarball only) | |
| Angular 15 + zone.js | `solid-js` 2.0.5 + `@solidjs/web` 2.0.5 | |
| Pug templates | TSX | |
| ng-bootstrap (modal ×47, nav ×29, tooltip ×17, dropdown ×12, typeahead ×11, accordion) | `@kobalte/core` 2.1 (Dialog, Tabs, Tooltip, DropdownMenu, Combobox, Accordion) | Kobalte 2.1 already peers on Solid 2 |
| `@angular/cdk` drag-drop (tab bar, split panes, `cdkAutoDropGroup`) | Custom pointer-events DnD | `@thisbeyond/solid-dnd` is still Solid 1-only |
| ngx-toastr | `solid-sonner` | Solid 2 peer |
| ngx-translate + messageformat | `@solid-primitives/i18n` + `intl-messageformat` | Keep `locale/*.po` and the extract script |
| ngx-colors, ngx-filesize, ngx-infinite-scroll | Native `<input type=color>` + small picker, `filesize` fn, IntersectionObserver | |
| Webpack per plugin | Vite + `@solidjs/vite-plugin` 3.x (library mode per plugin) | |
| electron-builder | `tauri build` (msi/nsis, dmg/app, deb/rpm/AppImage); snap via snapcraft wrapper | |

## 4. Phased plan

The guiding rule: keep the app shippable at every phase. Swap the backend first while keeping Angular, then swap the UI.

### Phase 0 — Groundwork
- Monorepo tooling: add a Cargo workspace (`src-tauri/`, `crates/tabby-*`) and move the JS build to Vite. Keep Webpack for Angular until Phase 3 if a mixed build gets painful.
- Upgrade TypeScript (the repo is on 4; Kobalte builds with TypeScript 7) and ESLint 8 / typescript-eslint 6.
- Extend the existing unit tests (23 files under `plugins/tabby-*/test`, run by `test:unit` and `test:ssh-term`) rather than starting from scratch; there is no E2E suite yet.
- Write golden tests for things that must not regress: config load/save round-trip, vault encrypt/decrypt with existing fixtures, profile migration, `.po` extraction, terminal middleware (OSC 7/1337, login scripts, UTF-8 splitting).
- Add an E2E harness: WebDriver via `tauri-driver` for Linux/Windows; record the current Electron flows as the baseline.
- Decide the plugin API v2 surface (section 5) and announce the deprecation.

### Phase 1 — Remove Node from the renderer, still on Electron
Goal: everything outside one adapter package talks only to a `Backend` interface. After this phase, swapping Electron for Tauri means writing a second adapter.
- Define a `plugins/tabby-core/src/api/backend.ts` contract: `streams` (open pty/ssh/serial/telnet/tcp, write, resize, close, output observable), `fs` (read/write/stat/list, used by SFTP drop and the linkifier), `keychain`, `fonts`, `processes`, `shells`, `config`, `plugins`, `window`, `updater`.
- Implement it in `tabby-electron` by **wrapping the existing Node code where it runs today**. Don't move it into the Electron main process: it gets rewritten in Rust in Phase 2, so moving it is throwaway work.
- Make blocking calls async. Tauri has no synchronous IPC, so these change:
  - `ipcRenderer.sendSync` in `tabby-electron/src/pty.ts` for `pty:spawn`, `pty:exists` and `pty:get-pid`.
  - `PlatformService.readClipboard(): string`: becomes a `Promise`, which touches the paste paths and is a plugin API change.
  - `getOSRelease()` and `getAppVersion()`: cache at boot.
  - `HostWindowService.isMaximized(): boolean`: keep current from window events.
- Replace `Buffer` with `Uint8Array` across the 80 call sites; port the vault to WebCrypto.
- Remove `@electron/remote`; turn on `contextIsolation`, `sandbox`, `nodeIntegration: false`.
- Exit criteria: no Node imports outside the `tabby-electron` adapter; the rest builds with the `tabby-web` polyfill set.

### Phase 2 — Tauri backend, Angular UI (biggest Rust effort)
- Start the webview bundle from the existing browser build (`web/`), which already runs without Node and has the `Buffer` polyfill, rather than from `app/src`.
- `src-tauri` app with multi-window support, window state, custom titlebar/frameless, vibrancy, docking/quake mode, tray, deep link, single instance, CLI, global shortcuts.
- Crates, in this order:
  1. `tabby-pty`: `portable-pty`, ConPTY, cwd and child process detection, graceful kill.
  2. `tabby-stream`: Channel-based binary streaming. Port the pause/resume-on-acknowledgement logic from `app/lib/pty.ts` as it is and add batching in Rust. Benchmark throughput against Electron early (target ≥ 50 MB/s sustained `cat`).
  3. `tabby-ssh`: the `russh` API shim from design decision 6 (auth incl. agent, Pageant and keyboard-interactive, channels, TCP forwards, agent forwarding, X11 channels, SFTP). Session orchestration stays in TypeScript.
  4. `tabby-serial`, `tabby-telnet` (simple: tokio TCP plus the existing JS telnet option negotiation, or move negotiation to Rust).
  5. `tabby-system`: keychain, fonts, shell discovery, UAC helper invocation, config IO with atomic writes, portable mode.
  6. `tabby-plugins`: registry search, install/uninstall, the `tabby-plugin://` scheme.
- New `tabby-tauri` package replaces `tabby-electron`: it implements `PlatformService`, `HostAppService`, `HostWindowService`, `FileProvider` and `Backend` on `@tauri-apps/api`, ported from `tabby-electron` (dock menu, docking, hotkeys, shell providers, path drop, SFTP/terminal context menus, SSH importers, updater, linuxProcess).
- Keep using the existing config folder explicitly (for example `~/.config/tabby` on Linux) instead of Tauri's default, which comes from the identifier and would be `~/.config/org.tabby`. No data needs copying. Honor `TABBY_CONFIG_DIRECTORY` and portable mode.
- Keychain: match keytar's entry naming exactly (see the library table) and test against real entries keytar wrote.
- Keep the app's identity so nothing breaks for existing installs:
  - app identifier `org.tabby`
  - the same macOS signing identity, so keychain access permissions carry over without prompts
  - the same Windows install path and AppUserModelID (set in commit 63522d63), so taskbar pins keep working
- Update path: one last Electron release downloads and launches the Tauri installer, because `electron-updater` can't install a Tauri package.
- Font ligatures: `xtermFrontend.ts` loads `@xterm/addon-ligatures`, which probably reads font files through Node (not verified). Either serve font file bytes from Rust or fall back to CSS ligatures with the DOM renderer.
- Packaging: `tauri build` matrix, code signing/notarization, updater feed, snap. Drop `electron-builder.yml` and the native-module rebuild scripts.
- Exit criteria: feature parity on Windows/macOS/Linux with the Angular UI running on Tauri. Ship as a beta channel.
- **Decision point:** users gain most from Tauri itself (smaller downloads, less memory). Phase 3 brings no user-visible features, so decide here whether to go straight to Solid or upgrade Angular first and move to Solid later.

### Phase 3 — Solid 2 UI, incremental
Mount Solid islands inside Angular host components, then replace the shell last. Keep the side-by-side period short:
- Use one shared overlay host for modals, dropdowns and toasts from both frameworks, so focus trapping, stacking order and Escape handling don't compete; route hotkeys through one path.
- When Solid code updates Angular services, wrap the update in `NgZone.run` inside the bridge, or Angular won't notice the change.
- **3a. Foundations**
  - The service container (`plugins/tabby-core/src/di`), a context provider, and an `inject()` helper.
  - An RxJS→Solid bridge (`useObservable(obs) = createMemo(() => from(obs))`).
  - Kobalte-based primitives: `Modal` service equivalent to `NgbModal.open()` returning a promise, `Dropdown`, `Tabs`, `Tooltip`, `Typeahead`.
  - i18n wrapper, toasts.
  - Directive replacements as `ref` factories: autofocus, dropZone, fastHtmlBind, alwaysVisibleTypeahead.
  - A Pug→TSX conversion checklist.
- **3b. Leaf views first:**
  - Settings sub-pages (tabby-settings ×14)
  - Profile editors (SSH, serial, telnet, local)
  - Selector/command palette
  - Plugin manager
  - Color scheme editor
  - Vault/password modals
  - SFTP panel
  - Port forwarding settings
  - Login scripts
  - The built-in sidebar (`tabby-better-sidebar`, 16 components; see section 5a)
  - Each converted view is a Solid component behind an Angular wrapper, so it ships as soon as it's done.
- **3c. Terminal tab:**
  - Port `BaseTerminalTabComponent` (~950 LOC) and `ConnectableTerminalTab` into a Solid component plus a non-UI `TerminalTabController` class.
  - Decorators, search bar, context menus, the reconnect overlay and the xterm frontend wiring come with it.
  - Keep the `TerminalDecorator` API with the same lifecycle hooks.
- **3d. Shell:**
  - `AppRootComponent`, `TabHeader`/tab bar with custom DnD.
  - `SplitTabComponent` (~1k LOC: recursive layout, resize handles, focus, drag-to-split).
  - Tab recovery, hotkeys, docking, window controls and theme switching.
  - Then remove Angular, zone.js, `reflect-metadata`, ng-bootstrap and Pug.
- Solid 2 rules to enforce with lint and review:
  - Writes are staged until the next microtask, and `batch` is gone. Use `flush()` only at imperative boundaries such as xterm sizing and focus.
  - Use split `createEffect(compute, effect)` and `onSettled` instead of `onMount`; return cleanups from effect functions.
  - Store updates use draft setters.
  - No `use:`, `on:` or `classList` (use `ref` factories, `onX` props, `class` object/array); context components instead of `.Provider`.
  - Run in dev mode to catch top-level reactive reads and owned-scope writes.

### Phase 4 — Plugin ecosystem and web target (parallel to Phase 3, off the critical path)
- Publish `tabby-plugin-sdk`: Vite preset, externals list, typings, a template repo and a migration guide from Angular plugins.
- Port the built-in plugins: tabby-auto-sudo-password, tabby-linkifier, tabby-community-color-schemes.
- Move `tabby-web` and `tabby-web-demo` onto the Solid build, coordinated with the separate server project that deploys `tabby-web`. `Backend` gets a web implementation over the existing tabby-web connection gateway, so one UI codebase serves Tauri and the browser.
- Plugin manager UI: flag incompatible (v1/Angular) plugins and keep the plugin blacklist and safe-mode boot.

### Phase 5 — Hardening and cut-over
- Performance:
  - Throughput and latency vs Electron.
  - WebGL renderer on WebKitGTK (Linux is the main risk, see below).
  - Memory per tab, startup time.
- Accessibility (Kobalte gives ARIA by default), keyboard-only navigation and RTL locales.
- Remove Electron, Angular, Webpack and their scripts/patches.
- Release as Tabby 2.0 with migration notes for users and plugin authors.

Phases 2 and 3b can overlap once Phase 1 is done.

## 5a. Built-in sidebar: tabby-better-sidebar (done in the current codebase)

[`tabby-better-sidebar`](https://github.com/TooMuhtsh/tabby-better-sidebar) by TooMuhtsh (MIT) now replaces the vanilla profile sidebar. It was imported in commit `2b5d1178` on branch `feature/builtin-better-sidebar` from upstream commit `e8f3726` (plugin version 1.0.11) as the built-in package `plugins/tabby-better-sidebar/`. See `plugins/tabby-better-sidebar/UPSTREAM.md`.

**What it brings:**
- A profile tree with pinned favourites, tags, live connection status and an active-sessions dock.
- A contextual SFTP browser inside the sidebar, with a transfer manager and conflict handling.
- Dragging remote files out to the OS.
- Workspaces, SSH tunnels, snippets, notes and an icon picker.

**What was done:**
- Removed the vanilla sidebar: `profileTree.component` (ts, pug, scss), its slot in `appRoot.component.pug`, the `showProfileTree` default and its settings toggle.
- Registered it in `scripts/vars.mjs`, after `tabby-ssh`.
- Built with Tabby's shared webpack and TypeScript config. Side-effect stylesheets are injected with `style-loader`, and `http` and `crypto` are externals.
- Removed the plugin's vendored `tabby-ssh` typings and its type shims for `tabby-core`, `tabby-settings`, `tabby-ssh` and `ngx-toastr`; it compiles against this repo's sources.
- Fixed the drift that surfaced:
  - `SFTPPanelComponent` now takes `CommandService`.
  - `PlatformService` in tabby-core now declares the optional parameters the Electron implementation already accepts (`startDownload` `filePath`, `startUpload` `paths`, `pickDirectory` `title` and `buttonLabel`).
  - Five null checks.
- Plugin loader: a user-installed `tabby-better-sidebar` is skipped in favour of the built-in one, and `tabby-better-sidebar-miller` (a fork) is blacklisted.
- A scoped ESLint override relaxes the style rules the imported code doesn't follow.
- Settings stay under `sidebarPlus.*`, so users of the npm plugin keep their tags, favourites and workspaces.

**What remains for the migration:**
- **Phase 1:**
  - Route its Node use through `Backend`: `fs`, `path`, `os`, `crypto`, a local `http` server for drag-out, `child_process` for the editor launcher, and `@electron/remote`.
  - Replace its host-internals checks (`hostCompat.ts`) and its DOM mounting into `.window.d-flex` (`mount.service.ts`) with a proper slot in `appRoot`.
- **Phase 2:**
  - Drag-out to the OS: download to a temp file in Rust, then start a native drag. A community Tauri drag plugin exists (not verified); this replaces the local HTTP server and Electron `startDrag`.
  - The editor launcher spawns from Rust, and the SFTP browser runs on the `russh` shim's SFTP.
- **Phase 3:** rewrite its components in Solid with the shared Kobalte primitives and the custom drag and drop used by the tab bar. Its sidebar tree (about 6,000 lines) and SFTP browser (about 3,400) are the two largest components in the app.
- **Size:**
  - The icon sets are already split into lazily loaded chunks: about 5.3 MB and 12.8 MB.
  - The source includes a 12.5 MB `dashboardIcons.json`. Consider trimming it.
- **Decisions (8 December 2026):**
  - The sidebar is on by default for everyone and can be switched off in its settings.
  - Both SFTP interfaces (the sidebar browser and `tabby-ssh`'s panel) stay for now; revisit when Phase 3 rewrites them in Solid.
  - Both tunnel editors (the sidebar dialog and the SSH profile's port forwarding settings) stay for now; they share tabby-ssh's forwarding engine.

## 5. Plugin API v2 (sketch)

```ts
// plugin entry (ESM)
import { definePlugin, CommandProvider, ProfileProvider } from 'tabby-core'

export default definePlugin({
  id: 'tabby-ssh',
  providers: [
    { provide: ProfileProvider, useClass: SSHProfilesService, multi: true },
    { provide: CommandProvider, useClass: SSHCommandProvider, multi: true },
  ],
  settingsTabs: [{ id: 'ssh', title: 'SSH', component: () => import('./SSHSettings') }],
})
```
- Same token names as today, so most plugin logic ports mechanically.
- Components are plain Solid components; services keep constructor injection through `inject()`.
- Native capabilities only through `Backend`. Plugins can't run Rust; a "native helper" escape hatch could come later as a sidecar.

## 6. Risks and mitigations

| Risk | Mitigation |
|---|---|
| **Keyboard input across webviews**: WKWebView and WebKitGTK differ from Chromium on Option-as-Meta, dead keys, IME composition and whether Cmd+W/Cmd+Q are swallowed | Test keyboard input in the first spike, not only throughput; keyboard tests per OS in the E2E suite |
| **Linux WebKitGTK**: weaker WebGL and perf, font metric differences, no transparent windows on some compositors, known Wayland + NVIDIA rendering bugs, WebGL2 not always available, version varies by distro | Benchmark xterm webgl/canvas/DOM renderers in Phase 0; keep the DOM-renderer fallback; test Wayland vs X11 and NVIDIA |
| Blocking calls (`sendSync`, sync clipboard and window getters) | Make them async in Phase 1; cache static values at boot |
| Font ligatures addon may need Node | Serve font bytes from Rust or use CSS ligatures |
| Existing users stranded on Electron | Final Electron release hands over to the Tauri installer; keep identifier, signing identity, install path and AppUserModelID |
| Three different webviews (WebView2, WKWebView, WebKitGTK) → CSS/font inconsistencies | Visual regression screenshots per OS in CI |
| IPC throughput for terminal output | Raw-binary Channels, chunk coalescing (~16 ms / 64 KB), credit backpressure; benchmark first in Phase 2 |
| SSH parity (many edge-case auth/proxy paths) | Keep the session code in TypeScript over a `russh` shim; integration tests against OpenSSH, Dropbear and agent containers in CI |
| Third-party plugins break | Plugin API v2 + SDK + guide; compatibility badge in the plugin manager; keep the 1.x Electron line on maintenance during the transition |
| Keychain and config compatibility | Match keytar's entry naming explicitly and test with keytar-written entries; keep the existing config folder; vault test fixtures |
| Solid 2 ecosystem still young (solid-dnd and corvu not on 2.x) | Rely on Kobalte (Solid 2 ready) and in-house DnD; pin versions |
| Plugins load a second copy of Solid or a mismatched version | Import map singletons; SDK pins the host version; loader checks it |
| Angular and Solid side by side in Phase 3 | One shared overlay host and hotkey path; `NgZone.run` in the bridge; keep the period short |
| No E2E suite; unit tests cover only some packages | Extend the unit tests and add E2E in Phase 0 before any code moves |
| Old toolchain (TypeScript 4, ESLint 8) | Upgrade in Phase 0 |
| Windows elevated tabs (`tabby-uac` C# helper) | Keep the helper binary and spawn it from Rust as a sidecar |
| Touch Bar, `@electron/remote`-only features | Intentionally dropped; document it |
| Built-in sidebar: about 18 MB of icon chunks (already lazy) and a 12.5 MB source JSON | Trim the icon sets |
| Built-in sidebar: depends on Node, Electron drag-out and host internals | Route through `Backend`; native drag-out in Rust; replace host checks with core APIs |
| Built-in sidebar: duplicate SFTP and tunnel interfaces | Kept on purpose for now; revisit in Phase 3 |
| Built-in sidebar: upstream keeps evolving separately | Imported commit recorded in `UPSTREAM.md`; merge upstream changes deliberately or own the code |

## 7. Package-by-package checklist

| Package | Backend work | UI work |
|---|---|---|
| app | Replace with `src-tauri` (windows, CLI, URL handler, updater, portable, Sentry, plugin store) | Bootstrap → Solid `render()` + plugin loader |
| tabby-core | Vault → WebCrypto; `Backend` API; remove the vanilla profile tree | 23 components (22 once `profileTree` is gone) incl. AppRoot, SplitTab, tab header, selector, modals; services → container; 5 directives |
| tabby-electron | Phase 1: becomes the `Backend` adapter wrapping today's Node code. Phase 2: → `tabby-tauri` (14 shell providers, docking, dock menu, hotkeys, file provider, updater, UAC) | Context menus via Tauri `Menu` |
| tabby-terminal | Session → stream handle | 14 components, xterm frontend, decorators, search, color scheme editor |
| tabby-local | PTY + shells + process info in Rust | 5 components |
| tabby-ssh | `russh` shim backed by the russh crate; orchestration stays in TypeScript | 10 components (profile editor, SFTP panel, forwards, keyboard-interactive) |
| tabby-serial | serialport crate | 2 components |
| tabby-telnet | `net` shim over tokio TCP | 2 components |
| tabby-better-sidebar (built in) | Node use via `Backend`; native drag-out; editor launch and SFTP via Rust | 16 components |
| tabby-settings | — | 14 components (largest Pug surface) |
| tabby-plugin-manager | Rust registry/install | 1 component |
| tabby-linkifier | fs stat via Backend | — |
| tabby-auto-sudo-password, tabby-community-color-schemes | — | Rebuild as v2 plugins |
| tabby-web, tabby-web-demo, web | Web `Backend` impl | Share the Solid UI |
| build/scripts/patches | Drop native rebuild/electron-builder; add `tauri build`, updater signing | Vite configs, i18n extract for TSX |

## 8. First concrete steps
1. Spike: a Tauri window running xterm.js 6 over a `portable-pty` raw Channel, with throughput numbers on all three OSes, WebKitGTK renderer results, and keyboard input checks (Option as Meta, dead keys, IME, Cmd+W/Cmd+Q). This tells us whether the plan is viable.
2. Spike: a Solid 2 settings page mounted inside the current Angular app, with the service container and `from()` bridge. This validates the incremental UI strategy.
3. Draft `Backend`, the async platform API changes, the `russh` shim and plugin API v2 interfaces for review.
4. Start Phase 1 on a long-lived branch.

## 9. Evaluation notes

An evaluation of the first draft against the code found these gaps and optimizations; all are now part of the plan above.

**Gaps (confirmed in the repo unless marked):**
1. Blocking IPC and sync platform methods (`sendSync` in `tabby-electron/src/pty.ts`; `readClipboard`, `getOSRelease`, `getAppVersion`, `isMaximized`) have no Tauri equivalent → Phase 1.
2. `@xterm/addon-ligatures` probably needs Node to read font files (not verified) → Phase 2.
3. No update path from `electron-updater` to Tauri, and app identity continuity (identifier, signing, install path, AppUserModelID) was missing → Phase 2.
4. keytar and `keyring` name entries differently by default (from general knowledge, not verified) → Phase 2 and library table.
5. Tauri's default config folder differs; keeping the existing path removes the need for a data migration → Phase 2.
6. Keyboard behaviour differs across webviews, and WebKitGTK has known Wayland/NVIDIA issues → first spike and risks.
7. Plugin loader traps: Solid singleton, version pinning, import-map timing, CSP, no isolation → design decision 5.
8. Angular and Solid side by side: competing overlays and hotkeys, zone change detection → Phase 3.
9. No E2E suite (unit tests exist under `plugins/tabby-*/test`) and an old toolchain (TypeScript 4, ESLint 8) → Phase 0.
10. `tabby-web` is deployed by a separate server project → Phase 4.

**Optimizations:**
- A. Phase 1 wraps Node code in place instead of moving it to the Electron main process.
- B. SSH keeps its TypeScript orchestration over a `russh` API shim, with similar shims for `net`, `serialport` and `keytar`.
- C. The Tauri webview bundle starts from the existing browser build in `web/`.
- D. The PTY pause/resume backpressure in `app/lib/pty.ts` is ported as it is.
- E. A decision point after Phase 2 on whether to do the Solid rewrite now.
- F. The web target is off the critical path.
