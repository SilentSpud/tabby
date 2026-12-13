import { describe, expect, it, vi } from 'vitest'
import { Subject } from 'rxjs'
import { Backend, ConfigService, HostAppService, LogService, Platform, TranslateService } from 'tabby-core'
import * as russh from '../russh'
import {
    buildMoshServerCommand, findExecutable, moshClientSpawn, moshLocaleVariables, parseMoshConnect,
    parseSSHConnectionAddress, redactMoshOutput,
} from './mosh'
import { SSHMoshSession } from './moshSession'

const KEY = 'vSTj3Q0eqZ0e6yBgGcA4bA'
const SERVER_OUTPUT = `\r\nMOSH SSH_CONNECTION 10.0.0.5 51234 10.0.0.9 22\r\n\r\nMOSH CONNECT 60001 ${KEY}\r\n\r\nmosh-server (mosh 1.4.0) [build mosh 1.4.0]\r\n[mosh-server detached, pid = 1234]\r\n`

describe('parseMoshConnect', () => {
    it('reads the port and key', () => {
        expect(parseMoshConnect(SERVER_OUTPUT)).toEqual({ port: 60001, key: KEY })
    })

    it('rejects malformed lines', () => {
        expect(parseMoshConnect('MOSH CONNECT 60001')).toBeNull()
        expect(parseMoshConnect(`MOSH CONNECT 60001 ${KEY}x`)).toBeNull()
        expect(parseMoshConnect(`MOSH CONNECT 70000 ${KEY}`)).toBeNull()
        expect(parseMoshConnect(`echo MOSH CONNECT 60001 ${KEY}`)).toBeNull()
        expect(parseMoshConnect('mosh-server: command not found')).toBeNull()
    })
})

describe('mosh-server output', () => {
    it('reads the server address from SSH_CONNECTION', () => {
        expect(parseSSHConnectionAddress(SERVER_OUTPUT)).toBe('10.0.0.9')
        expect(parseSSHConnectionAddress('MOSH SSH_CONNECTION fe80::1%eth0 51234 2001:db8::9 22')).toBe('2001:db8::9')
        expect(parseSSHConnectionAddress('nothing')).toBeNull()
    })

    it('leaves the key out of what is shown', () => {
        const shown = redactMoshOutput(SERVER_OUTPUT)
        expect(shown).not.toContain(KEY)
        expect(shown).toContain('mosh-server detached')
    })
})

describe('buildMoshServerCommand', () => {
    it('starts mosh-server like mosh\'s wrapper does', () => {
        expect(buildMoshServerCommand({ locale: ['LANG=C.UTF-8'] })).toBe(
            `sh -c '[ -n "$SSH_CONNECTION" ] && printf '\\''\\nMOSH SSH_CONNECTION %s\\n'\\'' "$SSH_CONNECTION"; exec mosh-server new -s -c 256 -l LANG=C.UTF-8'`,
        )
    })

    it('runs a custom server and a remote command', () => {
        const command = buildMoshServerCommand({ server: '~/bin/mosh-server', command: `tmux new -A -s 'main'`, locale: ['LANG=en_US.UTF-8', 'LC_CTYPE=en_US.UTF-8'] })
        expect(command).toContain('exec ~/bin/mosh-server new -s -c 256 -l LANG=en_US.UTF-8 -l LC_CTYPE=en_US.UTF-8 -- "$SHELL" -c ')
        expect(command.startsWith(`sh -c '`)).toBe(true)
    })

    it('passes UTF-8 locale variables only', () => {
        expect(moshLocaleVariables({ LANG: 'en_US.UTF-8', LC_ALL: 'C', LC_CTYPE: 'de_DE.utf8' })).toEqual(['LANG=en_US.UTF-8', 'LC_CTYPE=de_DE.utf8'])
        expect(moshLocaleVariables({ LANG: 'C' })).toEqual(['LANG=C.UTF-8'])
    })
})

describe('moshClientSpawn', () => {
    it('passes the address and port as arguments and the key in the environment only', () => {
        const spawn = moshClientSpawn('/usr/bin/mosh-client', '10.0.0.9', { port: 60001, key: KEY }, { PATH: '/usr/bin' })
        expect(spawn).toEqual({
            command: '/usr/bin/mosh-client',
            args: ['10.0.0.9', '60001'],
            env: { PATH: '/usr/bin', MOSH_KEY: KEY },
        })
    })

    it('unwraps a bracketed IPv6 address', () => {
        expect(moshClientSpawn('mosh-client', '[2001:db8::9]', { port: 60001, key: KEY }, {}).args[0]).toBe('2001:db8::9')
    })
})

