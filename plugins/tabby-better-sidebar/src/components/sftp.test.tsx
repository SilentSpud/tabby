import { describe, expect, it, vi } from 'vitest'
import { Subject } from 'rxjs'
import { flush } from 'solid-js'
import {
    Backend, CommandService, ConfigService, Injector, LocaleService, ModalService, ModalHost, NotificationsService,
    PlatformService, TranslateService,
} from 'tabby-core'
import { mount, settle } from '../../../tabby-core/src/ui/test-utils'

// tabby-ssh/terminal/settings are still Angular: the sidebar reaches them only
// through ../host, replaced here.
vi.mock('../host', () => ({
    SSHTabComponent: class SSHTabComponent { },
    SFTPSession: class SFTPSession { },
    PortForwardType: { Local: 'Local', Remote: 'Remote', Dynamic: 'Dynamic' },
    BaseTerminalTabComponent: class BaseTerminalTabComponent { },
    SettingsTabProvider: class SettingsTabProvider { },
    editProfileModalComponent: () => null,
}))

const { SidebarPlusSftpPanelCacheService } = await import('../sftpPanelCache.service')
const { SidebarPlusTransfers } = await import('./transfers.component')
const { SftpConflictModal } = await import('./sftpConflictModal.component')
const { ConfirmModal } = await import('./confirmModal.component')
const { SidebarPlusTransfersService } = await import('../transfersRegistry.service')
const { ReactiveController } = await import('../reactive')

const file = (name: string, isDirectory = false) => ({
    name,
    fullPath: `/srv/${name}`,
    isDirectory,
    isSymlink: false,
    mode: isDirectory ? 0o40755 : 0o100644,
    size: 1234,
    modified: new Date('2026-01-02T03:04:05Z'),
})

function stubSession () {
    const sftp = {
        readdir: vi.fn(async () => [file('b.txt'), file('docs', true), file('a.log')]),
        stat: vi.fn(async () => file('x')),
        readlink: vi.fn(),
        mkdir: vi.fn(),
    }
    return { sftp, session: { openSFTP: vi.fn(async () => sftp), open: true } }
}

function providers () {
    const config = {
        store: { sidebarPlus: { sftpFoldersFirst: true } as Record<string, any>, appearance: {} },
        changed$: new Subject<void>(),
        ready$: new Subject<void>(),
        save: vi.fn(),
    }
    return [
        { provide: ConfigService, useValue: config },
        { provide: LocaleService, useValue: { getLocale: () => 'en-US', localeChanged$: new Subject() } },
        { provide: CommandService, useValue: { buildContextMenu: async () => [] } },
        {
            provide: PlatformService, useValue: {
                fileTransferStarted$: new Subject(),
                popupContextMenu: vi.fn(),
            },
        },
        {
            provide: Backend, useValue: {
                fs: {
                    tempDir: async () => '/tmp',
                    readDir: async () => [],
                    mkdir: async () => undefined,
                    writeFile: async () => undefined,
                    stat: async () => ({ size: 0, mtime: 0 }),
                    remove: async () => undefined,
                    exists: async () => false,
                },
            },
        },
    ]
}

describe('SFTP panel cache', () => {
    it('creates, attaches, moves, detaches and destroys a browser', async () => {
        const { session, sftp } = stubSession()
        const injector = Injector.create({ providers: providers() })
        const cache = injector.get(SidebarPlusSftpPanelCacheService)
        const tab = {} as any
        const ref = cache.create(instance => {
            instance.session = session as any
            instance.path = '/srv'
        })
        cache.register(tab, ref)
        expect(ref.element.tagName.toLowerCase()).toBe('sidebar-plus-sftp-browser')
        expect(session.openSFTP).not.toHaveBeenCalled()

        const a = document.createElement('div')
        const b = document.createElement('div')
        document.body.append(a, b)
        cache.attach(ref, a)
        await settle(10)
        expect(session.openSFTP).toHaveBeenCalledTimes(1)
        expect(sftp.readdir).toHaveBeenCalledWith('/srv')
        expect(a.contains(ref.element)).toBe(true)
        // Rendered: two directories-first rows, sorted
        await settle(10)
        const names = [...ref.element.querySelectorAll('.sftp-row:not(.sftp-header-row):not(.sftp-row-up) .cell-name')].map(x => x.textContent)
        expect(names).toEqual(['docs', 'a.log', 'b.txt'])

        // Another host takes it over: a stale detach from the first one is a no-op
        cache.attach(ref, b)
        cache.detach(ref, a)
        expect(b.contains(ref.element)).toBe(true)
        expect(session.openSFTP).toHaveBeenCalledTimes(1)

        cache.detach(ref, b)
        expect(ref.element.parentElement).toBeNull()

        const closed = vi.fn()
        cache.panelClosed.subscribe(closed)
        ref.instance.close()
        expect(closed).toHaveBeenCalledWith(ref)

        const cleared = vi.fn()
        cache.cleared.subscribe(cleared)
        cache.attach(ref, a)
        cache.destroyAll()
        expect(cleared).toHaveBeenCalled()
        expect(cache.panels.size).toBe(0)
        expect(ref.element.parentElement).toBeNull()
        a.remove()
        b.remove()
        injector.destroy()
    })
})

