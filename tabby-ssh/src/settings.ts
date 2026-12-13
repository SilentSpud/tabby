import { Injectable } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'

import { SSHSettingsTab } from './components/sshSettingsTab.component'

/** @hidden */
@Injectable()
export class SSHSettingsTabProvider extends SettingsTabProvider {
    id = 'ssh'
    icon = 'nf-fa-globe'
    title = 'SSH'

    getComponentType (): any {
        return SSHSettingsTab
    }
}
