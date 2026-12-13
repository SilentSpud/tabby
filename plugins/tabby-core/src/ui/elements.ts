/**
 * Custom element tags used by tabby-core's Solid components.
 *
 * The Angular components were rendered as elements named after their
 * selectors (`<tab-header>`, `<title-bar>`, ...). Themes, user CSS and
 * plugins (tabby-better-sidebar) style and query those names, so the Solid
 * ports keep them as plain (unregistered) custom elements.
 */
import type { JSX } from '@solidjs/web/jsx-runtime'

type CustomElement = JSX.HTMLAttributes<HTMLElement>

declare module '@solidjs/web/jsx-runtime' {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace JSX {
        interface IntrinsicElements {
            'tab-body': CustomElement
            'tab-header': CustomElement
            'title-bar': CustomElement
            'window-controls': CustomElement
            'start-page': CustomElement
            'profile-icon': CustomElement
            'transfers-menu': CustomElement
            'selector-modal': CustomElement
            'split-tab-spanner': CustomElement
            'split-tab-drop-zone': CustomElement
            'split-tab-pane-label': CustomElement
            'app-root-slot': CustomElement
        }
    }
}

export {}
