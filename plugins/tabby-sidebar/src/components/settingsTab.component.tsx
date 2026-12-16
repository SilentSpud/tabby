import { For, Match, Show, Switch } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
    Badge, Button, Collapsible, CollapsibleContent, Input, cn, Kbd, KbdGroup, NativeSelect, Nav, NumberInput, Textarea, Toggle,
    useInjector, useService, useSubscription, Injectable, ModalService, ConfigService, TranslateService,
} from 'tabby-core'
import './settingsTab.component.css'
import './settingsNav.css'
import { ConfirmModal } from './confirmModal.component'
import { field } from './tree/state'
import { SidebarSnippet } from '../configProvider'
import { hostSupports } from '../hostCompat'
import { SidebarPlusSnippetsService } from '../snippets.service'

/**
 * The plugin's page in Tabby's settings: one tab per part of the sidebar, each
 * setting under the switch of the feature it belongs to, so switching a feature
 * off takes its options away with it.
 */
export type SettingsSection = 'general'|'profiles'|'search'|'snippets'

/** The tabs, in order, with their icons. */
const SECTIONS: { id: SettingsSection, icon: string }[] = [
    { id: 'general', icon: 'nf-fa-sliders' },
    { id: 'profiles', icon: 'nf-fa-list' },
    { id: 'search', icon: 'nf-fa-magnifying_glass' },
    { id: 'snippets', icon: 'nf-fa-code' },
]

/**
 * The settings page's state and logic; `SidebarPlusSettingsTab` below
 * renders it. Its labels are `instant()` getters that track the language.
 */
@Injectable()
export class SidebarPlusSettingsTabComponent {
    /**
     * The page to open on, set by whoever is about to open this tab and read
     * once here.
     *
     * Static because the page does not exist yet at that point: the
     * sidebar's "Manage the library…" asks Tabby for the settings tab, and
     * the page is built only once the tab is shown. Reset on read so it
     * cannot pin the page for every later visit.
     */
    static requestedSection: SettingsSection|null = null

    /** Which page of this tab is showing. Deliberately not persisted: a reading position, not a preference. */
    private readonly page = field<SettingsSection>('general')

    readonly sections = SECTIONS

    /** The snippet open in the editor, `null` when the list is showing. A blank `id` means it is new. */
    private readonly editing = field<SidebarSnippet|null>(null)

    private readonly lang = field(0, () => false)
    /** Bumped by this page's writes and by any config change: the plain store notifies nothing on its own */
    private readonly rev = field(0, () => false)
    private translate: { instant: (key: string, params?: Record<string, unknown>) => string }

    constructor (
        private config: ConfigService,
        private snippetsService: SidebarPlusSnippetsService,
        private modals: ModalService,
        translate: TranslateService,
    ) {
        this.translate = {
            instant: (key, params) => {
                this.lang()
                return translate.instant(key, params as any)
            },
        }
        if (SidebarPlusSettingsTabComponent.requestedSection) {
            this.page.set(SidebarPlusSettingsTabComponent.requestedSection)
            SidebarPlusSettingsTabComponent.requestedSection = null
        }
    }

    get section (): SettingsSection {
        return this.page()
    }

    setSection (section: SettingsSection): void {
        this.page.set(section)
    }

    get draft (): SidebarSnippet|null {
        return this.editing()
    }

    /** The editor's fields, written as a new draft */
    editDraft (changes: Partial<SidebarSnippet>): void {
        const draft = this.editing.peek()
        if (draft) {
            this.editing.set({ ...draft, ...changes })
        }
    }

    /** The table loads after the switch: the labels read again */
    languageChanged (): void {
        this.lang.set(0)
    }

    configChanged (): void {
        this.rev.set(0)
    }

    private get sp (): Record<string, any>|undefined {
        this.rev()
        return this.config.store.sidebarPlus
    }

    private async save (): Promise<void> {
        this.rev.set(0)
        await this.config.save()
    }

    sectionTitle (id: SettingsSection): string {
        switch (id) {
            case 'profiles': return this.lblGroupProfiles
            case 'search': return this.lblSearch
            case 'snippets': return 'Snippets'
            default: return this.lblGeneral
        }
    }

