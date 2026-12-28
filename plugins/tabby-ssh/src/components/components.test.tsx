import { afterEach, describe, expect, it, vi } from 'vitest'
import { flush } from 'solid-js'
import { Subject } from 'rxjs'
import { CommandService, LocaleService, ModalHost, ModalService, NotificationsService, PlatformService } from 'tabby-core'
import { Mounted, keydown, mount, settle } from '../../../tabby-core/src/ui/test-utils'
import { SSHKnownHostsService } from '../services/sshKnownHosts.service'
import { PasswordStorageService } from '../services/passwordStorage.service'
import { PortForwardType, type ForwardedPortConfig } from '../api'
import { HostKeyPromptModal } from './hostKeyPromptModal.component'
import { SFTPCreateDirectoryModal } from './sftpCreateDirectoryModal.component'
import { SFTPDeleteModal } from './sftpDeleteModal.component'
import { SSHPortForwardingConfig } from './sshPortForwardingConfig.component'
import { KeyboardInteractiveAuthPanel, parsePromptText } from './keyboardInteractiveAuthPanel.component'
import { SFTPPanelComponent, modeString } from './sftpPanel.component'
import { SFTPPanel } from './sftpPanelHost'
import { SFTP_LISTING_MAX_AGE_MS } from './sftpListingCache'
import { KeyboardInteractivePrompt } from '../session/ssh'
import type { SFTPFile } from '../session/sftp'

let mounted: Mounted | null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
    document.body.innerHTML = ''
})

function typeInto (input: HTMLInputElement, value: string) {
    input.value = value
    input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    flush()
}

describe('HostKeyPromptModal', () => {
    async function open (known: { digest: string } | null, otherTypes: { type: string, digest: string }[] = []) {
        const knownHosts = [
            ...known ? [{ host: 'h', port: 22, type: 'ssh-ed25519', ...known }] : [],
            ...otherTypes.map(x => ({ host: 'h', port: 22, ...x })),
            // Another port of the same host is a different server
            { host: 'h', port: 2222, type: 'ecdsa-sha2-nistp256', digest: 'OTHERPORT' },
        ]
        const service = new SSHKnownHostsService({ store: { ssh: { knownHosts } }, save: () => undefined } as any)
        const store = vi.spyOn(service, 'store').mockResolvedValue(undefined)
        mounted = mount(() => <ModalHost />, [
            { provide: SSHKnownHostsService, useValue: service },
        ])
        const ref = mounted.injector.get(ModalService).open(HostKeyPromptModal, {
            selector: { host: 'h', port: 22, type: 'ssh-ed25519' },
            digest: 'NEWDIGEST',
        })
        await settle(10)
        return { ref, store }
    }

    it('shows an unknown key and remembers it', async () => {
        const { ref, store } = await open(null)
        expect(document.querySelector('.host-key-mismatch')).toBeNull()
        expect(document.querySelector('.current-digest')!.textContent).toBe('NEWDIGEST')
        document.querySelectorAll<HTMLButtonElement>('.tabby-modal-footer button')[0].click()
        await expect(ref.result).resolves.toBe(true)
        expect(store).toHaveBeenCalledWith({ host: 'h', port: 22, type: 'ssh-ed25519' }, 'NEWDIGEST')
    })

    it('warns about a changed key and can disconnect', async () => {
        const { ref, store } = await open({ digest: 'OLDDIGEST' })
        expect(document.querySelector('.host-key-mismatch')).not.toBeNull()
        expect(document.querySelector('.known-digest')!.textContent).toBe('OLDDIGEST')
        const buttons = document.querySelectorAll<HTMLButtonElement>('.tabby-modal-footer button')
        expect(buttons[0].dataset.variant).toBe('destructive')
        buttons[2].click()
        await expect(ref.result).resolves.toBe(false)
        expect(store).not.toHaveBeenCalled()
    })

    it('warns when the host offers a key of a type it never used before', async () => {
        const { ref, store } = await open(null, [{ type: 'rsa-sha2-512', digest: 'RSADIGEST' }])
        expect(document.querySelector('.host-key-mismatch')).not.toBeNull()
        expect(document.querySelector('.known-digest')!.textContent).toBe('RSADIGEST')
        expect(document.querySelector('.tabby-modal-body .known-key-type')!.textContent).toBe('rsa-sha2-512')
        expect(document.querySelectorAll<HTMLButtonElement>('.tabby-modal-footer button')[0].dataset.variant).toBe('destructive')
        document.querySelectorAll<HTMLButtonElement>('.tabby-modal-footer button')[2].click()
        await expect(ref.result).resolves.toBe(false)
        expect(store).not.toHaveBeenCalled()
    })

    it('does not warn about other key types when this type is already known', async () => {
        await open({ digest: 'NEWDIGEST' }, [{ type: 'rsa-sha2-512', digest: 'RSADIGEST' }])
        expect(document.querySelector('.host-key-mismatch')).toBeNull()
        expect(document.querySelector('.known-digest')).toBeNull()
    })

    it('accepts once without saving', async () => {
        const { ref, store } = await open({ digest: 'OLDDIGEST' })
        document.querySelectorAll<HTMLButtonElement>('.tabby-modal-footer button')[1].click()
        await expect(ref.result).resolves.toBe(true)
        expect(store).not.toHaveBeenCalled()
    })
})

