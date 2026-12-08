import { Injectable, ProfileProvider, NewTabParameters, Profile, PartialProfile } from 'tabby-core'
import { DemoTerminalTabComponent } from './components/terminalTab.component'

export const DEMO_PROFILE: PartialProfile<Profile> = {
    id: 'demo',
    type: 'demo',
    name: 'Demo VM terminal',
    icon: 'fas fa-microchip',
    isBuiltin: true,
}

@Injectable({ providedIn: 'root' })
export class DemoProfilesService extends ProfileProvider<Profile> {
    id = 'demo'
    name = 'Demo'
    configDefaults = { options: {} }

    async getBuiltinProfiles (): Promise<PartialProfile<Profile>[]> {
        return [DEMO_PROFILE]
    }

    async getNewTabParameters (profile: Profile): Promise<NewTabParameters<DemoTerminalTabComponent>> {
        return {
            type: DemoTerminalTabComponent,
            inputs: { profile },
        }
    }

    getDescription (_profile: Profile): string {
        return ''
    }
}