    ////// I18N LABELS //////
    // Every user-visible string of the template lives here, NEVER as an inline
    // literal in the pug: a straight apostrophe (or em dash) inside an inline
    // `| translate` expression breaks the JIT compiler at runtime, invisibly
    // to the webpack build — the lot-2 incident of 2026-08-08. Getters are
    // fine on this cold page, unlike the tree's rows.
    get lblPageTitle (): string { return this.translate.instant('Sidebar') }
    get lblPageSubtitle (): string { return this.translate.instant('Every block below can be switched off; the sidebar itself can too.') }
    get lblGeneral (): string { return this.translate.instant('General') }
    get lblSearch (): string { return this.translate.instant('Search') }
    get lblAppearance (): string { return this.translate.instant('Appearance') }
    get lblFolders (): string { return this.translate.instant('Folders') }
    get lblProfileTools (): string { return this.translate.instant('Profile tools') }
    get lblPanels (): string { return this.translate.instant('Panels') }
    get lblHideBuiltin (): string { return this.translate.instant('Hide the Built-in folder') }
    get lblHideBuiltinHint (): string { return this.translate.instant('Its profiles stay in the New profile menu, the recent profiles and the active sessions.') }
    get lblHideBuiltinDesc (): string { return this.translate.instant('The shells and profiles Tabby provides itself, in the tree and the search.') }
    get lblShowSidebar (): string { return this.translate.instant('Show the sidebar') }
    get lblShowSidebarHint (): string { return this.translate.instant('Removes the sidebar without uninstalling anything.') }
    get lblShowSidebarDesc (): string { return this.translate.instant('Untick to hide it; this page stays reachable.') }
    get lblHideTransfersMenu (): string { return this.translate.instant('Hide the Tabby transfers menu') }
    get lblHideTransfersMenuHint (): string { return this.translate.instant('Otherwise the native Tabby menu opens on every transfer.') }
    get lblHideTransfersMenuDesc (): string { return this.translate.instant('The sidebar panel already shows the same transfers.') }
    get lblFocusOpenTab (): string { return this.translate.instant('Go to an open tab instead of launching again') }
    get lblFocusOpenTabHint (): string { return this.translate.instant('Hold Alt, or use the launch button, to open another session anyway.') }
    get lblFocusOpenTabDesc (): string { return this.translate.instant('A double click or Enter on a profile that already has a tab switches to it; again cycles through its tabs.') }
    get lblHideImportedSsh (): string { return this.translate.instant('Hide the .ssh/config folder') }
    get lblHideImportedSshHint (): string { return this.translate.instant('Those servers stay in the recent profiles, the active sessions and Pinned.') }
    get lblHideImportedSshDesc (): string { return this.translate.instant('The folder Tabby imports from ~/.ssh/config, in the tree and the search.') }
    get lblWrapNames (): string { return this.translate.instant('Wrap long names') }
    get lblWrapNamesHint (): string { return this.translate.instant('With two lines at most, the full name stays in the tooltip.') }
    get lblWrapOff (): string { return this.translate.instant('No, one line') }
    get lblWrapTwo (): string { return this.translate.instant('Up to two lines') }
    get lblWrapAll (): string { return this.translate.instant('No line limit') }
    get lblWrapNamesDesc (): string { return this.translate.instant('Profiles, folders, recents, sessions and tunnels.') }
    get lblCompactRows (): string { return this.translate.instant('Compact rows') }
    get lblCompactRowsHint (): string { return this.translate.instant('Icons and the wrapping of long names are kept.') }
    get lblCompactRowsDesc (): string { return this.translate.instant('Shorter profile and folder rows, with a narrower indent.') }
    get lblGroupProfiles (): string { return this.translate.instant('Profile list') }
    get lblTunnels (): string { return this.translate.instant('Active tunnels') }
    get lblTunnelsHint (): string { return this.translate.instant('Mirrors the state of Tabby port forwarding.') }
    get lblTunnelsDesc (): string { return this.translate.instant('Port forwarding panel and badges on the profiles.') }
    get lblUnavailable (): string { return this.translate.instant('Unavailable on this version of Tabby. Your setting is kept.') }
    get lblWorkspaces (): string { return this.translate.instant('Workspaces') }
    get lblWorkspacesHint (): string { return this.translate.instant('"All" excludes nothing; the filter bar searches everywhere.') }
    get lblWorkspacesDesc (): string { return this.translate.instant('Workspace bar, above the list.') }
    get lblPresentation (): string { return this.translate.instant('Presentation') }
    get lblPresentationHint (): string { return this.translate.instant('Tabs or a compact list, as you prefer.') }
    get lblPresentationDesc (): string { return this.translate.instant('Changes how the workspace bar is displayed.') }
    get lblModeTabs (): string { return this.translate.instant('Tabs (wrap onto new lines)') }
    get lblModeDropdown (): string { return this.translate.instant('Dropdown list') }
    get lblActiveToggle (): string { return this.translate.instant('"Active" tab') }
    get lblActiveToggleHint (): string { return this.translate.instant('A disconnected tab still counts as open.') }
    get lblActiveToggleDesc (): string { return this.translate.instant('Narrows the selected workspace to the profiles with an open tab, workspaces on or off.') }
    get lblFilterBar (): string { return this.translate.instant('Filter bar') }
    get lblFilterBarHint (): string { return this.translate.instant('Searches the name, description, host and username.') }
    get lblFilterBarDesc (): string { return this.translate.instant('Search field and shortcut') }
    get lblSplitSide (): string { return this.translate.instant('Shift+Enter opens a split') }
    get lblSplitSideHint (): string { return this.translate.instant('Enter opens the highlighted result in a new tab; the arrows move the highlight.') }
    get lblSplitSideDesc (): string { return this.translate.instant('Side of the active tab where the new pane opens.') }
    get lblSideRight (): string { return this.translate.instant('To the right') }
    get lblSideBelow (): string { return this.translate.instant('Below') }
    get lblSideLeft (): string { return this.translate.instant('To the left') }
    get lblSideAbove (): string { return this.translate.instant('Above') }
    get lblClearOnLaunch (): string { return this.translate.instant('Clear the search after a launch') }
    get lblClearOnLaunchDesc (): string { return this.translate.instant('Otherwise the results stay, to open several connections in a row.') }
    get lblFuzzy (): string { return this.translate.instant('Approximate search') }
    get lblFuzzyHint (): string { return this.translate.instant('Off, the search looks for the exact text, whatever the case.') }
    get lblFuzzyDesc (): string { return this.translate.instant('Also finds the letters in order, even far apart.') }
    get lblSnippetsHint (): string { return this.translate.instant('A library of commands attached to profiles and folders.') }
    get lblSnippetsDesc (): string { return this.translate.instant('The "Snippets" entry of the right click and its dedicated tab.') }
    get lblNotes (): string { return this.translate.instant('Notes') }
    get lblNotesHint (): string { return this.translate.instant('A free-form memo per profile or folder.') }
    get lblNotesDesc (): string { return this.translate.instant('The "note" entry of the right click and its badge.') }
    get lblTags (): string { return this.translate.instant('Tags') }
    get lblTagsHint (): string { return this.translate.instant('Short labels per profile, colored from their text. Off, they are kept for later.') }
    get lblTagsDesc (): string { return this.translate.instant('The "tags" entry of the right click, the pills after the name and the search in tags.') }
    get lblRecentProfiles (): string { return this.translate.instant('Recent profiles') }
    get lblRecentProfilesHint (): string { return this.translate.instant('The 5 most recently launched profiles, all types together.') }
    get lblRecentProfilesDesc (): string { return this.translate.instant('A list shown under the active sessions.') }
    get lblActiveSessions (): string { return this.translate.instant('Active sessions') }
    get lblActiveSessionsHint (): string { return this.translate.instant('One row per pane, not per tab.') }
    get lblActiveSessionsDesc (): string { return this.translate.instant('Open SSH connections, at the top or bottom of the sidebar.') }
    get lblPing (): string { return this.translate.instant('Latency probe, in seconds') }
    get lblPingHint (): string { return this.translate.instant('A round trip over the SSH connection, not an ICMP ping.') }
    get lblPingDesc (): string { return this.translate.instant('Colors the dot of each session. 0 disables.') }
    get lblTransfers (): string { return this.translate.instant('Transfer manager') }
    get lblTransfersHint (): string { return this.translate.instant('Mirrors the transfers of the SFTP panel of SSH tabs.') }
    get lblTransfersDesc (): string { return this.translate.instant('Panel shown at the bottom of the sidebar.') }
    get lblSnippetsIntro (): string { return this.translate.instant('A command written once, usable everywhere it is attached.') }
    get lblNoSnippets (): string { return this.translate.instant('No snippets yet.') }
    get lblUnusedSummary (): string { return this.translate.instant('{count} snippet(s) attached to nothing.', { count: this.unusedCount }) }
    get lblUnusedDetail (): string { return this.translate.instant('Detached from the sidebar, they stay here until deleted.') }
    get lblAttachedNowhere (): string { return this.translate.instant('attached nowhere') }
    get lblEdit (): string { return this.translate.instant('Modify') }
    get lblDelete (): string { return this.translate.instant('Delete') }
    get lblNewSnippet (): string { return this.translate.instant('New snippet') }
    get lblName (): string { return this.translate.instant('Name') }
    get lblNameDesc (): string { return this.translate.instant('What the context menu shows.') }
    get lblNamePlaceholder (): string { return this.translate.instant('Restart nginx') }
    get lblCommand (): string { return this.translate.instant('Command') }
    get lblCommandUse (): string { return this.translate.instant('Use') }
    get lblCommandRequired (): string { return this.translate.instant('for a required value, or') }
    get lblCommandDefault (): string { return this.translate.instant('for a default value.') }
    get lblSave (): string { return this.translate.instant('Save') }
    get lblCancel (): string { return this.translate.instant('Cancel') }
    get lblDraftWarning (): string {
        return this.translate.instant('Changes the command on the {count} existing attachment(s).', { count: this.draft ? this.attachmentCount(this.draft) : 0 })
    }

