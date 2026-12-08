/**
 * Settings part of the boot probe (ui-settings): opens the settings tab
 * through its command, flips a toggle on the Window page by clicking it, and
 * reads the config file back from disk through the Backend.
 */
import { AppService, Backend, ConfigService, ModalService, type Injector } from 'tabby-core'
import { SettingsCommandProvider, EditProfileGroupModal, HotkeyInputModal } from 'tabby-settings'

export interface SettingsProbeReport {
    opened: boolean
    pages: string[]
    toggled: boolean
    savedOnDisk: boolean
    restartPrompt: boolean
    pluginsPage: boolean
    error?: string
}

async function waitFor<T> (fn: () => T|null|undefined|false, timeout = 5000): Promise<T|null> {
    const start = Date.now()
    while (Date.now() - start < timeout) {
        const value = fn()
        if (value) {
            return value
        }
        await new Promise(resolve => setTimeout(resolve, 50))
    }
    return null
}

/** Polls the config file on disk until it does (or does not) contain `text` */
async function diskContains (backend: Backend, text: string, wanted: boolean): Promise<boolean> {
    for (let i = 0; i < 50; i++) {
        if ((await backend.config.read()).includes(text) === wanted) {
            return true
        }
        await new Promise(resolve => setTimeout(resolve, 100))
    }
    return false
}

export async function probeSettings (injector: Injector): Promise<SettingsProbeReport> {
    const report: SettingsProbeReport = { opened: false, pages: [], toggled: false, savedOnDisk: false, restartPrompt: false, pluginsPage: false }
    try {
        const backend = injector.get(Backend)
        const config = injector.get(ConfigService)
        const commands = injector.get(SettingsCommandProvider)
        commands.open('window')
        const root = await waitFor(() => document.querySelector('settings-tab .settings-tab'))
        report.opened = !!root && injector.get(AppService).activeTab?.title === 'Settings'
        report.pages = Array.from(root?.querySelectorAll('.nav-link') ?? []).map(x => x.textContent?.trim() ?? '')

        const line = await waitFor(() => Array.from(document.querySelectorAll('settings-tab .form-line'))
            .find(x => x.querySelector('.title')?.textContent === 'Close the window after closing the last tab'))
        const toggle = line?.querySelector<HTMLInputElement>('input[type=checkbox]')
        if (toggle) {
            const before = !!config.store.appearance.lastTabClosesWindow
            toggle.click()
            report.toggled = config.store.appearance.lastTabClosesWindow === !before
            const expected = `lastTabClosesWindow: ${!before}`
            report.savedOnDisk = await diskContains(backend, expected, true)
            // restore
            toggle.click()
            await diskContains(backend, expected, false)
        }

        config.requestRestart()
        report.restartPrompt = !!await waitFor(() => document.querySelector('settings-tab .restart-button'))
        config.restartRequested = false

        commands.open('plugins')
        report.pluginsPage = !!await waitFor(() => document.querySelector('.plugins-settings-tab'))
    } catch (error: any) {
        report.error = String(error?.stack ?? error)
    }
    return report
}

/**
 * Screenshot tour (`TABBY_SETTINGS_PROBE_TOUR=<file>`): shows each page and
 * two modals in turn, writing the current step's name to `<file>` and waiting
 * for an external tool to take a screenshot (it deletes the file when done).
 */
export async function settingsTour (injector: Injector, marker: string): Promise<void> {
    const backend = injector.get(Backend)
    const commands = injector.get(SettingsCommandProvider)
    const modals = injector.get(ModalService)
    const step = async (name: string) => {
        await new Promise(resolve => setTimeout(resolve, 700))
        await backend.fs.writeFile(marker, new TextEncoder().encode(name))
        for (let i = 0; i < 100 && await backend.fs.exists(marker); i++) {
            await new Promise(resolve => setTimeout(resolve, 100))
        }
    }
    for (const page of ['application', 'profiles', 'hotkeys', 'window', 'vault', 'config-sync', 'plugins', 'config-file']) {
        commands.open(page)
        await step(page)
    }
    commands.open('profiles')
    const group = modals.open(EditProfileGroupModal as any, { group: { id: 'new', name: 'Servers', icon: 'fas fa-server' }, providers: [] }, { size: 'lg' })
    await step('group-modal')
    group.dismiss()
    commands.open('hotkeys')
    const hotkey = modals.open(HotkeyInputModal, {}, { keyboard: false })
    await step('hotkey-modal')
    hotkey.dismiss()
    await backend.fs.writeFile(marker, new TextEncoder().encode('done'))
}
