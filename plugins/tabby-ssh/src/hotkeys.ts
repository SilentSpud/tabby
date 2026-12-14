import { Injectable, HotkeyDescription, HotkeyProvider, TranslateService } from 'tabby-core'

/** @hidden */
@Injectable()
export class SSHHotkeyProvider extends HotkeyProvider {
    hotkeys: HotkeyDescription[] = [
        {
            id: 'restart-ssh-session',
            name: this.translate.instant('Restart current SSH session'),
        },
        {
            id: 'launch-winscp',
            name: this.translate.instant('Launch WinSCP for current SSH session'),
        },
        {
            id: 'open-sftp',
            name: this.translate.instant('Open SFTP panel'),
        },
        {
            id: 'scp-upload',
            name: this.translate.instant('Upload files via SCP'),
        },
        {
            id: 'scp-download',
            name: this.translate.instant('Download a file via SCP'),
        },
    ]

    constructor (private translate: TranslateService) { super() }

    async provide (): Promise<HotkeyDescription[]> {
        return this.hotkeys
    }
}
