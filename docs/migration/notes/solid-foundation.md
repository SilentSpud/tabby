# solid-foundation notes

Branch `migration/ws-solid-foundation`. Porting guide for Wave 2: `docs/migration/SOLID_PORTING.md`.

## Deviations from the contracts and things other workstreams must know

1. **Solid 2 stores do not mutate the object they wrap** (unlike Solid 1): `createStore(obj)` + setter leaves
   `obj` unchanged; `snapshot(store)` gives the current plain value. The Angular habit of mutating
   `config.store.x` / an `@Input` object and then calling `config.save()` does not carry over. Whoever ports
   `ConfigService` (ts-backend / ui-settings) should decide its write API with this in mind; the guide's
   convention for components is `options` (read) + `update(draft => …)` (write).
2. **Writes are staged**: after `setX(v)`, `x()` returns the old value until the microtask flush (or `flush()`).
3. **Where `tabby-core` resolves.** In the Vite app and the plugin import map, `tabby-core` is
   `plugins/tabby-core/src/solid.ts` (DI + UI layer), not the Angular `index.ts`. Ported services should be exported
   from `solid.ts` until `index.ts` itself becomes the `definePlugin()` module.
4. **Dependencies live in the root `package.json`** (devDependencies, additive): solid-js 2.0.5, @solidjs/web 2.0.5,
   @solidjs/vite-plugin, @kobalte/core 2.1.0, solid-sonner, @solid-primitives/i18n, intl-messageformat,
   @floating-ui/dom, es-module-shims, vite 8, vitest 5, jsdom, testing-library, js-yaml, semver. A single copy is
   needed for both `frontend/` and the `plugins/tabby-*/src` files it compiles. `frontend/package.json` only holds
   TypeScript 5.9 (the root keeps 4.9 for Angular) and `@xterm/xterm`.
5. **Plugin ids**: the UI layer is `coreUIPlugin` (`id: 'tabby-core-ui'`); frontend wiring is `frontendPlugin`
   (`'tabby-frontend'`: .po loader and initial language). The real `tabby-core` plugin will import them.
6. **Backend at boot.** ts-backend owns `Backend` (CONTRACTS 3.1). The frontend boot only needs
   `config.read()` and `plugins.listInstalled()`, declared structurally as `BootBackend`
   (`frontend/src/boot/backend.ts`), so the real `Backend` fits without an import. It is taken from
   `globalThis.__TABBY_BACKEND__` when set (tabby-tauri should set it, or `entry.tsx` should import tabby-tauri
   once it exists), else a browser stub (config in localStorage, no plugins). Pass the real `Backend` as a
   root provider through `boot({ providers })`.
7. **Plugin files URL**: `tabby-plugin://<package>/<path>` (CONTRACTS 2.2) on macOS/Linux and
   `http://tabby-plugin.localhost/<package>/<path>` on Windows/Android (Tauri's custom-scheme convention on
   WebView2). rust-io's scheme handler must answer both and allow `fetch` from the app origin (es-module-shims
   fetches module sources).
8. **Third-party plugin format** (needs a line in the plugin docs): ESM bundle whose default export is a
   `definePlugin()` result; shared packages kept external (`solid-js`, `@solidjs/web`, `rxjs`,
   `rxjs/operators`, `tabby-*`; `terminus-*` aliases are mapped too). Entry: `package.json` `tabby.entry`, else
   `exports['.'].import`, `module`, `main`. Plugins whose `peerDependencies` (or `dependencies`) range for
   `solid-js` / `@solidjs/web` excludes the host version are rejected; so are Angular-era plugins (no
   `definePlugin` default export). `solid-js/store` is not shared: it doesn't exist in Solid 2.
9. **Import map mechanism**: es-module-shims in shim mode (`importShim` + `addImportMap`), loaded only when
   third-party plugins exist. Native import maps can't be extended after Vite's bundle has loaded, and WebKit has
   no dynamic import maps. Shared modules are Blob-URL shims re-exporting `globalThis.__tabbyShared__[name]`.
   Ported packages register themselves with `registerSharedModule()` in `frontend/src/entry.tsx`.
10. **Safe mode** as before: plugins that fail to load are skipped and logged (`BootResult.failures`); if the
    bootstrap or first render fails with third-party plugins, it retries with built-ins only and records
    `safeModeReason` (in `BootstrapData` and on `globalThis`). Failures of built-ins are rethrown and shown on the
    preload screen.
11. **Built-in-only list** (`frontend/src/boot/blacklist.ts`) now names every built-in package
    (incl. `tabby-tauri`, `tabby-better-sidebar`), so old npm copies never load.
12. **DI additions beyond 3.3**: `<InjectorProvider providers>` (child injector for a subtree, replaces component
    `providers`), `useServices(token)` for multi tokens, `PluginRegistry.pluginOf(classOrInstance)` (replaces the
    `window.pluginModules` scan in `ConfigService.enabledServices`), `PLUGINS` token. Multi providers in a child
    injector **shadow** the parent's (Angular semantics). Services are instantiated with no Solid owner.
13. **Directive replacements take services as parameters** (`fastHtmlBind(html, openExternal)`,
    `dropZone({ startUpload, onTransfer })`) instead of injecting them.
14. **Modals**: Escape and backdrop clicks dismiss and reject `result`, as ng-bootstrap did. `ModalRef.closed` is a
    boolean (no `closed`/`dismissed` observables).
