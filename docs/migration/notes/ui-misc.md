# ui-misc notes

Branch `migration/ws-ui-misc`. Scope: tabby-linkifier, tabby-auto-sudo-password,
tabby-community-color-schemes, tabby-web (+ the Vite web flavour), tabby-web-demo, `web/`, i18n tooling.
Merged `origin/migration/ws-ui-terminal` (b181e455, its public API commit).

## Deviations and things others must know (read first)

1. **Browser for the web check is WebKitGTK, not Playwright/Chromium.** Neither the `playwright` package
   nor a Chromium build is installed on this machine (`require('playwright')` fails, no ms-playwright
   cache), so the web flavour is driven with WebKitGTK through python-gi under xvfb
   (`tabby-web/test/e2e/`). I installed `python3-gi-cairo` (screenshots) and `gettext` (msgcat) with apt.
2. **tabby-web plugin is a factory**: `createWebPlatform(connector) -> { plugin, backend }`, because the boot
   sequence needs the Backend (config) before the injector exists. Plugin id `tabby-web`. The connector is also
   provided as the string token `WEB_CONNECTOR`.
3. **Connector handshake** (`resolveWebConnector()`): uses `window.__connector__` if the page set it; otherwise
   posts `request-connector` to the parent and waits for `__connector__` (on `connector-ready` or by polling,
   15 s timeout). Same protocol as the old `web/entry.ts`. New optional connector hook
   `onAppStarted(injector)`, called after all plugins started (used by the e2e test).
4. **The web flavour bundles all built-in plugins**; it does not load plugin bundles from the tabby-web
   server's dist URL (`connector.getPluginsToLoad`/`Tabby.loadPlugins`/`Tabby.bootstrap` are gone). The
   tabby-web server page must serve `frontend/dist-web/` in its iframe instead of
   `tabby-web-container/dist/{preload,bundle}.js` and stop calling `Tabby.bootstrap()`.
   **SSH does not work in the web flavour** (russh is Rust-only); `openTcp` through `createSocket` works,
   so telnet can once ported.
5. **Context menus** in the browser are a small Solid component (`showContextMenu`, Bootstrap
   `.dropdown-menu.context-menu`, nested submenus, keyboard arrows/Escape, viewport-fitted) instead of
   `vaadin-context-menu`. `bowser` and `copy-text-to-clipboard` replaced by a UA regex and
   `execCommand('copy')` with a Clipboard API fallback. tabby-web's devDependencies are gone.
6. **auto-sudo-password** no longer uses `ansi-colors` (escape codes inlined, same output), which fixes
   `npm run test:unit` (now 213/213). It is ported to the new DI but **not registered** as a built-in: it
   imports `SSHTabComponent`/`PasswordStorageService` from tabby-ssh (ui-connections). Whoever lands
   tabby-ssh: add `import autoSudo from 'tabby-auto-sudo-password'` to `builtins.ts`, an alias in
   `vite.config.ts`/`tsconfig.json`, and `imports: [corePlugin, terminalPlugin, sshPlugin]` in its plugin.
7. **Community colour schemes** load with `import.meta.glob('../schemes/*', { query: '?raw', eager: true })` in
   a separate lazily imported module (one chunk, loaded on the first `getSchemes()`). Fixed `schemes/Melange
   Dark` (colour lines lacked colons, so it only ever had 1 colour).
8. **tabby-web-demo** is ported against the tab contract (plain `@Injectable` tab class, inherited
   `static view`, no NgZone, icon via `?raw`), but registered nowhere: it is only for the tabby.sh website
   demo. Its `data/` (~30 MB v86 files) is not bundled; the page must set `window.tabbyWebDemoDataPath`
   (default `./data`). Wave 3 decides whether to keep it as a separate Vite build (`--mode demo` with
   `builtins + tabby-web-demo`) or drop it.

## Shared files touched (small, additive)

- `frontend/vite.config.ts`: `defineConfig(({ mode }) => …)`, `outDir` `dist-web` for `--mode web`; aliases
  `tabby-web`, `tabby-linkifier`, `tabby-community-color-schemes`; **vitest alias for
  `@xterm/addon-ligatures`** (package ships only `lib/*.mjs`, its `main` is a missing `.js`; without it every
  suite that boots tabby-terminal fails to resolve — ui-terminal may want to own/replace this).
- `frontend/tsconfig.json`: paths/includes for the same packages.
- `frontend/package.json`: `build:web` script. `.gitignore`: `frontend/dist-web`.
- `frontend/src/entry.tsx`: `WEB_FLAVOUR` (`import.meta.env.MODE === 'web'`) and `loadWebPlatform()`; the
  Tauri and browser-stub branches are dead code in the web build (no tabby-tauri chunk is emitted). Also
  picks tabby-web when `window.__connector__` exists (e.g. `vite dev` inside tabby-web).
- `frontend/src/builtins.ts`: `linkifierPlugin`, `communityColorSchemesPlugin` after the platform (they
  import `terminalPlugin` themselves).
- `frontend/src/bootProbe.ts`: report gains `plugins` and `colorSchemes`.
- `frontend/src/boot/locale.test.ts` (new): every `locale/*.po` parses, every listed language has one.
- `scripts/i18n-extract.mjs`, `locale/app.pot`.

## Done and verified

