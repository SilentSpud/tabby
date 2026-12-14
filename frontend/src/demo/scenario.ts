/**
 * The demo's first-run state, built through the app's own services: tabs and a split, live log
 * output, the SFTP panel, port forwards (from the profiles) and file transfers in flight.
 */
import {
    AppService, Backend, ConfigService, PlatformService, ProfilesService, SplitTabComponent, TabsService,
    type BaseTabComponent, type Injector,
} from 'tabby-core'
import { SSHTabComponent } from 'tabby-ssh'
import { lastValueFrom } from 'rxjs'

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function until<T> (get: () => T|null|undefined|false, timeout = 20000): Promise<T|null> {
    const end = Date.now() + timeout
    while (Date.now() < end) {
        const value = get()
        if (value) {
            return value
        }
        await sleep(150)
    }
    return null
}

function send (tab: BaseTabComponent|null, text: string): void {
    (tab as any)?.sendInput?.(text)
}

/** Finds the open SSH tab of a profile, once its connection is up */
async function connectedTab (app: AppService, profileId: string, timeout = 20000): Promise<SSHTabComponent|null> {
    const find = () => app.tabs
        .flatMap(t => t instanceof SplitTabComponent ? t.getAllTabs() : [t])
        .find(t => t instanceof SSHTabComponent && t.profile.id === profileId) as SSHTabComponent|undefined
    return until(() => {
        const tab = find()
        return tab?.sshSession?.open && tab
    }, timeout)
}

/** Opens the demo's tabs; first run only, later loads get them from tab recovery */
async function openTabs (injector: Injector): Promise<void> {
    const app = injector.get(AppService)
    const profiles = injector.get(ProfilesService)
    const tabs = injector.get(TabsService)
    const all = await profiles.getProfiles()
    const profile = (id: string) => all.find(p => p.id === id) ?? null
    const open = async (id: string) => {
        const p = profile(id)
        return p ? profiles.openNewTabForProfile(p) : null
    }

    const local = await open('local:default')
    await sleep(400)
    send(local, 'neofetch\r')

    // prod-web-01 with the access log streaming, and the database beside it
    const web = await open('ssh:demo-prod-web')
    const webSplit = app.tabs.find(t => t instanceof SplitTabComponent && t.getAllTabs().includes(web!)) as SplitTabComponent|undefined
    const dbParams = profile('ssh:demo-prod-db') && await profiles.newTabParametersForProfile(profile('ssh:demo-prod-db')!)
    if (webSplit && web && dbParams) {
        await webSplit.addTab(tabs.create(dbParams), web, 'r')
    }

    await open('ssh:demo-pi')
    await open('telnet:demo-switch')
    await open('serial:demo-esp32')

    if (webSplit) {
        app.selectTab(webSplit)
    }
    const connected = await connectedTab(app, 'ssh:demo-prod-web')
    send(connected, 'tail -f /var/log/nginx/access.log\r')
    const pi = await connectedTab(app, 'ssh:demo-pi')
    await pi?.openSFTP()
}

/**
 * Transfers in flight, on every load: the in-memory filesystems start over with the page.
 * Each host's transfers wait for its tab to connect (restored tabs do at startup: `recoverTabsConnect`).
 */
async function startTransfers (injector: Injector): Promise<void> {
    await Promise.all([webTransfers(injector), piTransfers(injector)])
}

async function webTransfers (injector: Injector): Promise<void> {
    const platform = injector.get(PlatformService)
    const downloads = await homeDownloads(injector)
    const web = await connectedTab(injector.get(AppService), 'ssh:demo-prod-web', Infinity)
    if (web?.sshSession) {
        const sftp = await web.sshSession.openSFTP()
        const backup = (await sftp.readdir('/srv/backups')).find(f => f.name.endsWith('.sql.gz'))
        if (backup) {
            const download = await platform.startDownload(backup.name, backup.mode, backup.size, `${downloads}/${backup.name}`)
            if (download) {
                sftp.download(backup.fullPath, download).catch(() => null)
            }
        }
        const nginx = await sftp.stat('/etc/nginx/sites-available/app.conf')
        const small = await platform.startDownload('app.conf', nginx.mode, nginx.size, `${downloads}/app.conf`)
        if (small) {
            sftp.download(nginx.fullPath, small).catch(() => null)
        }
        const [upload] = await platform.startUpload({ multiple: false }, [`${downloads}/site-assets.zip`])
        if (upload) {
            sftp.upload(`/var/www/app/uploads/${upload.getName()}`, upload).catch(() => null)
        }
    }
}

async function piTransfers (injector: Injector): Promise<void> {
    const platform = injector.get(PlatformService)
    const downloads = await homeDownloads(injector)
    const pi = await connectedTab(injector.get(AppService), 'ssh:demo-pi', Infinity)
    if (pi?.sshSession) {
        const sftp = await pi.sshSession.openSFTP()
        const frames = await sftp.stat('/home/pi/timelapse/frames.tar')
        const download = await platform.startDownload('frames.tar', frames.mode, frames.size, `${downloads}/frames.tar`)
        if (download) {
            sftp.download(frames.fullPath, download).catch(() => null)
        }
    }
}

export async function runScenario (injector: Injector, fresh: boolean): Promise<void> {
    await lastValueFrom(injector.get(ConfigService).ready$)
    await sleep(300)
    if (fresh) {
        await openTabs(injector)
    }
    await startTransfers(injector)
}

async function homeDownloads (injector: Injector): Promise<string> {
    const os = await injector.get(Backend).system.osInfo()
    return os.platform === 'windows' ? `${os.homedir}\\Downloads` : `${os.homedir}/Downloads`
}
