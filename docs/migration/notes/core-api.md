# core-api notes

Branch `migration/ws-core-api`. The contract for tab views is CONTRACTS.md 3.6, "Views and tabs".

## Deviations and things other workstreams must know (read first)

1. **`tabby-core` resolves to `plugins/tabby-core/src/index.ts`**, which is now the `definePlugin()` module
   (`corePlugin`, the default export, imports `coreUIPlugin`). `src/solid.ts` only re-exports it. The
   frontend `tsconfig.json` paths and the Vite alias were changed to match (these are shared files).
   `tabby-tauri` is also aliased to `plugins/tabby-tauri/src/index.ts`.
2. **Platform plugins.** The frontend picks the platform in `entry.tsx`:
   - Inside Tauri (`__TAURI_INTERNALS__`) it uses `tauriPlugin` from tabby-tauri, as a lazy chunk.
   - Otherwise it uses `browserPlatformPlugin` from `frontend/src/platform/browser.ts`, which keeps config
     in localStorage under `tabby.config.yaml` and has no native features.

   `builtinPlugins(platform)` in `builtins.ts` returns `[frontendPlugin, corePlugin, platform]`.
   `globalThis.__TABBY_BACKEND__` still overrides the boot backend.
3. **`boot({ prepare })`** runs before the root injector exists and replaces the Angular
   APP_INITIALIZER. In Tauri, `prepareTauriBoot()` awaits `prepareTauriHost` (`app_info`/`os_info`)
   and merges `app_ready` into `BOOTSTRAP_DATA`: `executable`, `isMainWindow`, `userPluginsPath`,
   `cli`, and `windowID`. `windowID` is the window *label* (a string), not a number.
4. **The `TauriModule` constructor** became `TauriWindowController`, instantiated in the plugin's
   `bootstrap`. Providers that need tabby-terminal, tabby-ssh or tabby-local are in
   `plugins/tabby-tauri/src/integrations.ts` (`tauriIntegrationsPlugin`). That plugin is *not* in the built-ins
   until those packages are ported (ui-terminal / ui-connections should add it).
5. **AppModule constructor and the non-visual AppRoot logic** are in `bootstrapCore()` in
   `plugins/tabby-core/src/index.ts`:
   - opens the welcome tab
   - hotkeys (profiles, selectors, commands, `tab-N`)
   - MRU commit and close requests
   - `emitReady`
   - the updater check
   - a resize class
   - eager LocaleService and ThemesService

   The visual root is a placeholder `AppRoot` (`appRoot.component.tsx`): a tab bar with headers and
   close buttons, "+" (profile selector), and `TabBody` per tab. TODO(ui-core): the real title bar,
   tab headers, drag and drop, docking, the side bar, and SafeModeModal (shown as a toast for now).
6. **Tab views mount with `createRoot` + `insert`**, not `render()`. Solid 2 throws if `flush()` runs
   inside `onSettled`, which is where `TabBody` attaches tabs.
7. **Reactivity.**
   - The `Version` signals are created with `{ ownedWrite: true }`, because they are written from
     effects and components.
   - `HostWindowService.maximized`/`isFullscreen` are reactive.
   - The i18n version signal now has `ownedWrite` as well.
8. **ThemesService**:
   - Falls back to tabby-terminal's default color schemes when `terminal.colorScheme` is missing
     (core-only boot).
   - Takes over `#theme-css`.
9. **Webview console → Rust log.** `forwardConsoleToLog()` (tabby-tauri) is installed by `entry.tsx`
   in Tauri. Output goes to stdout and `<config>/logs/tabby.log` with a `[webview]` prefix.
10. **Removed APIs:**
    - `TabbyFormatedDatePipe`, `CustomMissingTranslationHandler`
    - `TabHeaderComponent` (from api)
    - `wrapPromise`: now a no-op, deprecated
    - NgZone, `ChangeDetectorRef`
    - Angular `EventEmitter`: tabby-core exports an RxJS-based `EventEmitter` with `emit()`
11. **`ProfilesService`** gets the settings tab via the `SETTINGS_TAB` token (`@Optional()`). tabby-settings
    must provide it.

## Wave 1 integration mismatches

Fixed on the TS side:
- **`fs_write_file` headers** are now `x-path`/`x-append`/`x-mode` (octal), matching
  `crates/tabby-system`. They were `x-fs-*` with a decimal mode. The test was updated.
- **Global hotkey.** The JS global-shortcut API is not permitted by the capabilities, and Rust already
  owns the toggle. TS now calls `app_register_global_hotkey({ specs })`.
- **Quit.** `tauri-plugin-process` is not registered, so `quit()` invokes `app_quit`.
- **Tests.** `plugins/tabby-core/test/{commandSelector,vaultPassphrase}.test.mjs` stub `modals.open` instead of
  `ngbModal.open`.

