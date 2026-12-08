/**
 * Native drag of local files to the OS (`crates/tabby-dragout`).
 *
 * Call from a `dragstart` (after `preventDefault()`) or `mousedown` handler while the button is
 * held. The files must already exist locally: download remote entries to a temp folder first.
 */
import { command, toError, transport } from '../io/transport'

export interface DragOutOptions {
    /** `data:image/png;base64,...`; a sheet-of-paper icon by default. */
    icon?: string
    mode?: 'copy' | 'move'
}

export type DragOutResult = 'dropped' | 'cancelled'

/** Resolves once the drag ends. */
export async function dragOutStart (paths: string[], options: DragOutOptions = {}): Promise<DragOutResult> {
    try {
        const { result } = await transport().invoke<{ result: DragOutResult }>(command('tabby-dragout', 'drag_out_start'), {
            paths,
            icon: options.icon,
            mode: options.mode,
        })
        return result
    } catch (e) {
        throw toError(e)
    }
}
