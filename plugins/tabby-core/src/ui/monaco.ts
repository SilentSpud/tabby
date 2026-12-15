/**
 * Monaco, loaded on demand by `codeEditor.tsx` (`import('./monaco')`): the editor and its
 * workers stay out of the startup bundle. Tests replace this module with `monaco.fake.ts`.
 */
import Color from 'color'
import * as monaco from 'monaco-editor/editor/editor.api'
import 'monaco-editor/features/register.all'
// Monarch tokenizers only, each loaded with its first file; JSON is the one language service
import 'monaco-editor/languages/definitions/register.all'
import 'monaco-editor/languages/features/json/register'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import JSONWorker from 'monaco-editor/languages/features/json/json.worker?worker'

// Same-origin module workers: the CSP's script-src 'self' covers them (worker-src falls back to it)
globalThis.MonacoEnvironment = {
    getWorker: (_id: string, label: string) => label === 'json' ? new JSONWorker() : new EditorWorker(),
}

export interface EditorOptions {
    language?: string
    /** Picks the language from the name's extension when `language` is not given */
    filename?: string
    fontFamily?: string
    fontSize?: number
    readOnly?: boolean
}

export interface CodeEditorHandle {
    getValue (): string
    setValue (value: string): void
    setLanguage (language: string): void
    updateOptions (options: Pick<EditorOptions, 'fontFamily'|'fontSize'|'readOnly'>): void
    focus (): void
    dispose (): void
}

export interface DiffEditorHandle {
    setContent (original: string, modified: string): void
    updateOptions (options: Pick<EditorOptions, 'fontFamily'|'fontSize'>): void
    dispose (): void
}

const THEME = 'tabby'

// Monaco's shell language knows only `.sh` and `.bash`
const SHELL_DOTFILES = /^\.(bashrc|bash_profile|bash_aliases|bash_logout|profile|zshrc|zprofile|zshenv|zlogin|kshrc|mkshrc)$/

export function languageForFilename (filename: string): string {
    const name = filename.split('/').pop()!.toLowerCase()
    if (SHELL_DOTFILES.test(name)) {
        return 'shell'
    }
    for (const language of monaco.languages.getLanguages()) {
        if (language.filenames?.some(x => x.toLowerCase() === name)
            || language.extensions?.some(x => name.endsWith(x.toLowerCase()))) {
            return language.id
        }
    }
    return 'plaintext'
}

function resolveLanguage (options: EditorOptions): string {
    return options.language ?? (options.filename ? languageForFilename(options.filename) : 'plaintext')
}

function hex (value: string, fallback: string): string {
    try {
        const color = Color(value)
        return color.alpha() < 1 ? color.hexa() : color.hex()
    } catch {
        return fallback
    }
}

/** The theme's colors as the UI resolves them (the `--theme-*` variables, or Bootstrap's) */
function readThemeColors () {
    const probe = document.createElement('div')
    probe.style.display = 'none'
    probe.innerHTML = '<i class="tw:bg-background tw:text-foreground"></i><i class="tw:bg-popover tw:text-muted-foreground"></i><i class="tw:bg-accent tw:border-border"></i><i class="tw:bg-primary"></i>'
    document.body.append(probe)
    const [base, popover, accent, primary] = Array.from(probe.children).map(x => getComputedStyle(x))
    const dark = !document.body.classList.contains('light-theme')
    const colors = {
        dark,
        background: hex(base.backgroundColor, dark ? '#171717' : '#f8f9fa'),
        foreground: hex(base.color, dark ? '#cacaca' : '#4d4d4c'),
        popover: hex(popover.backgroundColor, dark ? '#222222' : '#ffffff'),
        muted: hex(popover.color, '#888888'),
        accent: hex(accent.backgroundColor, dark ? '#333333' : '#e0e0e0'),
        border: hex(accent.borderTopColor, dark ? '#333333' : '#dddddd'),
        primary: hex(primary.backgroundColor, '#5da9f6'),
    }
    probe.remove()
    return colors
}

