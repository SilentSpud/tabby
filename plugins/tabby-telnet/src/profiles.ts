import { HostAppService, Injectable, NewTabParameters, PartialProfile, Platform, TranslateService, QuickConnectProfileProvider, _ } from 'tabby-core'
import { TelnetProfileSettingsComponent } from './components/telnetProfileSettings.component'
import { TelnetTabComponent } from './components/telnetTab.component'
import { examplePipePath, TelnetProfile } from './session'


@Injectable({ providedIn: 'root' })
export class TelnetProfilesService extends QuickConnectProfileProvider<TelnetProfile> {
    id = 'telnet'
    name = 'Telnet'
    newProfileTitle = _('New Telnet Connection')
    supportsQuickConnect = true
    settingsComponent = TelnetProfileSettingsComponent
    configDefaults = {
        options: {
            host: null,
            port: 23,
            transport: 'tcp',
            pipePath: null,
            inputMode: 'local-echo',
            outputMode: null,
            inputNewlines: null,
            outputNewlines: 'crlf',
            scripts: [],
            input: { backspace: 'backspace' },
        },
        clearServiceMessagesOnConnect: false,
    }

    constructor (
        private translate: TranslateService,
        private hostApp: HostAppService,
    ) { super() }

    async getBuiltinProfiles (): Promise<PartialProfile<TelnetProfile>[]> {
        const profiles: PartialProfile<TelnetProfile>[] = [
            {
                id: `telnet:template`,
                type: 'telnet',
                name: this.translate.instant('Telnet Connection'),
                icon: 'nf nf-fa-network_wired',
                options: {
                    host: '',
                    port: 23,
                    inputMode: 'readline',
                    outputMode: null,
                    inputNewlines: null,
                    outputNewlines: 'crlf',
                },
                isBuiltin: true,
                isTemplate: true,
            },
            {
                id: `socket:template`,
                type: 'telnet',
                name: this.translate.instant('Raw socket connection'),
                icon: 'nf nf-fa-network_wired',
                options: {
                    host: '',
                    port: 1234,
                },
                isBuiltin: true,
                isTemplate: true,
            },
        ]
        // The web backend has no local pipes to reach
        if (this.hostApp.platform !== Platform.Web) {
            profiles.push({
                id: `pipe:template`,
                type: 'telnet',
                name: this.translate.instant('Named pipe / Unix socket'),
                icon: 'nf nf-fa-network_wired',
                options: {
                    transport: 'pipe',
                    pipePath: examplePipePath(this.hostApp.platform),
                },
                isBuiltin: true,
                isTemplate: true,
            })
        }
        return profiles
    }

    async getNewTabParameters (profile: TelnetProfile): Promise<NewTabParameters<TelnetTabComponent>> {
        return {
            type: TelnetTabComponent,
            inputs: { profile },
        }
    }

    getSuggestedName (profile: TelnetProfile): string|null {
        return this.getDescription(profile) || null
    }

    getDescription (profile: TelnetProfile): string {
        if (profile.options.transport === 'pipe') {
            return profile.options.pipePath ?? ''
        }
        return profile.options.host ? `${profile.options.host}:${profile.options.port}` : ''
    }

    quickConnect (query: string): PartialProfile<TelnetProfile> {
        let host = query
        let port = 23
        if (host.includes('[')) {
            port = parseInt(host.split(']')[1].substring(1))
            host = host.split(']')[0].substring(1)
        } else if (host.includes(':')) {
            port = parseInt(host.split(/:/g)[1])
            host = host.split(':')[0]
        }

        return {
            name: query,
            type: 'telnet',
            options: {
                host,
                port,
                inputMode: 'readline',
                outputNewlines: 'crlf',
            },
        }
    }

    intoQuickConnectString (profile: TelnetProfile): string | null {
        if (profile.options.transport === 'pipe') {
            return null
        }
        let s = profile.options.host
        if (profile.options.port !== 23) {
            s = `${s}:${profile.options.port}`
        }
        return s
    }
}
