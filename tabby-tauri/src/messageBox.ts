import type { MessageBoxOptions } from 'tabby-core'

/**
 * Maps Electron-style message box buttons onto the dialog plugin, which supports at most three
 * custom labels (`ok`, `ok/cancel`, `yes/no/cancel`) and returns the clicked label.
 * Returns the buttons passed to the dialog and the indices they map back to.
 */
export function mapMessageBoxButtons (options: MessageBoxOptions): { buttons: any, indices: number[] } {
    const labels = options.buttons
    if (labels.length <= 1) {
        return { buttons: { ok: labels[0] ?? 'OK' }, indices: [0] }
    }
    const cancelId = options.cancelId ?? labels.length - 1
    // Keep the default button, the cancel button and fill up with the rest in order
    const keep: number[] = []
    const defaultId = options.defaultId ?? 0
    for (const i of [defaultId, ...labels.keys()]) {
        if (i !== cancelId && !keep.includes(i) && keep.length < 2) {
            keep.push(i)
        }
    }
    keep.sort((a, b) => a - b)
    if (labels.length === 2 || keep.length === 1) {
        return { buttons: { ok: labels[keep[0]], cancel: labels[cancelId] }, indices: [keep[0], cancelId] }
    }
    return {
        buttons: { yes: labels[keep[0]], no: labels[keep[1]], cancel: labels[cancelId] },
        indices: [keep[0], keep[1], cancelId],
    }
}

/** Resolves the dialog plugin's result (a label, or Yes/No/Ok/Cancel) to a button index */
export function resolveMessageBoxResult (options: MessageBoxOptions, mapped: { buttons: any, indices: number[] }, result: string): number {
    const keys = Object.keys(mapped.buttons)
    for (const [i, key] of keys.entries()) {
        if (result === mapped.buttons[key] || result.toLowerCase() === key) {
            return mapped.indices[i]
        }
    }
    return options.cancelId ?? options.buttons.length - 1
}