describe('SFTP modals', () => {
    it('create directory resolves with the name on Enter', async () => {
        mounted = mount(() => <ModalHost />)
        const ref = mounted.injector.get(ModalService).open(SFTPCreateDirectoryModal)
        await settle(10)
        const input = document.querySelector<HTMLInputElement>('.tabby-modal input')!
        typeInto(input, 'newdir')
        input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }))
        await expect(ref.result).resolves.toBe('newdir')
    })

    it('delete walks a tree depth-first and closes', async () => {
        mounted = mount(() => <ModalHost />)
        const file = (fullPath: string, isDirectory = false) => ({ fullPath, isDirectory, name: fullPath.split('/').pop() }) as SFTPFile
        const tree: Record<string, SFTPFile[]> = {
            '/d': [file('/d/a'), file('/d/sub', true)],
            '/d/sub': [file('/d/sub/b')],
        }
        const calls: string[] = []
        const sftp = {
            readdir: async (p: string) => tree[p],
            rmdir: async (p: string) => { calls.push(`rmdir ${p}`) },
            unlink: async (p: string) => { calls.push(`unlink ${p}`) },
        }
        const ref = mounted.injector.get(ModalService).open(SFTPDeleteModal, { sftp: sftp as any, item: file('/d', true) })
        await ref.result
        expect(calls).toEqual(['unlink /d/a', 'unlink /d/sub/b', 'rmdir /d/sub', 'rmdir /d'])
    })
})

