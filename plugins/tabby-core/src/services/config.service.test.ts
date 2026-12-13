import { describe, expect, it } from 'vitest'
import { ConfigProxy, plainConfig } from './config.service'

function sshDefaults (overrides: Record<string, any> = {}) {
    return {
        type: 'ssh',
        options: {
            host: '',
            port: 22,
            privateKeys: overrides.privateKeys ?? [],
            forwardedPorts: [],
            env: { __nonStructural: true, ...overrides.env },
            algorithms: {
                kex: overrides.kex ?? ['curve25519-sha256', 'diffie-hellman-group14-sha256'],
                cipher: ['aes256-gcm@openssh.com'],
            },
        },
    }
}

const storedProfile = () => ({ type: 'ssh', options: { host: 'example.com', port: 2222 } })

describe('ConfigProxy defaults (Eugeny/tabby#12009)', () => {
    it('does not store array or __nonStructural defaults that were only read', () => {
        const real: any = storedProfile()
        const proxy: any = new ConfigProxy(real, sshDefaults())
        expect(proxy.options.privateKeys).toEqual([])
        expect(proxy.options.algorithms.kex).toEqual(['curve25519-sha256', 'diffie-hellman-group14-sha256'])
        expect(proxy.options.env).toEqual({})
        expect(plainConfig(real)).toEqual(storedProfile())
    })

    it('follows default changes after a read', () => {
        const real: any = storedProfile()
        const proxy: any = new ConfigProxy(real, sshDefaults())
        expect(proxy.options.privateKeys).toEqual([])
        proxy.__setDefaults(sshDefaults({ privateKeys: ['~/.ssh/id_ed25519'], kex: ['mlkem768x25519-sha256'] }))
        expect(proxy.options.privateKeys).toEqual(['~/.ssh/id_ed25519'])
        expect(proxy.options.algorithms.kex).toEqual(['mlkem768x25519-sha256'])
        expect(plainConfig(real)).toEqual(storedProfile())
    })

    it('returns the same copy until it changes, and stores it once changed in place', () => {
        const real: any = storedProfile()
        const proxy: any = new ConfigProxy(real, sshDefaults())
        const keys = proxy.options.privateKeys
        expect(proxy.options.privateKeys).toBe(keys)
        keys.push('~/.ssh/custom')
        proxy.options.env.LANG = 'C'
        expect(plainConfig(real)).toEqual({
            type: 'ssh',
            options: { host: 'example.com', port: 2222, privateKeys: ['~/.ssh/custom'], env: { LANG: 'C' } },
        })
        // A later default change no longer reaches the user's value
        proxy.__setDefaults(sshDefaults({ privateKeys: ['~/.ssh/other'] }))
        expect(proxy.options.privateKeys).toEqual(['~/.ssh/custom'])
    })

    it('stores a changed copy on the next read, before any save', () => {
        const real: any = storedProfile()
        const proxy: any = new ConfigProxy(real, sshDefaults())
        proxy.options.algorithms.kex.splice(1, 1)
        expect(proxy.options.algorithms.kex).toEqual(['curve25519-sha256'])
        expect(real.options.algorithms).toEqual({ kex: ['curve25519-sha256'] })
    })

    it('shares copies between proxies over the same stored object', () => {
        const real: any = storedProfile()
        const keys = (new ConfigProxy(real, sshDefaults()) as any).options.privateKeys
        keys.push('~/.ssh/custom')
        expect((new ConfigProxy(real, sshDefaults()) as any).options.privateKeys).toEqual(['~/.ssh/custom'])
    })

    it('keeps explicit assignments and drops ones equal to the default', () => {
        const real: any = storedProfile()
        const proxy: any = new ConfigProxy(real, sshDefaults())
        proxy.options.forwardedPorts = [{ host: '127.0.0.1', port: 8080 }]
        proxy.options.privateKeys = []
        expect(plainConfig(real).options).toEqual({
            host: 'example.com', port: 2222, forwardedPorts: [{ host: '127.0.0.1', port: 8080 }],
        })
    })

    it('__cleanup drops stored values equal to the defaults, __nonStructural ones included', () => {
        const real: any = { type: 'ssh', options: { host: 'example.com', privateKeys: [], env: {} } }
        const proxy: any = new ConfigProxy(real, sshDefaults())
        proxy.__cleanup()
        expect(plainConfig(real)).toEqual({ options: { host: 'example.com' } })
    })

    it('reads values that are plain and structured-cloneable', () => {
        const proxy: any = new ConfigProxy(storedProfile() as any, sshDefaults())
        expect(structuredClone(proxy.options.privateKeys)).toEqual([])
        expect(structuredClone(proxy.options.env)).toEqual({})
    })

    it('leaves out sections it added while they are empty, keeps stored empty ones', () => {
        const real: any = { terminal: {} }
        const proxy: any = new ConfigProxy(real, { terminal: { fontSize: 14 }, ssh: { agent: { path: '' } } })
        expect(proxy.ssh.agent.path).toBe('')
        expect(plainConfig(real)).toEqual({ terminal: {} })
        proxy.ssh.agent.path = '/tmp/agent'
        expect(plainConfig(real)).toEqual({ terminal: {}, ssh: { agent: { path: '/tmp/agent' } } })
    })
})
