import { createSignal, untrack } from 'solid-js'
import { Button, ModalBody, ModalCloseButton, ModalFooter, ModalHeader, ModalTitle, Textarea, autofocus, useActiveModal, useTranslate } from 'tabby-core'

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
        <ModalHeader>
            <ModalTitle class='no-wrap'>{t('Note: {name}', { name: props.targetName ?? '' })}</ModalTitle>
            <ModalCloseButton onClick={cancel} />
        </ModalHeader>
        <ModalBody>
            {/* Ctrl+Enter saves, plain Enter inserts a line break: a note is prose. */}
            <Textarea
                rows='10'
                ref={[el => { field = el }, autofocus({ caretAtEnd: true })]}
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
            <div class='tw:text-muted-foreground tw:text-sm tw:mt-2'>{t('Clearing the field removes the note.')}</div>
        </ModalBody>
        <ModalFooter>
            <Button variant='secondary' onClick={cancel}>{t('Cancel')}</Button>
            <Button onClick={save}>{t('Save')}</Button>
        </ModalFooter>
    </>
}
