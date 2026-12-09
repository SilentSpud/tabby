/**
 * Tauri providers for tabby-ssh (SSH importers, private key locator, SFTP
 * "edit locally"), plus the tabby-terminal / tabby-local ones from
 * `./integrations.local`. frontend/src/entry.tsx loads it as a platform extra
 * so tabby-tauri's own index does not import those packages.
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
