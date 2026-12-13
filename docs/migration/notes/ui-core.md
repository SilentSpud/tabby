# ui-core notes

Branch `migration/ws-ui-core`. Scope: every remaining Angular component and directive in tabby-core.
tabby-core now contains no `@angular/*`, `@ng-bootstrap/*`, `ngx-*` imports, `.pug` files or `NgZone`.

## Deviations and things other workstreams must know (read first)

1. **Public component API** (all exported from `tabby-core`):

   | Was (Angular) | Now (Solid) | Props / notes |
   |---|---|---|
   | `AppRootComponent` | `AppRoot` | provided as `ROOT_COMPONENT` by `corePlugin` |
   | `<tab-header>` | `TabHeader` | `{ tab, index, active, vertical?, draggable?, animateEnter?, class?, onClick?, children? }` |
   | (tab context menu) | `buildTabHeaderMenu(commands, tab)` | the `TabHeaderMenu` command menu, for split tabs also the focused pane's commands |
   | `<title-bar>` | `TitleBar` | `{ hideControls?, inset? }` |
   | `<window-controls>` | `WindowControls` | `{ class? }`; also `maximizeOnDoubleClick(hostWindow)`, `inTauri()` |
   | `<start-page>` | `StartPage` | |
   | `SafeModeModalComponent` | `SafeModeModal` | `{ error }`; opened by AppRoot when `globalThis.safeModeReason` is set |
   | `SelectorModalComponent` | `SelectorModal` (alias `SelectorModalComponent`) | use `SelectorService.show(name, options)`; `filterSelectorOptions()` exported |
   | `PromptModalComponent` | `PromptModal` (alias kept) | `modals.open(PromptModal, { prompt, value, password, remember, showRememberCheckbox })` |
   | `<profile-icon>` | `ProfileIcon` (alias `ProfileIconComponent`) | `{ icon, color, class? }`: FA classes or raw HTML/SVG |
   | `<transfers-menu>` | `TransfersMenu` | `{ transfers, onTransfersChange, vibrant? }` |
   | `<checkbox>`, `<toggle>` | `Checkbox`, `Toggle` (already in `ui/forms`) | `{ checked, onChange, text?, disabled? }` |
   | `<tab-body>` | `TabBody` | `{ tab, active, class? }` |
   | `SplitTabSpanner/DropZone/PaneLabel` | `SplitTabSpanner`, `SplitTabDropZone`, `SplitTabPaneLabel` (internal to `SplitTabView`) | |
   | directives `autofocus`, `alwaysVisibleTypeahead`, `fastHtmlBind`, `dropZone`, `cdkAutoDropGroup` | ref factories from `tabby-core/ui` (foundation) and `dropList({ group })` | deleted here |
   | `SelfPositioningComponent` | removed (inline `left/top/width/height` styles) | |

   Modals: `ModalService.open(Component, props, options) -> { result }` (CONTRACTS 3.4), unchanged.

2. **Custom element tags are kept.** The components render elements named after the old selectors
   (`<tab-header>`, `<tab-body>`, `<title-bar>`, `<window-controls>`, `<start-page>`, `<profile-icon>`,
   `<split-tab-spanner>`, `<split-tab-drop-zone>`, `<split-tab-pane-label>`), so `theme.new.scss`, user CSS
   and third-party themes still match. JSX typing for them is in `plugins/tabby-core/src/ui/elements.ts` (module
   augmentation of `@solidjs/web/jsx-runtime`); add tags there if you need more. The root is a
   `div.app-root` inside `<app-root>`; its host classes (`platform-*`, `vibrant`, `no-tabs`) are mirrored
   onto `<app-root>` as before.

