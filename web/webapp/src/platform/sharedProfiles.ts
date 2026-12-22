/** The connection profiles the server's administrators share with this person's roles, as the app lists them */
import { Inject, Injectable, SharedProfileSource } from 'tabby-core'
import type { PartialProfile, Profile } from 'tabby-core'
import { WEB_CONNECTOR, type SharedProfile, type WebConnector } from './connector'

const TIMEOUT = 5000

/** What the forms give a new profile of the type */
const ICONS: Record<string, string> = { ssh: 'nf nf-fa-desktop', telnet: 'nf nf-fa-network_wired', websocket: 'nf nf-md-web' }

/** What the form for the type starts with, where the app's own default suits a stored profile less */
const DEFAULTS: Record<string, object> = {
    // Empty: the app asks, as nobody else's login is this person's
    ssh: { user: '' },
    telnet: { inputMode: 'readline', outputNewlines: 'crlf' },
}

/** @hidden */
@Injectable()
export class WebSharedProfiles extends SharedProfileSource {
    private loaded: Promise<SharedProfile[]>|null = null

    constructor (@Inject(WEB_CONNECTOR) private connector: WebConnector) { super() }

    async getSharedProfiles (): Promise<PartialProfile<Profile>[]> {
        // Copies: the profile lists write to what they get
        return structuredClone(await this.load()).map(({ id, type, name, options }) => ({
            id, type, name, icon: ICONS[type], options: { ...DEFAULTS[type], ...options },
        }))
    }

    /** Once per page load; a failure is tried again the next time the profiles are listed */
    private load (): Promise<SharedProfile[]> {
        if (!this.loaded) {
            const loaded = this.fetch()
            this.loaded = loaded
            loaded.catch(() => { this.loaded = null })
        }
        return this.loaded
    }

    private async fetch (): Promise<SharedProfile[]> {
        let timer: ReturnType<typeof setTimeout>|undefined
        // The user's own profiles are listed together with these and must not wait for a stuck request
        const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('The server did not answer in time')), TIMEOUT)
        })
        try {
            return await Promise.race([this.connector.getSharedProfiles!(), timeout])
        } finally {
            clearTimeout(timer)
        }
    }
}
