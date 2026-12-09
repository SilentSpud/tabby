import { describe, expect, it } from 'vitest'
import { SidebarPlusTempFilesService } from './tempFiles.service'

function fakeBackend (rootIsOurs = true) {
    const mkdirs: [string, any][] = []
    const backend = {
        fs: {
            tempDir: async () => '/tmp',
            mkdir: async (path: string, options?: any) => {
                mkdirs.push([path, options])
                if (options?.private && !rootIsOurs) {
                    throw new Error('not a directory owned by the current user')
                }
            },
            writeFile: async () => undefined,
            readDir: async () => [],
            stat: async () => ({ mtime: Date.now() }),
            remove: async () => undefined,
        },
    }
    return { backend: backend as any, mkdirs }
}

describe('SidebarPlusTempFilesService', () => {
    it('keeps its copies under a private root in the shared temp directory', async () => {
        const { backend, mkdirs } = fakeBackend()
        const dir = await new SidebarPlusTempFilesService(backend).makeDir('edit')
        expect(dir.startsWith('/tmp/tabby-better-sidebar/')).toBe(true)
        expect(mkdirs).toContainEqual(['/tmp/tabby-better-sidebar', { private: true }])
        // the root is made private before anything is created inside it
        expect(mkdirs[0]).toEqual(['/tmp/tabby-better-sidebar', { private: true }])
    })

    it('writes nothing when the root belongs to someone else', async () => {
        const { backend, mkdirs } = fakeBackend(false)
        await expect(new SidebarPlusTempFilesService(backend).makeDir('drag')).rejects.toThrow(/owned/)
        expect(mkdirs.filter(([, options]) => !options?.private)).toEqual([])
    })
})