describe('SSHPortForwardingConfig', () => {
    it('lists forwards, adds and removes', async () => {
        const added: ForwardedPortConfig[] = []
        const removed: ForwardedPortConfig[] = []
        const model: ForwardedPortConfig[] = [
            { type: PortForwardType.Local, host: '127.0.0.1', port: 8080, targetAddress: 'db', targetPort: 5432, description: 'database' },
            { type: PortForwardType.Dynamic, host: '127.0.0.1', port: 1080, targetAddress: '', targetPort: 0, description: '' },
        ]
        mounted = mount(() => <SSHPortForwardingConfig model={model} onForwardAdded={fw => added.push(fw)} onForwardRemoved={fw => removed.push(fw)} />)
        const items = mounted.container.querySelectorAll('.port-forward')
        expect(items.length).toBe(2)
        expect(items[0].textContent).toContain('db:5432')
        expect(items[0].textContent).toContain('database')
        expect(items[1].textContent).toContain('SOCKS proxy')

        // Local, Remote, Dynamic
        const typeButton = (index: number) => mounted!.container.querySelectorAll<HTMLButtonElement>('.port-forward-type button')[index]
        typeButton(1).click()
        flush()
        // NumberInput adds a hidden form input beside its field
        const fields = () => mounted!.container.querySelectorAll<HTMLInputElement>('.port-forward-fields input:not([type=hidden])')
        const inputs = fields()
        typeInto(inputs[1], '2222')
        typeInto(inputs[3], '22')
        mounted.container.querySelector<HTMLButtonElement>('.port-forward-add')!.click()
        flush()
        expect(added).toEqual([{ type: PortForwardType.Remote, host: '127.0.0.1', port: 2222, targetAddress: '127.0.0.1', targetPort: 22, description: '' }])
        // the form is reset
        expect(typeButton(0).getAttribute('aria-pressed')).toBe('true')

        // dynamic forwards have no target fields
        typeButton(2).click()
        flush()
        expect(fields().length).toBe(2)

        mounted.container.querySelector<HTMLButtonElement>('.port-forward button')!.click()
        flush()
        expect(removed).toEqual([model[0]])
        // the removed forward is put back in the form for editing
        expect(typeButton(0).getAttribute('aria-pressed')).toBe('true')
        expect(fields()[2].value).toBe('db')
    })
})

describe('KeyboardInteractiveAuthPanel', () => {
    it('splits links out of prompt text', () => {
        expect(parsePromptText('Go to https://example.com/device, then enter the code.')).toEqual([
            { text: 'Go to ' },
            { text: 'https://example.com/device', url: 'https://example.com/device' },
            { text: ',' },
            { text: ' then enter the code.' },
        ])
        expect(parsePromptText('Password:')).toEqual([{ text: 'Password:' }])
    })

    it('steps through prompts, prefills the saved password and responds', async () => {
        const prompt = new KeyboardInteractivePrompt('2FA', '', [
            { prompt: 'Password: ', echo: false },
            { prompt: 'Code from https://otp.example.com: ', echo: true },
        ])
        const savePassword = vi.fn()
        const openExternal = vi.fn()
        const done = vi.fn()
        mounted = mount(() => <KeyboardInteractiveAuthPanel profile={{ options: {} } as any} prompt={prompt} onDone={done} />, [
            { provide: PasswordStorageService, useValue: { loadPassword: async () => 'saved', savePassword } },
            { provide: PlatformService, useValue: { openExternal } },
        ])
        await settle()
        const response = () => mounted!.container.querySelector<HTMLInputElement>('.ki-response input, input.ki-response')!
        expect(response().type).toBe('password')
        expect(response().value).toBe('saved')
        expect(prompt.responses[0]).toBe('saved')

        mounted.container.querySelector<HTMLInputElement>('input[type=checkbox]')!.click()
        flush()
        mounted.container.querySelector<HTMLButtonElement>('.ki-next')!.click()
        flush()
        expect(savePassword).toHaveBeenCalledWith(expect.anything(), 'saved')
        // an echoed prompt is a plain field, without the show/hide toggle
        expect(response().type).toBe('text')
        expect(mounted.container.querySelector('.ki-response button')).toBeNull()
        mounted.container.querySelector<HTMLAnchorElement>('.prompt-text a')!.click()
        expect(openExternal).toHaveBeenCalledWith('https://otp.example.com')

        typeInto(response(), '123456')
        expect(mounted.container.querySelector('.ki-next')!.textContent).toBe('Finish')
        response().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        await expect(prompt.promise).resolves.toEqual(['saved', '123456'])
        expect(done).toHaveBeenCalled()
    })
})

