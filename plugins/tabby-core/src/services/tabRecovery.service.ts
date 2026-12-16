import { Injectable, Inject } from '../di'
import { TabRecoveryProvider, RecoveryToken } from '../api/tabRecovery'
import { BaseTabComponent, GetRecoveryTokenOptions } from '../components/baseTab.component'
import { Logger, LogService } from './log.service'
import { ConfigService } from './config.service'
import { NewTabParameters } from './tabs.service'
import { ProfileStartupService } from './profileStartup.service'

/** @hidden */
@Injectable({ providedIn: 'root' })
export class TabRecoveryService {
    logger: Logger
    enabled = false

    private constructor (
        @Inject(TabRecoveryProvider) private tabRecoveryProviders: TabRecoveryProvider<BaseTabComponent>[]|null,
        private config: ConfigService,
        private startup: ProfileStartupService,
        log: LogService,
    ) {
        this.logger = log.create('tabRecovery')
    }

    async saveTabs (tabs: BaseTabComponent[]): Promise<void> {
        if (!this.enabled || !this.config.store.recoverTabs) {
            return
        }
        window.localStorage.tabsRecovery = JSON.stringify(
            (await Promise.all(
                tabs.map(async tab => this.getFullRecoveryToken(tab, {
                    includeState: true,
                    includeHistory: this.config.store.recoverTabsHistory !== false,
                })),
            )).filter(token => !!token),
        )
    }

    async getFullRecoveryToken (tab: BaseTabComponent, options?: GetRecoveryTokenOptions): Promise<RecoveryToken|null> {
        const token = await tab.getRecoveryToken(options)
        return token && this.decorateToken(tab, token)
    }

    /** Adds the tab header's state (title, icon, color, pinned) to a tab's token */
    decorateToken (tab: BaseTabComponent, token: RecoveryToken): RecoveryToken {
        token.tabTitle = tab.title
        token.tabCustomTitle = tab.customTitle
        token.tabCustomTitleVisible = tab.customTitleVisible
        token.tabPinned = tab.pinned
        if (tab.icon) {
            token.tabIcon = tab.icon
        }
        if (tab.color) {
            token.tabColor = tab.color
        }
        token.disableDynamicTitle = tab['disableDynamicTitle']
        return token
    }

    async recoverTab (token: RecoveryToken): Promise<NewTabParameters<BaseTabComponent>|null> {
        for (const provider of this.config.enabledServices(this.tabRecoveryProviders ?? [])) {
            try {
                if (!await provider.applicableTo(token)) {
                    continue
                }
                const tab = await provider.recover(token)
                tab.inputs = tab.inputs ?? {}
                tab.inputs.icon = token.tabIcon ?? null
                tab.inputs.color = token.tabColor ?? null
                tab.inputs.title = token.tabTitle || ''
                tab.inputs.customTitle = token.tabCustomTitle || ''
                tab.inputs.customTitleVisible = token.tabCustomTitleVisible ?? true
                tab.inputs.pinned = token.tabPinned ?? false
                tab.inputs.disableDynamicTitle = token.disableDynamicTitle
                return tab
            } catch (error) {
                // Only the type: a token holds the profile and saved scrollback
                this.logger.warn('Tab recovery crashed:', token.type, provider, error)
            }
        }
        return null
    }

    async recoverTabs (): Promise<NewTabParameters<BaseTabComponent>[]> {
        if (window.localStorage.tabsRecovery) {
            const tabs: NewTabParameters<BaseTabComponent>[] = []
            const tokens: RecoveryToken[] = JSON.parse(window.localStorage.tabsRecovery)
            // Saved before the option was turned off
            if (this.config.store.recoverTabsHistory === false) {
                tokens.forEach(dropHistory)
            }
            // Tabs keep their order: their sessions wait for the jump hosts among them instead
            this.startup.prepareBatch(tokens.flatMap(profilesInToken), x => x)
            for (const token of tokens) {
                const tab = await this.recoverTab(token)
                if (tab) {
                    tabs.push(tab)
                }
            }
            return tabs
        }
        return []
    }
}

function dropHistory (token: RecoveryToken|null): void {
    if (token && !token.liveTransfer) {
        delete token.savedState
        token.children?.forEach(dropHistory)
    }
}

/** Profiles of a token's tab and of the panes of a split */
function profilesInToken (token: RecoveryToken|null): any[] {
    if (!token) {
        return []
    }
    return [...token.profile ? [token.profile] : [], ...(token.children ?? []).flatMap(profilesInToken)]
}