    /** The per-row "attached to N item(s)" caption; a method because it needs the row's snippet */
    attachedToLabel (snippet: SidebarSnippet): string {
        return this.translate.instant('attached to {count} item(s)', { count: this.attachmentCount(snippet) })
    }


    ////// SNIPPET LIBRARY //////
    get snippets (): SidebarSnippet[] {
        this.rev()
        return this.snippetsService.library
    }

    /** What a deletion would take away, stated before it is done rather than discovered afterwards. */
    attachmentCount (snippet: SidebarSnippet): number {
        this.rev()
        return this.snippetsService.attachmentCount(snippet)
    }

    /** The placeholders a command reads, listed under it so the library says what each will ask of a profile. */
    variablesOf (snippet: SidebarSnippet): { name: string, required: boolean }[] {
        return this.snippetsService.parse(snippet.command)
    }

    /**
     * Snippets attached nowhere.
     *
     * Each row already says so on its own; this is the count, and it only
     * shows up once there is something to clean. Detaching is the everyday
     * gesture and deleting is not, so the library fills up with experiments
     * that nothing points at any more — worth surfacing, not worth nagging
     * about.
     */
    get unusedCount (): number {
        return this.snippets.filter(s => !this.attachmentCount(s)).length
    }

    newSnippet (): void {
        this.editing.set({ id: '', name: '', command: '' })
    }

