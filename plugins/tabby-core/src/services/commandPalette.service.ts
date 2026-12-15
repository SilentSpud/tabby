import { Injectable } from '../di'
import { TranslateService } from '../ui/i18n'
import { ModalRef, ModalService } from '../ui/modal'
import { CommandPalette, CommandPaletteProps, CommandPaletteResult } from '../components/commandPalette.component.tsx'
import type { CommandPaletteItem } from '../commandPalette/model'
import { QuickConnectProfileProvider, type PartialProfile, type Profile } from '../api/profileProvider'
import { AppService } from './app.service'
import { CommandService } from './commands.service'
import { ConfigService } from './config.service'
import { ProfilesService } from './profiles.service'
import { SelectorService } from './selector.service'

const RECENT_STORAGE_KEY = 'commandPaletteRecent'
const MAX_RECENT = 8

/** The palette's own command, kept out of its list */
export const COMMAND_PALETTE_COMMAND_ID = 'core:command-palette'

/**
 * The command palette: every command of the active tab and its focused pane (from all
 * `CommandProvider`s), the profiles with quick connect, and the open tabs. Plugins add
 * entries by providing commands; see `Command.category`.
 */
@Injectable({ providedIn: 'root' })
export class CommandPaletteService {
    private current: ModalRef<CommandPaletteResult>|null = null
    private loading = false

    /** @hidden */
    constructor (
        private commands: CommandService,
        private profiles: ProfilesService,
        private app: AppService,
        private config: ConfigService,
        private modals: ModalService,
        private selector: SelectorService,
        private translate: TranslateService,
    ) { }

    get active (): boolean {
        return !!this.current
    }

    /** Opens the palette, or closes it when it's open, as its hotkey does */
    async toggle (initialQuery = ''): Promise<void> {
        if (this.current) {
            this.current.dismiss()
            return
        }
        await this.show(initialQuery)
    }

    /** Opens the palette and runs what's picked; resolves once it's closed */
    async show (initialQuery = ''): Promise<void> {
        // Collecting commands is async, so a held hotkey could open several
        if (this.current || this.loading || this.selector.active) {
            return
        }
        this.loading = true
        let items: CommandPaletteItem[]
        try {
            items = await this.getItems()
        } finally {
            this.loading = false
        }
        const props: CommandPaletteProps = {
            items,
            recentIds: this.getRecentIds(),
            providerIds: this.quickConnectProviders().map(x => x.id),
            initialQuery,
        }
        const vibrant = !!this.config.store.appearance?.vibrancy
        const modal = this.modals.open<CommandPaletteProps, CommandPaletteResult>(CommandPalette, props, {
            windowClass: vibrant ? 'command-palette-window vibrant' : 'command-palette-window',
            backdropClass: 'command-palette-backdrop tw:bg-black/25',
        })
        this.current = modal
        let result: CommandPaletteResult
        try {
            result = await modal.result
        } catch {
            return
        } finally {
            this.current = null
        }
        if (!result.item.transient) {
            this.remember(result.item.id)
        }
        try {
            await result.item.run(result.query)
        } catch (error) {
            console.error(`Command palette item ${result.item.id} failed:`, error)
        }
    }

    /** Everything the palette lists right now, in display order per kind */
    async getItems (): Promise<CommandPaletteItem[]> {
        const [commands, profiles] = await Promise.all([this.getCommandItems(), this.getProfileItems()])
        const items = [...commands, ...profiles, ...this.getTabItems()]
        // Recents and the list's highlight go by id; with duplicates, the first one wins
        const seen = new Set<string>()
        return items.filter(x => !seen.has(x.id) && seen.add(x.id))
    }

    /** Item ids, most recently used first */
    getRecentIds (): string[] {
        try {
            const value = JSON.parse(window.localStorage[RECENT_STORAGE_KEY] ?? '[]')
            return Array.isArray(value) ? value.filter(x => typeof x === 'string') : []
        } catch {
            return []
        }
    }

    clearRecent (): void {
        window.localStorage.removeItem(RECENT_STORAGE_KEY)
    }

