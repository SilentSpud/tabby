/**
 * Remote-control hook for real-app tests (docs/migration/notes/w3-polish.md).
 *
 * Active only when the process environment has `TABBY_POLISH_PROBE=<dir>`. The
 * app then polls `<dir>` for `cmd-<n>.js` files, runs each as the body of an
 * async function with `(injector, h)` in scope, and writes the JSON result (or
 * error) to `cmd-<n>.json`. `h` holds the tabby modules and small helpers.
 * The harness (`frontend/scripts/polish/harness.py`) pairs this with real X11
 * input (xdotool) and screenshots, so tests drive the app like a user and read
 * back state through the same channel.
 */
import * as tabbyCore from 'tabby-core'
import * as tabbyTerminal from 'tabby-terminal'
import * as tabbyLocal from 'tabby-local'
import * as tabbySettings from 'tabby-settings'
import * as tabbySsh from 'tabby-ssh'
import { Backend, type Injector } from 'tabby-core'

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor<T> (what: string, fn: () => T|null|undefined|false|Promise<T|null|undefined|false>, timeout = 15000): Promise<T> {
    const start = Date.now()
    while (Date.now() - start < timeout) {
        const value = await fn()
        if (value) {
            return value
        }
        await sleep(50)
    }
    throw new Error(`Timed out waiting for ${what}`)
}

/** Text of an xterm-based terminal tab's active buffer */
function bufferText (tab: any): string {
    const buffer = tab?.frontend?.xterm?.buffer?.active
    if (!buffer) {
        return ''
    }
    const lines: string[] = []
    for (let i = 0; i < buffer.length; i++) {
        lines.push(buffer.getLine(i)?.translateToString(true) ?? '')
    }
    return lines.join('\n').trimEnd()
}

/** Viewport (CSS px) centre of the cell at `col`, `row` (0-based, viewport row) of a terminal tab */
function cellPosition (tab: any, col: number, row: number): { x: number, y: number } {
    const xterm = tab.frontend.xterm
    const screen = tab.frontend.xtermCore?.screenElement ?? tab.content.nativeElement.querySelector('.xterm-screen')
    const rect = screen.getBoundingClientRect()
    const w = rect.width / xterm.cols
    const h = rect.height / xterm.rows
    return { x: Math.round(rect.left + (col + 0.5) * w), y: Math.round(rect.top + (row + 0.5) * h) }
}

/** Finds `text` in the visible rows of a terminal tab */
function findInViewport (tab: any, text: string): { col: number, row: number }|null {
    const buffer = tab.frontend.xterm.buffer.active
    for (let row = 0; row < tab.frontend.xterm.rows; row++) {
        const line = buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? ''
        const col = line.indexOf(text)
        if (col >= 0) {
            return { col, row }
        }
    }
    return null
}

function describeTab (tab: any): any {
    return {
        type: tab?.constructor?.name,
        title: tab?.title,
        children: tab?.getAllTabs ? tab.getAllTabs().map(describeTab) : undefined,
    }
}

export async function runPolishProbe (injector: Injector): Promise<void> {
    const backend = injector.get(Backend)
    const env = await backend.system.envVars().catch(() => ({} as Record<string, string>))
    const dir = env.TABBY_POLISH_PROBE
    if (!dir) {
        return
    }
    const helpers = {
        core: tabbyCore, terminal: tabbyTerminal, local: tabbyLocal, settings: tabbySettings, ssh: tabbySsh,
        sleep, waitFor, bufferText, cellPosition, findInViewport, describeTab,
        get: (token: any) => injector.get(token),
        /** The focused pane of the active tab */
        activeTerm: () => {
            const tab: any = injector.get(tabbyCore.AppService).activeTab
            return tab?.getFocusedTab ? tab.getFocusedTab() : tab
        },
        allTabs: () => injector.get(tabbyCore.AppService).tabs,
        state: {} as Record<string, any>,
    }
    ;(globalThis as any).__polish = helpers
    const AsyncFunction = Object.getPrototypeOf(async () => null).constructor
    console.log('POLISH_PROBE ready')
    await backend.fs.writeFile(`${dir}/ready`, 'ready')
    let n = 0
    for (;;) {
        const file = `${dir}/cmd-${n}.js`
        if (!await backend.fs.exists(file).catch(() => false)) {
            await sleep(100)
            continue
        }
        const code = await backend.fs.readTextFile(file)
        let result: any
        try {
            const value = await new AsyncFunction('injector', 'h', code)(injector, helpers)
            result = { ok: true, value: value === undefined ? null : value }
        } catch (error: any) {
            result = { ok: false, error: `${error?.message ?? error}`, stack: `${error?.stack ?? ''}` }
        }
        let text: string
        try {
            text = JSON.stringify(result)
        } catch (error: any) {
            text = JSON.stringify({ ok: false, error: `unserialisable result: ${error}` })
        }
        await backend.fs.writeFile(`${dir}/cmd-${n}.json`, text)
        n++
    }
}
