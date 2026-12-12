import { describe, expect, it } from 'vitest'
import { hostPath } from 'tabby-core'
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

const root = hostPath.join('/tmp', 'tabby-better-sidebar')

describe('SidebarPlusTempFilesService', () => {
    it('keeps its copies under a private root in the shared temp directory', async () => {
        const { backend, mkdirs } = fakeBackend()
        const dir = await new SidebarPlusTempFilesService(backend).makeDir('edit')
        expect(dir.startsWith(root + hostPath.sep)).toBe(true)
        expect(mkdirs).toContainEqual([root, { private: true }])
        // the root is made private before anything is created inside it
        expect(mkdirs[0]).toEqual([root, { private: true }])
    })

    it('writes nothing when the root belongs to someone else', async () => {
        const { backend, mkdirs } = fakeBackend(false)
        await expect(new SidebarPlusTempFilesService(backend).makeDir('drag')).rejects.toThrow(/owned/)
        expect(mkdirs.filter(([, options]) => !options?.private)).toEqual([])
    })
})
