import { describe, expect, it } from 'vitest'
import { hostPath } from 'tabby-core'
import { downloadRemoteTree } from './remoteTree'

/**
 * A listing comes from the server, so its names are untrusted: a name like
 * `../../.bashrc` must not turn a folder download into a write outside the
 * chosen local folder.
 */
function fakeSftp (listing: Record<string, { name: string, isDirectory?: boolean }[]>) {
    return {
        readdir: async (p: string) => (listing[p] ?? []).map(e => ({
            name: e.name,
            fullPath: `${p}/${e.name}`,
            isDirectory: !!e.isDirectory,
            isSymlink: false,
            mode: 0o644,
            size: 1,
            modified: new Date(0),
        })),
        readlink: async () => '',
    } as any
}

const backend = { fs: { mkdir: async () => undefined } } as any

describe('downloadRemoteTree', () => {
    it('downloads ordinary names inside the local folder', async () => {
        const fetched: string[] = []
        await downloadRemoteTree(backend, fakeSftp({
            '/r': [{ name: 'a.txt' }, { name: 'sub', isDirectory: true }],
            '/r/sub': [{ name: 'b.txt' }],
        }), '/r', '/tmp/dl/r', async (_remote, local) => { fetched.push(local) })
        expect(fetched.sort()).toEqual([
            // the local side follows the host's separators; the remote side stays POSIX
            hostPath.resolve('/tmp/dl/r/a.txt'),
            hostPath.resolve('/tmp/dl/r/sub/b.txt'),
        ])
    })

    it('refuses a server-supplied name that leaves the local folder', async () => {
        const fetched: string[] = []
        await expect(downloadRemoteTree(backend, fakeSftp({
            '/r': [{ name: '../../home/user/.bashrc' }],
        }), '/r', '/tmp/dl/r', async (_remote, local) => { fetched.push(local) })).rejects.toThrow(/outside the target directory/)
        expect(fetched).toEqual([])
    })
})
