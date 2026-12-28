import { For, Show, createSignal, createUniqueId, onSettled, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Button, Checkbox, ModalService, useActiveModal } from '../ui'
import { AlertDialogFooter, AlertDialogHeader } from '../ui/solidui'

/** Props of `ConfirmModal` */
export interface ConfirmModalProps {
    /** The question */
    message: string
    /** Shown below the message as preformatted, scrollable text (e.g. a preview) */
    detail?: string
    /** Button labels, left to right */
    buttons: string[]
    /** The button that has focus. Default 0 */
    defaultId?: number
    /** What Escape and dismissing the modal answer. Default: the last button */
    cancelId?: number
    /** Shows a checkbox under the text, e.g. "Don't ask again" */
    checkboxLabel?: string
    checkboxChecked?: boolean
}

/** What `ConfirmModal` closes with */
export interface ConfirmModalResult {
    /** Index of the button that was pressed */
    response: number
    /** State of the checkbox; false when there is none */
    checkboxChecked: boolean
}

/**
 * An in-app question with buttons and an optional checkbox, like `PlatformService.showMessageBox`
 * (the native dialog has no checkbox). Open it with {@link showConfirmModal}.
 *
 * Drawn and announced as an AlertDialog, inside ModalService's dialog: its stacking, focus
 * restore and dismissal are what callers rely on, so it isn't a separate top-layer AlertDialog.
 */
export function ConfirmModal (props: ConfirmModalProps): JSX.Element {
    const modal = useActiveModal<ConfirmModalResult>()
    const [checked, setChecked] = createSignal(untrack(() => !!props.checkboxChecked))
    const defaultId = untrack(() => props.defaultId ?? 0)
    const messageId = createUniqueId()
    const detailId = createUniqueId()
    let root!: HTMLDivElement

    onSettled(() => {
        // ModalService's Kobalte dialog has no role prop to pass
        const dialog = root.closest('[role=dialog]')
        dialog?.setAttribute('role', 'alertdialog')
        dialog?.setAttribute('aria-labelledby', messageId)
        if (props.detail) {
            dialog?.setAttribute('aria-describedby', detailId)
        } else {
            dialog?.removeAttribute('aria-describedby')
        }
    })

    return <div class='confirm-modal tw:flex tw:flex-col tw:gap-4 tw:p-4' ref={root}>
        <AlertDialogHeader>
            <div id={messageId} class='confirm-message tw:whitespace-pre-wrap tw:wrap-anywhere'>{props.message}</div>
            <Show when={props.detail}>
                <pre id={detailId} class='confirm-detail tw:m-0 tw:max-h-[12em] tw:overflow-auto tw:whitespace-pre-wrap tw:wrap-anywhere tw:rounded-md tw:bg-black/20 tw:p-2 tw:text-sm tw:text-muted-foreground'>{props.detail}</pre>
            </Show>
        </AlertDialogHeader>
        <Show when={props.checkboxLabel}>
            <Checkbox checked={checked()} onChange={setChecked} text={props.checkboxLabel!} />
        </Show>
        <AlertDialogFooter>
            <For each={props.buttons}>{(label, index) =>
                <Button
                    variant={index() === defaultId ? 'default' : 'outline'}
                    data-autofocus={index() === defaultId ? '' : undefined}
                    onClick={() => modal.close({ response: index(), checkboxChecked: !!props.checkboxLabel && checked() })}
                >{label}</Button>
            }</For>
        </AlertDialogFooter>
    </div>
}

/**
 * Opens a {@link ConfirmModal} and resolves with the answer. Dismissing it (Escape, a click outside)
 * answers `cancelId` with the checkbox unchecked.
 */
export async function showConfirmModal (modals: Pick<ModalService, 'open'>, props: ConfirmModalProps): Promise<ConfirmModalResult> {
    const dismissed: ConfirmModalResult = { response: props.cancelId ?? props.buttons.length - 1, checkboxChecked: false }
    const result = await modals.open<ConfirmModalProps, ConfirmModalResult>(ConfirmModal, props, { backdrop: 'static' }).result.catch(() => null)
    return result ?? dismissed
}
