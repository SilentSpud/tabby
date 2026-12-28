import { Show, createEffect, createSignal, onCleanup, onSettled, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { useService } from '../di'
import { ConfigService } from '../services/config.service'
import { getCSSFontFamily } from '../utils'
import { cn } from './solidui/utils'
import { useTranslate } from './i18n'
import type { CodeEditorHandle, DiffEditorHandle, EditorOptions } from './monaco'

/** Monaco is several MB: it loads with the first editor shown, never at startup */
const loadMonaco = () => import('./monaco')

/** Props of `CodeEditor` */
export interface CodeEditorProps {
    value: string
    /** Runs with the whole text as it is edited */
    onChange?: (value: string) => void
    /** Ctrl/Cmd+S in the editor */
    onSave?: () => void
    /** A Monaco language id; else picked from `filename` */
    language?: string
    filename?: string
    readOnly?: boolean
    autofocus?: boolean
    /** Size the editor here: it fills this box */
    class?: string
    'data-testid'?: string
}

/** Props of `CodeDiffEditor` */
export interface CodeDiffEditorProps {
    original: string
    modified: string
    language?: string
    filename?: string
    class?: string
    'data-testid'?: string
}

/** The terminal's font, so code reads the same everywhere in the app */
function useFontOptions (): () => Pick<EditorOptions, 'fontFamily'|'fontSize'> {
    const config = useService(ConfigService, { optional: true })
    return () => {
        const store = config?.store
        return store?.terminal ? { fontFamily: getCSSFontFamily(store), fontSize: store.terminal.fontSize } : {}
    }
}

function EditorFrame (props: {
    class?: string
    testid?: string
    state: () => 'loading'|'ready'|string
    ref: (el: HTMLDivElement) => void
}): JSX.Element {
    const t = useTranslate()
    return <div class={cn('code-editor tw:relative tw:min-h-0 tw:overflow-hidden tw:rounded-md tw:border tw:border-solid tw:border-border', props.class)} data-testid={props.testid}>
        <div class='tw:absolute tw:inset-0' ref={props.ref} />
        <Show when={props.state() !== 'ready'}>
            <div class='tw:absolute tw:inset-0 tw:flex tw:items-center tw:justify-center tw:text-muted-foreground'>
                {props.state() === 'loading' ? t('Loading editor…') : t('Could not load the editor: {error}', { error: props.state() })}
            </div>
        </Show>
    </div>
}

/** A Monaco code editor themed like the app */
export function CodeEditor (props: CodeEditorProps): JSX.Element {
    const font = useFontOptions()
    const config = useService(ConfigService, { optional: true })
    const t = useTranslate()
    const [state, setState] = createSignal<'loading'|'ready'|string>('loading')
    let host!: HTMLDivElement
    let editor: CodeEditorHandle|null = null
    let disposed = false

    onSettled(() => {
        loadMonaco().then(m => {
            if (disposed) {
                return
            }
            const initial = untrack(() => ({
                value: props.value,
                options: { language: props.language, filename: props.filename, readOnly: props.readOnly, ...font() },
            }))
            editor = m.createCodeEditor(host, initial.value, initial.options, {
                onChange: value => props.onChange?.(value),
                onSave: () => props.onSave?.(),
                saveLabel: t('Save'),
            })
            setState('ready')
            if (untrack(() => props.autofocus)) {
                editor.focus()
            }
        }).catch(error => setState(String(error?.message ?? error)))
    })
    onCleanup(() => {
        disposed = true
        editor?.dispose()
    })

    createEffect(() => state() === 'ready' && props.value, value => {
        if (value !== false && editor && editor.getValue() !== value) {
            editor.setValue(value)
        }
    })
    createEffect(() => state() === 'ready' && (props.readOnly ?? false), readOnly => {
        editor?.updateOptions({ readOnly })
    })
    // The config store is not reactive
    if (config) {
        const subscription = config.changed$.subscribe(() => editor?.updateOptions(font()))
        onCleanup(() => subscription.unsubscribe())
    }

    return <EditorFrame class={props.class} testid={props['data-testid']} state={state} ref={el => { host = el }} />
}

/** Monaco's side-by-side diff of two read-only texts */
export function CodeDiffEditor (props: CodeDiffEditorProps): JSX.Element {
    const font = useFontOptions()
    const [state, setState] = createSignal<'loading'|'ready'|string>('loading')
    let host!: HTMLDivElement
    let editor: DiffEditorHandle|null = null
    let disposed = false

    onSettled(() => {
        loadMonaco().then(m => {
            if (disposed) {
                return
            }
            const initial = untrack(() => ({ original: props.original, modified: props.modified, language: props.language, filename: props.filename }))
            editor = m.createDiffEditor(host, initial.original, initial.modified, { language: initial.language, filename: initial.filename, ...font() })
            setState('ready')
        }).catch(error => setState(String(error?.message ?? error)))
    })
    onCleanup(() => {
        disposed = true
        editor?.dispose()
    })

    let first = true
    createEffect(() => state() === 'ready' && [props.original, props.modified] as const, texts => {
        if (texts && editor) {
            if (!first) {
                editor.setContent(texts[0], texts[1])
            }
            first = false
        }
    })

    return <EditorFrame class={props.class} testid={props['data-testid']} state={state} ref={el => { host = el }} />
}
