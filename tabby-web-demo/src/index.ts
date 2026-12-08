import { AppService, CommandProvider, ProfileProvider, definePlugin } from 'tabby-core'

import { DemoTerminalTabComponent } from './components/terminalTab.component'
import { DemoProfilesService } from './profiles'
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
        app.ready$.subscribe(() => {
            app.openNewTab({ type: DemoTerminalTabComponent })
        })
    },
})
