import type { Subscription } from 'rxjs'
import { SidebarMode, SidebarPlusVisibilityService } from '../../visibility.service'
import { field } from './state'

export const MIN_WIDTH = 200
export const MAX_WIDTH = 600
/** A localStorage write is synchronous disk I/O: one per pointer move made the resize jerky */
export const WIDTH_SAVE_DELAY_MS = 250

/** The sidebar's width, its divider drag, and its shown/collapsed/hidden mode */
export class SidebarLayout {
    readonly width = field(parseInt(window.localStorage.sidebarPlusTreeWidth ?? '300'))
    readonly resizing = field(false)
    /** Mirrors the service, which the command palette and hotkeys switch too */
    readonly mode: ReturnType<typeof field<SidebarMode>>
    private startX = 0
    private startWidth = 0
    private saveTimer: ReturnType<typeof setTimeout>|null = null
    private subscription: Subscription

    constructor (private visibility: SidebarPlusVisibilityService) {
        this.mode = field(visibility.mode)
        this.subscription = visibility.changed.subscribe(() => this.mode.set(visibility.mode))
    }

    /** Collapsed to the rail, which shows, unlike when hidden */
    get collapsed (): boolean {
        return this.mode() === 'collapsed'
    }

    /** The tree is off the screen, collapsed or hidden. Its `[hidden]` needs a stylesheet rule: the host's `display: flex` wins otherwise */
    get hidden (): boolean {
        return this.mode() !== 'shown'
    }

    setMode (mode: SidebarMode): void {
        this.visibility.setMode(mode)
    }

    startResize (event: MouseEvent): void {
        this.resizing.set(true)
        this.startX = event.clientX
        this.startWidth = this.width.peek()
        event.preventDefault()
    }

    resizeTo (clientX: number): void {
        if (!this.resizing.peek()) {
            return
        }
        this.width.set(Math.min(Math.max(MIN_WIDTH, this.startWidth + clientX - this.startX), MAX_WIDTH))
        if (this.saveTimer) {
            clearTimeout(this.saveTimer)
        }
        this.saveTimer = setTimeout(() => this.flush(), WIDTH_SAVE_DELAY_MS)
    }

    stopResize (): void {
        this.resizing.set(false)
        this.flush()
    }

    dispose (): void {
        this.flush()
        this.subscription.unsubscribe()
    }

    /** Also on mouseup and on destroy, so the last width is never lost to a pending save */
    private flush (): void {
        if (!this.saveTimer) {
            return
        }
        clearTimeout(this.saveTimer)
        this.saveTimer = null
        window.localStorage.sidebarPlusTreeWidth = this.width.peek().toString()
    }
}
