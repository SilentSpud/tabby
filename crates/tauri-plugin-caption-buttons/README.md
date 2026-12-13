# tauri-plugin-caption-buttons

Window buttons that the page draws itself, in its own size and style, which behave like Windows'
own: the snap layouts flyout over maximize (Windows 11), hover and press states, and minimize,
maximize/restore and close on click. For frameless Tauri 2 windows (`decorations: false`).

Windows only; elsewhere it does nothing and the page's own click handlers do the work.

## Use

```rust
tauri::Builder::default().plugin(tauri_plugin_caption_buttons::init())
```

Allow it in a capability: `"caption-buttons:default"`.

```ts
// guest-js/index.ts, copied into the app
import { attachCaptionButtons } from './captionButtons'

const detach = await attachCaptionButtons({ minimize, maximize, close }) // the button elements
```

```css
.caption-button:hover, .caption-button[data-hover] { background: rgb(128 128 128 / 0.1); }
.caption-button.close:hover, .caption-button.close[data-hover] { background: #c42b1c; color: #fff; }
```

Without the helper: send the buttons' rectangles in device pixels of the page (CSS pixels ×
`devicePixelRatio`) to `plugin:caption-buttons|set_buttons` as
`{ buttons: [{ button: 'minimize' | 'maximize' | 'close', x, y, width, height }] }` whenever they
move (an empty list removes them), and style them from the `caption-buttons://state` event,
`{ hovered, pressed }`.

## How

Windows 11 shows snap layouts when hit-testing finds a maximize button, whatever draws it. The
plugin puts an invisible child window over the buttons, above the webview, that answers
`WM_NCHITTEST` with `HTMINBUTTON`, `HTMAXBUTTON` and `HTCLOSE` (as Windows Terminal does). It
handles the non-client mouse messages that follow itself, since `DefWindowProc` would paint
old-style buttons, reports hover and press to the page, and on release posts `SC_MINIMIZE`,
`SC_MAXIMIZE`/`SC_RESTORE` or `SC_CLOSE` to the window, so a close still goes through
`CloseRequested`. It paints nothing; the page shows through.

## Limits

- On Windows the buttons' `click` handlers only run for the keyboard, and CSS `:hover` and
  `:active` never match there; style from the state attributes.
- A page load removes the buttons until the new page sends them.
- The buttons take the top resize edge where they cover it, as Windows' own do.
