import { ConfigService, Injectable, NewTabParameters, PartialProfile, Profile, TranslateService, QuickConnectProfileProvider, _ } from 'tabby-core'
import { WebSocketProfile } from './api'
import { WebSocketProfileSettingsComponent } from './components/webSocketProfileSettings.component'
import { WebSocketTabComponent } from './components/webSocketTab.component'
import { WebSocketCredentialService } from './credentials'
import { describeWebSocketUrl, isWebSocketUrl } from './url'

@Injectable({ providedIn: 'root' })
export class WebSocketProfilesService extends QuickConnectProfileProvider<WebSocketProfile> {
    id = 'websocket'
    name = 'WebSocket'
    newProfileTitle = _('New WebSocket Connection')
    supportsQuickConnect = true
    quickConnectSchemes = ['ws', 'wss']
    settingsComponent = WebSocketProfileSettingsComponent
    configDefaults = {
        options: {
            url: '',
            mode: 'raw',
            subprotocol: null,
            inputFrames: 'text',
            auth: 'none',
            authParam: 'token',
            headers: null,
            acceptInvalidCertificates: false,
            pingInterval: 30,
            // The far end is normally a PTY, which echoes and expects raw keys
            inputMode: null,
            outputMode: null,
            inputNewlines: null,
            outputNewlines: null,
            scripts: [],
            input: { backspace: 'backspace' },
        },
        clearServiceMessagesOnConnect: false,
    }

    constructor (
        private translate: TranslateService,
        private credentials: WebSocketCredentialService,
        private config: ConfigService,
    ) { super() }

    async getBuiltinProfiles (): Promise<PartialProfile<WebSocketProfile>[]> {
        return [
            {
                id: 'websocket:template',
                type: 'websocket',
                name: this.translate.instant('WebSocket terminal'),
                icon: 'nf nf-md-web',
                options: { url: 'ws://', mode: 'raw' },
                isBuiltin: true,
                isTemplate: true,
            },
            {
                id: 'websocket:ttyd-template',
                type: 'websocket',
                name: this.translate.instant('ttyd'),
                icon: 'nf nf-md-web',
                options: { url: 'ws://localhost:7681/ws', mode: 'ttyd' },
                isBuiltin: true,
                isTemplate: true,
            },
            {
                id: 'websocket:k8s-template',
                type: 'websocket',
                name: this.translate.instant('Kubernetes exec'),
                icon: 'nf nf-md-kubernetes',
                options: {
                    url: 'wss://kubernetes:6443/api/v1/namespaces/default/pods/POD/exec?command=sh&stdin=true&stdout=true&tty=true',
                    mode: 'k8s',
                },
                isBuiltin: true,
                isTemplate: true,
            },
        ]
    }

    async getNewTabParameters (profile: WebSocketProfile): Promise<NewTabParameters<WebSocketTabComponent>> {
        return {
            type: WebSocketTabComponent,
            inputs: { profile },
        }
    }

    getSuggestedName (profile: WebSocketProfile): string|null {
        return this.getDescription(profile) || null
    }

    getDescription (profile: PartialProfile<WebSocketProfile>): string {
        return profile.options?.url ? describeWebSocketUrl(profile.options.url) : ''
    }

    quickConnect (query: string): PartialProfile<WebSocketProfile>|null {
        if (!isWebSocketUrl(query)) {
            return null
        }
        const url = query.trim()
        return {
            name: describeWebSocketUrl(url),
            type: 'websocket',
            options: { url },
        }
    }

    intoQuickConnectString (profile: WebSocketProfile): string|null {
        return profile.options.url || null
    }

    deleteProfile (profile: WebSocketProfile): void {
        const key = describeWebSocketUrl(profile.options.url ?? '')
        // Credentials are keyed by URL and shared. Deferred: the profiles going in this delete leave the config first
        queueMicrotask(() => {
            const shared = (this.config.store.profiles as PartialProfile<Profile>[] ?? []).some(p =>
                p.id !== profile.id && p.type === 'websocket' && describeWebSocketUrl(p.options?.url ?? '') === key)
            if (!shared) {
                this.credentials.delete(profile.options.url).catch(() => null)
            }
        })
    }
}
