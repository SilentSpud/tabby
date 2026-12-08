import { createSignal } from 'solid-js'
import { autofocus, useActiveModal, useTranslate } from 'tabby-core'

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
        <div class='modal-body'>
            <label>{t('Name for the new directory')}</label>
            <div class='mb-3 w-100 me-2'>
                <input
                    class='form-control'
                    type='text'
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
        </div>
        <div class='modal-footer'>
            <button class='btn btn-success' onClick={() => create()}>{t('Create')}</button>
            <button class='btn btn-danger' onClick={cancel}>{t('Cancel')}</button>
        </div>
    </>
}

/** @deprecated Angular-era name */
export const SFTPCreateDirectoryModalComponent = SFTPCreateDirectoryModal
