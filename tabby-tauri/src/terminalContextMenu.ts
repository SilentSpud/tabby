import { Injectable } from '@angular/core'
import { save } from '@tauri-apps/plugin-dialog'
import { Backend, Command, CommandContext, CommandLocation, CommandProvider, NotificationsService, TranslateService } from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'

/** @hidden */
@Injectable({ providedIn: 'root' })
export class TauriExportTerminalContextMenu extends CommandProvider {
    constructor (
        private backend: Backend,
        private notifications: NotificationsService,
        private translate: TranslateService,
    ) {
        super()
    }

    async provide (context: CommandContext): Promise<Command[]> {
        const tab = context.tab
        if (!(tab instanceof BaseTerminalTabComponent)) {
            return []
        }
        return [{
            id: 'electron:export-terminal-to-file',
            group: 'terminal:legacy',
            weight: 1.1,
            label: this.translate.instant('Export to file'),
            locations: [CommandLocation.TabHeaderMenu, CommandLocation.TabBodyMenu],
            run: async () => {
                const frontend = tab.frontend
                if (!frontend) {
                    return
                }
                const filePath = await save({ defaultPath: 'terminal.txt' })
                if (!filePath) {
                    return
                }
                frontend.selectAll()
                const content = frontend.getSelection()
                frontend.clearSelection()
                try {
                    await this.backend.fs.writeFile(filePath, content)
                } catch (error) {
                    this.notifications.error(error.message ?? String(error))
                    return
                }
                this.notifications.info(this.translate.instant('Saved to {path}', { path: filePath }))
            },
        }]
    }
}
