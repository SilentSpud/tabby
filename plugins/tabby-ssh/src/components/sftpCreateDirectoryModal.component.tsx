import { createSignal } from 'solid-js'
import { Button, Input, Label, ModalBody, ModalFooter, autofocus, useActiveModal, useTranslate } from 'tabby-core'

/**
 * Asks for a directory name. Closes with the name, or `''` on cancel.
 * @hidden
 */
export function SFTPCreateDirectoryModal () {
    const t = useTranslate()
    const modal = useActiveModal<string>()
    const [name, setName] = createSignal('')

    const create = (value = name()) => modal.close(value)
    const cancel = () => modal.close('')

    return <>
        <ModalBody>
            <Label class='tw:mb-2 tw:block'>{t('Name for the new directory')}</Label>
            <div class='tw:mb-4 tw:w-full'>
                <Input
                    ref={autofocus}
                    value={name()}
                    onInput={e => setName(e.currentTarget.value)}
                    onKeyUp={e => {
                        if (e.key === 'Enter') {
                            create(e.currentTarget.value)
                        }
                    }}
                />
            </div>
        </ModalBody>
        <ModalFooter>
            <Button variant='success' class='sftp-create-directory-confirm' onClick={() => create()}>{t('Create')}</Button>
            <Button variant='destructive' onClick={cancel}>{t('Cancel')}</Button>
        </ModalFooter>
    </>
}