describe('SFTP browser view', () => {
    it('navigates into a folder on double-click and filters', async () => {
        const { session, sftp } = stubSession()
        const injector = Injector.create({ providers: providers() })
        const cache = injector.get(SidebarPlusSftpPanelCacheService)
        const ref = cache.create(instance => {
            instance.session = session as any
            instance.path = '/srv'
        })
        const host = document.createElement('div')
        document.body.append(host)
        cache.attach(ref, host)
        await settle(10)
        await settle(10)
        const row = [...ref.element.querySelectorAll<HTMLElement>('.sftp-row')].find(r => r.dataset.path === '/srv/docs')!
        row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        await settle(10)
        expect(sftp.readdir).toHaveBeenLastCalledWith('/srv/docs')
        expect([...ref.element.querySelectorAll('.crumb')].map(c => c.textContent)).toEqual(['/', 'srv', 'docs'])

        ;(ref.element.querySelector('[title="Filter the list"]') as HTMLElement).click()
        await settle()
        const input = ref.element.querySelector<HTMLInputElement>('.sftp-filter-bar input')!
        input.value = 'log'
        input.dispatchEvent(new InputEvent('input', { bubbles: true }))
        await settle()
        const names = [...ref.element.querySelectorAll('.sftp-row:not(.sftp-header-row):not(.sftp-row-up) .cell-name')].map(x => x.textContent)
        expect(names).toEqual(['a.log'])
        cache.destroyAll()
        host.remove()
        injector.destroy()
    })
})

class StubTransfers extends ReactiveController {
    entries: any[] = [
        { id: 1, name: 'big.iso', state: 'active', percent: 42, speedLabel: '1 MB/s', icon: 'nf-fa-arrow_down', elapsedLabel: '0:05', etaLabel: '', tooltip: '', otherSession: false },
        { id: 2, name: 'done.txt', state: 'done', percent: 100, sizeLabel: '3 kB', icon: 'nf-fa-check', elapsedLabel: '0:01', etaLabel: '', tooltip: '', otherSession: true, sessionLabel: 'prod' },
    ]
    summary = '1 / 2'
    summaryTitle = ''
    removed: any[] = []
    get activeCount () { return this.entries.filter(e => e.state === 'active').length }
    remove (entry: any) {
        this.removed.push(entry)
        this.entries = this.entries.filter(e => e !== entry)
    }
    clear () { this.entries = [] }
}

describe('Transfers list', () => {
    it('renders registry entries and follows their changes', async () => {
        const stub = new StubTransfers()
        const { container, dispose } = mount(() => <><SidebarPlusTransfers /><ModalHost /></>, [
            { provide: SidebarPlusTransfersService, useValue: stub },
        ])
        await settle()
        const rows = container.querySelectorAll('.transfer-row')
        expect(rows.length).toBe(2)
        expect(rows[0].textContent).toContain('big.iso')
        expect(rows[0].textContent).toContain('42%')
        expect(rows[1].classList.contains('transfer-done')).toBe(true)
        expect(rows[1].querySelector('.transfer-session')!.textContent).toBe('prod')

        stub.entries[0].percent = 43
        stub.$changed()
        await settle()
        expect(container.querySelector('.transfer-row')!.textContent).toContain('43%')

        // A finished line is removed without asking
        ;(rows[1].querySelector('.transfer-remove') as HTMLElement).click()
        await settle()
        expect(stub.removed.map(e => e.name)).toEqual(['done.txt'])
        expect(container.querySelectorAll('.transfer-row').length).toBe(1)
        dispose()
    })
})

describe('Modals', () => {
    async function openAndClick<R> (component: any, props: any, button: string): Promise<R> {
        const { injector, dispose } = mount(() => <ModalHost />)
        const ref = injector.get(ModalService).open(component, props)
        await settle(10)
        const target = [...document.querySelectorAll<HTMLElement>('.modal button, .modal input')].find(b => b.textContent === button || (b as HTMLInputElement).id === button)!
        target.click()
        const result = await ref.result
        await settle(10)
        dispose()
        return result as R
    }

    it('conflict modal answers with the choice and the apply-to-all flag', async () => {
        expect(await openAndClick(SftpConflictModal, { name: 'a', destination: '/srv', canOverwrite: true }, 'Overwrite'))
            .toEqual({ choice: 'overwrite', applyToAll: false })
        expect(await openAndClick(SftpConflictModal, { name: 'a', destination: '/srv' }, 'Keep both'))
            .toEqual({ choice: 'rename', applyToAll: false })
        expect(await openAndClick(SftpConflictModal, { name: 'a', destination: '/srv' }, 'Skip'))
            .toEqual({ choice: 'skip', applyToAll: false })
    })

    it('conflict modal hides Overwrite unless allowed and carries apply-to-all', async () => {
        const { injector, dispose } = mount(() => <ModalHost />)
        const ref = injector.get(ModalService).open(SftpConflictModal, { name: 'a', destination: '/srv', many: true })
        await settle(10)
        const buttons = [...document.querySelectorAll<HTMLElement>('.modal button')].map(b => b.textContent)
        expect(buttons).not.toContain('Overwrite')
        document.querySelector<HTMLInputElement>('#sidebar-plus-conflict-apply-all')!.click()
        flush()
        ;[...document.querySelectorAll<HTMLElement>('.modal button')].find(b => b.textContent === 'Skip')!.click()
        expect(await ref.result).toEqual({ choice: 'skip', applyToAll: true })
        await settle(10)
        dispose()
    })

    it('confirm modal closes with true or false', async () => {
        expect(await openAndClick(ConfirmModal, { message: 'Sure?', confirmLabel: 'Delete' }, 'Delete')).toBe(true)
        expect(await openAndClick(ConfirmModal, { message: 'Sure?', confirmLabel: 'Delete' }, 'Cancel')).toBe(false)
    })
})

// Keep the imports used in a type position only from being flagged
void NotificationsService
void TranslateService
