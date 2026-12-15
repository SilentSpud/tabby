import { describe, expect, it, vi } from 'vitest'
import { Subject } from 'rxjs'
import { ConfigService, Injector, LogService, TranslateService } from 'tabby-core'
import * as russh from './russh'
import { SFTPSession } from './session/sftp'
import { MAX_EDIT_SIZE, SFTPEditError, decodeText, readRemoteText, writeRemoteText } from './sftpEdit'
import { SFTPFileEditorTabComponent } from './components/sftpFileEditorTab.component'
import { SFTPEditorService } from './services/sftpEditor.service'

/** An SFTP server keeping files in memory; `links` maps a symlink to its target */
function memorySftp (initial: Record<string, { data: Uint8Array, mode: number }>, links: Record<string, string> = {}) {
    const files = new Map(Object.entries(initial))
    const symlinks = new Map(Object.entries(links))
    const resolve = (path: string) => symlinks.get(path) ?? path
    const stat = async (path: string) => {
        const file = files.get(resolve(path))
        if (!file) {
            throw new Error('No such file')
        }
        return { type: russh.SFTPFileType.File, size: file.data.length, permissions: 0o100000 | file.mode, mtime: 0 }
    }
    const backend = {
        closed$: new Subject<void>().asObservable(),
        stat,
        realpath: async (path: string) => {
            await stat(path)
            return resolve(path)
        },
        open: async (linkPath: string, flags: number, permissions?: number) => {
            const path = resolve(linkPath)
            if (flags & russh.OPEN_CREATE && (flags & russh.OPEN_EXCLUSIVE || !files.has(path))) {
                files.set(path, { data: new Uint8Array(0), mode: permissions ?? 0o644 })
            }
            if (!files.has(path)) {
                throw new Error('No such file')
            }
            if (flags & russh.OPEN_TRUNCATE) {
                files.get(path)!.data = new Uint8Array(0)
            }
            let position = 0
            return {
                read: async (n: number) => {
                    const chunk = files.get(path)!.data.slice(position, position + n)
                    position += chunk.length
                    return chunk
                },
                writeAll: async (chunk: Uint8Array) => {
                    const file = files.get(path)!
                    const data = new Uint8Array(file.data.length + chunk.length)
                    data.set(file.data)
                    data.set(chunk, file.data.length)
                    file.data = data
                },
                shutdown: async () => undefined,
            }
        },
        chmod: async (path: string, mode: number) => { files.get(resolve(path))!.mode = mode & 0o7777 },
        rename: async (from: string, to: string) => {
            if (files.has(to) || symlinks.has(to)) {
                throw new Error('Failure')
            }
            files.set(to, files.get(from)!)
            files.delete(from)
        },
        removeFile: async (path: string) => { files.delete(path) },
        readDirectory: async () => [],
        readlink: async () => '',
        removeDirectory: async () => undefined,
        createDirectory: async () => undefined,
    }
    const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }
    const injector = { get: (token: unknown) => token === LogService ? { create: () => logger } : null }
    return { session: new SFTPSession(backend as any, injector as any), files, symlinks }
}

const text = (s: string) => new TextEncoder().encode(s)

