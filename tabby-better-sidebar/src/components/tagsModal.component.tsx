import { createSignal, untrack } from 'solid-js'
import { useActiveModal, useTranslate } from 'tabby-core'
import { focusLater } from './modalFocus'

export interface TagsModalProps {
    targetName?: string
    text?: string
}

/**
 * The tags of one profile, edited as text in a centred modal.
 *
 * Taken from the miller806 fork (commit b1bc527). Same shape as the note
 * modal, so it behaves the same way: Ctrl+Enter saves, Escape cancels. The
 * text is handed back as typed (the close value), and the caller splits and
 * cleans it with `parseTagsInput()`.
 */
export function TagsModal (props: TagsModalProps) {
    const modal = useActiveModal<string>()
    const t = useTranslate()
    const [text, setText] = createSignal(untrack(() => props.text ?? ''))
    let field!: HTMLTextAreaElement
    const save = () => modal.close(field?.value ?? text())
    const cancel = () => modal.dismiss()

    return <>
        <div class='modal-header'>
            <h5 class='modal-title no-wrap'>{t('Tags of {name}', { name: props.targetName ?? '' })}</h5>
            <button class='btn-close' onClick={cancel} />
        </div>
        <div class='modal-body'>
            {/* A textarea rather than a single line, so a list pasted one tag per line works. */}
            <textarea
                class='form-control'
                rows='3'
                ref={[el => { field = el }, focusLater({ caretAtEnd: true })]}
                value={text()}
                onInput={e => setText(e.currentTarget.value)}
                placeholder={t('prod, web, backup')}
                onKeyDown={e => {
                    if (e.key === 'Enter' && e.ctrlKey) {
                        e.preventDefault()
                        save()
                    }
                }}
            />
            <div class='text-muted small mt-2'>{t('Separate the tags with commas or line breaks. Clearing the field removes them all.')}</div>
        </div>
        <div class='modal-footer'>
            <button class='btn btn-secondary' onClick={cancel}>{t('Cancel')}</button>
            <button class='btn btn-primary' onClick={save}>{t('Save')}</button>
        </div>
    </>
}