3. **Plugin slots for the sidebar (ui-sidebar).** Instead of inserting nodes into `.window.h-100.d-flex`,
   provide components:

   ```ts
   { provide: APP_ROOT_SLOT, multi: true, useValue: { id: 'sidebar', position: 'start', component: SidebarTree } }
   { provide: APP_ROOT_SLOT, multi: true, useValue: { id: 'sftp-dock', position: 'end', component: SftpDock, weight: 10 } }
   ```

   `start` slots render as the first children of `.window` (left of the tab area, title bar excluded),
   `end` slots as the last. Rendered once the config is ready, under the root injector; they stay mounted,
   so render nothing while hidden. The `.window.h-100.d-flex` selector used by the sidebar's `hostCompat`
   does not match (`.window.d-flex` only, as in the Angular template); use the slot.

   **Insets** (`AppChromeService`, reactive):
   - `chrome.claimCorner('top-left', 'sidebar', true/false)`: the tab bar drops its macOS traffic-light
     `.inset` while claimed (replaces the `body:has(sidebar-plus-tree.sidebar-plus-mac-inset)` rule; the
     rule still works too, the `.tab-bar > .inset` element is unchanged).
   - `chrome.claimCorner('top-right', 'sftp-dock', ...)`: the tab bar drops its window buttons; the claimant
     renders `<WindowControls />` itself. `.window-controls-spacer` is gone (see 5).
   - `chrome.hideNativeTransfers = true`: hides the tab bar's transfers button and menu (replaces the
     `div[ngbDropdown]` / `transfers-menu` CSS hack; the wrapper is now `.transfers-dropdown`).

4. **Toolbar buttons** keep their shape: `Command`s with `CommandLocation.LeftToolbar` / `RightToolbar`
   (and legacy `ToolbarButtonProvider`s, converted by `CommandService`). `icon` is raw SVG/HTML,
   `label` is the tooltip. AppRoot reloads them on `config.changed$`. Each button has
   `data-command-id`.

5. **Window chrome under Tauri.**
   - Drag regions use `data-tauri-drag-region` (title bar `.title`, the tab bar's `.btn-space`, the macOS
     `.inset`); `-webkit-app-region` is kept for CSS compatibility only. Tauri's drag script already
     maximizes on a double click of such an element, so `maximizeOnDoubleClick()` skips those in Tauri
     (otherwise it would toggle twice); in the browser it handles them.
   - **Windows draws its own window buttons** now: Electron used the native Window Controls Overlay,
     Tauri has none with `decorations(false)`. So `window-controls` appear on Windows like on Linux
     (tab bar with top tabs, otherwise in the title bar), and the 138px `.window-controls-spacer` is gone.
     macOS keeps the traffic lights (`TitleBarStyle::Overlay`) and the inset; the browser platform shows
     no window buttons.
   - The title-bar rule is unchanged otherwise (`frame: full`, or thin frame with vertical tabs, or bottom
     tabs on Windows).

6. **Drag and drop** uses the foundation's `dropList`/`draggable` with group `'app-tabs'` (`TAB_DRAG_GROUP`):
   tab headers reorder in the tab bar, drop onto split drop zones (visible only while a tab is dragged,
   from `dragState()`), and pane labels in "rearrange panes" mode drag onto drop zones or the tab bar
   (which pulls the pane out into its own tab). `app.emitTabDragStarted/Ended` still fire.

7. **Behaviour changes in tabby-core services** (small):
   - `CommandService.getCommands()` now returns *copies* of commands whose `run` it wraps. It used to
     mutate the provider's objects, so a provider returning the same `Command` on every call got wrapped
     twice and `run()` deadlocked on the serialization promise (found by the toolbar test).
   - The periodic update check moved from `bootstrapCore` to AppRoot (it shows the "update available"
     button); the safe-mode toast was replaced by `SafeModeModal`.

8. **plugins/tabby-core/package.json**: Angular peer dependencies replaced by `solid-js`, `@solidjs/web`, `rxjs`;
   `messageformat`, `ngx-translate-messageformat-compiler` and the unused `mixpanel` removed (lockfile
   updated). Root dependencies untouched (Wave 3). `theme.vendor.scss` (ngx-toastr styles) deleted; the
   toast look is in `frontend/src/styles/toasts.scss`. `webpack.config.mjs` / `tsconfig*.json` of tabby-core
   are left for Wave 3.