    editSnippet (snippet: SidebarSnippet): void {
        this.editing.set({ ...snippet })
    }

    cancelEdit (): void {
        this.editing.set(null)
    }

    /** An edit changes the command everywhere it is attached — the page says so next to the button. */
    async saveDraft (): Promise<void> {
        const draft = this.editing.peek()
        if (!draft) {
            return
        }
        const saved = await this.snippetsService.save(draft)
        this.rev.set(0)
        if (saved) {
            this.editing.set(null)
        }
    }

    /**
     * Deletes the command outright, once confirmed.
     *
     * Confirmed and not undoable: the count of what it would take away is the
     * whole point of asking, and it is knowable *before* rather than after.
     * The plugin's own modal rather than a system dialog, with the
     * cautious button focused — a reflex Enter must not delete.
     */
    async deleteSnippet (snippet: SidebarSnippet): Promise<void> {
        const count = this.attachmentCount(snippet)
        const modal = this.modals.open(ConfirmModal, {
            message: count
                ? this.translate.instant('Delete the snippet "{name}"? It is attached to {count} item(s), which will lose it.', { name: snippet.name, count })
                : this.translate.instant('Delete the snippet "{name}"?', { name: snippet.name }),
            confirmLabel: this.translate.instant('Delete'),
        })
        if (!await modal.result.catch(() => false)) {
            return
        }
        await this.snippetsService.deleteFromLibrary(snippet)
        this.rev.set(0)
        if (this.editing.peek()?.id === snippet.id) {
            this.editing.set(null)
        }
    }

    get enabled (): boolean {
        return this.sp?.enabled ?? true
    }

    async setEnabled (value: boolean): Promise<void> {
        this.config.store.sidebarPlus.enabled = value
        await this.save()
    }

    /**
     * Whether a block is on — its switch ticked *and* the host still able to
     * carry it.
     *
     * Both halves in one call because the template needs the conjunction
     * everywhere: it drives the toggle's state and the `*ngIf` on the options
     * the block owns. `requires` is the precondition id of hostCompat.ts, absent
     * for blocks that depend on nothing beyond the plugin itself.
     */
    blockOn (key: string, requires?: string): boolean {
        return (this.sp?.[key] ?? true) && this.hostHas(requires)
    }

    /** Whether the host still provides a precondition. No id means nothing to require. */
    hostHas (id?: string): boolean {
        return !id || hostSupports(id)
    }

    /**
     * Stores the user's own answer, and only that.
     *
     * A block the host can no longer carry is shown unavailable with its switch
     * left as it was, never rewritten to false: that setting is the user's
     * choice, and overwriting it would lose it the day the host provides the
     * component again.
     */
    async setBlock (key: string, value: boolean): Promise<void> {
        this.config.store.sidebarPlus[key] = value
        // Nothing else to poke: the sidebar and the mount service both listen
        // to `config.changed$`, which is where the block is reconciled (an
        // active workspace dropped, a filter cleared).
        await this.save()
    }

    get searchSplitSide (): string {
        return this.sp?.searchSplitSide ?? 'r'
    }

    async setSearchSplitSide (value: string): Promise<void> {
        this.config.store.sidebarPlus.searchSplitSide = ['r', 'l', 't', 'b'].includes(value) ? value : 'r'
        await this.save()
    }

    get searchClearOnLaunch (): boolean {
        return this.sp?.searchClearOnLaunch ?? false
    }

    async setSearchClearOnLaunch (value: boolean): Promise<void> {
        this.config.store.sidebarPlus.searchClearOnLaunch = value
        await this.save()
    }

    get searchFuzzy (): boolean {
        return this.sp?.searchFuzzy ?? false
    }

    async setSearchFuzzy (value: boolean): Promise<void> {
        this.config.store.sidebarPlus.searchFuzzy = value
        await this.save()
    }

    get workspaceSelectorMode (): string {
        return this.sp?.workspaceSelectorMode ?? 'tabs'
    }

    async setWorkspaceSelectorMode (value: string): Promise<void> {
        this.config.store.sidebarPlus.workspaceSelectorMode = value
        await this.save()
    }