- **No `@angular/*`, `ngx-*`, `@ng-bootstrap/*`, `.pug` or NgZone** left in tabby-linkifier,
  tabby-auto-sudo-password, tabby-community-color-schemes, tabby-web, tabby-web-demo (src).
- **tabby-web**: WebBackend (connector config, appInfo, TCP via `createSocket`), WebPlatformService (message
  box modal, context menu, clipboard, downloads/uploads), WebHostWindow (fullscreen reactive, beforeunload
  prompt from `web.preventAccidentalTabClosure`), WebHostApp, log/updater/docking. Vitest
  `tabby-web/src/web.test.tsx` (12): connector handshake + timeout, backend config/TCP/errors, UA→platform,
  boot with core (config through the connector, save writes back), message box (click, Enter = default,
  Escape = cancelId), context menu (items, separators, checks, submenu, outside click, Escape, arrows).
- **Web flavour**: `cd frontend && npx vite build --mode web` → `frontend/dist-web/` (no Tauri code).
  `tabby-web/test/e2e/run.sh` serves it in an iframe of `host.html` (plays the tabby-web page: answers
  `request-connector`, stores config) and checks in WebKitGTK: boot via the handshake, no boot error, welcome
  tab rendered, plugins `tabby-core, tabby-web, tabby-terminal, tabby-linkifier,
  tabby-community-color-schemes` started, linkifier config defaults present, platform `Web`, context menu
  (fits the viewport, submenu flips left, click runs the item and closes), config save reaches the connector.
  Screenshots: `docs/migration/screenshots/ui-misc/`.
- **Linkifier**: matching/dispatch in `links.ts` (Vitest), and `plugin.test.ts` boots core + web platform +
  linkifier + colour schemes (tabby-terminal tokens mocked) and dispatches real URLs, IPs, existing/missing
  Unix files and quoted Windows paths through the real handlers to `openExternal`. Toasts via
  `NotificationsService`.
- **Colour schemes**: parser + all bundled files tested (unique names, valid colours, ≥16 colours); the plugin
  provider returns them through the DI.
- **i18n**: `scripts/i18n-extract.mjs` renders the remaining `.pug` with the `pug` API (pug-cli was never
  installed, so the old `yarn pug` step could not run), extracts `t()`, `_()`, `translate.instant()` from `.ts`
  and `.tsx`, sorts with `msgcat` when available (the old script overwrote the sorted file with the unsorted
  one). `locale/app.pot` regenerated: 648 messages incl. ported `.tsx` strings. Strings no longer found
  (were in the old pot): `Change tab color`, `Collapse group`, `Edit group`, `Edit profile`,
  `Expand group`, `Filter results` from tabby-better-sidebar, which passes them as plain strings — ui-sidebar
  should wrap them in `_()`/`t()`.
- **Tauri real app** (after merging tauri-solid with stream-unify and ui-core): `cargo build -p tabby-app
  --features custom-protocol`, then the boot probe under xvfb reported `ok: true`, plugins
  `tabby-core-ui, tabby-frontend, tabby-core, tabby-tauri, tabby-terminal, tabby-linkifier,
  tabby-community-color-schemes`, `colorSchemes: 193` (from the community provider), PTY output, no errors.
- `npm run test:unit` 212/212 (count after the merge); `cd frontend && npx vitest run` 153/153;
  `npm run typecheck`; `npx vite build` and `npx vite build --mode web`; web e2e passes.

## How to test

```sh
cd frontend
npx vitest run tabby-web links plugin.test schemes locale
npm run typecheck
npx vite build --mode web && ../tabby-web/test/e2e/run.sh     # needs xvfb-run, python3-gi, gir1.2-webkit2-4.1, python3-gi-cairo
node ../scripts/i18n-extract.mjs                               # from the repo root: rewrites locale/app.pot
```

Using the web flavour in tabby-web: serve `frontend/dist-web/` and load its `index.html` in the iframe; the
parent page answers `request-connector` by setting `iframe.contentWindow.__connector__` to an object with
`loadConfig()`, `saveConfig(text)`, `getAppVersion()` and optionally `createSocket()` (see `connector.ts`),
then posts `connector-ready`. `vite --mode web` serves the same flavour in development.

## What's left / for Wave 3

- **Delete `web/`** (the Angular web container: Buffer/Node polyfills, `require` shim, `Tabby.bootstrap`):
  the Vite web flavour replaces it. Also drop `'web'` from `scripts/vars.mjs`, `scripts/install-deps.mjs`
  (`sh.cd('web')`), the tabby-web branch in `scripts/prepackage-plugins.mjs`, and the
  `tar czf tabby-web.tar.gz (tabby-*|web)/dist` CI step (ship `frontend/dist-web` instead).
- Delete the per-package `webpack.config.mjs`, `tsconfig.typings.json` and empty `yarn.lock`s of these packages
  with the rest of the webpack build.
- tabby-web server side (separate repo) must switch to the iframe + `dist-web` scheme described above.
- auto-sudo-password registration (needs tabby-ssh, see 6). tabby-web-demo build decision (see 8).
- Linkifier in a live xterm wasn't clicked in a real terminal tab (no PTY in the browser flavour and the
  Tauri terminal tab is still ui-terminal's work in progress); the decorator wiring is covered by unit tests.
- The frontend's own `browserPlatformPlugin` (`frontend/src/platform/browser.ts`) duplicates much of
  tabby-web; `vite dev` could use tabby-web with a localStorage connector instead.
