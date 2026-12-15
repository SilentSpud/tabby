import type { PartialProfile, Profile } from 'tabby-core'
import type { SidebarSnippet } from '../../configProvider'
import { BaseTerminalTabComponent } from '../../host'
import { SIDEBAR_SETTINGS_TAB_ID } from '../../settings'
import { focusTab, getAllOpenTabs } from '../../tabs'
import { settingsTabRequest } from '../settingsTab.component.tsx'
import { SnippetsModal, SnippetsModalResult } from '../snippetsModal.component.tsx'
import type { TreeContext } from './context'
import type { ProfileBackedTab } from './types'

/** How long a snippet waits for the session it launched, and how often it looks */
const LAUNCH_POLL_MS = 250
const LAUNCH_ATTEMPTS = 80

/** On the menu's profile or folder; the library button opens the settings */
export async function openSnippetsModal (cx: TreeContext): Promise<void> {
    const profile = cx.menu.profile.peek()
    const group = cx.menu.group.peek()
    cx.menu.close()
    const modal = cx.services.modals.open(SnippetsModal, { profile, group }, { size: 'lg' })
    const result = await modal.result.catch(() => null) as SnippetsModalResult|null
    if (!result) {
        return
    }
    if (result.action === 'library') {
        settingsTabRequest.section = 'snippets'
        openSettingsTab(cx, SIDEBAR_SETTINGS_TAB_ID)
        return
    }
    await runSnippet(cx, result.snippet, profile)
}

/** Reuses an open Settings tab */
export function openSettingsTab (cx: TreeContext, activeTab: string): void {
    const { app, settingsTab } = cx.services
    if (!settingsTab) {
        return
    }
    const existing = app.tabs.find(t => t instanceof settingsTab) as any
    if (existing) {
        existing.activeTab = activeTab
        app.selectTab(existing)
        return
    }
    app.openNewTabRaw({ type: settingsTab, inputs: { activeTab } })
}

/** Both behaviours come from the chain: the profile, its folder, or one further up */
async function runSnippet (cx: TreeContext, snippet: SidebarSnippet, profile: PartialProfile<Profile>|null): Promise<void> {
    const s = cx.services
    const t = s.translate
    if (!profile) {
        return
    }
    const chain = s.snippets.chainForProfile(profile)
    // The snippet's own answer wins: a permissive folder cannot make a destructive command self-running
    const execute = s.snippets.resolveSetting('execute', chain, snippet.id)
    const autoLaunch = s.snippets.resolveSetting('autoLaunch', chain, snippet.id)
    const { text, missing } = s.snippets.expand(snippet, chain, profile)
    if (missing.length) {
        s.notices.error(
            t.instant('"{name}" expects a value', { name: snippet.name }),
            t.instant('{list}: to fill in under "Snippets".', { list: missing.map(name => `{{${name}}}`).join(', ') }),
        )
        return
    }

    let tab = terminalTabFor(cx, profile)
    if (!tab) {
        if (!autoLaunch) {
            s.notices.notice(t.instant('"{name}" has no open session', { name: profile.name }))
            return
        }
        await cx.launcher.launch(profile)
        tab = await waitForTerminalTab(cx, profile)
        if (!tab) {
            s.notices.error(t.instant('The session of "{name}" did not open', { name: profile.name }))
            return
        }
        // Only on a session just opened; see `launchDelayMs`
        const delay = s.snippets.resolveDelay(chain, snippet.id)
        if (delay) {
            await new Promise(resolve => setTimeout(resolve, delay))
        }
    }
    // In front first: a typed command waits at the prompt for the user's Enter
    focusTab(s.app, tab)
    tab.sendInput(execute ? `${text}\n` : text)
}

/**
 * Any terminal tab of the profile, SSH or not: a snippet needs something to
 * type into. `instanceof` holds here, Tabby loads tabby-terminal once.
 */
function terminalTabFor (cx: TreeContext, profile: PartialProfile<Profile>): BaseTerminalTabComponent<any>|null {
    if (!profile.id) {
        return null
    }
    for (const tab of getAllOpenTabs(cx.services.app)) {
        if (!(tab instanceof BaseTerminalTabComponent)) {
            continue
        }
        const backing = tab as unknown as ProfileBackedTab
        // A session, not the transport's flag: see isLiveSSHTab()
        if (backing.profile?.id === profile.id && backing.session) {
            return tab
        }
    }
    return null
}

/** The launch resolves once the tab exists; there is no "shell ready" signal to await */
async function waitForTerminalTab (cx: TreeContext, profile: PartialProfile<Profile>): Promise<BaseTerminalTabComponent<any>|null> {
    for (let attempt = 0; attempt < LAUNCH_ATTEMPTS; attempt++) {
        await new Promise(resolve => setTimeout(resolve, LAUNCH_POLL_MS))
        const tab = terminalTabFor(cx, profile)
        if (tab) {
            return tab
        }
    }
    return null
}
