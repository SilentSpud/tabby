import { ConfigService, Injectable, NotificationsService, TranslateService } from 'tabby-core'
import { TerminalDecorator } from '../../api/decorator'
import { BaseTerminalTabComponent } from '../../api/baseTerminalTab.component'
import { XTermFrontend } from '../../frontends/xtermFrontend'
import { Highlighter } from './highlighter'
import { HighlightConfig, compileRules, compileTableRules, isTableRule } from './rules'
import { HighlightRulesService } from '../../services/highlightRules.service'

/** @hidden */
@Injectable()
export class HighlightDecorator extends TerminalDecorator {
    private highlighters = new Map<BaseTerminalTabComponent<any>, Highlighter>()

    constructor (
        private config: ConfigService,
        private notifications: NotificationsService,
        private translate: TranslateService,
        private rulesService: HighlightRulesService,
    ) {
        super()
    }

    attach (tab: BaseTerminalTabComponent<any>): void {
        if (!(tab.frontend instanceof XTermFrontend)) {
            return
        }
        const highlighter = new Highlighter(tab.frontend.xterm, rule => {
            const source = this.settings().rules[rule.index]
            const pattern = !source ? '' : isTableRule(source) ? source.column : source.pattern
            this.notifications.error(this.translate.instant('A highlighting rule was too slow and was turned off for this tab'), pattern)
        })
        this.highlighters.set(tab, highlighter)

        let applied = ''
        const apply = () => {
            const settings = this.settings()
            const rules = settings.enabled ? compileRules(settings.rules, tab.profile.id) : []
            const tableRules = settings.enabled ? compileTableRules(settings.rules, tab.profile.id) : []
            // Config changes elsewhere shouldn't drop and rescan the decorations
            const key = JSON.stringify([
                rules.map(r => [r.index, r.regex.source, r.regex.flags, r.foreground, r.background]),
                tableRules.map(r => [r.index, r.source]),
                settings.alternateScreen,
            ])
            if (key !== applied) {
                applied = key
                highlighter.setRules(rules, settings.alternateScreen, tableRules)
            }
        }
        apply()
        this.subscribeUntilDetached(tab, this.config.changed$.subscribe(apply))
        this.subscribeUntilDetached(tab, this.rulesService.changed$.subscribe(apply))
    }

    detach (tab: BaseTerminalTabComponent<any>): void {
        this.highlighters.get(tab)?.dispose()
        this.highlighters.delete(tab)
        super.detach(tab)
    }

    private settings (): HighlightConfig {
        const settings = this.config.store.terminal.highlight
        return {
            enabled: settings?.enabled ?? true,
            alternateScreen: settings?.alternateScreen ?? true,
            rules: this.rulesService.rules,
        }
    }
}
