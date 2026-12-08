import { AppService, CommandProvider, ProfileProvider, ProfilesService, definePlugin } from 'tabby-core'

import { DemoTerminalTabComponent } from './components/terminalTab.component'
import { DEMO_PROFILE, DemoProfilesService } from './profiles'
import { DemoCommandProvider } from './commands'

export { DemoTerminalTabComponent }

/** The tabby.sh website demo: a terminal on a v86 Linux VM running in the page */
export default definePlugin({
    id: 'tabby-web-demo',
    providers: [
        { provide: ProfileProvider, useClass: DemoProfilesService, multi: true },
        { provide: CommandProvider, useExisting: DemoCommandProvider, multi: true },
    ],
    bootstrap (injector) {
        const app = injector.get(AppService)
        const profiles = injector.get(ProfilesService)
        app.ready$.subscribe(() => {
            // through the profile, so the terminal tab gets its (default-filled) profile input
            profiles.openNewTabForProfile(DEMO_PROFILE)
        })
    },
})
