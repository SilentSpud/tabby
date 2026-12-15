import { describe, expect, it, vi } from 'vitest'
import { SyncBaseStore } from './configSyncBase'

const PATH = '/cfg/config.sync-base.yaml'

function setup (dir = '/cfg') {
    const files = new Map<string, { data: string, mtime: number }>()
    let tick = 0
    const fs = {
        exists: async (path: string) => files.has(path),
        stat: async (path: string) => {
            const file = files.get(path)
            if (!file) {
                throw new Error('not found')
            }
            return { size: file.data.length, mtime: file.mtime }
        },
        readTextFile: vi.fn(async (path: string) => files.get(path)!.data),
        writeFile: vi.fn(async (path: string, data: string, _options?: { mode?: number }) => { files.set(path, { data, mtime: ++tick }) }),
        remove: async (path: string) => { files.delete(path) },
    }
    const logged: unknown[] = []
    const logger = { warn: (...args: unknown[]) => logged.push(...args) }
    const store = new SyncBaseStore({ fs } as any, async () => dir, logger as any)
    const write = (data: string) => files.set(PATH, { data, mtime: ++tick })
    return { store, files, fs, logged, write }
}

describe('SyncBaseStore', () => {
    it('keeps the base for one host and config, privately', async () => {
        const { store, fs } = setup()
        await store.save('https://a', 7, { x: 1 })
        expect(fs.writeFile.mock.calls[0][2]).toEqual({ mode: 0o600 })
        expect(await store.load('https://a', 7)).toEqual({ x: 1 })
        expect(await store.load('https://a', 8)).toBeNull()
        expect(await store.load('https://b', 7)).toBeNull()
    })

    it('parses the file again only once another window changed it', async () => {
        const { store, fs, write } = setup()
        await store.save('https://a', 7, { x: 1 })
        await store.load('https://a', 7)
        expect(fs.readTextFile).not.toHaveBeenCalled()
        write('host: https://a\nconfigID: 7\ndocument: { x: 2 }\n')
        expect(await store.load('https://a', 7)).toEqual({ x: 2 })
        expect(await store.load('https://a', 7)).toEqual({ x: 2 })
        expect(fs.readTextFile).toHaveBeenCalledTimes(1)
    })

    it('treats an unreadable file as no base, without logging what it holds', async () => {
        const { store, logged, write } = setup()
        write('host: [secret\n')
        expect(await store.load('https://a', 7)).toBeNull()
        expect(JSON.stringify(logged)).not.toContain('secret')
        write('host: https://a\nconfigID: 7\ndocument: [not, a, mapping]\n')
        expect(await store.load('https://a', 7)).toBeNull()
    })

    it('removes the file when cleared', async () => {
        const { store, files } = setup()
        await store.save('https://a', 7, { x: 1 })
        await store.save('https://a', 7, null)
        expect(files.has(PATH)).toBe(false)
        expect(await store.load('https://a', 7)).toBeNull()
    })

    it('keeps the base in memory without a config folder', async () => {
        const { store, files } = setup('')
        await store.save('https://a', 7, { x: 1 })
        expect(files.size).toBe(0)
        expect(await store.load('https://a', 7)).toEqual({ x: 1 })
        store.forget()
        expect(await store.load('https://a', 7)).toBeNull()
    })
})