Rust / stream-unify follow-ups (not done here):
- `TauriBackend.plugins.listInstalled()` invokes `plugins_list_installed`, but the command is
  `plugin:tabby-plugins|plugins_list_installed`. Boot logs "Command plugins_list_installed not
  found" and continues with built-ins only. This is in the plugin invoke paths that stream-unify owns.
- `tauri-plugin-process` is not registered, so `relaunch()` (`TauriHostAppService.relaunch`,
  `TauriUpdaterService`) fails. Register it, or add an `app_relaunch` command.
- `tauri-plugin-cli` is not registered, so `TauriHostAppService.handleLaunchArguments` (`getMatches()`)
  cannot work. `app_ready` already returns `cli`, and `prepareTauriBoot` passes it through as
  `BOOTSTRAP_DATA.cli`. Switch the TS side to that (ui-core or whoever owns the CLI), or register the
  plugin.
- `tauri-plugin-os` is not registered. `host.ts` falls back to `os_info`, which works, but the
  synchronous facts are unset until `prepareTauriHost` resolves. It is now always awaited before
  services start.

## Left on Angular

- **Packages:** tabby-terminal, tabby-local, tabby-ssh, tabby-serial, tabby-telnet, tabby-settings,
  tabby-plugin-manager, tabby-linkifier, tabby-auto-sudo-password, tabby-community-color-schemes,
  tabby-better-sidebar, tabby-electron, tabby-web, and tabby-tauri's `integrations.ts`.
- **tabby-core components and directives**, unused by the Solid build:
  - components: `appRoot`, `checkbox`, `profileIcon`, `promptModal`, `safeModeModal`,
    `selectorModal` (`.ts`), `selfPositioning`, `splitTabDropZone`, `splitTabPaneLabel`,
    `splitTabSpanner`, `startPage`, `tabBody` (`.ts`), `tabHeader`, `titleBar`, `toggle`,
    `transfersMenu`, `windowControls`
  - directives: `alwaysVisibleTypeahead`, `autofocus`, `cdkAutoDropGroup`, `dropZone`, `fastHtmlBind`

  Solid replacements exist for `PromptModal`, `SelectorModal`, `RenameTabModal`, `UnlockVaultModal`,
  `WelcomeTab`, `TabBody`, `SplitTabView` (overlay only: TODO spanners, drop zones and pane labels) and
  the placeholder `AppRoot`.
- **`setImmediate` / `nodeRequire` remain** in tabby-serial `serialTab`, tabby-settings
  `settingsTabBody`, tabby-terminal `baseTerminalTab` and `xtermFrontend`. These are for their porters.

## Verified

- `cd frontend && npx tsc -p . --noEmit` is clean.
- `npx vitest run`: 116/116. New: `frontend/src/coreBoot.test.tsx` covers ConfigProxy reactivity,
  config load/save/changed$, core boot rendering the welcome tab, TabsService + tab host lifecycle and
  moving, AppService reactivity, and split layout.
- `npx vite build` passes.
- `CARGO_BUILD_JOBS=6 cargo build -p tabby-app --features custom-protocol` passes.
- `npm run test:unit`: 213/213.
- **Boot proof (Tauri, real backend)** ran with a seeded config:
  `language: de-DE`, `appearance.tabsLocation: bottom`, `enableWelcomeTab: true`.

  ```sh
  P=$(mktemp -d); mkdir -p $P/cfg/tabby
  printf 'enableWelcomeTab: true\nlanguage: de-DE\nappearance:\n  tabsLocation: bottom\n' > $P/cfg/tabby/config.yaml
  XDG_CONFIG_HOME=$P/cfg XDG_DATA_HOME=$P/data TABBY_BOOT_PROBE=$P/report.json TABBY_BOOT_PROBE_QUIT=1 \
    xvfb-run -a dbus-run-session -- ./target/debug/tabby
  cat $P/report.json
  ```

  Result: `ok: true`, `platform: Linux`, `configPath` in the temp dir, `configTabsLocation: bottom`,
  rendered tab bar plus the `Willkommen` tab (German, from the config). PTY `/bin/sh -c 'echo …'`
  output was `pty says 42\r\n` with exit `{code: 0}`, via the unprefixed `stream_*`/`pty_spawn`
  commands. The app then quit with exit code 0. The probe is `frontend/src/bootProbe.ts`; it only
  runs when the process has `TABBY_BOOT_PROBE`.
- **`vite dev` in a browser:** loaded `http://127.0.0.1:<port>/` in WebKitGTK under xvfb.
  - Plugins `tabby-core-ui, tabby-frontend, tabby-core, tabby-browser-platform` started and the tab
    bar rendered.
  - With `enableWelcomeTab: true` in localStorage, the welcome tab view renders. The web config
    defaults turn it off.
  - No console errors.
