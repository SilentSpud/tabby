import './hostChrome.scss'
import { createComponent, createRoot, runWithOwner, type Component } from 'solid-js'
import { insert } from '@solidjs/web'
import { AppService, ConfigService, Injectable, Injector, InjectorProvider, NotificationsService } from 'tabby-core'
import { SidebarTreeView } from './components/sidebarTree.view'
import { SidebarPlusSftpDock } from './components/sftpDock.component'
import { checkHost, hostSupports, MOUNT_CONTAINER_SELECTOR } from './hostCompat'
import { SidebarPlusI18nService } from './i18n'
import { SidebarPlusSftpPanelCacheService } from './sftpPanelCache.service'
import { SidebarPlusSftpViewService } from './sftpView.service'
import { SidebarPlusVisibilityService } from './visibility.service'

/** Set on `body` while Tabby's own transfers menu is to stay out of the way. */
const HIDE_NATIVE_TRANSFERS_CLASS = 'sidebar-plus-hide-native-transfers'

/** How long to wait for the app root's window row after `ready$` */
const CONTAINER_WAIT_MS = 10000

/** A Solid view rendered into a `display: contents` host element, in its own root. */
interface MountedView {
    element: HTMLElement
    dispose (): void
}

function mountView (view: Component, injector: Injector, className: string): MountedView {
    const element = document.createElement('div')
    element.className = className
    element.style.display = 'contents'
    let dispose: () => void = () => null
    // Its own root, owned by nobody: the sidebar lives as long as this service
    // says, not as long as whatever component happened to be rendering.
    runWithOwner(null, () => {
        createRoot(rootDispose => {
            dispose = rootDispose
            const content = createComponent(InjectorProvider, {
                value: injector,
                get children () {
                    return createComponent(view, {})
                },
            })
            insert(element, () => content)
        })
    })
    return {
        element,
        dispose: () => {
            dispose()
            element.remove()
        },
    }
}

/**
 * Puts the sidebar, and the right-hand SFTP dock, into the app root.
 *
 * tabby-core's AppRoot has no slot for a side panel, so the sidebar is
 * inserted as the first child of the root's window row
 * (`MOUNT_CONTAINER_SELECTOR`) and the dock as its last, as the Angular
 * version did with `.window.h-100.d-flex`. Each is a Solid root of its own,
 * disposed (and removed) when switched off.
 */
@Injectable({ providedIn: 'root' })
export class SidebarPlusMountService {
    private tree: MountedView|null = null
    /** The right-hand SFTP dock, only with `sftpPlacement: 'right'`. See syncDock(). */
    private dock: MountedView|null = null

    /** Whether the host failed a precondition that leaves nothing to mount. */
    private hostFatal = false

    /** Whether the sidebar has been mounted at least once in this window — see mount(). */
    private mountedBefore = false

    constructor (
        private injector: Injector,
        private app: AppService,
        private config: ConfigService,
        private notifications: NotificationsService,
        private i18n: SidebarPlusI18nService,
        private visibility: SidebarPlusVisibilityService,
        private sftpView: SidebarPlusSftpViewService,
        private sftpPanels: SidebarPlusSftpPanelCacheService,
    ) {
        this.app.ready$.subscribe(() => {
            void this.whenContainer().then(() => {
                this.verifyHost()
                this.sync()
                this.config.changed$.subscribe(() => this.sync())
            })
        })
    }

    /**
     * `ready$` fires from core's bootstrap, possibly before the app root has
     * rendered its window row: wait for it (bounded, the fatal precondition
     * reports a host that never provides it).
     */
    private whenContainer (): Promise<void> {
        return new Promise(resolve => {
            if (document.querySelector(MOUNT_CONTAINER_SELECTOR)) {
                resolve()
                return
            }
            const observer = new MutationObserver(() => {
                if (document.querySelector(MOUNT_CONTAINER_SELECTOR)) {
                    done()
                }
            })
            const timeout = setTimeout(() => done(), CONTAINER_WAIT_MS)
            const done = () => {
                observer.disconnect()
                clearTimeout(timeout)
                resolve()
            }
            observer.observe(document.body, { childList: true, subtree: true })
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

    private sync (): void {
        // A fatal precondition means there is nothing to mount into. Keep
        // unmounting reachable so the host is still left as it was found.
        const enabled = !this.hostFatal && (this.config.store.sidebarPlus?.enabled ?? true)
        if (enabled) {
            this.mount()
        } else {
            this.unmount()
        }
        const sp = this.config.store.sidebarPlus
        const sftpOn = enabled && (sp?.showSftp ?? true) && hostSupports('sftp-panel')
        this.syncDock(sftpOn && this.sftpView.inDock)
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
        const hide = enabled && panelShown && (sp?.hideNativeTransfersMenu ?? true)
        document.body.classList.toggle(HIDE_NATIVE_TRANSFERS_CLASS, hide)
    }

    private mount (): void {
        if (this.tree) {
            return
        }
        const container = document.querySelector(MOUNT_CONTAINER_SELECTOR)
        if (!container) {
            console.error('[tabby-better-sidebar] Mount container not found, sidebar not mounted.')
            return
        }
        // Switching the plugin back on in the settings is someone looking for
        // their sidebar: a hidden state left by the toggle hotkey would make
        // that switch look broken. Not on the first mount, which has to honour
        // the state the last session ended in.
        if (this.mountedBefore) {
            this.visibility.setHidden(false)
        }
        this.mountedBefore = true
        this.tree = mountView(SidebarTreeView, this.injector, 'sidebar-plus-tree-mount')
        container.insertBefore(this.tree.element, container.firstChild)
    }

    private unmount (): void {
        this.tree?.dispose()
        this.tree = null
    }

    /**
     * Mounts or takes back the right-hand SFTP dock, last child of the window
     * row. Mounted after the sidebar on purpose, so that on a change of
     * placement the sidebar has dropped its own SFTP host first.
     */
    private syncDock (want: boolean): void {
        if (!want) {
            this.dock?.dispose()
            this.dock = null
            return
        }
        if (this.dock) {
            return
        }
        const container = document.querySelector(MOUNT_CONTAINER_SELECTOR)
        if (!container) {
            console.error('[tabby-better-sidebar] Mount container not found, right-hand SFTP panel not mounted.')
            return
        }
        this.dock = mountView(SidebarPlusSftpDock, this.injector, 'sidebar-plus-sftp-dock-mount')
        container.appendChild(this.dock.element)
    }
}
