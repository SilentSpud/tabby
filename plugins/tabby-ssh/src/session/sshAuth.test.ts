import { describe, expect, it, vi } from 'vitest'
import { Subject } from 'rxjs'
import * as russh from '../russh'
import { AuthMethod, AuthPlanningContext, KeyboardInteractivePrompt, SSHAuthContext, SSHLogin, addStoredPassword, planAuthMethods } from './sshAuth'

/** An OpenSSH public key line whose blob names `ssh-ed25519` */
function publicKeyLine (): string {
    const name = new TextEncoder().encode('ssh-ed25519')
    const blob = new Uint8Array(4 + name.length + 4 + 32)
    const view = new DataView(blob.buffer)
    view.setUint32(0, name.length)
    blob.set(name, 4)
    view.setUint32(4 + name.length, 32)
    return `ssh-ed25519 ${btoa(String.fromCharCode(...blob))} test`
}

const bytes = (text: string) => new TextEncoder().encode(text)

function planning (options: Record<string, any>, extra: Partial<AuthPlanningContext> = {}) {
    const messages: string[] = []
    const files: Record<string, string> = {}
    const ctx: AuthPlanningContext = {
        profile: { options: { host: 'host.invalid', user: 'me', privateKeys: [], ...options } } as any,
        isWeb: false,
        getAgentConnectionSpec: vi.fn(async () => null),
        retrieveFile: async path => {
            if (!(path in files)) {
                throw new Error('not found')
            }
            return bytes(files[path])
        },
        privateKeyImporters: [],
        emitServiceMessage: msg => messages.push(msg),
        ...extra,
    }
    return { ctx, messages, files }
}

const types = (methods: AuthMethod[]) => methods.map(m => m.type === 'keyboard-interactive' && m.savedPassword ? `k-i(${m.savedPassword})` : m.type)

describe('planAuthMethods', () => {
    it('tries everything without an auth type, with the imported keys when none are configured', async () => {
        const { ctx } = planning({}, {
            privateKeyImporters: [{ getKeys: async () => [['id_ed25519', bytes('key')]] }] as any,
        })
        expect(types(await planAuthMethods(ctx))).toEqual(['none', 'publickey', 'keyboard-interactive', 'prompt-password', 'hostbased'])
        expect(ctx.getAgentConnectionSpec).toHaveBeenCalled()
    })

    it('gives a password profile its password, then keyboard-interactive with it', async () => {
        const { ctx } = planning({ auth: 'password', password: 'secret' })
        expect(types(await planAuthMethods(ctx))).toEqual([
            'none', 'saved-password', 'k-i(secret)', 'keyboard-interactive', 'prompt-password', 'hostbased',
        ])
        expect(ctx.getAgentConnectionSpec).not.toHaveBeenCalled()
    })

    it('loads configured private keys, skipping missing files and public keys', async () => {
        const { ctx, files, messages } = planning({ auth: 'publicKey', privateKeys: ['/keys/%r@%h', '/keys/missing', '/keys/id.pub'] })
        files['/keys/me@host.invalid'] = 'private'
        files['/keys/id.pub'] = publicKeyLine()
        const methods = await planAuthMethods(ctx)
        expect(methods.filter(m => m.type === 'publickey').map(m => m.type === 'publickey' && m.name)).toEqual(['/keys/me@host.invalid'])
        expect(messages.join('\n')).toMatch(/Could not load private key \/keys\/missing/)
        expect(messages.join('\n')).toMatch(/\/keys\/id.pub appears to be a public key/)
    })

    it('offers the selected agent key alone with agentIdentitiesOnly', async () => {
        const { ctx } = planning({ auth: 'agent', agentPublicKey: publicKeyLine(), agentIdentitiesOnly: true, privateKeys: ['/keys/id'] }, {
            getAgentConnectionSpec: async () => ({ kind: 'pageant' }),
        })
        const methods = await planAuthMethods(ctx)
        expect(methods.map(m => m.type === 'agent' ? `agent:${!!m.publicKey}` : m.type)).toEqual(['none', 'agent:true', 'hostbased'])
    })

    it('tries the agent identities of configured keys, then any agent key', async () => {
        const { ctx, files } = planning({ auth: 'agent', privateKeys: ['/keys/id', '/keys/other'] }, {
            getAgentConnectionSpec: async () => ({ kind: 'pageant' }),
        })
        files['/keys/id.pub'] = publicKeyLine()
        const methods = await planAuthMethods(ctx)
        expect(methods.map(m => m.type === 'agent' ? `agent:${!!m.publicKey}` : m.type)).toEqual(['none', 'agent:true', 'agent:false', 'hostbased'])
    })

    it('has no agent in the browser', async () => {
        const { ctx, messages } = planning({ auth: 'agent' }, { isWeb: true })
        expect(types(await planAuthMethods(ctx))).toEqual(['none', 'hostbased'])
        expect(ctx.getAgentConnectionSpec).not.toHaveBeenCalled()
        expect(messages.join('\n')).toMatch(/not available in the browser/)
    })
})

