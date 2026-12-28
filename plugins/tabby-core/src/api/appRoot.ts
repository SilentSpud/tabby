import { Injectable, InjectionToken } from '../di'
import { Version } from '../reactive'
import type { ViewComponent } from './views'

/**
 * A component the app root renders beside the tab area, inside the main row
 * (`.window`). This is how tabby-sidebar adds its tree (`'start'`) and
 * its SFTP dock (`'end'`) instead of inserting nodes into the DOM:
 *
 * ```ts
 * { provide: APP_ROOT_SLOT, multi: true, useValue: { id: 'sidebar', position: 'start', component: SidebarTree } }
 * ```
 *
 * The component is rendered once the config is ready, under the root
 * injector, and stays mounted: render nothing (`<Show>`) while hidden.
 */
export interface AppRootSlot {
    id: string
    /** `'start'`: before the tab area (left), `'end'`: after it (right) */
    position: 'start' | 'end'
    component: ViewComponent
    /** Order among slots on the same side, lowest first (default 0) */
    weight?: number
}

/** Multi provider token for {@link AppRootSlot} registrations. */
export const APP_ROOT_SLOT = new InjectionToken<AppRootSlot>('APP_ROOT_SLOT')

/** A top corner of the window that a slot can claim. */
export type WindowCorner = 'top-left' | 'top-right'

/**
 * Lets plugins adjust the app root's chrome. Reactive: the app root follows
 * changes immediately.
 *
 * - A slot that occupies a top corner of the window claims it. While
 *   `'top-left'` is claimed, the tab bar drops its macOS traffic-light inset
 *   (the claimant leaves room for the lights itself); while `'top-right'` is
 *   claimed, the tab bar drops its window buttons, and the claimant should
 *   render `<WindowControls />` (exported by tabby-core) where they belong.
 * - `hideNativeTransfers` hides the tab bar's file transfers button and menu
 *   (for a plugin that shows transfers itself).
 */
@Injectable({ providedIn: 'root' })
export class AppChromeService {
    private claims = new Map<WindowCorner, Set<string>>()
    private _hideNativeTransfers = false
    private version = new Version('app-chrome')

    /** Claims `corner` for `owner`, or releases that claim when `claimed` is false. */
    claimCorner (corner: WindowCorner, owner: string, claimed = true): void {
        const owners = this.claims.get(corner) ?? new Set<string>()
        this.claims.set(corner, owners)
        const had = owners.has(owner)
        if (claimed) {
            owners.add(owner)
        } else {
            owners.delete(owner)
        }
        if (had !== claimed) {
            this.version.bump()
        }
    }

    /** Whether any owner holds the corner (reactive). */
    isCornerClaimed (corner: WindowCorner): boolean {
        this.version.track()
        return !!this.claims.get(corner)?.size
    }

    /** Whether the tab bar hides its own file transfers button (reactive). Set by a plugin that shows transfers itself. */
    get hideNativeTransfers (): boolean {
        this.version.track()
        return this._hideNativeTransfers
    }

    set hideNativeTransfers (value: boolean) {
        if (value !== this._hideNativeTransfers) {
            this._hideNativeTransfers = value
            this.version.bump()
        }
    }
}
