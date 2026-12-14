import { createSignal, untrack } from 'solid-js'
import { Button, Input, ModalBody, ModalFooter, autofocus, useActiveModal, useTranslate } from '../ui'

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
        <ModalBody>
            <Input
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
        </ModalBody>
        <ModalFooter>
            <Button onClick={save}>{t('Save')}</Button>
            <Button variant='secondary' onClick={() => modal.dismiss()}>{t('Cancel')}</Button>
        </ModalFooter>
    </>
}