describe('addStoredPassword', () => {
    const profile = (auth?: string) => ({ options: { auth } }) as any

    it('tries the stored password before prompting, and gives it to keyboard-interactive', () => {
        const methods: AuthMethod[] = [{ type: 'none' }, { type: 'keyboard-interactive' }, { type: 'prompt-password' }, { type: 'hostbased' }]
        addStoredPassword(methods, profile(), 'stored')
        expect(types(methods)).toEqual(['none', 'k-i(stored)', 'saved-password', 'prompt-password', 'hostbased'])
    })

    it('adds nothing the plan already has', () => {
        const methods: AuthMethod[] = [{ type: 'saved-password', password: 'stored' }, { type: 'keyboard-interactive', savedPassword: 'stored' }]
        addStoredPassword(methods, profile('password'), 'stored')
        expect(types(methods)).toEqual(['saved-password', 'k-i(stored)'])
    })

    it('leaves a public key profile alone', () => {
        const methods: AuthMethod[] = [{ type: 'none' }]
        addStoredPassword(methods, profile('publicKey'), 'stored')
        expect(types(methods)).toEqual(['none'])
    })
})

/** A fake server: `password` takes `accept` (unless refused), keyboard-interactive asks `rounds` and takes `accept` for each */
function server ({ methods, accept = 'right', rounds = [['Password: ']], refusePassword = false }: { methods: string[], accept?: string, rounds?: string[][], refusePassword?: boolean }) {
    const sent: string[] = []
    let round = 0
    const authenticated = Object.create(russh.AuthenticatedSSHClient.prototype)
    const infoRequest = () => ({
        state: 'infoRequest', name: '', instructions: '',
        prompts: () => rounds[round].map(prompt => ({ prompt, echo: false })),
    })
    const client = {
        authenticateWithPassword: async (_user: string, password: string) => {
            sent.push(`password:${password}`)
            return password === accept && !refusePassword ? authenticated : { remainingMethods: methods }
        },
        startKeyboardInteractiveAuthentication: async () => {
            sent.push('k-i')
            round = 0
            return infoRequest()
        },
        continueKeyboardInteractiveAuthentication: async (answers: string[]) => {
            sent.push(`answers:${answers.join(',')}`)
            if (answers.some(a => a !== accept)) {
                return { state: 'failure', remainingMethods: methods }
            }
            return ++round < rounds.length ? infoRequest() : authenticated
        },
    } as unknown as russh.SSHClient
    return { client, sent, authenticated }
}

