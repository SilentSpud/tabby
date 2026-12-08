/**
 * Focus for the plugin's modals: deferred, because the modal fades in and
 * focusing an element still animating in silently does nothing. For a text
 * field, the caret goes to the end (to add to a note or a tag list).
 */
export function focusLater (options: { caretAtEnd?: boolean } = {}): (el: HTMLElement) => void {
    return (el: HTMLElement) => {
        setTimeout(() => {
            el.focus()
            if (options.caretAtEnd && (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)) {
                el.setSelectionRange(el.value.length, el.value.length)
            }
        })
    }
}
