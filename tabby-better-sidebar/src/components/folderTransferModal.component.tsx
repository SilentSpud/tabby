import { createSignal, For, Show, untrack } from 'solid-js'
import { useActiveModal, useTranslate } from 'tabby-core'
import { focusLater } from './modalFocus'

/** One destination in the folder move/copy dialog; null means the tree root. */
export interface FolderTransferDestination {
    id: string|null
    value: string
    label: string
}

export interface FolderTransferModalProps {
    action?: 'move'|'copy'
    sourceName?: string
    destinations?: FolderTransferDestination[]
    selectedDestination?: string
}

/**
 * Keyboard-accessible alternative to dragging profile folders.
 *
 * The destination is a native select; no changes are made until the user
 * activates the explicit confirmation button, which closes with the chosen
 * `FolderTransferDestination`. Escape and Cancel dismiss.
 */
export function FolderTransferModal (props: FolderTransferModalProps) {
    const modal = useActiveModal<FolderTransferDestination>()
    const t = useTranslate()
    const [selected, setSelected] = createSignal(untrack(() => props.selectedDestination ?? ''))
    const destinations = () => props.destinations ?? []
    const action = () => props.action ?? 'move'
    const canConfirm = () => destinations().some(d => d.value === selected())

    const confirm = () => {
        const destination = destinations().find(item => item.value === selected())
        if (destination) {
            modal.close(destination)
        }
    }
    const cancel = () => modal.dismiss()

    return <>
        <div class='modal-header'>
            <h5 class='modal-title'>{action() === 'move' ? t('Move folder') : t('Copy folder')}</h5>
        </div>
        <div class='modal-body'>
            <p class='fw-semibold mb-2'>{props.sourceName}</p>
            <p class='mb-3'>{t('Choose a destination and confirm. All subfolders and profiles are included.')}</p>
            <label class='form-label' for='sidebar-plus-folder-destination'>{t('Destination folder')}</label>
            <select
                class='form-select'
                id='sidebar-plus-folder-destination'
                name='folderDestination'
                ref={focusLater()}
                onChange={e => setSelected(e.currentTarget.value)}
            >
                {/* Shown while nothing is chosen: a move preselects no destination. */}
                <option value='' disabled selected={selected() === ''}>{t('Choose a destination')}</option>
                <For each={destinations()}>{d =>
                    <option value={d.value} selected={d.value === selected()}>{d.label}</option>
                }</For>
            </select>
            <Show when={action() === 'copy'}>
                <p class='text-muted small mt-3 mb-0'>{t('Copies retain saved connection settings and credentials.')}</p>
            </Show>
        </div>
        <div class='modal-footer'>
            <button class='btn btn-secondary' type='button' onClick={cancel}>{t('Cancel')}</button>
            <button class='btn btn-primary' type='button' onClick={confirm} disabled={!canConfirm()}>
                {action() === 'move' ? t('Confirm move') : t('Confirm copy')}
            </button>
        </div>
    </>
}