    get hideNativeTransfersMenu (): boolean {
        return this.sp?.hideNativeTransfersMenu ?? true
    }

    /**
     * No repaint to force here: the class on `body` is applied by
     * SidebarPlusMountService, which is already listening to `config.changed$`.
     */
    async setHideNativeTransfersMenu (value: boolean): Promise<void> {
        this.config.store.sidebarPlus.hideNativeTransfersMenu = value
        await this.save()
    }

    get hideBuiltinFolder (): boolean {
        return this.sp?.hideBuiltinFolder ?? false
    }

    async setHideBuiltinFolder (value: boolean): Promise<void> {
        this.config.store.sidebarPlus.hideBuiltinFolder = value
        await this.save()
    }

    get hideImportedSsh (): boolean {
        return this.sp?.hideImportedSsh ?? false
    }

    get focusOpenTab (): boolean {
        return this.sp?.focusOpenTab ?? true
    }

    async setFocusOpenTab (value: boolean): Promise<void> {
        this.config.store.sidebarPlus.focusOpenTab = value
        await this.save()
    }

    /** The tree rebuilds itself on `config.changed$`, nothing else to poke. */
    async setHideImportedSsh (value: boolean): Promise<void> {
        this.config.store.sidebarPlus.hideImportedSsh = value
        await this.save()
    }

    /** The three choices of the setting (#18), over two keys: wrapNames, then wrapNamesUnlimited. */
    get wrapMode (): 'off'|'two'|'all' {
        const sp = this.sp
        if (!(sp?.wrapNames ?? false)) {
            return 'off'
        }
        return sp?.wrapNamesUnlimited ? 'all' : 'two'
    }

    /** Applied by the tree's own host bindings, which read both keys on every change detection pass. */
    async setWrapMode (value: string): Promise<void> {
        this.config.store.sidebarPlus.wrapNames = value === 'two' || value === 'all'
        this.config.store.sidebarPlus.wrapNamesUnlimited = value === 'all'
        await this.save()
    }

    get compactRows (): boolean {
        return this.sp?.compactRows ?? false
    }

    /** Applied by the tree's host binding, like the wrap mode above. */
    async setCompactRows (value: boolean): Promise<void> {
        this.config.store.sidebarPlus.compactRows = value
        await this.save()
    }

    get pingIntervalSeconds (): number {
        return Number(this.sp?.pingIntervalSeconds ?? 0)
    }

    /** Clamped to whole seconds and never negative; 0 is the documented "off". */
    async setPingIntervalSeconds (value: unknown): Promise<void> {
        const seconds = Math.max(0, Math.round(Number(value) || 0))
        this.config.store.sidebarPlus.pingIntervalSeconds = seconds
        await this.save()
    }
}

/** The page to open the settings tab on, read and reset once by the next page built. */
export const settingsTabRequest = {
    get section (): SettingsSection|null {
        return SidebarPlusSettingsTabComponent.requestedSection
    },
    set section (value: SettingsSection|null) {
        SidebarPlusSettingsTabComponent.requestedSection = value
    },
}

type Ctrl = SidebarPlusSettingsTabComponent

function Hint (props: { title: string }): JSX.Element {
    return <i class='nf nf-fa-circle_info info-hint' title={props.title} />
}

/** `.form-line`: a title (with optional hint), a description, and a control. */
function FormLine (props: { title: JSX.Element, hint?: string, description?: JSX.Element, class?: string, extra?: JSX.Element, children: JSX.Element }): JSX.Element {
    return <div class={['form-line', props.class]}>
        <div class='header'>
            <div class='title'>{props.title} <Show when={props.hint}><Hint title={props.hint!} /></Show></div>
            <Show when={props.description !== undefined}>
                <div class='description'>{props.description}</div>
            </Show>
            {props.extra}
        </div>
        <div class='control'>{props.children}</div>
    </div>
}

/** A `<select>` over string values, written back through `onChange`. */
function Select (props: { id?: string, value: string, options: [string, string][], onChange: (value: string) => void }): JSX.Element {
    return <NativeSelect id={props.id} class='settings-field' onChange={e => props.onChange(e.currentTarget.value)}>
        <For each={props.options}>{([value, label]) =>
            <option value={value} selected={props.value === value}>{label}</option>
        }</For>
    </NativeSelect>
}

/** One feature card: its block switch, and the options it owns while it is on. */
function FeatureCard (props: {
    title: JSX.Element, hint: string, description: JSX.Element,
    on: boolean, onChange: (v: boolean) => void, disabled?: boolean, warning?: string|null,
    wide?: boolean, bodyClass?: string, children?: JSX.Element,
}): JSX.Element {
    return <div class={['feature-card', { off: !props.on, wide: !!props.wide }]}>
        <FormLine class='block-switch' title={props.title} hint={props.hint} description={props.description}
            extra={<Show when={props.warning}><div class='description feature-warning'>{props.warning}</div></Show>}>
            <Toggle checked={props.on} disabled={props.disabled} onChange={props.onChange} />
        </FormLine>
        <Collapsible open={props.on}>
            <CollapsibleContent class={cn('feature-card-body', props.bodyClass)}>{props.children}</CollapsibleContent>
        </Collapsible>
    </div>
}

