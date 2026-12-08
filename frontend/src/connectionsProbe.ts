/**
 * Real-app self-test for SSH, SFTP, Telnet and serial tabs, used by
 * docs/migration/notes/ui-connections.md.
 *
 * Runs only when the process environment has `TABBY_CONNECTIONS_PROBE=<file>`,
 * a JSON spec written by the test harness:
 *
 * ```json
 * { "report": "/tmp/x/report.json",
 *   "ssh": { "host": "127.0.0.1", "port": 2222, "user": "me", "key": "/tmp/x/id", "dir": "/tmp/x/remote",
 *            "upload": "/tmp/x/local/up.txt", "downloadTo": "/tmp/x/local/down.txt" },
 *   "telnet": { "host": "127.0.0.1", "port": 2323 },
 *   "serial": { "path": "/tmp/x/ttyS0", "baudRate": 9600 },
 *   "screenshotPause": 1500, "quit": true }
 * ```
 *
 * Everything goes through the UI where it can: tabs are opened from
 * profiles, the host key prompt is answered by clicking, the SFTP panel is
 * opened from the toolbar, navigated by editing the path, and uploads and
 * downloads start from its buttons and context menu (only the native file
 * dialogs are bypassed by passing paths to PlatformService).
 */
import { AppService, Backend, HostAppService, PlatformService, ProfilesService, type Injector } from 'tabby-core'

interface ProbeSpec {
    report: string
    ssh?: { host: string, port: number, user: string, key: string, dir: string, upload: string, downloadTo: string }
    telnet?: { host: string, port: number }
    serial?: { path: string, baudRate: number }
    screenshotPause?: number
    quit?: boolean
}

type Steps = Record<string, unknown>

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor<T> (what: string, fn: () => T|null|undefined|false, timeout = 15000): Promise<T> {
    const start = Date.now()
    while (Date.now() - start < timeout) {
        const value = fn()
        if (value) {
            return value
        }
        await sleep(50)
    }
    throw new Error(`Timed out waiting for ${what}`)
}

/** Collects what a terminal tab prints (its `output$` carries decoded text) */
function collectOutput (tab: any): { text: () => string } {
    let text = ''
    tab.output$.subscribe((s: string) => { text += s })
    return { text: () => text }
}

function hostOf (tab: any): HTMLElement {
    return tab.hostElement as HTMLElement
}

async function screenshotPause (spec: ProbeSpec, name: string): Promise<void> {
    if (spec.screenshotPause) {
        // the harness takes a screenshot when it sees this line in the log
        console.log(`PROBE_SCREENSHOT ${name}`)
        await sleep(spec.screenshotPause)
    }
}

async function probeSSH (injector: Injector, spec: ProbeSpec, steps: Steps): Promise<void> {
    const ssh = spec.ssh!
    const profiles = injector.get(ProfilesService)
    const app = injector.get(AppService)
    const platform = injector.get(PlatformService)
    const backend = injector.get(Backend)

    const tab: any = await profiles.openNewTabForProfile({
        type: 'ssh',
        name: 'Probe SSH',
        options: {
            host: ssh.host,
            port: ssh.port,
            user: ssh.user,
            auth: 'publicKey',
            privateKeys: [`file://${ssh.key}`],
            reuseSession: false,
        },
    } as any)
    steps.sshTabOpened = !!tab && tab.constructor.name
    const output = collectOutput(await waitFor('ssh tab frontend', () => tab.frontend && tab))

    // Host key prompt: answer through the modal
    const acceptOnce = await waitFor('host key modal', () => [...document.querySelectorAll<HTMLButtonElement>('.modal-footer button')]
        .find(b => /once/i.test(b.textContent ?? '')))
    steps.hostKeyDigestShown = document.querySelector('.modal .current-digest')?.textContent ?? null
    await screenshotPause(spec, 'ssh-host-key')
    acceptOnce.click()

    await waitFor('ssh session open', () => tab.session?.open, 20000)
    steps.sshConnected = true
    tab.sendInput('echo "ui-conn says $((6 * 7))"\r')
    await waitFor('command output', () => output.text().includes('ui-conn says 42'))
    steps.sshCommandOutput = 'ui-conn says 42'
    steps.toolbarStatus = !!hostOf(tab).querySelector('.terminal-toolbar .fa-circle.text-success')
    await screenshotPause(spec, 'ssh-terminal')

    // SFTP panel from the toolbar
    hostOf(tab).querySelector<HTMLButtonElement>('.ssh-open-sftp')!.click()
    const panel = await waitFor('sftp panel', () => hostOf(tab).querySelector<HTMLElement>('.sftp-panel'))
    await waitFor('sftp listing', () => panel.querySelector('.list-group'))

    // Navigate by editing the path
    panel.querySelector<HTMLElement>('.breadcrumb')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    const pathInput = await waitFor('path input', () => panel.querySelector<HTMLInputElement>('.header input'))
    pathInput.value = ssh.dir
    pathInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    pathInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    const names = () => [...panel.querySelectorAll('.sftp-item .name')].map(x => x.textContent)
    await waitFor('remote dir listing', () => names().includes('remote.txt'))
    steps.sftpListing = names()
    await screenshotPause(spec, 'sftp-panel')

    // Upload through the "Upload files" button
    const originalStartUpload = platform.startUpload.bind(platform)
    platform.startUpload = (options?: any) => originalStartUpload(options, [ssh.upload])
    ;[...panel.querySelectorAll<HTMLButtonElement>('.header button')].find(b => b.textContent?.includes('Upload files'))!.click()
    await waitFor('uploaded file listed', () => names().includes('up.txt'))
    platform.startUpload = originalStartUpload
    const uploaded = new TextDecoder().decode(await backend.fs.readFile(`${ssh.dir}/up.txt`))
    steps.sftpUpload = uploaded

    // Download through the context menu's "Download" command
    const originalStartDownload = platform.startDownload.bind(platform)
    platform.startDownload = (name: string, mode: number, size: number) => originalStartDownload(name, mode, size, ssh.downloadTo)
    const originalPopup = platform.popupContextMenu.bind(platform)
    let menuLabels: string[] = []
    platform.popupContextMenu = (menu: any[]) => {
        menuLabels = menu.map(x => x.label).filter(Boolean)
        menu.find(x => x.label === 'Download')?.click?.()
    }
    const remoteItem = [...panel.querySelectorAll<HTMLElement>('.sftp-item')].find(x => x.querySelector('.name')?.textContent === 'remote.txt')!
    remoteItem.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    steps.sftpContextMenu = await waitFor('context menu', () => menuLabels.length && menuLabels)
    let downloadedText = ''
    await waitFor('downloaded file', () => {
        backend.fs.readFile(ssh.downloadTo).then(b => { downloadedText = new TextDecoder().decode(b) }, () => null)
        return downloadedText.length > 0
    })
    platform.startDownload = originalStartDownload
    platform.popupContextMenu = originalPopup
    steps.sftpDownload = downloadedText

    // Create a directory through the modal
    ;[...panel.querySelectorAll<HTMLButtonElement>('.header button')].find(b => b.textContent?.includes('Create directory'))!.click()
    const dirInput = await waitFor('create dir modal', () => document.querySelector<HTMLInputElement>('.modal input'))
    dirInput.value = 'made-by-probe'
    dirInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await sleep(50)
    document.querySelector<HTMLButtonElement>('.modal .btn-success')!.click()
    await waitFor('created dir', () => panel.querySelector('.breadcrumb')?.textContent?.includes('made-by-probe'))
    steps.sftpMkdir = (await backend.fs.stat(`${ssh.dir}/made-by-probe`)).isDirectory

    // Close the panel, then the tab (disconnect)
    panel.querySelector<HTMLButtonElement>('.sftp-close')!.click()
    await waitFor('panel closed', () => !hostOf(tab).querySelector('.sftp-panel'))
    steps.sftpClosed = true
    tab.destroy()
    await waitFor('tab closed', () => !app.tabs.includes(tab))
}

