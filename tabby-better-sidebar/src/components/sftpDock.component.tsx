import './sftpDock.component.scss'
import '../jsxTags'
import { createEffect, onCleanup, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { AppChromeService, ConfigService, HostAppService, HostWindowService, Platform, useService, WindowControls } from 'tabby-core'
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
 * Rendered in the app root's `'end'` slot (APP_ROOT_SLOT), the mirror image
 * of the sidebar in the `'start'` slot.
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
    const chrome = useService(AppChromeService)

    let element!: HTMLElement
    let panel: SidebarPlusSftpComponent|null = null
    let width = Math.min(readWidth(), windowCap())
    let saveTimer: ReturnType<typeof setTimeout>|null = null
    let stopDragging: (() => void)|null = null

    const open = () => view.dockOpen
    /** Same rule as the sidebar's own `showTransfers`. The dock only exists with the SFTP view on. */
    const showTransfers = () => config.store.sidebarPlus?.showTransfers ?? true

    /**
     * The window buttons: with the "thin" frame and the tabs on top, Windows
     * and Linux draw them at the right end of the tab bar, the top right
     * corner of the window. Once the dock is open that corner is the dock's:
     * it claims it from the app root (which then drops the tab bar's buttons)
     * and draws them itself, in a strip as tall as the tab bar.
     */
    const winInset = () => (hostApp.platform === Platform.Windows || hostApp.platform === Platform.Linux)
        && !hostWindow.isFullscreen
        && config.store.appearance?.frame === 'thin'
        && config.store.appearance?.tabsLocation === 'top'
    const ownsCorner = () => open() && winInset()
    createEffect(ownsCorner, owns => chrome.claimCorner('top-right', 'sidebar-plus-sftp-dock', owns))
    onCleanup(() => chrome.claimCorner('top-right', 'sidebar-plus-sftp-dock', false))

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
        <Show when={ownsCorner()}>
            <div class='sftp-dock-window-controls' data-tauri-drag-region>
                <WindowControls class='background' />
            </div>
        </Show>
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
