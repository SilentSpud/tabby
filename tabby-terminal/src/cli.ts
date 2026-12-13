import shellQuote from 'shell-quote'
import { Injectable, CLIHandler, CLIEvent, AppService, HostWindowService, TranslateService, LinkConfirmationService, SplitTabComponent } from 'tabby-core'
import { BaseTerminalTabComponent } from './api/baseTerminalTab.component'

@Injectable()
export class TerminalCLIHandler extends CLIHandler {
    firstMatchOnly = true
    priority = 0

    constructor (
        private app: AppService,
        private hostWindow: HostWindowService,
        private linkConfirmation: LinkConfirmationService,
        private translate: TranslateService,
    ) {
        super()
    }

    async handle (event: CLIEvent): Promise<boolean> {
        const op = event.argv._[0]

        if (op === 'paste') {
            let text = event.argv.text!
            if (event.argv.escape!) {
                text = shellQuote.quote([text])
            }

            const message = this.translate.instant(`Paste "{text}"?`, { text })
            if (await this.linkConfirmation.confirm(event, 'paste', message, this.translate.instant('Paste'))) {
                this.handlePaste(text)
            }
            return true
        }

        return false
    }

    private handlePaste (text: string) {
        // Tabs are wrapped in split tabs: paste into the focused pane
        let tab = this.app.activeTab
        if (tab instanceof SplitTabComponent) {
            tab = tab.getFocusedTab() ?? tab.getAllTabs()[0] ?? null
        }
        if (tab instanceof BaseTerminalTabComponent && tab.session) {
            // Not broadcast: the text may come from a tabby:// link, and its confirmation names no tab count
            tab.sendInput(text)
            this.hostWindow.bringToFront()
        }
    }
}