async function probeTelnet (injector: Injector, spec: ProbeSpec, steps: Steps): Promise<void> {
    const profiles = injector.get(ProfilesService)
    const tab: any = await profiles.openNewTabForProfile({
        type: 'telnet',
        name: 'Probe Telnet',
        options: { host: spec.telnet!.host, port: spec.telnet!.port, inputMode: null, outputNewlines: null },
    } as any)
    const output = collectOutput(await waitFor('telnet frontend', () => tab.frontend && tab))
    await waitFor('telnet greeting', () => output.text().includes('hello from telnet'))
    steps.telnetGreeting = true
    tab.sendInput('ping\r')
    await waitFor('telnet echo', () => output.text().includes('echo: ping'))
    steps.telnetEcho = true
    steps.telnetToolbar = hostOf(tab).querySelector('.terminal-toolbar strong')?.textContent ?? null
    await screenshotPause(spec, 'telnet-tab')
    tab.destroy()
}

async function probeSerial (injector: Injector, spec: ProbeSpec, steps: Steps): Promise<void> {
    const profiles = injector.get(ProfilesService)
    const tab: any = await profiles.openNewTabForProfile({
        type: 'serial',
        name: 'Probe Serial',
        options: { port: spec.serial!.path, baudrate: spec.serial!.baudRate },
    } as any)
    const output = collectOutput(await waitFor('serial frontend', () => tab.frontend && tab))
    await waitFor('serial open', () => tab.session?.open)
    tab.sendInput('serial-ping\r')
    await waitFor('serial echo', () => output.text().includes('serial-ping'))
    steps.serialEcho = true
    steps.serialToolbar = hostOf(tab).querySelector('.terminal-toolbar strong')?.textContent ?? null
    steps.serialTitle = tab.title
    await screenshotPause(spec, 'serial-tab')
    tab.destroy()
}

export async function runConnectionsProbe (injector: Injector): Promise<void> {
    const backend = injector.get(Backend)
    const env = await backend.system.envVars().catch(() => ({} as Record<string, string>))
    if (!env.TABBY_CONNECTIONS_PROBE) {
        return
    }
    const spec: ProbeSpec = JSON.parse(new TextDecoder().decode(await backend.fs.readFile(env.TABBY_CONNECTIONS_PROBE)))
    const steps: Steps = {}
    const errors: string[] = []
    await waitFor('app ready', () => document.querySelector('.tab-bar, [data-testid="tab-bar"]'), 20000).catch(() => null)

    for (const [name, fn] of [['ssh', probeSSH], ['telnet', probeTelnet], ['serial', probeSerial]] as const) {
        if (!spec[name]) {
            continue
        }
        try {
            await fn(injector, spec, steps)
            steps[`${name}Ok`] = true
        } catch (error: any) {
            errors.push(`${name}: ${error?.message ?? error} @ ${error?.stack ?? ''}`)
            steps[`${name}Ok`] = false
        }
    }

    const report = { ok: errors.length === 0, steps, errors }
    console.log('Connections probe:', JSON.stringify(report))
    await backend.fs.writeFile(spec.report, JSON.stringify(report, null, 2))
    if (spec.quit) {
        injector.get(HostAppService).quit()
    }
}
