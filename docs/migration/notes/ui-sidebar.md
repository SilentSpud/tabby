# ui-sidebar

Branch `migration/ws-ui-sidebar`. Scope: tabby-better-sidebar on Solid + tabby-core DI.

## Done and verified

- **No Angular left**: no `.pug`, no `@angular/*`, `@ng-bootstrap/*`, `ngx-*` or `NgZone` in
  `plugins/tabby-better-sidebar/src` (grep is empty), and none in its `package.json` peer deps
  (now `solid-js`, `@solidjs/web`). `webpack.config.mjs` / `tsconfig*.json` of the package
  still describe the old Angular build (Wave 3, like the other packages).
- **Plugin**: `src/index.ts` is `definePlugin({ id: 'tabby-better-sidebar' })` with the config,
  settings tab, hotkey and "Better Tabby" panel providers and two `APP_ROOT_SLOT`s
  (`'start'`: sidebar, `'end'`: right-hand SFTP dock). Registered in `frontend/src/builtins.ts`.
- **Pattern**: the big Angular components became Angular-free controllers with the same names
  and logic (`sidebarTree.component.ts`, `sftpPanel.component.ts`, `sftpBrowser.component.ts`,
  `settingsTab.component.tsx`'s controller), first on a `ReactiveController` Proxy and version counter,
  since replaced by Solid signal fields (`components/tree/state.ts`' `field()`). The tree controller is
  now a thin shell over `components/tree/*`: `TreeModel` (build, search, folds), `WorkspacesModel`,
  `TreeDrop`, and plain action modules for the context menu, sharing, folder transfer and snippets.
  Views are Solid: `sidebarTree.view.tsx`, `sftpPanel.view.tsx`, `sftpBrowser.view.tsx`,
  `sftpDock.component.tsx`, `transfers.component.tsx`, all modals (`*Modal.component.tsx`, through
  `ModalService.open(Comp, props)`), `hostPanel`, `settingsTab`.
- **Drag and drop**: CDK replaced by tabby-core's `dropList`/`draggable`; `TreeDrop` reads the drops
  directly, and the CDK class names the SCSS uses are set from `dragState()`.
- **Chrome**: no DOM insertion. `mount.service.tsx` decides `treeOn`/`dockOn` and sets
  `AppChromeService.hideNativeTransfers`; the tree claims `'top-left'` while it leaves room for
  the macOS lights, the dock claims `'top-right'` while open with a thin frame and top tabs
  (Windows/Linux) and renders `<WindowControls />` itself. `hostChrome.scss` is gone.
- **Drag-out to the OS**: `nativeDragOut.ts` invokes the unprefixed `drag_out_start` command.
- **Tests**: 32 node tests (`cd tabby-better-sidebar && npm test`) pass; their stub now
  answers `tabby-core` instead of `@angular/core`. Vitest: 31 sidebar tests in
  `reactive.test.tsx`, `components/{sidebarTree,dragDrop,sftp,settingsAndModals}.test.*`
  (tree render, filter, collapse persisted across remount, launch, mount service + chrome,
  drop adapter, SFTP cache/browser/transfers/conflict modal, every modal, settings tab).
- `cd frontend && npx vitest run`: 210/210. `npx vite build`: passes. `npm run test:unit`: 212/212.
  `npx tsc -p . --noEmit`: no error in tabby-better-sidebar; the remaining ones are in
  tabby-ssh/serial/telnet (ui-connections, still running).
- **Real app** (Tauri, Linux, xvfb, `cargo build -p tabby-app --features custom-protocol`),
  `frontend/src/sidebarProbe.ts` (`TABBY_SIDEBAR_PROBE`), seeded config with groups Prod >
  Nested, Staging and three local profiles:
  - run 1: sidebar rendered as the first child of `.window`, groups and rows as seeded; filter
    `stage` leaves `stage-1`, clearing restores all three; clicking Prod collapses it and
    writes `{"g-prod":true}`; double-clicking `stage-1` opens a `stage-1` tab. `ok: true`.
  - run 2 (restart, same profile dir): Prod still collapsed, recovered tab with a live shell.
    `ok: true`. Screenshots: `docs/migration/screenshots/ui-sidebar/{filter,collapsed-after-restart}.png`
    (the first one is the filter state; WebKit under xvfb repainted late).
  - These runs had tabby-terminal and tabby-local in the built-ins (now merged from tauri-solid).

## Deviations

- Settings page and Better panel are Solid pages (`SidebarPlusSettingsTab`, `SidebarPlusHostPanel`).
- SFTP drag-out calls Tauri only (Electron fallback and the custom download route are gone);
  a drag can no longer also move files within the panel.
- Dropped: editor-picker features that needed child-process output; pasting files from the
  OS clipboard (formats Tauri does not offer). Remote edit sync still polls mtime.
- `sftpClipboard.service` and `visibility.service` are plain services (their consumers re-render
  through the controllers' subscriptions).
- The icon picker's context menu is a body portal styled from the tree SCSS; checked in jsdom only.

## How to test

```sh
cd frontend && npx vitest run tabby-better-sidebar && npx tsc -p . --noEmit && npx vite build
cd ../tabby-better-sidebar && npm test
CARGO_BUILD_JOBS=6 cargo build -p tabby-app --features custom-protocol
P=$(mktemp -d); mkdir -p $P/cfg/tabby   # config: version: 8, groups (id, name, parentGroupId), local profiles with group ids
XDG_CONFIG_HOME=$P/cfg XDG_DATA_HOME=$P/data TABBY_SIDEBAR_PROBE=$P/report.json \
  TABBY_SIDEBAR_PROBE_QUIT=1 xvfb-run -a dbus-run-session -- ./target/debug/tabby   # then again with TABBY_SIDEBAR_PROBE_STEP=2
```

The probe uses group ids `g-prod`, `g-stage` and profiles `web-1`, `stage-1` (id `p-stage`).

## What's left

- SFTP browse against a local sshd: tabby-ssh is not registered as a built-in yet (ui-connections
  still running). Everything the sidebar needs from tabby-ssh/terminal/settings goes through
  `src/host.ts`; once tabby-ssh is a built-in, run the SFTP view against a non-root sshd.
- tabby-ssh's `instanceof` checks: `SSHTabComponent`/`BaseTerminalTabComponent` are now Solid-port
  classes; the sidebar's casts compile but the SSH-specific paths (active sessions, tunnels,
  SFTP) are only covered by jsdom tests until then.
- ui-misc's six "no longer extracted" strings: `Filter results` is now `i18n.t()` in the sidebar
  (which keeps its own dictionaries in `src/i18n`). The other five (`Change tab color`,
  `Collapse group`, `Edit group`, `Edit profile`, `Expand group`) came from tabby-core's old
  `profileTree.component.ts` / `tabContextMenu.ts`, not from this package.
- `scripts/lint-i18n.js` still looks for `.pug` literals; it should scan `.tsx` for `t('…')`
  (script since removed; sidebar strings are in `locale/`).
- Pre-existing, not from this branch: an unhandled "Injector(root) has been destroyed" from
  `SplitTabPaneLabel` after the uiCore/coreBoot tests, and a flaky `widgets.test.tsx` Dropdown test.

## Shared-file edits

- `frontend/src/builtins.ts`: import + `betterSidebarPlugin` entry, comment.
- `frontend/vite.config.ts`, `frontend/tsconfig.json`: aliases/paths for `tabby-ssh` and
  `tabby-better-sidebar`.
- `frontend/src/entry.tsx`: one `import('./sidebarProbe')` block; `frontend/src/sidebarProbe.ts` (new).
- `frontend/src/uiCore.test.tsx`: `boot()` appends `sidebarPlus: { enabled: false }` so the app
  root's own chrome tests are not affected by the built-in sidebar.
- `plugins/tabby-ssh/src/index.ts`: `export type { SFTPFile }` (a value re-export of an interface broke
  the Vite build under `isolatedModules`).
- `plugins/tabby-serial/src/api.ts`: merge resolution (`'end'` event from stream-unify).