describe('SFTP text editing helpers', () => {
    it('reads a text file and writes it back with its permissions', async () => {
        const { session, files } = memorySftp({ '/etc/app.conf': { data: text('a=1\n'), mode: 0o600 } })
        expect(await readRemoteText(session, '/etc/app.conf', 4)).toBe('a=1\n')
        await writeRemoteText(session, '/etc/app.conf', 'a=2\nb=3\n')
        expect(new TextDecoder().decode(files.get('/etc/app.conf')!.data)).toBe('a=2\nb=3\n')
        expect(files.get('/etc/app.conf')!.mode).toBe(0o600)
        expect([...files.keys()]).toEqual(['/etc/app.conf'])
    })

    it('writes through a symlink into its target', async () => {
        const { session, files, symlinks } = memorySftp(
            { '/etc/nginx/sites-available/default': { data: text('old\n'), mode: 0o640 } },
            { '/etc/nginx/sites-enabled/default': '/etc/nginx/sites-available/default' },
        )
        const writes = vi.spyOn(session, 'writeFile')
        expect(await readRemoteText(session, '/etc/nginx/sites-enabled/default', 4)).toBe('old\n')
        await writeRemoteText(session, '/etc/nginx/sites-enabled/default', 'new\n')
        expect(writes).toHaveBeenCalledWith('/etc/nginx/sites-available/default', expect.anything())
        expect(new TextDecoder().decode(files.get('/etc/nginx/sites-available/default')!.data)).toBe('new\n')
        expect(files.get('/etc/nginx/sites-available/default')!.mode).toBe(0o640)
        expect(symlinks.get('/etc/nginx/sites-enabled/default')).toBe('/etc/nginx/sites-available/default')
        expect([...files.keys()]).toEqual(['/etc/nginx/sites-available/default'])
    })

    it('keeps a byte order mark', async () => {
        const { session, files } = memorySftp({ '/f.txt': { data: new Uint8Array([0xef, 0xbb, 0xbf, 0x41]), mode: 0o644 } })
        const content = await readRemoteText(session, '/f.txt', 4)
        expect(content).toBe('﻿A')
        await writeRemoteText(session, '/f.txt', content + 'B')
        expect([...files.get('/f.txt')!.data]).toEqual([0xef, 0xbb, 0xbf, 0x41, 0x42])
    })

    it('refuses large files before and while reading them', async () => {
        const big = new Uint8Array(MAX_EDIT_SIZE + 1).fill(0x61)
        const { session } = memorySftp({ '/big.log': { data: big, mode: 0o644 } })
        await expect(readRemoteText(session, '/big.log', big.length)).rejects.toMatchObject({ reason: 'too-large' })
        // The listing said it was small, but it grew
        await expect(readRemoteText(session, '/big.log', 10)).rejects.toMatchObject({ reason: 'too-large' })
    })

    it('refuses binary files', () => {
        expect(() => decodeText('a.bin', new Uint8Array([0x41, 0x00, 0x42]))).toThrow(SFTPEditError)
        expect(() => decodeText('a.bin', new Uint8Array([0xff, 0xfe, 0x41]))).toThrow(/not UTF-8/)
        expect(decodeText('ok.txt', text('héllo'))).toBe('héllo')
    })
})

