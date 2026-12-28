import { Injectable, ConfigService } from 'tabby-core'

export interface KnownHostSelector {
    host: string
    port: number
    type: string
}

export interface KnownHost extends KnownHostSelector {
    digest: string
}

/** The remembered server keys, kept in `ssh.knownHosts` in the config. */
@Injectable({ providedIn: 'root' })
export class SSHKnownHostsService {
    constructor (
        private config: ConfigService,
    ) { }

    /** The remembered key for this host, port and key type. */
    getFor (selector: KnownHostSelector): KnownHost|null {
        return this.config.store.ssh.knownHosts.find(x => x.host === selector.host && x.port === selector.port && x.type === selector.type) ?? null
    }

    /**
     * Keys remembered for the same host and port under other key types. A server that suddenly
     * offers a key of another type is as suspicious as a changed key: a man in the middle picks
     * whichever type has no remembered key.
     */
    getOtherTypesFor (selector: KnownHostSelector): KnownHost[] {
        return this.config.store.ssh.knownHosts.filter(x => x.host === selector.host && x.port === selector.port && x.type !== selector.type)
    }

    /**
     * The remembered keys that `digest` contradicts: the key of the same type if it differs or,
     * if no key of this type is known, the keys of other types.
     */
    getContradictedKeys (selector: KnownHostSelector, digest: string): KnownHost[] {
        const known = this.getFor(selector)
        if (known) {
            return known.digest !== digest ? [known] : []
        }
        return this.getOtherTypesFor(selector)
    }

    /** Remembers `digest` for the selector, replacing an earlier one. */
    async store (selector: KnownHostSelector, digest: string): Promise<void> {
        const existing = this.getFor(selector)
        if (existing) {
            existing.digest = digest
        } else {
            this.config.store.ssh.knownHosts.push({ ...selector, digest })
        }
        this.config.save()
    }
}