/** A card holding a single setting with no options of its own. */
function SwitchCard (props: { title: JSX.Element, hint: string, description: JSX.Element, children: JSX.Element }): JSX.Element {
    return <div class='feature-card'>
        <FormLine class='block-switch' title={props.title} hint={props.hint} description={props.description}>
            {props.children}
        </FormLine>
    </div>
}

/** A titled run of cards within a page. */
function CardGroup (props: { ctrl: Ctrl, title?: string, cards: string[] }): JSX.Element {
    return <section class='feature-group'>
        <Show when={props.title}>
            <h4 class='feature-group-title'>{props.title}</h4>
        </Show>
        <div class='feature-grid'>
            <For each={props.cards}>{card => <Card ctrl={props.ctrl} card={card} />}</For>
        </div>
    </section>
}

function Card (props: { ctrl: Ctrl, card: string }): JSX.Element {
    const c = props.ctrl
    return <Switch>
        <Match when={props.card === 'workspaces'}>
            <FeatureCard title={c.lblWorkspaces} hint={c.lblWorkspacesHint} description={c.lblWorkspacesDesc} on={c.blockOn('showWorkspaces')} onChange={v => c.setBlock('showWorkspaces', v)}>
                <FormLine title={c.lblPresentation} hint={c.lblPresentationHint} description={c.lblPresentationDesc}>
                    <Select id='sidebar-plus-workspace-selector-mode' value={c.workspaceSelectorMode}
                        options={[['tabs', c.lblModeTabs], ['dropdown', c.lblModeDropdown]]}
                        onChange={v => c.setWorkspaceSelectorMode(v)} />
                </FormLine>
            </FeatureCard>
        </Match>
        <Match when={props.card === 'activeToggle'}>
            <FeatureCard title={c.lblActiveToggle} hint={c.lblActiveToggleHint} description={c.lblActiveToggleDesc} on={c.blockOn('showActiveToggle')} onChange={v => c.setBlock('showActiveToggle', v)} />
        </Match>
        <Match when={props.card === 'filter'}>
            <FeatureCard title={c.lblFilterBar} hint={c.lblFilterBarHint} description={<>{c.lblFilterBarDesc} <KbdGroup><Kbd>Ctrl</Kbd><Kbd>F</Kbd></KbdGroup>.</>} on={c.blockOn('showFilter')} onChange={v => c.setBlock('showFilter', v)}>
                <FormLine title={c.lblSplitSide} hint={c.lblSplitSideHint} description={c.lblSplitSideDesc}>
                    <Select id='sidebar-plus-search-split-side' value={c.searchSplitSide}
                        options={[['r', c.lblSideRight], ['b', c.lblSideBelow], ['l', c.lblSideLeft], ['t', c.lblSideAbove]]}
                        onChange={v => c.setSearchSplitSide(v)} />
                </FormLine>
                <FormLine title={c.lblClearOnLaunch} description={c.lblClearOnLaunchDesc}>
                    <Toggle checked={c.searchClearOnLaunch} onChange={v => c.setSearchClearOnLaunch(v)} />
                </FormLine>
                <FormLine title={c.lblFuzzy} hint={c.lblFuzzyHint} description={c.lblFuzzyDesc}>
                    <Toggle checked={c.searchFuzzy} onChange={v => c.setSearchFuzzy(v)} />
                </FormLine>
            </FeatureCard>
        </Match>
        <Match when={props.card === 'recent'}>
            <FeatureCard title={c.lblRecentProfiles} hint={c.lblRecentProfilesHint} description={c.lblRecentProfilesDesc} on={c.blockOn('showRecentProfiles')} onChange={v => c.setBlock('showRecentProfiles', v)} />
        </Match>
        <Match when={props.card === 'notes'}>
            <FeatureCard title={c.lblNotes} hint={c.lblNotesHint} description={c.lblNotesDesc} on={c.blockOn('showNotes')} onChange={v => c.setBlock('showNotes', v)} />
        </Match>
        <Match when={props.card === 'tags'}>
            <FeatureCard title={c.lblTags} hint={c.lblTagsHint} description={c.lblTagsDesc} on={c.blockOn('showTags')} onChange={v => c.setBlock('showTags', v)} />
        </Match>
        <Match when={props.card === 'snippets'}>
            <FeatureCard title='Snippets' hint={c.lblSnippetsHint} description={c.lblSnippetsDesc} on={c.blockOn('showSnippets')} onChange={v => c.setBlock('showSnippets', v)} />
        </Match>
        <Match when={props.card === 'sessions'}>
            <FeatureCard title={c.lblActiveSessions} hint={c.lblActiveSessionsHint} description={c.lblActiveSessionsDesc}
                on={c.blockOn('showActiveSessions', 'ssh-tab')} onChange={v => c.setBlock('showActiveSessions', v)}
                disabled={!c.hostHas('ssh-tab')} warning={c.hostHas('ssh-tab') ? null : c.lblUnavailable}>
                <FormLine title={c.lblPing} hint={c.lblPingHint} description={c.lblPingDesc}>
                    <NumberInput id='sidebar-plus-ping-interval' class='settings-number' min={0} step={1}
                        value={c.pingIntervalSeconds} onChange={v => void c.setPingIntervalSeconds(v ?? 0)} />
                </FormLine>
            </FeatureCard>
        </Match>
        <Match when={props.card === 'tunnels'}>
            <FeatureCard title={c.lblTunnels} hint={c.lblTunnelsHint} description={c.lblTunnelsDesc}
                on={c.blockOn('showTunnels', 'ssh-tab')} onChange={v => c.setBlock('showTunnels', v)}
                disabled={!c.hostHas('ssh-tab')} warning={c.hostHas('ssh-tab') ? null : c.lblUnavailable} />
        </Match>
        <Match when={props.card === 'hideTransfersMenu'}>
            <SwitchCard title={c.lblHideTransfersMenu} hint={c.lblHideTransfersMenuHint} description={c.lblHideTransfersMenuDesc}>
                <Toggle checked={c.hideNativeTransfersMenu} onChange={v => c.setHideNativeTransfersMenu(v)} />
            </SwitchCard>
        </Match>
        <Match when={props.card === 'hideBuiltin'}>
            <SwitchCard title={c.lblHideBuiltin} hint={c.lblHideBuiltinHint} description={c.lblHideBuiltinDesc}>
                <Toggle checked={c.hideBuiltinFolder} onChange={v => c.setHideBuiltinFolder(v)} />
            </SwitchCard>
        </Match>
        <Match when={props.card === 'focusOpenTab'}>
            <SwitchCard title={c.lblFocusOpenTab} hint={c.lblFocusOpenTabHint} description={c.lblFocusOpenTabDesc}>
                <Toggle checked={c.focusOpenTab} onChange={v => c.setFocusOpenTab(v)} />
            </SwitchCard>
        </Match>
        <Match when={props.card === 'hideImportedSsh'}>
            <SwitchCard title={c.lblHideImportedSsh} hint={c.lblHideImportedSshHint} description={c.lblHideImportedSshDesc}>
                <Toggle checked={c.hideImportedSsh} onChange={v => c.setHideImportedSsh(v)} />
            </SwitchCard>
        </Match>
        <Match when={props.card === 'showSidebar'}>
            <SwitchCard title={c.lblShowSidebar} hint={c.lblShowSidebarHint} description={c.lblShowSidebarDesc}>
                <Toggle checked={c.enabled} onChange={v => c.setEnabled(v)} />
            </SwitchCard>
        </Match>
        <Match when={props.card === 'wrapNames'}>
            <SwitchCard title={c.lblWrapNames} hint={c.lblWrapNamesHint} description={c.lblWrapNamesDesc}>
                <Select id='sidebar-plus-wrap-names' value={c.wrapMode}
                    options={[['off', c.lblWrapOff], ['two', c.lblWrapTwo], ['all', c.lblWrapAll]]}
                    onChange={v => c.setWrapMode(v)} />
            </SwitchCard>
        </Match>
        <Match when={props.card === 'compactRows'}>
            <SwitchCard title={c.lblCompactRows} hint={c.lblCompactRowsHint} description={c.lblCompactRowsDesc}>
                <Toggle checked={c.compactRows} onChange={v => c.setCompactRows(v)} />
            </SwitchCard>
        </Match>
        <Match when={props.card === 'transfers'}>
            <FeatureCard title={c.lblTransfers} hint={c.lblTransfersHint} description={c.lblTransfersDesc}
                on={c.blockOn('showTransfers')} onChange={v => c.setBlock('showTransfers', v)} />
        </Match>
    </Switch>
}

