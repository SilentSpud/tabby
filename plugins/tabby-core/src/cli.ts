import { Injectable } from './di'
import { HostAppService } from './api/hostApp'
import { CLIHandler, CLIEvent } from './api/cli'
import { HostWindowService } from './api/hostWindow'
import { QuickConnectProfileProvider } from './api/profileProvider'
import type { PartialProfile, Profile } from './api/profileProvider'
import { ProfilesService } from './services/profiles.service'
import { LinkConfirmationService } from './services/linkConfirmation.service'
import { TranslateService } from './ui/i18n'

@Injectable()
export class ProfileCLIHandler extends CLIHandler {
    firstMatchOnly = true
    priority = 0

    constructor (
        private profiles: ProfilesService,
        private hostWindow: HostWindowService,
        private linkConfirmation: LinkConfirmationService,
        private translate: TranslateService,
    ) {
        super()
    }

    async handle (event: CLIEvent): Promise<boolean> {
        const op = event.argv._[0]

        // A link must not open profiles or connect anywhere a web page likes without asking
        if (op === 'profile') {
            await this.handleOpenProfile(event, event.argv.profileName!)
            return true
        }
        if (op === 'recent') {
            await this.handleOpenRecentProfile(event, event.argv.profileNumber!)
            return true
        }
        if (op === 'quickConnect') {
            const profile = this.parseQuickConnect(event.argv.providerId!, event.argv.query!)
            // Named by its type: a claimed URL scheme can route the query away from the link's provider
            if (profile && await this.confirm(event, 'quickConnect', `${profile.type}: ${event.argv.query}`)) {
                this.profiles.openNewTabForProfile(profile)
                this.hostWindow.bringToFront()
            }
            return true
        }
        return false
    }

    private confirm (event: CLIEvent, action: 'profile'|'recent'|'quickConnect', target: string): Promise<boolean> {
        return this.linkConfirmation.confirm(
            event,
            action,
            this.translate.instant('A tabby:// link wants to open "{target}". Continue?', { target }),
            this.translate.instant('Open'),
        )
    }

    private async handleOpenProfile (event: CLIEvent, profileName: string) {
        const profile = (await this.profiles.getProfiles()).find(x => x.name === profileName)
        if (!profile) {
            console.error('Requested profile', profileName, 'not found')
            return
        }
        if (!await this.confirm(event, 'profile', profile.name)) {
            return
        }
        this.profiles.openNewTabForProfile(profile)
        this.hostWindow.bringToFront()
    }

    private async handleOpenRecentProfile (event: CLIEvent, profileNumber: number) {
        const profiles = this.profiles.getRecentProfiles()
        const profile = profiles[profileNumber]
        if (!profile) {
            return
        }
        if (!await this.confirm(event, 'recent', profile.name)) {
            return
        }
        this.profiles.openNewTabForProfile(profile)
        this.hostWindow.bringToFront()
    }

    private parseQuickConnect (providerId: string, query: string): PartialProfile<Profile>|null {
        const quickConnectProviders = this.profiles.getProviders()
            .filter((x): x is QuickConnectProfileProvider<any> => x instanceof QuickConnectProfileProvider)
        const provider = quickConnectProviders.find(x => x.id === providerId)
        if(!provider) {
            const available = quickConnectProviders.map(x => x.id).join(', ')
            console.error(`Requested provider "${providerId}" not found. Available providers: ${available}`)
            return null
        }
        const profile = this.profiles.quickConnectWith(provider, query)
        if(!profile) {
            console.error(`Could not parse quick connect query "${query}"`)
        }
        return profile
    }
}

@Injectable()
export class LastCLIHandler extends CLIHandler {
    firstMatchOnly = true
    priority = -999

    constructor (private hostApp: HostAppService) {
        super()
    }

    async handle (event: CLIEvent): Promise<boolean> {
        if (event.secondInstance) {
            this.hostApp.newWindow()
            return true
        }
        return false
    }
}