describe('findExecutable', () => {
    it('searches PATH', async () => {
        const isFile = async (p: string) => p === '/opt/mosh/bin/mosh-client'
        expect(await findExecutable('mosh-client', { platform: 'other', env: { PATH: '/usr/bin:/opt/mosh/bin/' }, isFile })).toBe('/opt/mosh/bin/mosh-client')
        expect(await findExecutable('mosh-client', { platform: 'other', env: { PATH: '/usr/bin' }, isFile })).toBeNull()
    })

    it('tries PATHEXT on Windows and a case-insensitive Path', async () => {
        const isFile = async (p: string) => p === 'C:\\msys64\\usr\\bin\\mosh-client.EXE'
        expect(await findExecutable('mosh-client', { platform: 'windows', env: { Path: 'C:\\Windows;C:\\msys64\\usr\\bin\\', PATHEXT: '.COM;.EXE' }, isFile }))
            .toBe('C:\\msys64\\usr\\bin\\mosh-client.EXE')
    })

    it('takes a path as it is', async () => {
        const isFile = async (p: string) => p === 'C:\\msys64\\usr\\bin\\mosh-client.exe'
        expect(await findExecutable('C:\\msys64\\usr\\bin\\mosh-client.exe', { platform: 'windows', env: {}, isFile })).toBe('C:\\msys64\\usr\\bin\\mosh-client.exe')
        expect(await findExecutable('/nowhere/mosh-client', { platform: 'other', env: { PATH: '/usr/bin' }, isFile })).toBeNull()
    })
})

describe('SSHMoshSession', () => {
    function create ({ peerAddress = '192.0.2.7' as string|null, clientInstalled = true, output = SERVER_OUTPUT } = {}) {
        const logged: unknown[][] = []
        const log = (...args: unknown[]) => { logged.push(args) }
        const openPty = vi.fn(async (_options: any) => ({
            output$: new Subject<Uint8Array>(),
            events$: new Subject<any>(),
            ack: () => null,
            kill: async () => null,
            resize: async () => null,
            write: async () => null,
        }))
        const services = new Map<any, any>([
            [LogService, { create: () => ({ info: log, warn: log, error: log, debug: log }) }],
            [HostAppService, { platform: Platform.Linux }],
            [ConfigService, { store: { terminal: { useConPTY: false } } }],
            [TranslateService, { instant: (x: string) => x }],
            [Backend, {
                system: { envVars: async () => ({ PATH: '/usr/bin', LANG: 'en_US.UTF-8' }) },
                fs: { stat: async (p: string) => {
                    if (clientInstalled && p === '/usr/bin/mosh-client') {
                        return { isFile: true }
                    }
                    throw new Error('ENOENT')
                } },
                streams: { openPty },
            }],
        ])
        const injector = { get: (token: unknown) => services.get(token) } as any
        const commands: string[] = []
        let refs = 0
        const ssh = {
            ssh: Object.assign(Object.create(russh.AuthenticatedSSHClient.prototype), { client: { peerAddress } }),
            ref: () => { refs++ },
            unref: () => { refs-- },
            openExecChannel: async (command: string) => {
                commands.push(command)
                const data = new Subject<Uint8Array>()
                const closed = new Subject<void>()
                setTimeout(() => {
                    data.next(new TextEncoder().encode(output))
                    closed.next()
                })
                return { data$: data, extendedData$: new Subject(), closed$: closed }
            },
        } as any
        const profile = { options: { host: 'example.test', input: {}, mosh: true } } as any
        const session = new SSHMoshSession(injector, ssh, profile)
        return { session, openPty, commands, logged, refs: () => refs }
    }

    it('starts mosh-client at the address SSH reached, without logging the key', async () => {
        const { session, openPty, commands, logged, refs } = create()
        await session.start({ columns: 100, rows: 40 })
        expect(commands).toHaveLength(1)
        expect(commands[0]).toContain('mosh-server new')
        const options = openPty.mock.calls[0][0]
        expect(options.command).toBe('/usr/bin/mosh-client')
        expect(options.args).toEqual(['192.0.2.7', '60001'])
        expect(options.env.MOSH_KEY).toBe(KEY)
        expect([options.cols, options.rows]).toEqual([100, 40])
        expect(JSON.stringify(logged)).not.toContain(KEY)
        expect(refs()).toBe(0)
        expect(session.open).toBe(true)
    })

    it('falls back to SSH_CONNECTION behind a jump host or proxy', async () => {
        const { session, openPty } = create({ peerAddress: null })
        await session.start({ columns: 80, rows: 24 })
        expect(openPty.mock.calls[0][0].args).toEqual(['10.0.0.9', '60001'])
    })

    it('does not start mosh-server without a mosh-client', async () => {
        const { session, commands } = create({ clientInstalled: false })
        await expect(session.start({ columns: 80, rows: 24 })).rejects.toThrow('mosh-client was not found in PATH.')
        expect(commands).toHaveLength(0)
    })

    it('reports a failed bootstrap', async () => {
        const { session, openPty, refs } = create({ output: 'sh: 1: exec: mosh-server: not found\n' })
        await expect(session.start({ columns: 80, rows: 24 })).rejects.toThrow('mosh-server did not start: {detail}')
        expect(openPty).not.toHaveBeenCalled()
        expect(refs()).toBe(0)
    })
})
