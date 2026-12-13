import { createSignal, onSettled, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { useActiveModal, useService } from 'tabby-core'
import { SidebarPlusI18nService } from '../i18n'
import { ConflictAnswer, ConflictChoice } from '../remoteNames'

export interface SftpConflictModalProps {
    /** The name that is already taken. */
    name: string
    /** Where it is taken, so the question is about a place and not just a name. */
    destination: string
    /** Whether Overwrite is offered at all. */
    canOverwrite?: boolean
    /** True when more collisions wait behind this one, see `applyToAll`. */
    many?: boolean
}

/**
 * The question a name collision of the SFTP clipboard asks, in this plugin's
 * own HTML modal rather than a native dialog (piège #42).
 *
 * Keep both, Overwrite, Skip. Overwrite is only shown when the caller says the
 * collision allows it (a file onto a regular file). Nothing destructive is a
 * default: Enter keeps both, Esc skips (dismissal reads as Skip at the caller).
 * Closes with a `ConflictAnswer`.
 */
export function SftpConflictModal (props: SftpConflictModalProps): JSX.Element {
    const modal = useActiveModal<ConflictAnswer>()
    const i18n = useService(SidebarPlusI18nService)
    const [applyToAll, setApplyToAll] = createSignal(false)
    let renameButton!: HTMLButtonElement

    onSettled(() => {
        setTimeout(() => renameButton?.focus())
    })

    const answer = (choice: ConflictChoice) => modal.close({ choice, applyToAll: applyToAll() })

    return <div class='modal-body sidebar-plus-conflict-modal'>
        <p class='mb-2'>{i18n.t('"{name}" already exists in {destination}.', { name: props.name, destination: props.destination })}</p>
        <p class='mb-3 text-muted small'>{props.canOverwrite
            ? i18n.t('"Keep both" gives the pasted file a new name. "Overwrite" replaces the one on the server.')
            : i18n.t('"Keep both" gives the pasted item a new name. Overwriting is only offered for a file replacing another file.')}</p>
        <Show when={props.many}>
            <div class='form-check mb-3'>
                <input
                    class='form-check-input'
                    type='checkbox'
                    id='sidebar-plus-conflict-apply-all'
                    checked={applyToAll()}
                    onChange={e => setApplyToAll(e.currentTarget.checked)}
                />
                <label class='form-check-label' for='sidebar-plus-conflict-apply-all'>{i18n.t('Do this for the remaining files')}</label>
            </div>
        </Show>
        <div class='d-flex flex-wrap gap-2'>
            <button class='btn btn-secondary me-auto' onClick={() => answer('skip')}>{i18n.t('Skip')}</button>
            <Show when={props.canOverwrite}>
                <button class='btn btn-outline-danger' onClick={() => props.canOverwrite && answer('overwrite')}>{i18n.t('Overwrite')}</button>
            </Show>
            <button class='btn btn-primary' ref={renameButton} onClick={() => answer('rename')}>{i18n.t('Keep both')}</button>
        </div>
    </div>
}
