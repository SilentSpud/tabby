import { createSignal, For, Show, untrack } from 'solid-js'
import { Button, Label, ModalBody, ModalFooter, ModalHeader, ModalTitle, NativeSelect, autofocus, useActiveModal, useTranslate } from 'tabby-core'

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
        <ModalHeader>
            <ModalTitle>{action() === 'move' ? t('Move folder') : t('Copy folder')}</ModalTitle>
        </ModalHeader>
        <ModalBody>
            <p class='tw:font-semibold tw:mt-0 tw:mb-2'>{props.sourceName}</p>
            <p class='tw:mt-0 tw:mb-4'>{t('Choose a destination and confirm. All subfolders and profiles are included.')}</p>
            <Label class='tw:mb-2 tw:block' for='sidebar-plus-folder-destination'>{t('Destination folder')}</Label>
            <NativeSelect
                id='sidebar-plus-folder-destination'
                name='folderDestination'
                ref={autofocus}
                onChange={e => setSelected(e.currentTarget.value)}
            >
                {/* Shown while nothing is chosen: a move preselects no destination. */}
                <option value='' disabled selected={selected() === ''}>{t('Choose a destination')}</option>
                <For each={destinations()}>{d =>
                    <option value={d.value} selected={d.value === selected()}>{d.label}</option>
                }</For>
            </NativeSelect>
            <Show when={action() === 'copy'}>
                <p class='tw:text-muted-foreground tw:text-sm tw:mt-4 tw:mb-0'>{t('Copies retain saved connection settings and credentials.')}</p>
            </Show>
        </ModalBody>
        <ModalFooter>
            <Button variant='secondary' onClick={cancel}>{t('Cancel')}</Button>
            <Button onClick={confirm} disabled={!canConfirm()}>
                {action() === 'move' ? t('Confirm move') : t('Confirm copy')}
            </Button>
        </ModalFooter>
    </>
}