15. **Toasts**: same API and behaviour (bottom-centre, duplicates suppressed, `notice()` 1 s), but sonner lays
    toasts out at a fixed width (300px) instead of toastr's auto width.
16. **i18n**: lookup falls back to `en-US.po` before the key, as LocaleService did. `msgctxt` entries are keyed
    `context\u0004id` (the old loader ignored them; nothing reads them yet).
17. **Theme**: until ThemesService is ported, `entry.tsx` injects `plugins/tabby-core/src/theme.new.scss` into
    `<style id="theme-css">`; ThemesService should take over that element.
18. **BootstrapData** keeps its shape; `executable`, `windowID` and `userPluginsPath` are placeholders until the
    Backend provides them. Token value is still the string `'BOOTSTRAP_DATA'`.
19. `autofocus` retries for up to ~20 timer ticks when its element isn't attached yet (portals, dialogs).

## Shared files touched (all additive)

- `package.json` (root devDependencies), `yarn.lock`, `.gitignore` (`frontend/node_modules`, `frontend/dist`).
- `plugins/tabby-*/tsconfig.json` and `plugins/tabby-*/tsconfig.typings.json`: `exclude` gains `src/**/*.tsx` and
  `src/**/*.test.ts` (tabby-core also `src/solid.ts`, `src/di`, `src/ui`), so the Angular build ignores Solid
  files while both coexist.
- `scripts/i18n-extract.mjs`: also extracts `t('…')` and scans `.tsx` (tests excluded).

## Done and verified

- `plugins/tabby-core/src/di`: container (useClass/useValue/useFactory/useExisting, deps, multi, child injectors,
  `providedIn: 'root'`, InjectionToken factories, `@Inject/@Optional/@Self/@SkipSelf/@Host`, `inject()`,
  forwardRef, cycle detection, inherited constructors under Oxc, destroy hooks), `definePlugin`,
  `bootstrapPlugins`, Solid integration.
- `plugins/tabby-core/src/ui`: ModalService/ModalHost (Kobalte Dialog: stacking, focus trap, Escape, static backdrop,
  beforeDismiss, per-modal providers), Dropdown, Nav, Accordion, tooltip, Typeahead, Checkbox, Toggle,
  ColorPicker, pointer-events drag and drop (sortable lists, connected groups, previews, Escape cancel),
  autofocus/alwaysVisibleTypeahead/fastHtmlBind/dropZone/infiniteScroll/listen refs, NotificationsService on
  solid-sonner, TranslateService + `useTranslate` + `.po` parser on ICU messageformat, `useObservable`,
  `useSubscription`, `useTicker`, `formatFileSize`, `formatDate`, `ROOT_COMPONENT` + `AppShell`.
- `frontend/`: Vite 8 + @solidjs/vite-plugin app; entry with preload screen and progress, plugin discovery
  (prefixes, keywords, blacklist, config `pluginBlacklist`, built-in-only, legacy override), ESM loader with
  import map, safe mode, locale loading from `locale/*.po` (lazy chunk per language), global styles ported
  (`global.scss`, `preload.scss`, toastr look on sonner), fonts, Font Awesome, xterm CSS, theme; a dev shell
  (rendered until a plugin provides `ROOT_COMPONENT`) exercising the primitives.
- Worked ports with tests: PromptModal, StreamProcessingSettings, TransfersMenu.
- **110 Vitest tests pass** (`cd frontend && npx vitest run`): DI 44, DI/Solid 3, modal 6, widgets 10, dnd 8,
  services (i18n, toasts, rx, refs, filesize) 18, boot/loader/import map/locale 12, examples 9.
  The import-map test executes a generated shim module.
- `cd frontend && npm run typecheck` (TypeScript 5.9, strict) and `npx vite build` pass without warnings.
- `npx tsc -p plugins/tabby-core/tsconfig.json --noEmit` (TS 4.9, Angular build config): the only errors are
  `@ngx-translate/core` not being installed in this worktree (an `app/` dependency); none come from the new files.

## Not verified

- No browser was available here, so the app wasn't run in a real browser or WebView. Everything runs under
  jsdom in tests, and the production bundle builds.
- Loading a real third-party plugin through es-module-shims from the `tabby-plugin` scheme (needs rust-io's
  handler). The loader is covered with a mocked importer, and the shim modules with a real `data:` import.
- The full Angular webpack build (only the tsc check above).

## How to test

```sh
npx yarn@1.22.22 install --ignore-scripts                    # repo root
(cd frontend && npx yarn@1.22.22 install --ignore-scripts)   # TypeScript 5 + xterm for the frontend
cd frontend
npx vitest run            # all tests (frontend/src and plugins/tabby-*/src)
npm run typecheck
npx vite build            # dist/
npx vite --port 0         # dev server in a browser: dev shell with modal, toasts, dropdown, languages
```

## What's left

- Root `dev`/`build`/`test` scripts (CONTRACTS 3.5) are Wave 3; for now run things from `frontend/`.
- `ROOT_COMPONENT` (the ported `AppRootComponent`) and real built-ins in `frontend/src/builtins.ts` (Wave 2).
- ConfigService, ThemesService, LocaleService, HotkeysService ports (they own config reactivity, the
  `#theme-css` element, language switching from config, and global key handling).
- A Vite library-mode template for third-party plugin authors (externals list = `SHARED_SPECIFIERS`).
- ESLint configuration for `.tsx` (the existing config targets Angular `.ts`).
- `sortablejs` usages (e.g. the TODO in `loginScriptsSettings.component.pug`) can use `dropList`/`draggable`.
