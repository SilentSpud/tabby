import { describe, expect, it, vi } from 'vitest'

/** Monaco's standalone keybinding service is shared: each editor's Ctrl+S has to be scoped to it */
const editors = vi.hoisted(() => [] as { globalKeys: (() => void)[], actions: { keybindings?: number[], run: () => void }[] }[])

vi.mock('monaco-editor/editor/editor.api', () => {
    const globalKeys: (() => void)[] = []
    return {
        KeyMod: { CtrlCmd: 2048 },
        KeyCode: { KeyS: 49 },
        languages: { getLanguages: () => [] },
        editor: {
            defineTheme: () => undefined,
            setTheme: () => undefined,
            create: () => {
                const record = { globalKeys, actions: [] as any[] }
                editors.push(record)
                return {
                    onDidChangeModelContent: () => undefined,
                    addCommand: (_key: number, handler: () => void) => { globalKeys.push(handler) },
                    addAction: (action: any) => { record.actions.push(action) },
                    getValue: () => '',
                    getModel: () => null,
                    dispose: () => undefined,
                }
            },
        },
    }
})
vi.mock('monaco-editor/features/register.all', () => ({}))
vi.mock('monaco-editor/languages/definitions/register.all', () => ({}))
vi.mock('monaco-editor/languages/features/json/register', () => ({}))
vi.mock('monaco-editor/editor/editor.worker?worker', () => ({ default: class { } }))
vi.mock('monaco-editor/languages/features/json/json.worker?worker', () => ({ default: class { } }))

describe('createCodeEditor', () => {
    it('binds Ctrl+S to the editor it was created for', async () => {
        const { createCodeEditor } = await import('./monaco')
        const saves: string[] = []
        createCodeEditor(document.createElement('div'), 'a', {}, { onSave: () => saves.push('a'), saveLabel: 'Save' })
        createCodeEditor(document.createElement('div'), 'b', {}, { onSave: () => saves.push('b'), saveLabel: 'Save' })

        expect(editors[0].globalKeys).toEqual([])
        const save = editors[0].actions.find(x => x.keybindings?.includes(2048 | 49))!
        save.run()
        expect(saves).toEqual(['a'])
    })
})