function SnippetLibrary (props: { ctrl: Ctrl }): JSX.Element {
    const c = props.ctrl
    return <div class='settings-section'>
        <div class='section-intro'>{c.lblSnippetsIntro}</div>
        <Show when={c.draft} fallback={
            <div class='snippet-library'>
                <Show when={!c.snippets.length}>
                    <div class='snippet-empty'>{c.lblNoSnippets}</div>
                </Show>
                <Show when={c.unusedCount}>
                    <div class='snippet-unused-summary'><strong>{c.lblUnusedSummary}</strong> {c.lblUnusedDetail}</div>
                </Show>
                <For each={c.snippets}>{s =>
                    <div class='snippet-item'>
                        <div class='snippet-item-head'>
                            <div class='snippet-item-name'>{s.name}</div>
                            <Show when={c.attachmentCount(s)} fallback={<div class='snippet-item-uses unused'>{c.lblAttachedNowhere}</div>}>
                                <div class='snippet-item-uses'>{c.attachedToLabel(s)}</div>
                            </Show>
                            <div class='snippet-item-actions'>
                                <Button variant='secondary' size='sm' onClick={() => c.editSnippet(s)}>{c.lblEdit}</Button>
                                <Button variant='destructive' size='sm' onClick={() => c.deleteSnippet(s)}>{c.lblDelete}</Button>
                            </div>
                        </div>
                        <pre class='snippet-item-command'>{s.command}</pre>
                        <Show when={c.variablesOf(s).length}>
                            <div class='snippet-item-vars'>
                                <For each={c.variablesOf(s)}>{v =>
                                    <Badge variant='outline' class={v.required ? 'snippet-var-chip required' : 'snippet-var-chip'}>
                                        {v.name}
                                        <Show when={v.required}><span>{' *'}</span></Show>
                                    </Badge>
                                }</For>
                            </div>
                        </Show>
                    </div>
                }</For>
                <Button class='tw:mt-4' onClick={() => c.newSnippet()}>{c.lblNewSnippet}</Button>
            </div>
        }>{draft =>
            <div class='snippet-editor'>
                <FormLine title={c.lblName} description={c.lblNameDesc}>
                    <Input class='settings-field'
                        value={draft().name}
                        placeholder={c.lblNamePlaceholder}
                        onInput={e => c.editDraft({ name: e.currentTarget.value })} />
                </FormLine>
                <FormLine class='stacked' title={c.lblCommand}
                    description={<>{c.lblCommandUse} <code>{'{{nom}}'}</code> {c.lblCommandRequired} <code>{'{{nom=valeur}}'}</code> {c.lblCommandDefault}</>}>
                    <Textarea class='settings-field snippet-editor-command' rows='6'
                        value={draft().command}
                        placeholder='sudo systemctl restart nginx'
                        onInput={e => c.editDraft({ command: e.currentTarget.value })} />
                </FormLine>
                <div class='snippet-editor-actions'>
                    <Button onClick={() => c.saveDraft()}>{c.lblSave}</Button>
                    <Button variant='secondary' onClick={() => c.cancelEdit()}>{c.lblCancel}</Button>
                    <Show when={draft().id && c.attachmentCount(draft())}>
                        <div class='snippet-editor-warning'>{c.lblDraftWarning}</div>
                    </Show>
                </div>
            </div>
        }</Show>
    </div>
}

