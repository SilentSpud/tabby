import { invoke } from '@tauri-apps/api/core'
import * as dialog from '@tauri-apps/plugin-dialog'
import type { MessageDialogOptions, MessageDialogResult, OpenDialogOptions, OpenDialogReturn, SaveDialogOptions } from '@tauri-apps/plugin-dialog'

/**
 * Runs a native dialog while Rust knows it is open: a GTK chooser or a macOS sheet takes the
 * focus, and `hideOnBlur` would otherwise hide the window under it.
 */
export async function withNativeDialog<T> (show: () => Promise<T>): Promise<T> {
    // The demo and older hosts lack the command; the dialog still opens
    const notify = (open: boolean) => invoke('window_native_dialog', { open }).catch(() => null)
    await notify(true)
    try {
        return await show()
    } finally {
        await notify(false)
    }
}

export function openDialog<T extends OpenDialogOptions> (options?: T): Promise<OpenDialogReturn<T>> {
    return withNativeDialog(() => dialog.open(options))
}

export function saveDialog (options?: SaveDialogOptions): Promise<string|null> {
    return withNativeDialog(() => dialog.save(options))
}

export function messageDialog (text: string, options?: string|MessageDialogOptions): Promise<MessageDialogResult> {
    return withNativeDialog(() => dialog.message(text, options))
}