describe('SFTP file editor tab', () => {
    function editorTab (confirm: boolean, response = 0) {
        const { session, files } = memorySftp({ '/srv/run.sh': { data: text('echo 1\n'), mode: 0o755 } })
        const notifications = { notice: vi.fn(), error: vi.fn() }
        const modals = { open: vi.fn(() => ({ result: Promise.resolve(confirm) })) }
        const boxes: any[] = []
        const platform = { showMessageBox: vi.fn(async (options: any) => { boxes.push(options); return { response } }) }
        const injector = Injector.create([{ provide: ConfigService, useValue: { store: {} } }])
        const tab = new SFTPFileEditorTabComponent(injector, modals as any, notifications as any, platform as any, new TranslateService())
        Object.assign(tab, { sftp: session, path: '/srv/run.sh', savedContent: 'echo 1\n' })
        tab.ngOnInit()
        return { tab, files, notifications, modals, boxes }
    }

    it('has nothing to save until edited', async () => {
        const { tab, notifications, modals } = editorTab(true)
        expect(tab.dirty).toBe(false)
        expect(tab.title).toBe('run.sh')
        expect(await tab.save()).toBe(false)
        expect(notifications.notice).toHaveBeenCalledWith('There are no changes to save')
        expect(modals.open).not.toHaveBeenCalled()
        expect(await tab.canClose()).toBe(true)
    })

    it('saves an edit after the diff is confirmed', async () => {
        const { tab, files, modals } = editorTab(true)
        tab.content = 'echo 2\n'
        expect(tab.dirty).toBe(true)
        expect(tab.title).toBe('● run.sh')
        expect(await tab.save()).toBe(true)
        expect((modals.open.mock.calls[0] as any[])[1]).toMatchObject({ original: 'echo 1\n', modified: 'echo 2\n', filename: 'run.sh' })
        expect(new TextDecoder().decode(files.get('/srv/run.sh')!.data)).toBe('echo 2\n')
        expect(files.get('/srv/run.sh')!.mode).toBe(0o755)
        expect(tab.dirty).toBe(false)
        expect(tab.title).toBe('run.sh')
    })

    it('writes nothing when the diff is cancelled', async () => {
        const { tab, files } = editorTab(false)
        tab.content = 'rm -rf /\n'
        expect(await tab.save()).toBe(false)
        expect(new TextDecoder().decode(files.get('/srv/run.sh')!.data)).toBe('echo 1\n')
        expect(tab.dirty).toBe(true)
    })

    it('asks before overwriting a file changed on the server', async () => {
        const read = (files: Map<string, { data: Uint8Array }>) => new TextDecoder().decode(files.get('/srv/run.sh')!.data)

        const overwrite = editorTab(true, 0)
        overwrite.files.get('/srv/run.sh')!.data = text('echo remote\n')
        overwrite.tab.content = 'echo mine\n'
        expect(await overwrite.tab.save()).toBe(true)
        expect(overwrite.boxes[0]).toMatchObject({ message: 'run.sh has changed on the server', buttons: ['Overwrite', 'Reload', 'Cancel'], cancelId: 2 })
        expect(read(overwrite.files)).toBe('echo mine\n')

        const reload = editorTab(true, 1)
        reload.files.get('/srv/run.sh')!.data = text('echo remote\n')
        reload.tab.content = 'echo mine\n'
        expect(await reload.tab.save()).toBe(false)
        expect(read(reload.files)).toBe('echo remote\n')
        expect(reload.tab.content).toBe('echo remote\n')
        expect(reload.tab.dirty).toBe(false)

        const cancel = editorTab(true, 2)
        cancel.files.get('/srv/run.sh')!.data = text('echo remote\n')
        cancel.tab.content = 'echo mine\n'
        expect(await cancel.tab.save()).toBe(false)
        expect(read(cancel.files)).toBe('echo remote\n')
        expect(cancel.tab.content).toBe('echo mine\n')
    })

    it('offers no reload for a file removed from the server', async () => {
        const { tab, files, boxes } = editorTab(true, 1)
        files.delete('/srv/run.sh')
        tab.content = 'echo mine\n'
        expect(await tab.save()).toBe(false)
        expect(boxes[0].buttons).toEqual(['Overwrite', 'Cancel'])
        expect(files.has('/srv/run.sh')).toBe(false)
        expect(tab.content).toBe('echo mine\n')
    })

    it('asks before closing with unsaved changes', async () => {
        const discard = editorTab(true, 1)
        discard.tab.content = 'x'
        expect(await discard.tab.canClose()).toBe('confirmed')
        expect(discard.boxes[0].buttons).toEqual(['Save', 'Discard', 'Cancel'])

        const cancel = editorTab(true, 2)
        cancel.tab.content = 'x'
        expect(await cancel.tab.canClose()).toBe(false)

        const save = editorTab(true, 0)
        save.tab.content = 'echo 3\n'
        expect(await save.tab.canClose()).toBe('confirmed')
        expect(new TextDecoder().decode(save.files.get('/srv/run.sh')!.data)).toBe('echo 3\n')
    })
})

describe('SFTP editor service', () => {
    it('opens a file once when it is clicked again while still loading', async () => {
        const { session } = memorySftp({ '/srv/a.txt': { data: text('a\n'), mode: 0o644 } })
        const tabs: any[] = []
        const app = {
            tabs,
            selectTab: vi.fn(),
            openNewTabRaw: vi.fn((params: any) => {
                const tab = Object.assign(Object.create(SFTPFileEditorTabComponent.prototype), { sftp: params.inputs.sftp, path: params.inputs.path })
                tabs.push(tab)
                return tab
            }),
        }
        const service = new (SFTPEditorService as any)(app, { error: vi.fn() }, new TranslateService()) as SFTPEditorService
        const item = { name: 'a.txt', fullPath: '/srv/a.txt', isDirectory: false, isSymlink: false, mode: 0o644, size: 2, modified: new Date(0) }

        const [first, second] = await Promise.all([service.edit(session, item), service.edit(session, item)])
        expect(app.openNewTabRaw).toHaveBeenCalledTimes(1)
        expect(second).toBe(first)

        expect(await service.edit(session, item)).toBe(first)
        expect(app.selectTab).toHaveBeenCalledWith(first)
        expect(app.openNewTabRaw).toHaveBeenCalledTimes(1)
    })
})
