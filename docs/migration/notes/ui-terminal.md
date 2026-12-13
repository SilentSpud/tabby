# ui-terminal notes

Branch `migration/ws-ui-terminal`. Scope: tabby-terminal and tabby-local.

## Public API for dependants (read first)

`tabby-terminal` (`src/index.ts`) and `tabby-local` are `definePlugin()` modules: default exports
`terminalPlugin` (`id: 'tabby-terminal'`, imports core) and `localPlugin` (`id: 'tabby-local'`, imports
core + terminal). Aliases `tabby-terminal`, `tabby-local` are in `frontend/vite.config.ts` and
`frontend/tsconfig.json`. `tabby-settings` is temporarily aliased to `plugins/tabby-settings/src/api.ts`
(only `SettingsTabProvider`); ui-settings should point it at `src/index.ts`.

All old export names are kept; Angular component names are aliases of the Solid components.

### Tab classes (CONTRACTS 3.6)

- `BaseTerminalTabComponent<P>`: plain `@Injectable()` class, `constructor (injector: Injector)`,
  `static view = BaseTerminalTabView`, `static hostTag = 'terminal-tab'`. Subclasses declare
  `@Injectable()`, their own `constructor (injector, ...)`, `static hostTag` (old selector) and,
  if they add UI, `static view`.
- Reactive (getter + `Version`): `showSearchPanel`, `pinToolbar`, `revealToolbar`, `backgroundColor`,
  `frontendIsReady`, `zoom`, `liveSession` (reactive read of `session`, bumped by `setSession`).
  `session` and `enableToolbar` stay plain fields so subclasses can redeclare them
  (`session: SSHShellSession|null = null`, `enableToolbar = true` keep working).
- `BaseSession.open` is now a reactive accessor (no subclass may declare an `open` field).
- `tab.element` is `{ nativeElement: hostElement }` (ElementRef compat, throws before first render);
  `tab.content` is `{ nativeElement }` of the frontend container once the view mounted.