9. **Not ported because it doesn't exist**: there is no hotkeys overlay component in tabby-core (only a
   dead `hotkey-hint` CSS rule, removed). The "rearrange panes" overlay is the pane labels (done).
   The Angular tab leave animation is not reproduced (enter animation is, via CSS).

## Shared files touched

- `frontend/src/bootProbe.ts`: additive `TABBY_BOOT_PROBE_UI` (opens tabs + a split, reports chrome) and
  `TABBY_BOOT_PROBE_HOLD` (ms to wait before quitting, for screenshots).
- `frontend/src/uiCore.test.tsx`: new test file.
- `docs/migration/SOLID_PORTING.md`: file names of the worked examples updated.

## Done and verified

- Components ported and Angular files deleted: see table above. `grep -rE "@angular|@ng-bootstrap|from 'ngx-|NgZone" plugins/tabby-core/src`
  finds only doc comments; no `.pug` remains in tabby-core.
- `cd frontend && npx tsc -p . --noEmit`: clean. `npx vitest run`: 131/131 (15 new in `uiCore.test.tsx`:
  start page, headers/bodies/selection, body order kept on reorder, pointer drag reorder, rename/close/
  context menu, progress + activity, toolbar buttons + slots, left/bottom tabs, Linux window buttons +
  corner claim + title bar drag region, safe mode modal, transfers menu + hideNativeTransfers, split
  spanners/drop zones/labels, spanner resize + equalize, drag a tab onto a drop zone, drag a pane label
  into the tab bar, selector modal with ProfileIcon).
- `npx vite build`: passes.
- `npm run test:unit`: all tabby-core tests pass; remaining failures are tabby-terminal (deps not installed
  in this worktree) and the known tabby-auto-sudo-password one.
- **Real app (Tauri, Linux, xvfb)**: debug build with `custom-protocol`, run with the boot probe plus
  `TABBY_BOOT_PROBE_UI=1` for top, left and bottom tabs: `ok: true`, 3 tab headers, toolbar button,
  a 2-pane split with 1 spanner, 15 drop zones and pane labels, tab progress bar, window controls in the
  tab bar (top/bottom) or in the title bar (left, with 2 drag regions), PTY output `pty says 42`, no
  errors. Screenshots: `docs/migration/screenshots/ui-core/{top,left,bottom}-tabs.png`. The first run
  showed Bootstrap's `.btn` border on the window buttons (Angular's attribute selectors had more
  specificity); fixed with `window-controls > button.btn`.
- Not exercised by hand (no pointer in xvfb): actual mouse drags in the webview, Tauri window dragging
  and double-click maximize; covered by the jsdom tests (drag logic) and Tauri's own drag script.

## How to test

```sh
cd frontend && npx vitest run uiCore && npx tsc -p . --noEmit && npx vite build
CARGO_BUILD_JOBS=6 cargo build -p tabby-app --features custom-protocol
P=$(mktemp -d); mkdir -p $P/cfg/tabby; printf 'enableWelcomeTab: true\n' > $P/cfg/tabby/config.yaml
XDG_CONFIG_HOME=$P/cfg XDG_DATA_HOME=$P/data TABBY_BOOT_PROBE=$P/report.json TABBY_BOOT_PROBE_UI=1 \
  TABBY_BOOT_PROBE_HOLD=4000 TABBY_BOOT_PROBE_QUIT=1 xvfb-run -a dbus-run-session -- ./target/debug/tabby
cat $P/report.json
```

## What's left

- tabby-core's `webpack.config.mjs`, `tsconfig.json`/`tsconfig.typings.json` (Angular build) for Wave 3.
- Tab close animation; docking-specific chrome was not touched (dock mode hides the title bar as before).
- Kobalte's dropdown is used for the transfers menu; it has no menu items, so arrow-key navigation inside
  it does nothing (same as before in practice).