/**
 * The sidebar's page in Tabby's settings (no props): what
 * `SidebarPlusSettingsTabProvider.getComponentType()` returns.
 */
export function SidebarPlusSettingsTab (): JSX.Element {
    const c = useInjector().instantiate(SidebarPlusSettingsTabComponent)
    useSubscription(useService(TranslateService).onLangChange, () => c.languageChanged())
    useSubscription(useService(ConfigService).changed$, () => c.configChanged())

    return <div class='sidebar-plus-settings-page sidebar-plus-wide-page content-box'>
        <div class='sidebar-plus-settings'>
            <h3 class='tw:mt-0 tw:mb-1 tw:text-[1.75rem] tw:font-medium tw:leading-tight'>{c.lblPageTitle}</h3>
            <div class='sidebar-plus-settings-subtitle tw:mb-4'>{c.lblPageSubtitle}</div>
            <Nav value={c.section} onChange={v => c.setSection(v as SettingsSection)}>
                <Nav.List class='sidebar-plus-settings-nav'>
                    <For each={c.sections}>{section =>
                        <Nav.Link value={section.id}>
                            <i class={['nf', section.icon]} />{c.sectionTitle(section.id)}
                        </Nav.Link>
                    }</For>
                </Nav.List>
            </Nav>

            <Switch>
                <Match when={c.section === 'general'}>
                    <CardGroup ctrl={c} cards={['showSidebar', 'focusOpenTab', 'hideTransfersMenu']} />
                    <CardGroup ctrl={c} title={c.lblAppearance} cards={['wrapNames', 'compactRows']} />
                    <CardGroup ctrl={c} title={c.lblPanels} cards={['sessions', 'tunnels', 'transfers']} />
                </Match>
                <Match when={c.section === 'profiles'}>
                    <CardGroup ctrl={c} title={c.lblFolders} cards={['hideBuiltin', 'hideImportedSsh']} />
                    <CardGroup ctrl={c} title={c.lblPanels} cards={['workspaces', 'activeToggle', 'recent']} />
                    <CardGroup ctrl={c} title={c.lblProfileTools} cards={['notes', 'tags']} />
                </Match>
                <Match when={c.section === 'search'}>
                    <CardGroup ctrl={c} cards={['filter']} />
                </Match>
                <Match when={c.section === 'snippets'}>
                    <CardGroup ctrl={c} cards={['snippets']} />
                    <Show when={c.blockOn('showSnippets')}>
                        <SnippetLibrary ctrl={c} />
                    </Show>
                </Match>
            </Switch>
        </div>
    </div>
}
