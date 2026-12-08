import { createSignal, untrack } from 'solid-js'
import { autofocus, useActiveModal, useTranslate } from '../ui'

export interface RenameTabModalProps {
    value?: string
}

/** Solid port of RenameTabModalComponent: closes with the new title, dismisses on cancel */
export function RenameTabModal (props: RenameTabModalProps) {
    const modal = useActiveModal<string>()
    const t = useTranslate()
    const [value, setValue] = createSignal(untrack(() => props.value ?? ''))
    const save = () => modal.close(value())

    return <>
        <div class='modal-body'>
            <input
                class='form-control'
                type='text'
                ref={autofocus({ select: true })}
                value={value()}
                onInput={e => setValue(e.currentTarget.value)}
                onKeyUp={e => {
                    if (e.key === 'Enter') {
                        save()
                    }
                }}
            />
        </div>
        <div class='modal-footer'>
            <button class='btn btn-primary' onClick={save}>{t('Save')}</button>
            <button class='btn btn-secondary' onClick={() => modal.dismiss()}>{t('Cancel')}</button>
        </div>
    </>
}