function login (client: russh.SSHClient, methods: AuthMethod[], serverMethods: string[], rules: Record<string, string> = {}) {
    const messages: string[] = []
    const prompts = new Subject<KeyboardInteractivePrompt>()
    const fired = new Set<string>()
    const ctx: SSHAuthContext = {
        profile: { type: 'ssh', options: { host: 'host.invalid', user: 'me' } } as any,
        username: 'me',
        methods,
        passwordStorage: { loadPassword: async () => null } as any,
        modals: { open: () => ({ result: Promise.resolve(null) }) } as any,
        translate: { instant: (x: string, params?: Record<string, string>) => x.replace('{rule}', params?.rule ?? '') } as any,
        secondaryVerification: {
            createSession: () => ({
                find: (text: string) => text in rules && !fired.has(text) ? text : null,
                markFired: (rule: string) => fired.add(rule),
            }),
            answer: async (rule: string) => ({ value: rules[rule] }),
            displayName: (rule: string) => rule,
        } as any,
        willDestroy$: new Subject<void>(),
        isDisconnected: () => false,
        assertNotDestroyed: () => null,
        emitServiceMessage: msg => messages.push(msg),
        emitKeyboardInteractivePrompt: prompt => prompts.next(prompt),
        loadPrivateKey: async () => { throw new Error('no keys here') },
        rememberPassword: () => null,
    }
    return { run: () => new SSHLogin(client, ctx, { remainingMethods: serverMethods }).run(), messages, prompts }
}

describe('SSHLogin', () => {
    it('tries keyboard-interactive before the password when the server takes both', async () => {
        const { client, sent, authenticated } = server({ methods: ['password', 'keyboard-interactive'] })
        const { run } = login(client, [{ type: 'saved-password', password: 'right' }, { type: 'keyboard-interactive', savedPassword: 'right' }], ['password', 'keyboard-interactive'])
        expect(await run()).toBe(authenticated)
        expect(sent).toEqual(['k-i', 'answers:right'])
    })

    it('retries a rejected password over keyboard-interactive, answering with it once', async () => {
        const { client, sent, authenticated } = server({ methods: ['keyboard-interactive'], rounds: [['Password: '], ['Verification code: ']], refusePassword: true })
        const { run, messages } = login(client, [{ type: 'saved-password', password: 'right' }], ['password'], { 'Verification code: ': 'right' })
        expect(await run()).toBe(authenticated)
        expect(sent).toEqual(['password:right', 'k-i', 'answers:right', 'answers:right'])
        expect(messages).toContain('Password rejected, trying keyboard-interactive')
        expect(messages).toContain('Password: (the password sent above)')
        expect(messages).toContain('Verification code: (answered by the rule "Verification code: ")')
    })

    it('asks when the saved password would be sent a second time', async () => {
        const { client, sent, authenticated } = server({ methods: ['keyboard-interactive'], rounds: [['Password: '], ['Password: ']] })
        const { run, prompts } = login(client, [{ type: 'keyboard-interactive', savedPassword: 'right' }], ['keyboard-interactive'])
        const asked: KeyboardInteractivePrompt[] = []
        prompts.subscribe(prompt => {
            asked.push(prompt)
            // Prefilled, but left to the user
            expect(prompt.responses).toEqual(['right'])
            prompt.respond()
        })
        expect(await run()).toBe(authenticated)
        expect(asked).toHaveLength(1)
        expect(sent).toEqual(['k-i', 'answers:right', 'answers:right'])
    })

    it('gives up once the user rejects the prompt and nothing else is left', async () => {
        const { client, sent } = server({ methods: ['keyboard-interactive'] })
        const { run, prompts } = login(client, [{ type: 'keyboard-interactive' }], ['keyboard-interactive'])
        prompts.subscribe(prompt => prompt.reject())
        expect(await run()).toBeNull()
        expect(sent).toEqual(['k-i'])
    })

    it('moves on from a key that fails to load', async () => {
        const { client, authenticated } = server({ methods: ['publickey', 'password'] })
        const { run, messages } = login(client, [{ type: 'publickey', name: 'id', contents: new Uint8Array() }, { type: 'saved-password', password: 'right' }], ['publickey', 'password'])
        expect(await run()).toBe(authenticated)
        expect(messages.join('\n')).toMatch(/Failed to load private key id: Error: no keys here/)
    })
})
