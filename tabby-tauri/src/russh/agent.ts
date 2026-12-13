import { Observable, Subject } from 'rxjs'
import { call } from './backend'
import { Destructible } from './helpers'
import { StreamReceiver } from './stream'
import { PublicKeyInfo, SshPublicKey } from './keys'

export type AgentConnectionSpec = {
    kind: 'pageant'
} | {
    kind: 'named-pipe'
    path: string
} | {
    kind: 'unix-socket'
    path: string
}

let pageantRunning = false

/**
 * Synchronous like npm russh's, so it answers from a cache that `refreshPageantRunning()`
 * fills (done once at load). Always false outside Windows.
 */
export function isPageantRunning (): boolean {
    return pageantRunning
}

export async function refreshPageantRunning (): Promise<boolean> {
    pageantRunning = await call<boolean>('ssh_is_pageant_running')
    return pageantRunning
}

/** Extra: a key the agent holds */
export interface AgentIdentity {
    comment: string
    publicKey: SshPublicKey
}

/** Extra: lists the agent's keys. Read-only: never asks the agent to sign */
export async function listAgentIdentities (spec: AgentConnectionSpec): Promise<AgentIdentity[]> {
    const identities = await call<{ comment: string, publicKey: PublicKeyInfo }[]>('ssh_agent_identities', { agent: spec })
    return identities.map(i => ({ comment: i.comment, publicKey: new SshPublicKey(i.publicKey) }))
}

/** A raw connection to the local SSH agent (used for agent forwarding). */
export class SSHAgentStream extends Destructible {
    data$: Observable<Uint8Array>
    private data = new Subject<Uint8Array>()
    private stream!: StreamReceiver

    private constructor () {
        super()
        this.data$ = this.data.asObservable()
    }

    protected destruct (): void {
        super.destruct()
        this.data.complete()
    }

    async write (data: Uint8Array): Promise<void> {
        this.assertNotDestructed()
        await this.stream.write(data)
    }

    async close (): Promise<void> {
        this.assertNotDestructed()
        await this.stream.close()
        this.destruct()
    }

    static async connect (spec: AgentConnectionSpec): Promise<SSHAgentStream> {
        const agent = new SSHAgentStream()
        agent.stream = new StreamReceiver({
            data: d => agent.data.next(d),
            extendedData: () => null,
            eof: () => null,
            exit: () => null,
            error: () => null,
            closed: () => agent.destruct(),
        })
        const { id } = await call<{ id: number }>('ssh_agent_connect', {
            agent: spec,
            onData: agent.stream.onData,
            onEvent: agent.stream.onEvent,
        })
        agent.stream.attach(id)
        return agent
    }
}