function applyTheme (): void {
    const c = readThemeColors()
    const alpha = (color: string, a: string) => color.slice(0, 7) + a
    monaco.editor.defineTheme(THEME, {
        base: c.dark ? 'vs-dark' : 'vs',
        inherit: true,
        rules: [],
        colors: {
            'editor.background': c.background,
            'editor.foreground': c.foreground,
            'editorLineNumber.foreground': c.muted,
            'editorLineNumber.activeForeground': c.foreground,
            'editorCursor.foreground': c.primary,
            'editor.selectionBackground': alpha(c.primary, '55'),
            'editor.inactiveSelectionBackground': alpha(c.primary, '30'),
            'editor.lineHighlightBackground': alpha(c.accent, '60'),
            'editor.lineHighlightBorder': '#00000000',
            'editorGutter.background': c.background,
            'editorWidget.background': c.popover,
            'editorWidget.border': c.border,
            'editorSuggestWidget.background': c.popover,
            'editorHoverWidget.background': c.popover,
            'input.background': c.background,
            'focusBorder': c.primary,
            'scrollbarSlider.background': alpha(c.muted, '40'),
            'scrollbarSlider.hoverBackground': alpha(c.muted, '60'),
            'scrollbarSlider.activeBackground': alpha(c.muted, '80'),
            'diffEditor.border': c.border,
        },
    })
    monaco.editor.setTheme(THEME)
}

let themeWatcher: MutationObserver|null = null

/** themes.service writes the variables on <html> and toggles `light-theme` on <body> */
function watchTheme (): void {
    if (themeWatcher) {
        return
    }
    applyTheme()
    let pending = false
    themeWatcher = new MutationObserver(() => {
        if (!pending) {
            pending = true
            requestAnimationFrame(() => {
                pending = false
                applyTheme()
            })
        }
    })
    themeWatcher.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] })
    themeWatcher.observe(document.body, { attributes: true, attributeFilter: ['class'] })
}

function sharedOptions (options: EditorOptions): monaco.editor.IEditorOptions {
    return {
        fontFamily: options.fontFamily,
        fontSize: options.fontSize,
        automaticLayout: true,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        fixedOverflowWidgets: true,
    }
}

export function createCodeEditor (
    element: HTMLElement,
    value: string,
    options: EditorOptions,
    events: { onChange?: (value: string) => void, onSave?: () => void, saveLabel?: string },
): CodeEditorHandle {
    watchTheme()
    const editor = monaco.editor.create(element, {
        ...sharedOptions(options),
        value,
        language: resolveLanguage(options),
        readOnly: options.readOnly ?? false,
        theme: THEME,
    })
    let settingValue = false
    editor.onDidChangeModelContent(() => {
        if (!settingValue) {
            events.onChange?.(editor.getValue())
        }
    })
    // Not `addCommand`: its keybinding is global, so the last editor created would get every Ctrl+S
    editor.addAction({
        id: 'tabby.save',
        label: events.saveLabel ?? 'Save',
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
        run: () => events.onSave?.(),
    })
    return {
        getValue: () => editor.getValue(),
        setValue: next => {
            settingValue = true
            try {
                editor.setValue(next)
            } finally {
                settingValue = false
            }
        },
        setLanguage: language => monaco.editor.setModelLanguage(editor.getModel()!, language),
        updateOptions: next => editor.updateOptions(next),
        focus: () => editor.focus(),
        dispose: () => {
            editor.getModel()?.dispose()
            editor.dispose()
        },
    }
}

export function createDiffEditor (
    element: HTMLElement,
    original: string,
    modified: string,
    options: EditorOptions,
): DiffEditorHandle {
    watchTheme()
    const language = resolveLanguage(options)
    const editor = monaco.editor.createDiffEditor(element, {
        ...sharedOptions(options),
        readOnly: true,
        originalEditable: false,
        renderSideBySide: true,
        useInlineViewWhenSpaceIsLimited: true,
        theme: THEME,
    })
    let models: monaco.editor.ITextModel[] = []
    const setContent = (a: string, b: string) => {
        const next = [monaco.editor.createModel(a, language), monaco.editor.createModel(b, language)]
        editor.setModel({ original: next[0], modified: next[1] })
        models.forEach(m => m.dispose())
        models = next
    }
    setContent(original, modified)
    return {
        setContent,
        updateOptions: next => editor.updateOptions(next),
        dispose: () => {
            editor.dispose()
            models.forEach(m => m.dispose())
        },
    }
}
