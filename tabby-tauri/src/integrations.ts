/**
 * Tauri providers for the built-in tabby-ssh, tabby-terminal and tabby-local
 * (SSH importers, private key locator, SFTP "edit locally", and
 * `./integrations.local`). Kept out of `tauriPlugin` so the platform plugin
 * only needs tabby-core; the frontend loads this as `tabby-tauri/integrations`
 * next to it (frontend/src/entry.tsx).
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
