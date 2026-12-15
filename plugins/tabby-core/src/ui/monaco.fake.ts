/**
 * Stand-in for `monaco.ts` in Vitest, where jsdom can't run Monaco:
 * `vi.mock('<path>/tabby-core/src/ui/monaco', () => import('<path>/tabby-core/src/ui/monaco.fake'))`.
 * Editors are textareas (`.fake-code-editor`); Ctrl+S calls `onSave`.
 */
import type { CodeEditorHandle, DiffEditorHandle, EditorOptions } from './monaco'

export type { CodeEditorHandle, DiffEditorHandle, EditorOptions }

const EXTENSIONS: Record<string, string> = { yaml: 'yaml', yml: 'yaml', json: 'json', sh: 'shell', js: 'javascript', py: 'python' }

export function languageForFilename (filename: string): string {
    return EXTENSIONS[filename.split('.').pop()!.toLowerCase()] ?? 'plaintext'
}

export function createCodeEditor (
    element: HTMLElement,
    value: string,
    options: EditorOptions,
    events: { onChange?: (value: string) => void, onSave?: () => void, saveLabel?: string },
): CodeEditorHandle {
    const textarea = document.createElement('textarea')
    textarea.className = 'fake-code-editor'
    textarea.value = value
    textarea.readOnly = options.readOnly ?? false
    textarea.dataset.language = options.language ?? (options.filename ? languageForFilename(options.filename) : 'plaintext')
    textarea.addEventListener('input', () => events.onChange?.(textarea.value))
    textarea.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key === 's') {
            e.preventDefault()
            events.onSave?.()
        }
    })
    element.append(textarea)
    return {
        getValue: () => textarea.value,
        setValue: next => { textarea.value = next },
        setLanguage: language => { textarea.dataset.language = language },
        updateOptions: next => { textarea.readOnly = next.readOnly ?? textarea.readOnly },
        focus: () => textarea.focus(),
        dispose: () => textarea.remove(),
    }
}

export function createDiffEditor (element: HTMLElement, original: string, modified: string): DiffEditorHandle {
    const view = document.createElement('div')
    view.className = 'fake-diff-editor'
    const setContent = (a: string, b: string) => {
        view.dataset.original = a
        view.dataset.modified = b
    }
    setContent(original, modified)
    element.append(view)
    return {
        setContent,
        updateOptions: () => undefined,
        dispose: () => view.remove(),
    }
}
