import { For, Show, createSignal, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Button, Checkbox, ModalBody, ModalFooter, ModalService, useActiveModal } from '../ui'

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

export interface ConfirmModalResult {
    /** Index of the button that was pressed */
    response: number
    /** State of the checkbox; false when there is none */
    checkboxChecked: boolean
}

/**
 * An in-app question with buttons and an optional checkbox, like `PlatformService.showMessageBox`
 * (the native dialog has no checkbox). Open it with [[showConfirmModal]].
 */
export function ConfirmModal (props: ConfirmModalProps): JSX.Element {
    const modal = useActiveModal<ConfirmModalResult>()
    const [checked, setChecked] = createSignal(untrack(() => !!props.checkboxChecked))
    const defaultId = untrack(() => props.defaultId ?? 0)

    return <>
        <ModalBody>
            <div class='confirm-message' style={{ 'white-space': 'pre-wrap', 'overflow-wrap': 'anywhere' }}>{props.message}</div>
            <Show when={props.detail}>
                <pre class='confirm-detail tw:mt-4 tw:mb-0 tw:p-2 tw:rounded-md' style={{ 'max-height': '12em', overflow: 'auto', 'white-space': 'pre-wrap', 'overflow-wrap': 'anywhere', background: 'rgba(0, 0, 0, .2)' }}>{props.detail}</pre>
            </Show>
            <Show when={props.checkboxLabel}>
                <Checkbox class='tw:mt-4' checked={checked()} onChange={setChecked} text={props.checkboxLabel!} />
            </Show>
        </ModalBody>
        <ModalFooter>
            <For each={props.buttons}>{(label, index) =>
                <Button
                    variant={index() === defaultId ? 'default' : 'secondary'}
                    data-autofocus={index() === defaultId ? '' : undefined}
                    onClick={() => modal.close({ response: index(), checkboxChecked: !!props.checkboxLabel && checked() })}
                >{label}</Button>
            }</For>
        </ModalFooter>
    </>
}

/**
 * Opens a [[ConfirmModal]] and resolves with the answer. Dismissing it (Escape, a click outside)
 * answers `cancelId` with the checkbox unchecked.
 */
export async function showConfirmModal (modals: Pick<ModalService, 'open'>, props: ConfirmModalProps): Promise<ConfirmModalResult> {
    const dismissed: ConfirmModalResult = { response: props.cancelId ?? props.buttons.length - 1, checkboxChecked: false }
    const result = await modals.open<ConfirmModalProps, ConfirmModalResult>(ConfirmModal, props, { backdrop: 'static' }).result.catch(() => null)
    return result ?? dismissed
}
