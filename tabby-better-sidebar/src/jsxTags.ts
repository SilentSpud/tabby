/**
 * The sidebar's custom element names, kept as the host elements of its Solid
 * components because its stylesheets select on them (the Angular selectors).
 * Unknown tags are plain `HTMLElement`s; this only tells TypeScript about them.
 */
import type { JSX } from '@solidjs/web'

type Tag = JSX.HTMLAttributes<HTMLElement> & { hidden?: boolean }

declare module '@solidjs/web/jsx-runtime' {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace JSX {
        interface IntrinsicElements {
            'sidebar-plus-tree': Tag
            'sidebar-plus-sftp': Tag
            'sidebar-plus-sftp-browser': Tag
            'sidebar-plus-sftp-dock': Tag
            'sidebar-plus-transfers': Tag
        }
    }
}

export {}
