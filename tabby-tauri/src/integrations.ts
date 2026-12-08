/**
 * Tauri providers for packages that are still on Angular (tabby-terminal,
 * tabby-ssh, tabby-local). Not part of the built-in plugin list yet: add
 * `tauriIntegrationsPlugin` to frontend/src/builtins.ts once those packages
 * are `definePlugin()` modules (ui-terminal / ui-connections workstreams).
 */
import { CommandProvider, definePlugin } from 'tabby-core'
import { TerminalDecorator } from 'tabby-terminal'
import { SSHProfileImporter, AutoPrivateKeyLocator } from 'tabby-ssh'
import { ShellProvider, UACService } from 'tabby-local'

import { tauriPlugin } from './index'
import { TauriUACService } from './services/uac.service'
import { TauriEditSFTPContextMenu } from './sftpContextMenu'
import { TauriExportTerminalContextMenu } from './terminalContextMenu'
import { TauriOpenSSHImporter, TauriPrivateKeyLocator, TauriStaticFileImporter } from './sshImporters'
import { TauriPathDropDecorator } from './pathDrop'
import { TauriShellProvider } from './shells'

export const tauriIntegrationsPlugin = definePlugin({
    id: 'tabby-tauri-integrations',
    imports: [tauriPlugin],
    providers: [
        { provide: CommandProvider, useExisting: TauriEditSFTPContextMenu, multi: true },
        { provide: CommandProvider, useExisting: TauriExportTerminalContextMenu, multi: true },
        { provide: SSHProfileImporter, useExisting: TauriOpenSSHImporter, multi: true },
        { provide: SSHProfileImporter, useExisting: TauriStaticFileImporter, multi: true },
        { provide: AutoPrivateKeyLocator, useExisting: TauriPrivateKeyLocator, multi: true },
        { provide: ShellProvider, useClass: TauriShellProvider, multi: true },
        { provide: UACService, useClass: TauriUACService },
        { provide: TerminalDecorator, useClass: TauriPathDropDecorator, multi: true },
    ],
})

export default tauriIntegrationsPlugin
