/**
 * Starts a native OS drag of local files that already exist on disk.
 *
 * Under Tauri this is the backend's `drag_out_start({paths})` command
 * (CONTRACTS 2.2, `dragout` group), reached through the IPC bridge the webview
 * exposes. Under Electron it falls back to `webContents.startDrag()` through
 * `@electron/remote`, when the renderer can reach it.
 *
 * TODO(migration): the Electron fallback goes away with Electron (Wave 3).
 * `drag_out_start` is not part of the `Backend` interface yet; once it is, call
 * it through `Backend` instead of the raw IPC bridge.
 */

/**
 * A 32×32 sheet-of-paper PNG, inlined as a data URL. Electron's `startDrag()`
 * demands an icon and `nativeImage.createEmpty()` throws on Windows.
 */
const DRAG_ICON_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAASUlEQVR4nO3SMQoAIAwEwfz/kRZ2vkJbEe1kI7IHKe+YIhHm1ZTa+s0TgAFOXRSw6+OAdSMFMO9ggPQnFCBAgAABAgQI+AdgqAwQ3EkaXaJWzQAAAABJRU5ErkJggg=='

type TauriInvoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>

function tauriInvoke (): TauriInvoke|null {
    const internals = (window as any).__TAURI_INTERNALS__
    return typeof internals?.invoke === 'function' ? internals.invoke.bind(internals) : null
}

/** `@electron/remote`, reached through the renderer's global loader when it exists */
function electronRemote (): any|null {
    try {
        const load = (window as any).require
        return typeof load === 'function' ? load('@electron/remote') ?? null : null
    } catch {
        return null
    }
}

/** Whether this host can start a native drag at all */
export function canStartNativeDragOut (): boolean {
    return !!tauriInvoke() || !!electronRemote()
}

/**
 * Hands `paths` to the OS as a drag. Resolves once the drag has been started
 * (Tauri) or handed to the window (Electron); rejects when neither is available
 * or the host refused.
 */
export async function startNativeDragOut (paths: string[]): Promise<void> {
    const invoke = tauriInvoke()
    if (invoke) {
        await invoke('drag_out_start', { paths })
        return
    }
    const remote = electronRemote()
    if (!remote) {
        throw new Error('Native drag-out is not available on this host')
    }
    remote.getCurrentWindow().webContents.startDrag({
        file: paths[0],
        files: paths,
        icon: remote.nativeImage.createFromDataURL(DRAG_ICON_DATA_URL),
    })
}
