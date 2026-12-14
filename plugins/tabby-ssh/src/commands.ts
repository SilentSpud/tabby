import { Injectable, CommandProvider, Command, CommandLocation, TranslateService, CommandContext, Platform, HostAppService } from 'tabby-core'


import { SSHTabComponent } from './components/sshTab.component'
import { SSHService } from './services/ssh.service'

/** @hidden */
@Injectable({ providedIn: 'root' })
export class SSHCommandProvider extends CommandProvider {
    constructor (
        private hostApp: HostAppService,
        private ssh: SSHService,
        private translate: TranslateService,
    ) {
        super()
    }

    async provide (context: CommandContext): Promise<Command[]> {
        const tab = context.tab
        if (!tab || !(tab instanceof SSHTabComponent)) {
            return []
        }

        const commands: Command[] = [{
            id: 'ssh:open-sftp-panel',
            group: 'ssh:sftp',
            weight: 10.5,
            label: this.translate.instant('Open SFTP panel'),
            locations: [CommandLocation.TabHeaderMenu, CommandLocation.TabBodyMenu],
            hotkey: 'open-sftp',
            run: async () => tab.openSFTP(),
        }, {
            id: 'ssh:scp-upload',
            group: 'ssh:sftp',
            weight: 10.52,
            label: this.translate.instant('Upload files via SCP'),
            locations: [CommandLocation.TabHeaderMenu, CommandLocation.TabBodyMenu],
            hotkey: 'scp-upload',
            // Not awaited: CommandService runs commands one at a time
            run: async () => { void tab.uploadWithSCP() },
        }, {
            id: 'ssh:scp-download',
            group: 'ssh:sftp',
            weight: 10.53,
            label: this.translate.instant('Download a file via SCP'),
            locations: [CommandLocation.TabHeaderMenu, CommandLocation.TabBodyMenu],
            hotkey: 'scp-download',
            run: async () => { void tab.downloadWithSCP() },
        }, {
            id: 'ssh:restart-session',
            label: this.translate.instant('Restart current SSH session'),
            locations: [],
            hotkey: 'restart-ssh-session',
            run: async () => tab.reconnect(),
        }]
        if (this.hostApp.platform === Platform.Windows && this.ssh.getWinSCPPath()) {
            commands.push({
                id: 'ssh:open-winscp',
                group: 'ssh:sftp',
                weight: 10.51,
                label: this.translate.instant('Launch WinSCP'),
                locations: [CommandLocation.TabHeaderMenu, CommandLocation.TabBodyMenu],
                hotkey: 'launch-winscp',
                run: tab.sshSession ? async () => this.ssh.launchWinSCP(tab.sshSession!) : undefined,
            })
        }
        return commands
    }
}
