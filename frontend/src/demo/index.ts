/**
 * Demo mode (`bun run dev:demo`): the desktop app in a plain browser, on the real tabby-tauri
 * platform, with the Tauri runtime replaced by fakes - shells, SSH servers, SFTP trees, a Telnet
 * switch, a serial device. Nothing leaves the page. `?os=windows|macos|linux` picks the host OS,
 * `?reset` starts over.
 */
import type { Injector } from 'tabby-core'
import type { DemoOS } from './hosts'
import { demoConfig } from './config'
import { CONFIG_KEY, localCommands } from './local'
import { dropAllConnections, sshCommands } from './ssh'
import { streamCommands } from './streams'
import { webSocketCommands } from './webSocket'
import { installTauriInternals } from './tauri'

const OS_KEY = 'tabby.demo.os'
const SEED_KEY = 'tabby.demo.config.seed'

function pickOS (): DemoOS {
    const params = new URLSearchParams(location.search)
    const requested = params.get('os')
    if (requested === 'windows' || requested === 'macos' || requested === 'linux') {
        localStorage.setItem(OS_KEY, requested)
        return requested
    }
    const stored = localStorage.getItem(OS_KEY)
    if (stored === 'windows' || stored === 'macos' || stored === 'linux') {
        return stored
    }
    const ua = navigator.userAgent
    return /Windows/.test(ua) ? 'windows' : /Mac OS/.test(ua) ? 'macos' : 'linux'
}

/** Forgets the demo's config, saved passwords and open tabs */
export function resetDemo (): void {
    for (const key of Object.keys(localStorage)) {
        if (key.startsWith('tabby.demo.') || key.startsWith('sidebarPlus') || ['tabsRecovery', 'recentProfiles', 'openProfiles', 'profileGroupCollapsed'].includes(key)) {
            localStorage.removeItem(key)
        }
    }
}

export interface DemoState {
    os: DemoOS
    /** No tabs to recover: the scenario sets the stage */
    fresh: boolean
}

export function installDemo (): DemoState {
    const url = new URL(location.href)
    if (url.searchParams.has('reset')) {
        resetDemo()
        url.searchParams.delete('reset')
        history.replaceState(null, '', url)
    }
    const os = pickOS()
    if (url.searchParams.has('os')) {
        // A different OS has other shells and paths: start its tabs over
        if (localStorage.getItem('tabby.demo.config.os') !== os) {
            resetDemo()
            localStorage.setItem(OS_KEY, os)
        }
        url.searchParams.delete('os')
        history.replaceState(null, '', url)
    }
    // A config saved by an older demo lacks what the scenario relies on now (recoverTabsConnect): start over
    const seed = demoConfig(os)
    if (localStorage.getItem(SEED_KEY) !== seed) {
        if (localStorage.getItem(CONFIG_KEY)) {
            resetDemo()
            localStorage.setItem(OS_KEY, os)
        }
        localStorage.setItem(SEED_KEY, seed)
    }
    localStorage.setItem('tabby.demo.config.os', os)
    // The sidebar keeps its launch trail per machine, outside the config
    localStorage.sidebarPlusRecentProfiles ??= JSON.stringify(['ssh:demo-pi', 'telnet:demo-switch', 'ssh:demo-staging'])
    const { commands } = localCommands(os)
    installTauriInternals({ ...commands, ...sshCommands, ...streamCommands, ...webSocketCommands })
    document.documentElement.classList.add('tabby-demo')
    return { os, fresh: !localStorage.getItem('tabsRecovery') || !localStorage.getItem(CONFIG_KEY) }
}

/** A corner badge to switch the OS, drop connections or start over */
function showBadge (state: DemoState): void {
    const badge = document.createElement('div')
    badge.style.cssText = 'position:fixed;right:8px;bottom:8px;z-index:99999;display:flex;gap:4px;align-items:center;padding:3px 6px;border-radius:6px;background:rgba(229,72,77,.9);color:#fff;font:11px system-ui,sans-serif;opacity:.55;transition:opacity .2s'
    badge.addEventListener('mouseenter', () => badge.style.opacity = '1')
    badge.addEventListener('mouseleave', () => badge.style.opacity = '.55')
    const label = document.createElement('b')
    label.textContent = 'DEMO'
    badge.append(label)
    const select = document.createElement('select')
    select.style.cssText = 'font:inherit;background:transparent;color:inherit;border:0'
    for (const os of ['windows', 'macos', 'linux']) {
        const option = new Option(os, os, false, os === state.os)
        option.style.color = '#000'
        select.append(option)
    }
    select.addEventListener('change', () => {
        location.search = `?os=${select.value}`
    })
    const action = (text: string, title: string, run: () => void) => {
        const b = document.createElement('button')
        b.textContent = text
        b.title = title
        b.style.cssText = 'font:inherit;background:rgba(0,0,0,.2);color:inherit;border:0;border-radius:4px;padding:1px 6px;cursor:pointer'
        b.addEventListener('click', run)
        badge.append(b)
    }
    badge.append(select)
    action('drop', 'Disconnect every SSH session, as a network outage would', dropAllConnections)
    action('reset', 'Forget the demo config and tabs, and start over', () => {
        resetDemo()
        location.reload()
    })
    document.body.append(badge)
}

export async function startDemo (injector: Injector, state: DemoState): Promise<void> {
    showBadge(state)
    const { runScenario } = await import('./scenario')
    await runScenario(injector, state.fresh)
}
