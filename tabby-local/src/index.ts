/**
 * tabby-local: local shell tabs, shell/profile providers, CLI handlers, as a
 * `definePlugin()` module (was the Angular `LocalTerminalModule`).
 */
import corePlugin, { TabRecoveryProvider, ConfigProvider, HotkeyProvider, CLIHandler, ProfileProvider, CommandProvider, definePlugin } from 'tabby-core'
import terminalPlugin from 'tabby-terminal'
import { SettingsTabProvider } from 'tabby-settings'

import { TerminalTabComponent } from './components/terminalTab.component'
import { TerminalService } from './services/terminal.service'
import { RecoveryProvider } from './recoveryProvider'
import { ShellSettingsTabProvider } from './settings'
import { TerminalConfigProvider } from './config'
import { LocalTerminalHotkeyProvider } from './hotkeys'
import { AutoOpenTabCLIHandler, OpenPathCLIHandler, TerminalCLIHandler } from './cli'
import { LocalProfilesService } from './profiles'
import { LocalCommandProvider } from './commands'
import { EnvironmentEditor } from './components/environmentEditor.component'
import { CommandLineEditor } from './components/commandLineEditor.component'
import { LocalProfileSettings } from './components/localProfileSettings.component'

export const localPlugin = definePlugin({
    id: 'tabby-local',
    imports: [corePlugin, terminalPlugin],
    providers: [
        { provide: SettingsTabProvider, useClass: ShellSettingsTabProvider, multi: true },

        { provide: CommandProvider, useExisting: LocalCommandProvider, multi: true },
        { provide: TabRecoveryProvider, useClass: RecoveryProvider, multi: true },
        { provide: ConfigProvider, useClass: TerminalConfigProvider, multi: true },
        { provide: HotkeyProvider, useClass: LocalTerminalHotkeyProvider, multi: true },

        { provide: ProfileProvider, useExisting: LocalProfilesService, multi: true },

        { provide: CLIHandler, useClass: TerminalCLIHandler, multi: true },
        { provide: CLIHandler, useClass: OpenPathCLIHandler, multi: true },
        { provide: CLIHandler, useClass: AutoOpenTabCLIHandler, multi: true },
    ],
})

export default localPlugin

export { TerminalTabComponent }
export { TerminalService }
export { LocalProfilesService }
export { EnvironmentEditor, EnvironmentEditor as EnvironmentEditorComponent }
export { CommandLineEditor, CommandLineEditor as CommandLineEditorComponent }
export { LocalProfileSettings, LocalProfileSettings as LocalProfileSettingsComponent }
export * from './api'