- New: `attachView(contentEl)` (called by the view's `onSettled`; replaces the `setImmediate` attach),
  `hideSearch()`, `searchFocusRequested$`, `pendingSearchText`.
- Removed: `static template/styles/animations`, `zone`, `searchPanel` ViewChild.
- `ConnectableTerminalTabComponent<P>`: same API as before, `@Injectable()`.

### Views for subclasses

```tsx
export function SSHTabView (props: TabViewProps<SSHTabComponent>) {
    return <BaseTerminalTabView tab={props.tab} class='ssh-tab'>
        <TerminalToolbar tab={props.tab}>…buttons…</TerminalToolbar>
        <Show when={…}><SFTPPanel class='terminal-panel-slide' /></Show>
    </BaseTerminalTabView>
}
```

`BaseTerminalTabView` root is `div.terminal-tab` (was `:host`) with classes `toolbar-enabled`,
`toolbar-pinned`, `toolbar-revealed`, `with-title-inset`, `animated`. `.terminal-panel-slide`
replaces the `panelSlide` animation. `TerminalToolbar` root is `div.terminal-toolbar`.

### Settings components (Solid, `options` + `update(fn)` like SOLID_PORTING example 2)

- `LoginScriptsSettings({ options: LoginScriptsOptions, update })` (alias `LoginScriptsSettingsComponent`);
  no `save()` any more, edits go through `update`.
- `StreamProcessingSettings({ options, update })`, `InputProcessingSettings({ options, update })`.
- `ColorSchemeSelector({ value, onChange })`, `ColorSchemePreview({ scheme, fontPreview? })`,
  `ColorPicker` re-exported from tabby-core.
- tabby-local: `LocalProfileSettings` (ProfileSettingsProps), `CommandLineEditor({ options, update })`,
  `EnvironmentEditor({ value, onChange })`.
- Settings tab providers return Solid components with no props (direct, not `lazy()`).

### Decorators / providers

`TerminalDecorator`, `TerminalContextMenuItemProvider`, `TerminalColorSchemeProvider`, `ShellProvider`,
`UACService` unchanged (now tabby-core DI). `LocalProfilesService` takes `ShellProvider` as optional.

## Shared files touched

- `frontend/vite.config.ts`, `frontend/tsconfig.json`: aliases, paths and includes for terminal, local
  and settings, plus an alias `@xterm/addon-ligatures` -> `lib/addon-ligatures.mjs` (the package's
  `main` points to a `.js` that is not shipped).
- `frontend/src/builtins.ts`: `builtinPlugins(platform, platformExtras = [])` now returns
  `[frontend, core, platform, terminalPlugin, localPlugin, ...platformExtras]`.
- `frontend/src/entry.tsx`: registers the shared modules `tabby-terminal`/`tabby-local`. In Tauri it
  passes `tauriLocalIntegrationsPlugin` as a platform extra and runs `terminalProbe` next to `bootProbe`.
- `frontend/src/terminalProbe.ts` (new): real-app self-test, active only with `TABBY_TERMINAL_PROBE`.
- `frontend/src/coreBoot.test.tsx` (ui-core's test): destroys the split before the injector. Without
  that, an unhandled "Injector(root) has been destroyed" from `SplitTabPaneLabel` failed the vitest
  run. This happens on `origin/migration/tauri-solid` as well, with or without the terminal plugins.
- `plugins/tabby-tauri/src/integrations.ts`: the local-terminal providers (`TauriShellProvider`, `TauriUACService`,
  `TauriPathDropDecorator`, `TauriExportTerminalContextMenu`) moved to the new
  `plugins/tabby-tauri/src/integrations.local.ts` (`tauriLocalIntegrationsPlugin`), which imports tabby-local.
  `integrations.ts` keeps the SSH/SFTP part.
- `scripts/test-hooks.mjs`: `Version` stub in the tabby-core test stub.
- `plugins/tabby-terminal/package.json`, `plugins/tabby-local/package.json`: Angular/ng-bootstrap peers replaced by
  `solid-js`/`@solidjs/web`; `ngx-colors` dropped.

## Verification

- `frontend`: `tsc --noEmit` is clean, vitest passes 136/136, and `vite build` succeeds.
  `npm run test:unit` passes 212/212.
- New tests are in `frontend/src/uiTerminal.test.tsx`. They cover plugin wiring (services, profile,
  decorator, color scheme and settings providers), `LoginScriptsSettings`, `EnvironmentEditor`,
  `ColorSchemePreview`, and the command-line quote/parse round trip.
- `cargo build -p tabby-app --features custom-protocol` succeeds.
- The real app was tested with the `TABBY_TERMINAL_PROBE` run below, under Xvfb on WebKitGTK, with
  both `terminal.frontend: xterm-webgl` and `xterm`. Each step passed:
  - It opened a local `/bin/sh` tab (host `<terminaltab>`). `echo probe-$((6 * 7))` was read back as
    `probe-42` from `xterm.buffer.active`.
  - Resizing the native window to 600x400 changed the size from 99x33 to 74x20, and `stty size` in the
    shell printed `20 74`.
  - `splitTab(tab, 'r')` produced two panes. Both refitted to 61 columns, and the second shell echoed.
  - `app.closeTab(split)` left 0 tabs. The session closed and the host element was removed.
- Rendering in WebKitGTK: `webgl2` is available. With `xterm-webgl` the WebGL addon is active (canvases,
  no DOM rows). With `xterm` the DOM renderer is used (33 `.xterm-rows` divs). Screenshots:
  `docs/migration/screenshots/ui-terminal/split-webgl.png` and `split-dom.png`.
- Ligatures: `@xterm/addon-ligatures` 0.10 loads in WebKitGTK without errors and without Node. It uses
  `fs` only when there is no `window`. WebKitGTK has no `queryLocalFonts`, so the addon falls back to its
  built-in ligature list. No ligature font was installed on the test machine, so the glyph shaping itself
  was not checked visually. The addon stays enabled behind `terminal.ligatures`.

### How to run the probe

```sh
cd frontend && npx vite build && cd .. && CARGO_BUILD_JOBS=6 cargo build -p tabby-app --features custom-protocol
P=$(mktemp -d); mkdir -p $P/cfg/tabby
printf 'enableWelcomeTab: false\nterminal:\n  frontend: xterm-webgl\n' > $P/cfg/tabby/config.yaml
XDG_CONFIG_HOME=$P/cfg XDG_DATA_HOME=$P/data TABBY_TERMINAL_PROBE=$P/report.json \
  TABBY_TERMINAL_PROBE_HOLD=6000 TABBY_TERMINAL_PROBE_QUIT=1 \
  xvfb-run -a dbus-run-session -- ./target/debug/tabby
cat $P/report.json   # "ok": true
```

During the hold, the probe writes `report.json.hold`, so an external `import -window root` can capture the
split layout.

## Deviations / known gaps

- `EnvironmentEditor`: Solid 2 store writes are staged, so a structural edit (add or delete) now builds
  the emitted model from an edited copy instead of reading it back from the store. The old code emitted
  the stale list.
- With the DOM renderer, the `.content div[style]:last-child { background: black }` rule (kept from
  upstream) paints the pane black instead of the theme background. This is upstream behaviour and was
  left unchanged.
- Settings components were checked in vitest and the typecheck but not opened in the real settings UI.
  ui-settings owns that host.
- The local tab's context menu and the zmodem and path-drop decorators are registered and compile, but
  were not exercised interactively.

## Status

Done for the scope above. tabby-terminal and tabby-local have no `@angular`, `ng-bootstrap`, `ngx-*`,
`.pug`, `NgZone`, `setImmediate` or `nodeRequire` (one comment mentions the old `setImmediate`).
