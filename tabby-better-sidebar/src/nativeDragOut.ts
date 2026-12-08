/**
 * Starts a native OS drag of local files that already exist on disk.
 *
 * Under Tauri this is `crates/tabby-dragout`'s command,
 * `plugin:tabby-dragout|drag_out_start({paths, icon?, mode?})`, which resolves
 * with `{result: 'dropped'|'cancelled'}` once the drag is over. It is reached
 * through the webview's IPC bridge rather than tabby-tauri's `dragOutStart()`
 * shim so that this package does not depend on a platform package; the
 * command name and payload are the same.
 *
 * TODO(migration): move to `Backend` once drag-out is part of it.
 */

/** A 32×32 sheet-of-paper PNG, the drag image. */
const DRAG_ICON_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAASUlEQVR4nO3SMQoAIAwEwfz/kRZ2vkJbEe1kI7IHKe+YIhHm1ZTa+s0TgAFOXRSw6+OAdSMFMO9ggPQnFCBAgAABAgQI+AdgqAwQ3EkaXaJWzQAAAABJRU5ErkJggg=='

export const DRAG_OUT_COMMAND = 'plugin:tabby-dragout|drag_out_start'

export type NativeDragOutResult = 'dropped'|'cancelled'

type TauriInvoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>

function tauriInvoke (): TauriInvoke|null {
    const internals = (window as any).__TAURI_INTERNALS__
    return typeof internals?.invoke === 'function' ? internals.invoke.bind(internals) : null
}

/** Whether this host can start a native drag at all (not in a plain browser). */
export function canStartNativeDragOut (): boolean {
    return !!tauriInvoke()
}

/**
 * Hands `paths` to the OS as a drag. Always a copy: the files are local
 * copies of remote entries. Resolves when the drag ends, with whether it was
 * dropped; rejects when no backend can drag or the backend refused.
 */
export async function startNativeDragOut (paths: string[]): Promise<NativeDragOutResult> {
    const invoke = tauriInvoke()
    if (!invoke) {
        throw new Error('Native drag-out is not available on this host')
    }
    const reply = await invoke(DRAG_OUT_COMMAND, { paths, icon: DRAG_ICON_DATA_URL, mode: 'copy' }) as { result?: NativeDragOutResult }|null
    return reply?.result ?? 'dropped'
}
