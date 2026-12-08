import { Injectable, CommandProvider, ProfilesService, Command, CommandLocation } from 'tabby-core'
import plusIcon from './icons/plus.svg?raw'
import { DEMO_PROFILE } from './profiles'

/** @hidden */
@Injectable({ providedIn: 'root' })
export class DemoCommandProvider extends CommandProvider {
    constructor (
        private profiles: ProfilesService,
    ) {
        super()
    }

    async provide (): Promise<Command[]> {
        return [{
            id: 'web-demo:new-terminal',
            icon: plusIcon,
            label: 'New demo terminal',
            locations: [CommandLocation.LeftToolbar, CommandLocation.StartPage],
            run: async () => {
                await this.profiles.openNewTabForProfile(DEMO_PROFILE)
            },
        }]
    }
}
