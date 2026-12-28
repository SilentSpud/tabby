import { createSignal, Show, untrack } from 'solid-js'
import { Button, Checkbox, Input, ModalBody, autofocus, useActiveModal } from '../ui'

/** Props of `PromptModal` */
export interface PromptModalProps {
    value?: string
    prompt?: string
    password?: boolean
    remember?: boolean
    showRememberCheckbox?: boolean
}

/** What `PromptModal` closes with on OK or Enter; Escape closes with `null` */
export interface PromptResult {
    value: string
    remember: boolean
}

/**
 * Solid port of PromptModalComponent (worked example 1 in
 * docs/migration/SOLID_PORTING.md). Open it with
 *
 * ```ts
 * const result = await modals.open(PromptModal, { prompt: 'Password', password: true }).result.catch(() => null)
 * ```
 *
 * The `@Input()`s are props; `NgbActiveModal` is `useActiveModal()`.
 */
export function PromptModal (props: PromptModalProps) {
    const modal = useActiveModal<PromptResult | null>()
    // [(ngModel)] on an @Input: local state seeded once from the prop
    const [value, setValue] = createSignal(untrack(() => props.value ?? ''))
    const [remember, setRemember] = createSignal(untrack(() => props.remember ?? false))

    const ok = () => modal.close({ value: value(), remember: remember() })
    const cancel = () => modal.close(null)

    return <ModalBody>
        <Input
            type={props.password ? 'password' : 'text'}
            ref={autofocus}
            value={value()}
            onInput={e => setValue(e.currentTarget.value)}
            placeholder={props.prompt}
            onKeyUp={e => {
                if (e.key === 'Enter') {
                    ok()
                }
            }}
            onKeyDown={e => {
                // (keyup.esc)='cancel()': resolve with null instead of the modal's own dismiss
                if (e.key === 'Escape') {
                    e.preventDefault()
                    e.stopPropagation()
                    cancel()
                }
            }}
        />
        <div class='tw:flex tw:items-start tw:mt-2'>
            <Show when={props.showRememberCheckbox}>
                <Checkbox checked={remember()} onChange={setRemember} text='Remember' />
            </Show>
            <Button class='tw:ms-auto' onClick={ok}>OK</Button>
        </div>
    </ModalBody>
}

/** @deprecated use {@link PromptModal} */
export const PromptModalComponent = PromptModal
