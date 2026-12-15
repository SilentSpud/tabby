# ui-settings notes

Branch `migration/ws-ui-settings`. Scope: all of **tabby-settings** and **tabby-plugin-manager** ported to Solid.
Neither package contains `@angular/*`, `@ng-bootstrap/*`, `ngx-*`, `.pug`, `NgZone`, `setImmediate` or `nodeRequire` any more.

## What is done

- **The settings tab** (`SettingsTabComponent`, `static view = SettingsTabView`, host tag `settings-tab`):
  - vertical navigation: Application, the prioritized providers, a spacer, the other providers, then Config file;
  - the Application page;
  - the restart prompt;
  - check for updates;
  - the config file editor, with YAML validation, show-on-disk and a read-only defaults view.
- **Settings pages:**
  - Window: appearance, docking, tabs, panes and hacks;
  - Hotkeys: filter, duplicate warnings, `MultiHotkeyInput`, and `HotkeyInputModal`, which records keystrokes and closes after 1 s;
  - Profiles & connections: groups, collapse state and the New menu;
  - `EditProfileModal` and `EditProfileGroupModal`;
  - Vault: set the passphrase, show a secret, file secrets;
  - Config sync;
  - Release notes, as its own tab with infinite scroll.
- **Release notes rendering:** release notes are rendered with `marked` v18 and passed through a small allow-list sanitizer (`src/sanitize.ts`).
- **The `SettingsTabProvider` interface is unchanged**, except that `getComponentType()` returns a Solid component. See "Adding a settings page" below.
- **Plugin manager** (`tabby-plugin-manager`), on `Backend.plugins.search/install/uninstall`:
  - Available and Installed tabs;
  - debounced search;
  - install, upgrade and uninstall, with a busy state and an error alert;
  - enable and disable through `pluginBlacklist`, which also requests a restart;
  - "Plugins folder" button;
  - built-in plugins are protected.
- **Hotkeys:** `settings-tab.<id>` hotkeys open the page with that id.
- **Config sync:** `ConfigSyncService` is ported to tabby-core DI.

## Verified

- `npm run typecheck` in `frontend/` is clean.
- `npx vitest run`: 141/141 tests pass.
  - New files: `plugins/tabby-settings/src/settings.test.tsx` (8 tests) and `plugins/tabby-plugin-manager/src/pluginManager.test.tsx`.
  - There is 1 unhandled error, "Injector(root) has been destroyed", from ui-core's `coreBoot.test.tsx`. It still happens with my plugins removed from builtins, so it is not caused by this workstream.
- **In the real app:**
  - Build steps: `vite build`, then `cargo build -p tabby-app --features custom-protocol`, then xvfb with `TABBY_BOOT_PROBE`.
  - The `settings` section of the probe report shows:
    - the tab opened;
    - all 8 pages rendered;
    - a toggle click (`appearance.lastTabClosesWindow`) was written to `config.yaml` on disk (`savedOnDisk: true`);
    - `restartPrompt: true`;
    - `pluginsPage: true`, and the live npm search returned results.
- **Screenshots** of the real app on Xvfb are in `docs/migration/screenshots/ui-settings/`. They cover application, window, profiles, vault, plugins, group-modal and hotkey-modal.

## Deviations (read first)

1. **`ConfigService.restartRequested` is now reactive.** It is a getter/setter backed by a `Version` in `plugins/tabby-core/src/services/config.service.ts`. This is a small additive change in core, needed for the restart button.
2. **Profile settings slot.**
   - `EditProfileModal` hands the provider's `settingsComponent` a `ProfileSettingsProps<P>`: `{ profile, update, onSave }`.
   - `profile` is the ConfigProxy for the profile and is re-read reactively.
   - **Every write must go through `props.update(fn)`.** A direct assignment changes the proxy but does not re-render.