    private remember (id: string) {
        const ids = [id, ...this.getRecentIds().filter(x => x !== id)].slice(0, MAX_RECENT)
        window.localStorage[RECENT_STORAGE_KEY] = JSON.stringify(ids)
    }

    /** The first binding of a hotkey, as keystrokes */
    private hotkeyStrokes (id: string|undefined): string[]|undefined {
        if (!id) {
            return undefined
        }
        let value: any = this.config.store.hotkeys
        for (const token of id.split('.')) {
            value = value?.[token]
        }
        const first = Array.isArray(value) ? value[0] : value
        if (typeof first === 'string') {
            return [first]
        }
        return Array.isArray(first) && first.length ? [...first] : undefined
    }

    private async getCommandItems (): Promise<CommandPaletteItem[]> {
        const commands = await this.commands.getCommandsWithContexts(this.commands.getActiveContexts())
        return commands
            .filter(x => x.run && x.id !== COMMAND_PALETTE_COMMAND_ID)
            .map(command => ({
                id: `command:${command.id || command.label}`,
                kind: 'command',
                label: command.fullLabel ?? command.label,
                category: command.category,
                keywords: command.keywords,
                icon: command.icon,
                hotkey: this.hotkeyStrokes(command.hotkey),
                run: () => command.run!(),
            }))
    }

    private quickConnectProviders (): QuickConnectProfileProvider<any>[] {
        return this.profiles.getProviders().filter(x => x instanceof QuickConnectProfileProvider)
    }

    private async getProfileItems (): Promise<CommandPaletteItem[]> {
        // The same profiles the profile selector offers
        let profiles = (await this.profiles.getProfiles()).filter(x => !x.isTemplate && x.id && !this.config.store.profileBlacklist.includes(x.id))
        if (!this.config.store.terminal.showBuiltinProfiles) {
            profiles = profiles.filter(x => !x.isBuiltin)
        }
        profiles.sort((a, b) => Number(!!a.isBuiltin) - Number(!!b.isBuiltin) || (a.group ?? '').localeCompare(b.group ?? '') || a.name.localeCompare(b.name))
        const items: CommandPaletteItem[] = profiles.map(profile => {
            const option = this.profiles.selectorOptionForProfile(profile)
            return {
                id: `profile:${profile.id}`,
                kind: 'profile',
                label: profile.name,
                description: option.description ?? undefined,
                category: option.group || (profile.isBuiltin ? this.translate.instant('Built-in') : undefined),
                icon: profile.icon ?? (profile.isBuiltin ? 'nf nf-fa-network_wired' : undefined),
                color: profile.color ?? undefined,
                hotkey: this.hotkeyStrokes(`profile.${ProfilesService.getProfileHotkeyName(profile)}`),
                providerId: profile.type,
                run: () => this.launch(profile),
            }
        })
        for (const provider of this.quickConnectProviders()) {
            items.push({
                id: `quick-connect:${provider.id}`,
                kind: 'quick-connect',
                label: this.translate.instant('Connect to "%s"...'),
                category: provider.name,
                icon: 'nf nf-fa-arrow_right',
                providerId: provider.id,
                transient: true,
                run: async query => {
                    const profile = this.profiles.quickConnectWith(provider, query)
                    if (profile) {
                        await this.launch(profile)
                    }
                },
            })
        }
        return items
    }

    private async launch (profile: PartialProfile<Profile>) {
        if (profile.id) {
            // The list may be stale by the time it's picked
            profile = (await this.profiles.getProfiles()).find(x => x.id === profile.id) ?? profile
        }
        await this.profiles.launchProfile(profile)
    }

    private getTabItems (): CommandPaletteItem[] {
        return this.app.tabs.map((tab, index) => ({
            // Tabs don't outlive the window, so they're never among the recents
            id: `tab:${index}`,
            kind: 'tab',
            label: tab.customTitle || tab.title,
            description: tab === this.app.activeTab ? this.translate.instant('Active') : undefined,
            icon: tab.icon ?? undefined,
            color: tab.color ?? undefined,
            hotkey: index < 10 ? this.hotkeyStrokes(`tab-${index + 1}`) : undefined,
            transient: true,
            run: () => this.app.selectTab(tab),
        }))
    }
}
