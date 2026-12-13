import { Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { AppChromeService, AppService, ConfigService, Injectable, NotificationsService, useService, type AppRootSlot } from 'tabby-core'
import { SidebarTreeView } from './components/sidebarTree.view'
import { SidebarPlusSftpDock } from './components/sftpDock.component'
import { checkHost, hostSupports } from './hostCompat'
import { SidebarPlusI18nService } from './i18n'
import { ReactiveController } from './reactive'
import { SidebarPlusSftpPanelCacheService } from './sftpPanelCache.service'
import { SidebarPlusSftpViewService } from './sftpView.service'
import { SidebarPlusVisibilityService } from './visibility.service'

/**
 * Decides whether the sidebar and the right-hand SFTP dock are shown.
 *
 * tabby-core's AppRoot renders both through APP_ROOT_SLOT (`SIDEBAR_SLOT`
 * and `SFTP_DOCK_SLOT` below, registered in index.ts): the slots stay
 * mounted for the app's lifetime and show their content while `treeOn` /
 * `dockOn` say so. Tabby's own transfers menu is hidden through
 * AppChromeService while the sidebar shows the transfers itself.
 */
@Injectable({ providedIn: 'root' })
export class SidebarPlusMountService extends ReactiveController {
    /** Whether the sidebar is rendered (plugin enabled, host usable). */
    treeOn = false
    /** Whether the right-hand SFTP dock is rendered (`sftpPlacement: 'right'`). */
    dockOn = false

    /** Whether the host failed a precondition that leaves nothing to mount. */
    private hostFatal = false

    /** Whether the sidebar has been shown at least once in this window — see sync(). */
    private mountedBefore = false

    constructor (
        private app: AppService,
        private config: ConfigService,
        private notifications: NotificationsService,
        private chrome: AppChromeService,
        private i18n: SidebarPlusI18nService,
        private visibility: SidebarPlusVisibilityService,
        private sftpView: SidebarPlusSftpViewService,
        private sftpPanels: SidebarPlusSftpPanelCacheService,
    ) {
        super()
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
        const lost = report.failed.map(p => this.i18n.t(p.feature.message, p.feature.params)).join(', ')
        console.error(
            '[tabby-better-sidebar] Host compatibility check failed:',
            report.failed.map(p => p.id).join(', '),
        )
        this.notifications.error(
            report.fatal
                ? this.i18n.t('tabby-better-sidebar cannot start on this version of Tabby — see the console for details')
                : this.i18n.t('tabby-better-sidebar: {lost} — unavailable on this version of Tabby', { lost }),
        )
    }

    /** Public for tests; runs on `ready$` and on every config change. */
    sync (): void {
        const enabled = !this.hostFatal && (this.config.store.sidebarPlus?.enabled ?? true)
        if (enabled && !this.treeOn) {
            // Switching the plugin back on in the settings is someone looking
            // for their sidebar: a hidden state left by the toggle hotkey would
            // make that switch look broken. Not on the first mount, which has
            // to honour the state the last session ended in.
            if (this.mountedBefore) {
                this.visibility.setHidden(false)
            }
            this.mountedBefore = true
        }
        this.treeOn = enabled

        const sp = this.config.store.sidebarPlus
        const sftpOn = enabled && (sp?.showSftp ?? true) && hostSupports('sftp-panel')
        this.dockOn = sftpOn && this.sftpView.inDock
        // The SFTP browsers outlive their host (sidebar or dock) so that a
        // change of placement reuses them. Switching the view or the plugin
        // off is the moment they are released.
        if (!sftpOn) {
            this.sftpView.hide()
            this.sftpPanels.destroyAll()
        }
        // Hiding Tabby's own transfers menu is only defensible while we show
        // those transfers ourselves.
        const panelShown = (sp?.showSftp ?? true) && (sp?.showTransfers ?? true)
        this.chrome.hideNativeTransfers = enabled && panelShown && (sp?.hideNativeTransfersMenu ?? true)
    }
}

function SidebarSlot (): JSX.Element {
    const mount = useService(SidebarPlusMountService)
    return <Show when={mount.treeOn}>
        <SidebarTreeView />
    </Show>
}

function SftpDockSlot (): JSX.Element {
    const mount = useService(SidebarPlusMountService)
    return <Show when={mount.dockOn}>
        <SidebarPlusSftpDock />
    </Show>
}

/** The sidebar, left of the tab area */
export const SIDEBAR_SLOT: AppRootSlot = { id: 'sidebar-plus-tree', position: 'start', component: SidebarSlot }

/** The right-hand SFTP dock, right of the tab area */
export const SFTP_DOCK_SLOT: AppRootSlot = { id: 'sidebar-plus-sftp-dock', position: 'end', component: SftpDockSlot, weight: 10 }
