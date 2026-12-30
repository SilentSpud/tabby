import { Injectable, Inject, Optional, BOOTSTRAP_DATA, HostWindowService } from 'tabby-core'
import { getCurrentWindow, LogicalPosition, LogicalSize, ProgressBarStatus, UserAttentionType, Window as TauriWindow } from '@tauri-apps/api/window'
import { invoke } from '@tauri-apps/api/core'
import type { BootstrapData, IncomingTabTransfer, WindowButtonRect, WindowButtonState, RecoveryToken, TabTransferResult, TabTransferTarget } from 'tabby-core'
import { tauriIPC } from '../ipc'

export interface Bounds {
    x: number
    y: number
    width: number
    height: number
}

/** Label of the first window; other windows are `main-<n>` */
const MAIN_WINDOW_LABEL = 'main'

@Injectable({ providedIn: 'root' })
export class TauriHostWindow extends HostWindowService {
    get isFullscreen (): boolean {
        this.windowState.track()
        return this._isFullscreen
    }

    /** Whether this is the window that owns the global hotkey, docking and the dock menu */
    get isMainWindow (): boolean {
        return this.bootstrapData?.isMainWindow ?? this.window.label === MAIN_WINDOW_LABEL
    }

    readonly window: TauriWindow

    private _isFullscreen = false
    private shown = false

    constructor (
        @Optional() @Inject(BOOTSTRAP_DATA) private bootstrapData: BootstrapData|null,
    ) {
        super()
        this.window = getCurrentWindow()

        this.window.onCloseRequested(event => {
            // The app decides (unsaved tabs, confirmation) and calls close() itself
            event.preventDefault()
            this.windowCloseRequest.next()
        })
        this.window.onMoved(() => this.windowMoved.next())
        this.window.onFocusChanged(({ payload: focused }) => {
            if (focused) {
                this.windowFocused.next()
            }
        })
        this.window.onResized(() => this.refreshState())
        // src-tauri `tab_transfer.rs`
        this.window.listen('tab-transfer', () => this.incomingTabs.next()).catch(() => null)
        this.window.listen<TabTransferResult>('tab-transfer-result', event => this.tabTransferResult.next(event.payload)).catch(() => null)
        // `tauri-plugin-caption-buttons` (crates/), Windows only
        this.window.listen<WindowButtonState>('caption-buttons://state', event => this.windowButtonState.next(event.payload)).catch(() => null)
        this.window.listen('host:became-main-window', () => {
            if (this.bootstrapData) {
                this.bootstrapData.isMainWindow = true
            }
        })

        this.refreshState()
        this.window.isVisible().then(visible => {
            if (visible) {
                this.markShown()
            }
        }).catch(() => null)
    }

    /** Emits windowShown$ the first time the window becomes visible */
    markShown (): void {
        if (this.shown) {
            return
        }
        this.shown = true
        this.windowShown.next()
    }

    async show (): Promise<void> {
        await this.window.show()
        this.markShown()
    }

    async isMaximized (): Promise<boolean> {
        this._maximized = await this.window.isMaximized()
        return this._maximized
    }

    openDevTools (): void {
        // Only available in debug builds or with the `devtools` feature
        invoke('plugin:webview|internal_toggle_devtools').catch(error => console.warn('Devtools unavailable:', error))
    }

    reload (): void {
        location.reload()
    }

    setTitle (title?: string): void {
        this.window.setTitle(title ?? 'Tabby').catch(() => null)
    }

    toggleFullscreen (): void {
        this.window.setFullscreen(!this._isFullscreen).then(() => this.refreshState()).catch(() => null)
    }

    minimize (): void {
        this.hideToTray().then(hidden => hidden ? undefined : this.window.minimize()).catch(() => null)
    }

    async hideToTray (): Promise<boolean> {
        try {
            return await tauriIPC.invoke<boolean>('window_hide_to_tray')
        } catch (error) {
            console.warn('window_hide_to_tray failed:', error)
            return false
        }
    }

    toggleMaximize (): void {
        this.window.toggleMaximize().then(() => this.refreshState()).catch(() => null)
    }

    close (): void {
        this.window.destroy().catch(() => null)
    }

    /** Bounds are in logical pixels, like Electron's */
    async setBounds (bounds: Bounds): Promise<void> {
        await this.window.setSize(new LogicalSize(bounds.width, bounds.height))
        await this.window.setPosition(new LogicalPosition(bounds.x, bounds.y))
    }

    setAlwaysOnTop (flag: boolean): void {
        this.window.setAlwaysOnTop(flag).catch(() => null)
    }

