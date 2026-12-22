import { Backend, Logger } from 'tabby-core'

/** Where the system keychain keeps config sync's secrets */
export const KEYCHAIN_SERVICE = 'tabby-config-sync'

/** A keychain read is an IPC, and on Linux a D-Bus connection that may raise an unlock prompt */
const REFRESH_MS = 30000

/** `prefix-` and a hash of `parts`, so an account name gives away neither the server nor the user */
export async function keychainAccount (prefix: string, parts: string[]): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(parts)))
    return `${prefix}-` + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

export interface KeychainSecretOptions {
    /** Read on each call: tests and platforms swap its APIs after boot */
    backend: Backend
    logger: Logger
    /** What the secret is, for the log */
    label: string
    /** Without sync (the web build) the keychain is left alone */
    available: () => boolean
    /** The server the secret now in use belongs to; empty without one */
    owner: () => string
    account: (owner: string) => Promise<string>
}

/** One secret per server in the system keychain, with the current server's cached */
export class KeychainSecret {
    private value: string|null = null
    private valueOwner = ''
    private readAt = 0
    /** Counts stores: a read that one overtook has the old secret */
    private stores = 0
    private pending: { owner: string, done: Promise<void> }|null = null

    constructor (private options: KeychainSecretOptions) { }

    /** Never another server's secret, before the keychain is read again for this one */
    get (): string|null {
        return this.valueOwner === this.options.owner() ? this.value : null
    }

    /** At most every `REFRESH_MS` for the same server, unless `force` */
    async refresh (force = false): Promise<void> {
        if (!this.options.available()) {
            return
        }
        const owner = this.options.owner()
        if (!force && this.valueOwner === owner && Date.now() - this.readAt < REFRESH_MS) {
            return
        }
        // Callers that overlap share one read, or each would pass the check above
        if (!force && this.pending?.owner === owner) {
            return this.pending.done
        }
        const read = { owner, done: this.read(owner) }
        this.pending = read
        try {
            await read.done
        } finally {
            if (this.pending === read) {
                this.pending = null
            }
        }
    }

    private async read (owner: string): Promise<void> {
        const { stores } = this
        try {
            const value = owner ? await this.options.backend.keychain.get(KEYCHAIN_SERVICE, await this.options.account(owner)) : null
            if (stores !== this.stores) {
                return
            }
            this.value = value
            this.valueOwner = owner
            this.readAt = Date.now()
        } catch (error) {
            this.options.logger.warn(`Could not read the ${this.options.label} from the system keychain:`, error)
        }
    }

    /** Empty deletes it; throws when the keychain fails */
    async store (value: string|null): Promise<void> {
        const owner = this.options.owner()
        if (!owner) {
            throw new Error(`No sync host to keep the ${this.options.label} for`)
        }
        const account = await this.options.account(owner)
        const keychain = this.options.backend.keychain
        if (value) {
            await keychain.set(KEYCHAIN_SERVICE, account, value)
            // Some backends accept a write and keep nothing (no Secret Service, the browser build)
            if (await keychain.get(KEYCHAIN_SERVICE, account) !== value) {
                throw new Error(`The keychain did not keep the ${this.options.label}`)
            }
        } else {
            await keychain.delete(KEYCHAIN_SERVICE, account)
        }
        this.stores++
        this.value = value
        this.valueOwner = owner
        this.readAt = Date.now()
    }

    /** Drops the cached copy even if the keychain kept its own: that one comes back only after a restart */
    forget (): void {
        this.stores++
        this.value = null
        this.valueOwner = this.options.owner()
    }
}