describe('KeyboardInteractiveAuthPanel saving', () => {
    it('answers the server and reports a password that could not be saved', async () => {
        const prompt = new KeyboardInteractivePrompt('Login', '', [{ prompt: 'Password: ', echo: false }])
        const error = vi.fn()
        mounted = mount(() => <KeyboardInteractiveAuthPanel profile={{ options: {} } as any} prompt={prompt} />, [
            { provide: PasswordStorageService, useValue: { loadPassword: async () => 'saved', savePassword: async () => { throw new Error('Vault unlock cancelled') } } },
            { provide: PlatformService, useValue: {} },
            { provide: NotificationsService, useValue: { error } },
        ])
        await settle()
        mounted.container.querySelector<HTMLInputElement>('input[type=checkbox]')!.click()
        flush()
        mounted.container.querySelector<HTMLButtonElement>('.ki-next')!.click()
        await expect(prompt.promise).resolves.toEqual(['saved'])
        await settle()
        expect(error).toHaveBeenCalledExactlyOnceWith('Could not save the password', 'Vault unlock cancelled')
    })
})

describe('SFTPPanel', () => {
    function entry (name: string, extra: Partial<SFTPFile> = {}): SFTPFile {
        return {
            name, fullPath: `/home/u/${name}`, isDirectory: false, isSymlink: false,
            mode: 0o100644, size: 2048, modified: new Date(0), ...extra,
        }
    }

    function setup (listing: Record<string, SFTPFile[]>) {
        const sftp = {
            readdir: vi.fn(async (p: string) => {
                if (!(p in listing)) {
                    throw new Error(`No such file: ${p}`)
                }
                return [...listing[p]]
            }),
            mkdir: vi.fn(async () => undefined),
            download: vi.fn(async () => undefined),
            upload: vi.fn(async () => undefined),
            closed$: new Subject<void>(),
            changed$: new Subject<string>(),
        }
        const session = { openSFTP: vi.fn(async () => sftp) }
        const platform = {
            startDownload: vi.fn(async (name: string) => ({ name })),
            startUpload: vi.fn(async () => []),
            popupContextMenu: vi.fn(),
            openExternal: vi.fn(),
        }
        const notifications = { error: vi.fn(), notice: vi.fn(), info: vi.fn() }
        const commands = { buildContextMenu: vi.fn(async () => [{ label: 'Delete' }]) }
        return { sftp, session, platform, notifications, commands }
    }

    it('lists a directory, navigates, downloads and shows the context menu', async () => {
        const env = setup({
            '/home/u': [entry('b.txt'), entry('docs', { isDirectory: true, mode: 0o40755 }), entry('a.png')],
            '/home/u/docs': [entry('readme.md')],
        })
        const paths: string[] = []
        const closed = vi.fn()
        mounted = mount(() => <SFTPPanel session={env.session as any} path='/home/u' onPathChange={p => paths.push(p)} onClosed={closed} />, [
            { provide: PlatformService, useValue: env.platform },
            { provide: NotificationsService, useValue: env.notifications },
            { provide: CommandService, useValue: env.commands },
            { provide: LocaleService, useValue: { getLocale: () => 'en-US' } },
        ])
        await settle()
        const names = () => [...mounted!.container.querySelectorAll('.sftp-item .name')].map(x => x.textContent)
        // directories first, then by name
        expect(names()).toEqual(['docs', 'a.png', 'b.txt'])
        expect([...mounted.container.querySelectorAll('.sftp-breadcrumb-item')].map(x => x.textContent)).toEqual(['SFTP', 'home', 'u'])
        expect(mounted.container.querySelector('.sftp-item .mode')!.textContent).toBe('  drwxr-xr-x')
        expect(mounted.container.querySelectorAll('.sftp-item')[1].querySelector('.size')!.textContent).toBe('2.05 kB')
        expect(mounted.container.querySelector('.sftp-item i')!.className).toContain('nf-fa-folder')

        mounted.container.querySelectorAll<HTMLElement>('.sftp-item')[2].click()
        await settle()
        expect(env.platform.startDownload).toHaveBeenCalledWith('b.txt', 0o100644, 2048)
        expect(env.sftp.download).toHaveBeenCalledWith('/home/u/b.txt', { name: 'b.txt' })

        mounted.container.querySelectorAll<HTMLElement>('.sftp-item')[1].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
        await settle()
        expect(env.commands.buildContextMenu).toHaveBeenCalledWith([{ sftpItem: expect.objectContaining({ name: 'a.png' }), sftpPanel: expect.any(SFTPPanelComponent) }], 'sftp-item-menu')
        expect(env.platform.popupContextMenu).toHaveBeenCalled()

        mounted.container.querySelectorAll<HTMLElement>('.sftp-item')[0].click()
        await settle()
        expect(names()).toEqual(['readme.md'])
        expect(paths).toEqual(['/home/u', '/home/u/docs'])

        mounted.container.querySelector<HTMLElement>('.sftp-go-up')!.click()
        await settle()
        expect(names()).toEqual(['docs', 'a.png', 'b.txt'])

        mounted.container.querySelector<HTMLButtonElement>('.sftp-close')!.click()
        expect(closed).toHaveBeenCalled()
    })

    it('reports a failed download, but not a cancelled one', async () => {
        const env = setup({ '/': [entry('a.txt')] })
        mountPanel(env)
        await settle()
        const download = async (error: Error) => {
            env.sftp.download.mockRejectedValueOnce(error)
            mounted!.container.querySelectorAll<HTMLElement>('.sftp-item')[0].click()
            await settle()
        }
        await download(new Error('Download cancelled'))
        expect(env.sftp.download).toHaveBeenCalledTimes(1)
        expect(env.notifications.error).not.toHaveBeenCalled()
        await download(new Error('Permission denied'))
        expect(env.notifications.error).toHaveBeenCalledExactlyOnceWith('Failed to download a.txt: Permission denied')
    })

    it('filters, and falls back to the previous directory on errors', async () => {
        const env = setup({ '/': [entry('alpha'), entry('beta'), entry('gamma')] })
        mounted = mount(() => <SFTPPanel session={env.session as any} path='/' />, [
            { provide: PlatformService, useValue: env.platform },
            { provide: NotificationsService, useValue: env.notifications },
            { provide: CommandService, useValue: env.commands },
            { provide: LocaleService, useValue: { getLocale: () => 'en-US' } },
        ])
        await settle()
        const names = () => [...mounted!.container.querySelectorAll('.sftp-item .name')].map(x => x.textContent)
        const filterButton = [...mounted.container.querySelectorAll<HTMLButtonElement>('.header button')].find(b => b.textContent === 'Filter')!
        filterButton.click()
        await settle()
        typeInto(mounted.container.querySelector<HTMLInputElement>('.filter-bar input')!, 'ET')
        expect(names()).toEqual(['beta'])
        typeInto(mounted.container.querySelector<HTMLInputElement>('.filter-bar input')!, 'zzz')
        expect(mounted.container.querySelector('.sftp-no-matches')).not.toBeNull()
        keydown(mounted.container.querySelector<HTMLInputElement>('.filter-bar input')!, 'Escape')
        flush()
        expect(mounted.container.querySelector('.filter-bar')).toBeNull()
        expect(names()).toEqual(['alpha', 'beta', 'gamma'])

        // edit the path by double click, go somewhere unreadable, land back
        mounted.container.querySelector<HTMLElement>('.sftp-breadcrumb')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        flush()
        const pathInput = mounted.container.querySelector<HTMLInputElement>('.header input')!
        expect(pathInput.value).toBe('/')
        pathInput.value = '/nope'
        pathInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        await settle()
        await settle()
        expect(env.notifications.error).toHaveBeenCalledWith('No such file: /nope')
        expect(names()).toEqual(['alpha', 'beta', 'gamma'])
    })

    function mountPanel (env: ReturnType<typeof setup>, path = '/') {
        mounted = mount(() => <SFTPPanel session={env.session as any} path={path} />, [
            { provide: PlatformService, useValue: env.platform },
            { provide: NotificationsService, useValue: env.notifications },
            { provide: CommandService, useValue: env.commands },
            { provide: LocaleService, useValue: { getLocale: () => 'en-US' } },
        ])
        return mounted
    }

    const names = () => [...mounted!.container.querySelectorAll('.sftp-item .name')].map(x => x.textContent)
    const uploadButton = () => [...mounted!.container.querySelectorAll<HTMLButtonElement>('.header button')].find(b => b.textContent === 'Upload files')!

    it('keeps listings while they are recent and nothing changed', async () => {
        const env = setup({ '/': [entry('alpha')] })
        const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
        const reopen = async () => {
            mounted?.dispose()
            mountPanel(env)
            await settle()
        }
        await reopen()
        await reopen()
        expect(names()).toEqual(['alpha'])
        expect(env.sftp.readdir).toHaveBeenCalledTimes(1)

        // a change made through Tabby drops the listing
        env.sftp.changed$.next('/beta')
        await reopen()
        expect(env.sftp.readdir).toHaveBeenCalledTimes(2)

        // so does age
        now.mockReturnValue(1_000_000 + SFTP_LISTING_MAX_AGE_MS)
        await reopen()
        expect(env.sftp.readdir).toHaveBeenCalledTimes(3)

        // and Refresh always reads
        const refresh = [...mounted!.container.querySelectorAll<HTMLButtonElement>('.header button')].find(b => b.textContent === 'Refresh')!
        refresh.click()
        await settle()
        expect(env.sftp.readdir).toHaveBeenCalledTimes(4)
        now.mockRestore()
    })

    it('reads the open directory again after a change in it', async () => {
        const env = setup({ '/': [entry('alpha')] })
        mountPanel(env)
        await settle()
        env.sftp.changed$.next('/alpha')
        env.sftp.changed$.next('/alpha')
        await new Promise(resolve => setTimeout(resolve, 350))
        await settle()
        expect(env.sftp.readdir).toHaveBeenCalledTimes(2)
    })

    it('shows why SFTP could not start, and retries on request', async () => {
        const env = setup({ '/': [entry('alpha')] })
        env.session.openSFTP.mockRejectedValueOnce(new Error('Unable to request subsystem sftp'))
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        mountPanel(env)
        await settle()
        errors.mockRestore()
        const alert = mounted!.container.querySelector('.sftp-connection-error')!
        expect(alert).not.toBeNull()
        expect(alert.querySelector('.sftp-connection-error-message')!.textContent).toBe('Unable to request subsystem sftp')
        expect(mounted!.container.textContent).not.toContain('Connecting')
        expect(uploadButton().disabled).toBe(true)
        // no automatic retry
        expect(env.session.openSFTP).toHaveBeenCalledTimes(1)

        mounted!.container.querySelector<HTMLButtonElement>('.sftp-retry')!.click()
        await settle()
        expect(env.session.openSFTP).toHaveBeenCalledTimes(2)
        expect(mounted!.container.querySelector('.sftp-connection-error')).toBeNull()
        expect(names()).toEqual(['alpha'])
        expect(uploadButton().disabled).toBe(false)
    })

    it('reports a channel that closes later and opens a new one on retry', async () => {
        const env = setup({ '/': [entry('alpha')] })
        mountPanel(env)
        await settle()
        expect(names()).toEqual(['alpha'])

        env.sftp.closed$.next()
        env.sftp.closed$.complete()
        flush()
        expect(mounted!.container.querySelector('.sftp-connection-error-message')!.textContent).toBe('The SFTP channel was closed')
        expect(uploadButton().disabled).toBe(true)

        env.sftp.closed$ = new Subject<void>()
        mounted!.container.querySelector<HTMLButtonElement>('.sftp-retry')!.click()
        await settle()
        expect(env.session.openSFTP).toHaveBeenCalledTimes(2)
        expect(mounted!.container.querySelector('.sftp-connection-error')).toBeNull()
        expect(names()).toEqual(['alpha'])
    })

    it('formats modes like ls', () => {
        expect(modeString(0o100755)).toBe('   rwxr-xr-x')
        expect(modeString(0o104755)).toBe('S  rwxr-xr-x')
    })
})