    setTrafficLightPosition (x: number, y: number): void {
        // No JS API in Tauri 2; provided by the app shell (macOS only)
        invoke('window_set_traffic_light_position', { x, y }).catch(() => null)
    }

    setOpacity (opacity: number): void {
        // No JS API in Tauri 2; provided by the app shell
        invoke('window_set_opacity', { opacity }).catch(() => null)
    }

    /**
     * Electron semantics: a value in 0..1 is a fraction, above 1 is indeterminate, below 0 hides the bar
     */
    setProgressBar (value: number): void {
        let state: { status: ProgressBarStatus, progress?: number }
        if (value < 0) {
            state = { status: ProgressBarStatus.None }
        } else if (value > 1) {
            state = { status: ProgressBarStatus.Indeterminate }
        } else {
            state = { status: ProgressBarStatus.Normal, progress: Math.round(value * 100) }
        }
        this.window.setProgressBar(state).catch(() => null)
    }

    /**
     * Electron's `window-bring-to-front` (restore, show, move to the top). The app shell's
     * `window_bring_to_front` also applies the docked window styles (quake mode), updates the tray
     * and emits `host:window-shown`, like a tray click or the global hotkey; the JS calls are the
     * fallback should the command fail.
     */
    bringToFront (): void {
        // Through `tauriIPC` (not `invoke`), so probes can observe the call
        tauriIPC.invoke('window_bring_to_front').catch(async error => {
            console.warn('window_bring_to_front failed:', error)
            await this.window.show()
            await this.window.unminimize()
            await this.window.setFocus()
        }).then(() => this.markShown()).catch(() => null)
    }

    get supportsTabTransfer (): boolean {
        return true
    }

    async getTabTransferTargets (): Promise<TabTransferTarget[]> {
        const windows = await tauriIPC.invoke<{ label: string, title: string }[]>('tab_transfer_windows')
        return windows.map(w => ({ id: w.label, title: w.title }))
    }

    async findWindowAtCursor (): Promise<string|null> {
        return tauriIPC.invoke<string|null>('tab_transfer_window_at')
    }

    async sendTab (target: string|null, token: RecoveryToken): Promise<number> {
        return tauriIPC.invoke<number>('tab_transfer_send', { target, token })
    }

    async cancelTabTransfer (id: number): Promise<boolean> {
        return tauriIPC.invoke<boolean>('tab_transfer_cancel', { id })
    }

    async takeIncomingTabs (): Promise<IncomingTabTransfer[]> {
        return tauriIPC.invoke<IncomingTabTransfer[]>('tab_transfer_take')
    }

    async finishTabTransfer (id: number, ok: boolean, error?: string): Promise<void> {
        await tauriIPC.invoke('tab_transfer_done', { id, ok, error: error ?? null })
    }

    flashFrame (): void {
        this.window.isFocused().then(async focused => {
            if (!focused) {
                await this.window.requestUserAttention(UserAttentionType.Informational)
            }
        }).catch(() => null)
    }

    /**
     * Add or remove the OS frame. The app shell picks the frame from `config.yaml` when it creates
     * the window, which can disagree with the loaded config (see `TauriWindowController`).
     * Resolves to the frame state afterwards.
     */
    async setDecorated (decorated: boolean): Promise<boolean> {
        try {
            await this.window.setDecorations(decorated)
        } catch (error) {
            console.warn('Could not change the window frame:', error)
        }
        await this.refreshState()
        return this._decorated ?? false
    }

    setWindowButtons (owner: object, buttons: WindowButtonRect[]): void {
        if (buttons.length) {
            this.windowButtons.set(owner, buttons)
        } else {
            this.windowButtons.delete(owner)
        }
        const all = [...this.windowButtons.values()].flat().map(b => ({ ...b, x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) }))
        const key = JSON.stringify(all)
        if (key !== this.sentWindowButtons) {
            this.sentWindowButtons = key
            invoke('plugin:caption-buttons|set_buttons', { buttons: all }).catch(() => null)
        }
    }

    private windowButtons = new Map<object, WindowButtonRect[]>()
    private sentWindowButtons = '[]'

    private async refreshState (): Promise<void> {
        try {
            const [maximized, fullscreen, decorated] = await Promise.all([
                this.window.isMaximized(),
                this.window.isFullscreen(),
                this.window.isDecorated(),
            ])
            if (maximized !== this._maximized || fullscreen !== this._isFullscreen || decorated !== this._decorated) {
                this._maximized = maximized
                this._isFullscreen = fullscreen
                this._decorated = decorated
                this.windowState.bump()
            }
        } catch {
            // The window is gone, or a test double
        }
    }
}
