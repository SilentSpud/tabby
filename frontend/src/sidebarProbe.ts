/**
 * Real-app self-test for tabby-better-sidebar, used by
 * docs/migration/notes/ui-sidebar.md.
 *
 * Runs only when the process environment has `TABBY_SIDEBAR_PROBE=<file>`.
 * Drives the sidebar through its DOM like a user: reads the seeded groups and
 * profiles, filters, collapses a group (and checks what was persisted), and
 * double-clicks a profile to open a tab. With `TABBY_SIDEBAR_PROBE_STEP=2` it
 * only checks that the collapse persisted from the previous run. Writes a JSON
 * report to `<file>`; `TABBY_SIDEBAR_PROBE_HOLD` (ms) waits before quitting,
 * for screenshots; `TABBY_SIDEBAR_PROBE_QUIT=1` quits.
 */
import { AppService, Backend, HostAppService, type Injector } from 'tabby-core'

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor<T> (fn: () => T|null|undefined|false, timeout = 15000): Promise<T|null> {
    const start = Date.now()
    while (Date.now() - start < timeout) {
        const value = fn()
        if (value) {
            return value
        }
        await sleep(50)
    }
    return null
}

const rowNames = () => [...document.querySelectorAll('.sidebar-plus-tree-host [data-profile-row] .item-name')]
    .filter(e => !(e as HTMLElement).closest('[hidden]') && (e as HTMLElement).offsetParent !== null)
    .map(e => e.textContent?.trim() ?? '')
const groupNames = () => [...document.querySelectorAll('.sidebar-plus-tree-host [data-group-id]')]
    .map(e => `${e.getAttribute('data-group-id')}:${e.textContent?.trim()}`)

export async function runSidebarProbe (injector: Injector): Promise<void> {
    const backend = injector.get(Backend)
    const env = await backend.system.envVars().catch(() => ({} as Record<string, string>))
    const target = env.TABBY_SIDEBAR_PROBE
    if (!target) {
        return
    }
    const app = injector.get(AppService)
    const errors: string[] = []
    const report: Record<string, unknown> = { step: env.TABBY_SIDEBAR_PROBE_STEP ?? '1', errors }
    try {
        const host = await waitFor(() => document.querySelector<HTMLElement>('.app-root .window > .sidebar-plus-tree-host, .app-root .sidebar-plus-tree-host'))
        report.rendered = !!host
        report.firstChildOfWindow = host?.parentElement?.classList.contains('window') && host.parentElement.firstElementChild === host
        await waitFor(() => rowNames().length > 0)
        report.groups = groupNames()
        report.rows = rowNames()
        report.collapsedStorage = window.localStorage.sidebarPlusGroupCollapsed ?? null

        if (report.step === '2') {
            report.ok = !!host && !rowNames().includes('web-1') && rowNames().includes('stage-1')
        } else {
            // Filter
            const input = document.querySelector<HTMLInputElement>('.sidebar-plus-tree-host input.form-control')
            if (!input) {
                throw new Error('no filter field')
            }
            input.value = 'stage'
            input.dispatchEvent(new InputEvent('input', { bubbles: true }))
            await sleep(500)
            report.filtered = rowNames()
            input.value = ''
            input.dispatchEvent(new InputEvent('input', { bubbles: true }))
            await sleep(500)
            report.unfiltered = rowNames()

            // Collapse "Prod"
            document.querySelector<HTMLElement>('.sidebar-plus-tree-host [data-group-id="g-prod"]')?.click()
            await sleep(500)
            report.afterCollapse = rowNames()
            report.collapsedStorageAfter = window.localStorage.sidebarPlusGroupCollapsed ?? null

            // Open a profile
            const tabsBefore = app.tabs.length
            const row = document.querySelector<HTMLElement>('.sidebar-plus-tree-host [data-profile-row][data-profile-id="p-stage"]')
            row?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
            await waitFor(() => app.tabs.length > tabsBefore, 10000)
            report.tabsBefore = tabsBefore
            report.tabs = app.tabs.map(t => t.title)
            report.ok = !!host
                && JSON.stringify(report.filtered) === JSON.stringify(['stage-1'])
                && (report.unfiltered as string[]).length > 1
                && !(report.afterCollapse as string[]).includes('web-1')
                && app.tabs.length > tabsBefore
        }
    } catch (error: any) {
        errors.push(String(error?.stack ?? error))
        report.ok = false
    }
    console.log('Sidebar probe:', report)
    await backend.fs.writeFile(target, JSON.stringify(report, null, 2))
    if (env.TABBY_SIDEBAR_PROBE_HOLD) {
        await sleep(parseInt(env.TABBY_SIDEBAR_PROBE_HOLD))
    }
    if (env.TABBY_SIDEBAR_PROBE_QUIT) {
        injector.get(HostAppService).quit()
    }
}
