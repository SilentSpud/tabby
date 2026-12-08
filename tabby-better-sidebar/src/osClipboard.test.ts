import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_FILES_COMMAND, readOsClipboardFiles } from './osClipboard'

const backend = (existing: string[]) => ({ fs: { exists: async (p: string) => existing.includes(p) } }) as any

afterEach(() => {
    delete (globalThis as any).__TAURI_INTERNALS__
})

describe('readOsClipboardFiles under Tauri', () => {
    it('asks the app for the copied files and keeps the existing ones', async () => {
        const invoke = vi.fn(async () => ['/home/u/a.txt', '/home/u/gone.txt'])
        ;(globalThis as any).__TAURI_INTERNALS__ = { invoke }
        const files = await readOsClipboardFiles(backend(['/home/u/a.txt']))
        expect(invoke).toHaveBeenCalledWith(CLIPBOARD_FILES_COMMAND)
        expect(files).toEqual({ listed: ['/home/u/a.txt', '/home/u/gone.txt'], existing: ['/home/u/a.txt'], copiedCount: null })
    })

    it('finds nothing when the clipboard holds no files or the command fails', async () => {
        ;(globalThis as any).__TAURI_INTERNALS__ = { invoke: async () => [] }
        expect((await readOsClipboardFiles(backend([]))).listed).toEqual([])
        ;(globalThis as any).__TAURI_INTERNALS__ = { invoke: async () => { throw new Error('no display') } }
        expect((await readOsClipboardFiles(backend([]))).listed).toEqual([])
    })
})
