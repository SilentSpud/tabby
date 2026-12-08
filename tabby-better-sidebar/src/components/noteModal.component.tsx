import { createSignal, untrack } from 'solid-js'
import { useActiveModal, useTranslate } from 'tabby-core'
import { focusLater } from './modalFocus'

export interface NoteModalProps {
    targetName?: string
    text?: string
}

/**
 * The memo of one profile or folder, edited in a centred modal.
 *
 * A modal rather than a popup anchored to the cursor, for the reason the
 * snippet editor established: a note is free text over several lines, and a
 * 300px box hanging off the mouse is the wrong place to write it.
 *
 * Closes with the text (possibly empty: clearing removes the note), dismisses
 * on Cancel.
 */
export function NoteModal (props: NoteModalProps) {
    const modal = useActiveModal<string>()
    const t = useTranslate()
    const [text, setText] = createSignal(untrack(() => props.text ?? ''))
    let field!: HTMLTextAreaElement
    const save = () => modal.close(field?.value ?? text())
    const cancel = () => modal.dismiss()

    return <>
        <div class='modal-header'>
            <h5 class='modal-title no-wrap'>{t('Note: {name}', { name: props.targetName ?? '' })}</h5>
            <button class='btn-close' onClick={cancel} />
        </div>
        <div class='modal-body'>
            {/* Ctrl+Enter saves, plain Enter inserts a line break: a note is prose. */}
            <textarea
                class='form-control'
                rows='10'
                ref={[el => { field = el }, focusLater({ caretAtEnd: true })]}
                value={text()}
                onInput={e => setText(e.currentTarget.value)}
                placeholder={t('Restart commands, maintenance reminders, ticket numbers…')}
                onKeyDown={e => {
                    if (e.key === 'Enter' && e.ctrlKey) {
                        e.preventDefault()
                        save()
                    }
                }}
            />
            <div class='text-muted small mt-2'>{t('Clearing the field removes the note.')}</div>
        </div>
        <div class='modal-footer'>
            <button class='btn btn-secondary' onClick={cancel}>{t('Cancel')}</button>
            <button class='btn btn-primary' onClick={save}>{t('Save')}</button>
        </div>
    </>
}