3. **Settings hotkeys reuse the open tab.** `settings-tab.<id>` reuses an already open settings tab and switches its page, as the menu command already did.
4. **`HotkeyInputModal` opens with `{ keyboard: false }`**, so that Escape can be recorded instead of closing the modal.
5. **The plugin manager talks only to `Backend.plugins`**, not to Node `npm`. Plugin installs from the UI were tested against a mock backend in vitest. The real app only exercised search and the page itself; no real package was installed during the probe.
6. **Config keys owned by unported packages are not saved.** ConfigProxy only saves keys that exist in the merged defaults. Keys owned by packages that are not loaded yet are not persisted, and toggles for them are hidden, for example `terminal.*` and `web.*`. These come back automatically when those packages register their `ConfigProvider`.
7. **`ProfileIcon` now comes from tabby-core.** The local `profileIcon.tsx` was removed, and the icon list moved to `components/icons.ts`.
8. **The group modal reuses the `.edit-profile-modal` styles** from `editProfileModal.component.scss`. This keeps the native color input 50px wide; WebKitGTK otherwise draws it full width.

## Plugging a per-profile settings component in (ui-terminal, ui-connections)

```tsx
import type { ProfileSettingsProps } from 'tabby-core'

export function SSHProfileSettings (props: ProfileSettingsProps<SSHProfile>) {
    props.onSave(() => { /* last-minute normalisation, was save() */ })
    return <input class='form-control'
        value={props.profile.options.host}                                  // read in JSX: reactive
        onInput={e => props.update(p => { p.options.host = e.currentTarget.value })} />
}

// in the provider
class SSHProfilesService extends ProfileProvider<SSHProfile> {
    settingsComponent = SSHProfileSettings
}
```

- Use `FormLine`, `ToggleLine`, `ConfigToggle`, `RadioButtons`, `ValueSelect` and `createConfigSaver` from `tabby-settings`
  for the usual form layout. `ConfigToggle` binds a boolean config key by its dotted path and saves on change.
- To open the editor from elsewhere, call `showProfileEditModal(modals, profilesService, profile, { provider?, defaultsMode?, clone? })`.

## Adding a settings page

```ts
@Injectable()
class MySettingsTabProvider extends SettingsTabProvider {
    id = 'my-page'; icon = 'cog'; title = 'My page'; weight = 10
    getComponentType () { return MySettingsPage }   // a Solid component, no props
}
// definePlugin({ providers: [{ provide: SettingsTabProvider, useClass: MySettingsTabProvider, multi: true }] })
```

To open the page directly: `useService(SettingsCommandProvider).open('my-page')`.

## Shared files touched (additive)

- `plugins/tabby-core/src/services/config.service.ts`: the reactive `restartRequested` (see deviation 1).
- `frontend/vite.config.ts` and `frontend/tsconfig.json`: aliases and paths for `tabby-settings` and `tabby-plugin-manager`.
- `frontend/src/builtins.ts`: two imports and two plugin entries.
- `frontend/src/entry.tsx`: `registerSharedModule('tabby-settings', ...)`.
- `frontend/src/settingsProbe.ts` (new) and `frontend/src/bootProbe.ts`: the `settings` report section, plus the screenshot tour behind `TABBY_SETTINGS_PROBE_TOUR`.

## How to test

```sh
cd frontend && npm run typecheck && npx vitest run
npx vite build && cd .. && cargo build -p tabby-app --features custom-protocol
# boot probe: report.json gets a "settings" section
TABBY_BOOT_PROBE=/tmp/x/report.json TABBY_BOOT_PROBE_QUIT=1 XDG_CONFIG_HOME=/tmp/x/cfg xvfb-run target/debug/tabby
```

**Screenshot tour.** Set `TABBY_SETTINGS_PROBE_TOUR=<file>` as well.

- The app walks through the pages and the group and hotkey modals.
- At each step it writes the step's name to `<file>`, then waits for that file to be deleted.
- Use this to drive `import -window root` on the Xvfb display.

## What is left

- **Config sync and CORS:** config sync uses `fetch` from the webview. Cross-origin requests to the sync server may be blocked by CORS. This needs an HTTP command from the backend (app-shell or stream-unify area).
- **Release notes:** the release notes fetch to api.github.com may hit the same CORS issue. It has not been checked in the app.
- **Real plugin install:** test a real install and uninstall in the app once app-shell relaunch lands.
- **Hotkey chips overflow:** at narrow widths the hotkey chips overflow the right-hand column. This is the same layout as before (`col-4`, nowrap) and is cosmetic.
- **Old webpack configs:** remove the old webpack configs of both packages in Wave 3.
