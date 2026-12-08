/**
 * Tauri providers for packages that are still on Angular (tabby-terminal,
 * tabby-ssh, tabby-local). Not part of the built-in plugin list yet: add
 * `tauriIntegrationsPlugin` to frontend/src/builtins.ts once those packages
 * are `definePlugin()` modules (ui-terminal / ui-connections workstreams).
 */
import { CommandProvider, definePlugin } from 'tabby-core'
import { SSHProfileImporter, AutoPrivateKeyLocator } from 'tabby-ssh'

import { tauriPlugin } from './index'
import { tauriLocalIntegrationsPlugin } from './integrations.local'
import { TauriEditSFTPContextMenu } from './sftpContextMenu'
import { TauriOpenSSHImporter, TauriPrivateKeyLocator, TauriStaticFileImporter } from './sshImporters'

export const tauriIntegrationsPlugin = definePlugin({
    id: 'tabby-tauri-integrations',
    imports: [tauriPlugin, tauriLocalIntegrationsPlugin],
    providers: [
        { provide: CommandProvider, useExisting: TauriEditSFTPContextMenu, multi: true },
        { provide: SSHProfileImporter, useExisting: TauriOpenSSHImporter, multi: true },
        { provide: SSHProfileImporter, useExisting: TauriStaticFileImporter, multi: true },
        { provide: AutoPrivateKeyLocator, useExisting: TauriPrivateKeyLocator, multi: true },
    ],
})

export default tauriIntegrationsPlugin
