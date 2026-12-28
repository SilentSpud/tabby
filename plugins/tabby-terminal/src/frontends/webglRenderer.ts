import type { Terminal } from '@xterm/xterm'
import { WebglAddon } from '@xterm/addon-webgl'
import { adoptCursorBlinkTimer, disposeWebglAddon } from './webglAddon'
import { WebglRecoveryBudget } from './webglRecoveryBudget'

export interface WebglRendererHost {
    xterm (): Terminal
    element (): HTMLElement|undefined
    /** Whether the frontend asked for WebGL at all */
    enabled (): boolean
    /** Whether xterm is a live terminal that may get a renderer now */
    canAttach (): boolean
    redraw (): void
}

/** XTermFrontend's WebGL renderer: losing, releasing and recovering its GPU context */
export class WebglRenderer {
    private addon?: WebglAddon
    private canvas?: HTMLCanvasElement
    private pendingRecovery = false
    private recoveryBudget = new WebglRecoveryBudget()
    private releasedWhileHidden = false

    constructor (private host: WebglRendererHost) { }

    get attached (): boolean {
        return !!this.addon
    }

    /** A lost context waits for the tab to be shown and focused */
    get recoveryPending (): boolean {
        return this.pendingRecovery
    }

    attach (): void {
        // A second addon would replace this one's renderer behind our back (setRenderer)
        if (this.addon) {
            this.release()
        }
        const addon = new WebglAddon()
        // xterm fires this when the GPU drops the canvas context (driver reset,
        // backgrounded app, too many live contexts). A released addon's loss is ours.
        addon.onContextLoss(() => {
            if (addon === this.addon) {
                this.onContextLoss()
            }
        })
        const before = new Set(this.canvases())
        this.host.xterm().loadAddon(addon)
        adoptCursorBlinkTimer(addon)
        this.addon = addon
        // A tab shown before it was attached asked for recovery; this renderer answers it
        this.pendingRecovery = false
        // The renderer's canvas is the new one without an xterm-*-layer class. Holding it lets
        // release lose its context without getContext() on canvases, which would create one
        this.canvas = this.canvases().find(canvas => !before.has(canvas) && !canvas.classList.length)
    }

    /**
     * Disposes the WebGL addon and frees its GPU context now: dispose() only detaches the
     * canvas, and its context stays allocated (and counted against the cap) until GC.
     */
    release (): void {
        const canvas = this.canvas
        disposeWebglAddon(this.addon)
        this.addon = undefined
        this.canvas = undefined
        if (!canvas) {
            return
        }
        try {
            // The canvas's existing context: it was created as webgl2
            const gl = canvas.getContext('webgl2')
            if (gl && !gl.isContextLost()) {
                gl.getExtension('WEBGL_lose_context')?.loseContext()
            }
        } catch { }
        // WebKit keeps the backing store of a detached canvas until it is resized to nothing
        canvas.width = 0
        canvas.height = 0
    }

    /** Frees the renderer of a hidden tab; {@link show} recreates it */
    hide (): void {
        if (!this.addon) {
            return
        }
        this.release()
        this.releasedWhileHidden = true
    }

    /** Recreates a renderer released by {@link hide} and flushes recovery deferred until the tab was shown */
    show (attachActive: boolean): void {
        if (this.releasedWhileHidden) {
            // Released on purpose, not lost: this spends no recovery budget
            this.releasedWhileHidden = false
            if (attachActive && !this.addon) {
                this.attach()
            }
            this.host.redraw()
        } else if (this.pendingRecovery || this.host.enabled() && !this.addon) {
            // An app- or window-level GPU reset can blank the canvas without firing
            // xterm's per-canvas contextlost event, so pendingRecovery stays
            // unset. Treat a WebGL frontend that has lost its addon as needing
            // recovery too, so a shown-but-blank pane always gets its context back
            // instead of relying on a manual window resize.
            this.pendingRecovery = true
            this.recover()
        } else {
            this.host.redraw()
        }
    }

    clearTextureAtlas (): void {
        this.addon?.clearTextureAtlas()
    }

    /**
     * Recreate the WebGL renderer after a lost GPU context. A new context can
     * only be created on a visible, focused canvas, so this no-ops while the
     * tab is hidden and is retried on reactivation or window focus.
     */
    recover (): void {
        if (!this.pendingRecovery || !this.host.canAttach() || this.addon || !this.canRecover()) {
            return
        }
        this.pendingRecovery = false
        if (this.recoveryBudget.trySpend()) {
            this.attach()
        }
        // With the window's budget spent xterm stays on its DOM renderer until attempts age out.
        this.host.redraw()
    }

    private onContextLoss (): void {
        this.release()
        this.pendingRecovery = true
        this.recover()
    }

    private canvases (): HTMLCanvasElement[] {
        return Array.from(this.host.xterm().element?.querySelectorAll('canvas') ?? [])
    }

    private canRecover (): boolean {
        const element = this.host.element()
        if (!element || element.offsetParent === null || !document.hasFocus()) {
            return false
        }
        // Hidden tabs are parked off-screen, so offsetParent alone doesn't mean shown, and a
        // context created there may be evicted before the tab is ever seen
        const rect = element.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0
            && rect.left < window.innerWidth && rect.top < window.innerHeight
    }
}
