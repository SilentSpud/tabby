import { Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { AppChromeService, AppService, ConfigService, Injectable, NotificationsService, TranslateService, useService, type AppRootSlot } from 'tabby-core'
import { SidebarTreeView } from './components/sidebarTree.view'
import { checkHost } from './hostCompat'
import { field } from './components/tree/state'
import { SidebarPlusVisibilityService } from './visibility.service'

/**
 * Decides whether the sidebar is shown.
 *
 * tabby-core's AppRoot renders it through APP_ROOT_SLOT (`SIDEBAR_SLOT`
 * below, registered in index.ts): the slot stays mounted for the app's
 * lifetime and shows its content while `treeOn` says so. Tabby's own
 * transfers menu is hidden through AppChromeService while the sidebar shows
 * the transfers itself.
 */
@Injectable({ providedIn: 'root' })
export class SidebarPlusMountService {
    private readonly on = field(false)
    private readonly dock = field(false)

    /** Whether the sidebar is rendered (plugin enabled, host usable). */
    get treeOn (): boolean {
        return this.on()
    }

    /** A docked (quake-style) window is a terminal drawer: no sidebar in it */
    get docked (): boolean {
        return this.dock()
    }

    /** Whether the host failed a precondition that leaves nothing to mount. */
    private hostFatal = false

    /** Whether the sidebar has been shown at least once in this window — see sync(). */
    private mountedBefore = false

    constructor (
        private app: AppService,
        private config: ConfigService,
        private notifications: NotificationsService,
        private chrome: AppChromeService,
        private translate: TranslateService,
        private visibility: SidebarPlusVisibilityService,
    ) {
        this.app.ready$.subscribe(() => {
            this.verifyHost()
            this.sync()
            this.config.changed$.subscribe(() => this.sync())
        })
    }

    /**
     * Checks what this plugin needs from Tabby, and says so **once**: `sync()`
     * re-runs on every `config.changed$`, so reporting from there would turn
     * a broken host into a stream of toasts.
     */
    private verifyHost (): void {
        const report = checkHost()
        this.hostFatal = report.fatal
        if (!report.failed.length) {
            return
        }
        const lost = report.failed.map(p => this.translate.instant(p.feature.message, p.feature.params)).join(', ')
        console.error(
            '[tabby-sidebar] Host compatibility check failed:',
            report.failed.map(p => p.id).join(', '),
        )
        this.notifications.error(
            report.fatal
                ? this.translate.instant('tabby-sidebar cannot start on this version of Tabby — see the console for details')
                : this.translate.instant('tabby-sidebar: {lost} — unavailable on this version of Tabby', { lost }),
        )
    }

    /** Public for tests; runs on `ready$` and on every config change. */
    sync (): void {
        const enabled = !this.hostFatal && (this.config.store.sidebarPlus?.enabled ?? true)
        if (enabled && !this.on.peek()) {
            // Switching the plugin back on in the settings is someone looking
            // for their sidebar: a hidden state left by the toggle hotkey would
            // make that switch look broken. Not on the first mount, which has
            // to honour the state the last session ended in.
            if (this.mountedBefore) {
                this.visibility.setHidden(false)
            }
            this.mountedBefore = true
        }
        this.on.set(enabled)
        this.dock.set((this.config.store.appearance?.dock ?? 'off') !== 'off')

        const sp = this.config.store.sidebarPlus
        // Hiding Tabby's own transfers menu is only defensible while we show
        // those transfers ourselves.
        this.chrome.hideNativeTransfers = enabled && (sp?.showTransfers ?? true) && (sp?.hideNativeTransfersMenu ?? true)
    }
}

function SidebarSlot (): JSX.Element {
    const mount = useService(SidebarPlusMountService)
    return <Show when={mount.treeOn && !mount.docked}>
        <SidebarTreeView />
    </Show>
}

/** The sidebar, left of the tab area */
export const SIDEBAR_SLOT: AppRootSlot = { id: 'sidebar-plus-tree', position: 'start', component: SidebarSlot }
