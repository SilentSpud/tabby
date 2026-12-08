# ui-terminal notes

Branch `migration/ws-ui-terminal`. Scope: tabby-terminal and tabby-local.

## Public API for dependants (read first)

`tabby-terminal` (`src/index.ts`) and `tabby-local` are `definePlugin()` modules: default exports
`terminalPlugin` (`id: 'tabby-terminal'`, imports core) and `localPlugin` (`id: 'tabby-local'`, imports
core + terminal). Aliases `tabby-terminal`, `tabby-local` are in `frontend/vite.config.ts` and
`frontend/tsconfig.json`. `tabby-settings` is temporarily aliased to `tabby-settings/src/api.ts`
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

- `frontend/vite.config.ts`, `frontend/tsconfig.json`: aliases/paths/includes for terminal, local, settings.
- `scripts/test-hooks.mjs`: `Version` stub in the tabby-core test stub.

## Status

Work in progress: real-app proof, builtins registration, tests and ligatures check still to do.
