import './sftpDock.component.scss'
import '../jsxTags'
import { onCleanup, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { ConfigService, HostAppService, HostWindowService, Platform, useService } from 'tabby-core'
import { SidebarPlusSftpViewService } from '../sftpView.service'
import { SidebarPlusI18nService } from '../i18n'
import type { SidebarPlusSftpComponent } from './sftpPanel.component'
import { SidebarPlusSftpView } from './sftpPanel.view'
import { SidebarPlusTransfers } from './transfers.component'

/** Narrow enough for a name column, wide enough for size and date beside it. */
const MIN_WIDTH = 320
/** Past this a file table stops gaining and starts eating the terminal. */
const MAX_WIDTH = 960
const DEFAULT_WIDTH = 460
/** Never let the dock take more than this share of the window, whatever the drag says. */
const MAX_WINDOW_SHARE = 0.7
/** Delay before a width is written to localStorage, so a drag writes once and not on every pointer move. */
const SAVE_DELAY_MS = 250

/** Per machine, like `sidebarPlusTreeWidth`. The room on a laptop screen says nothing about another machine. */
const WIDTH_KEY = 'sidebarPlusSftpDockWidth'

const windowCap = (): number => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(window.innerWidth * MAX_WINDOW_SHARE)))

const readWidth = (): number => {
    const raw = parseInt(window.localStorage[WIDTH_KEY] ?? '', 10)
    return Number.isFinite(raw) ? Math.min(Math.max(raw, MIN_WIDTH), MAX_WIDTH) : DEFAULT_WIDTH
}

const writeWidth = (width: number): void => {
    window.localStorage[WIDTH_KEY] = width.toString()
}

/**
 * The SFTP view as a full-height column on the right of the window, beside a
 * sidebar that keeps the profile tree. Only exists with
 * `sidebarPlus.sftpPlacement` set to `right`.
 *
 * Rendered by SidebarPlusMountService as the last child of the app root's
 * `.window` row, the mirror image of the sidebar, which is its first child.
 *
 * Closed means hidden, not destroyed. The SFTP host inside goes inactive and
 * parks its panel, exactly like the sidebar's host does while the profiles
 * are showing.
 *
 * Adapted from the fork of miller806 (commits 01eee35, 36af502, 3f2096d,
 * cc41e5c).
 */
export function SidebarPlusSftpDock (): JSX.Element {
    const view = useService(SidebarPlusSftpViewService)
    const config = useService(ConfigService)
    const hostApp = useService(HostAppService)
    const hostWindow = useService(HostWindowService)
    const i18n = useService(SidebarPlusI18nService)

    let element!: HTMLElement
    let panel: SidebarPlusSftpComponent|null = null
    let width = Math.min(readWidth(), windowCap())
    let saveTimer: ReturnType<typeof setTimeout>|null = null
    let stopDragging: (() => void)|null = null

    const open = () => view.dockOpen
    /** Same rule as the sidebar's own `showTransfers`. The dock only exists with the SFTP view on. */
    const showTransfers = () => config.store.sidebarPlus?.showTransfers ?? true

    /**
     * Room for the Windows window buttons: with the "thin" frame and the tabs
     * on top, Windows draws them over the top right corner, which is the
     * dock's once it is open (hostChrome.scss drops the tab bar's spacer).
     */
    const winInset = () => hostApp.platform === Platform.Windows
        && !hostWindow.isFullscreen
        && config.store.appearance?.frame === 'thin'
        && config.store.appearance?.tabsLocation === 'top'

    const applyWidth = (w: number) => {
        width = w
        if (element) {
            element.style.width = `${w}px`
        }
    }

    const flushSave = () => {
        if (!saveTimer) {
            return
        }
        clearTimeout(saveTimer)
        saveTimer = null
        writeWidth(width)
    }

    const scheduleSave = () => {
        if (saveTimer) {
            clearTimeout(saveTimer)
        }
        saveTimer = setTimeout(() => {
            saveTimer = null
            writeWidth(width)
        }, SAVE_DELAY_MS)
    }

    const onWindowResize = () => {
        const capped = Math.min(width, windowCap())
        if (capped !== width) {
            applyWidth(capped)
        }
    }
    window.addEventListener('resize', onWindowResize)

    const unfreeze = view.unfreezeRequested.subscribe(() => panel?.unfreeze())

    onCleanup(() => {
        unfreeze.unsubscribe()
        window.removeEventListener('resize', onWindowResize)
        stopDragging?.()
        flushSave()
    })

    /** The rail on the left edge resizes the dock. Dragging left widens it. */
    const startResize = (event: MouseEvent) => {
        if (event.button !== 0) {
            return
        }
        event.preventDefault()
        const startX = event.clientX
        const startWidth = width
        const move = (e: MouseEvent): void => {
            const wanted = startWidth - (e.clientX - startX)
            applyWidth(Math.min(Math.max(wanted, MIN_WIDTH), windowCap()))
            scheduleSave()
        }
        const up = (): void => {
            stopDragging?.()
            flushSave()
        }
        document.addEventListener('mousemove', move)
        document.addEventListener('mouseup', up)
        stopDragging = () => {
            document.removeEventListener('mousemove', move)
            document.removeEventListener('mouseup', up)
            stopDragging = null
        }
    }

    return <sidebar-plus-sftp-dock
        ref={el => {
            element = el
            applyWidth(width)
        }}
        class={{ 'sidebar-plus-win-inset': winInset() }}
        hidden={!open()}
    >
        <div class='sftp-dock-rail' onMouseDown={startResize}>
            <button
                class='sftp-dock-collapse'
                type='button'
                onMouseDown={e => e.stopPropagation()}
                onClick={() => view.hide()}
                title={i18n.t('Hide the SFTP panel')}
            >
                <div class='fa fa-fw fas fa-chevron-right' />
            </button>
        </div>
        <div class='sftp-dock-main'>
            <SidebarPlusSftpView
                class='flex-grow-1'
                active={open()}
                onClosed={() => view.hide()}
                api={ctrl => { panel = ctrl }}
            />
            <Show when={showTransfers() && open()}>
                <SidebarPlusTransfers />
            </Show>
        </div>
    </sidebar-plus-sftp-dock>
}
