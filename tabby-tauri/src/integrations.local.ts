/**
 * Tauri providers for tabby-terminal and tabby-local (shells, UAC, path drop,
 * export-to-file). Split from `./integrations` so they can be built in before
 * tabby-ssh is ported; `tauriIntegrationsPlugin` imports this one.
 */
import { CommandProvider, definePlugin } from 'tabby-core'
import { TerminalDecorator } from 'tabby-terminal'
import { ShellProvider, UACService } from 'tabby-local'

import { tauriPlugin } from './index'
import { TauriUACService } from './services/uac.service'
import { TauriExportTerminalContextMenu } from './terminalContextMenu'
import { TauriPathDropDecorator } from './pathDrop'
import { TauriShellProvider } from './shells'

export const tauriLocalIntegrationsPlugin = definePlugin({
    id: 'tabby-tauri-local-integrations',
    imports: [tauriPlugin],
    providers: [
        { provide: CommandProvider, useExisting: TauriExportTerminalContextMenu, multi: true },
        { provide: ShellProvider, useClass: TauriShellProvider, multi: true },
        { provide: UACService, useClass: TauriUACService },
        { provide: TerminalDecorator, useClass: TauriPathDropDecorator, multi: true },
    ],
})

export default tauriLocalIntegrationsPlugin
