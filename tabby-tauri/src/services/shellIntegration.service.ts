import { Injectable } from '@angular/core'
import { Backend, BackendNotSupportedError, HostAppService, Platform, hostInfo, hostPath } from 'tabby-core'
import { TauriBackend } from '../backend'

interface RegistryKeySpec {
    path: string
    value: string
    command: string
}

interface RegValue { type: 'sz', value: string }

/**
 * Explorer / Finder integration, ported from tabby-electron's ShellIntegrationService:
 * Windows context menu entries through the `registry_*` commands, macOS Automator workflows
 * copied into ~/Library/Services through `Backend.fs`.
 */
@Injectable({ providedIn: 'root' })
export class TauriShellIntegrationService {
    private automatorWorkflows = ['Open Tabby here.workflow', 'Paste path into Tabby.workflow']
    private registryKeys: RegistryKeySpec[] = [
        {
            path: 'Software\\Classes\\Directory\\Background\\shell\\Tabby',
            value: 'Open Tabby here',
            command: 'open "%V"',
        },
        {
            path: 'SOFTWARE\\Classes\\Directory\\shell\\Tabby',
            value: 'Open Tabby here',
            command: 'open "%V"',
        },
        {
            path: 'Software\\Classes\\*\\shell\\Tabby',
            value: 'Paste path into Tabby',
            command: 'paste "%V"',
        },
    ]

    private constructor (
        private backend: Backend,
        private hostApp: HostAppService,
    ) {
        this.updatePaths().catch(error => console.warn('Could not refresh shell integration', error))
    }

    isSupported (): boolean {
        return this.hostApp.platform === Platform.macOS || this.hostApp.platform === Platform.Windows
    }

    async isInstalled (): Promise<boolean> {
        if (this.hostApp.platform === Platform.macOS) {
            return this.backend.fs.exists(hostPath.join(await this.workflowsDestination(), this.automatorWorkflows[0]))
        } else if (this.hostApp.platform === Platform.Windows) {
            return !!await this.registry('registry_get_key', { path: this.registryKeys[0].path })
        }
        return true
    }

    async install (): Promise<void> {
        if (this.hostApp.platform === Platform.macOS) {
            const source = await this.workflowsSource()
            const destination = await this.workflowsDestination()
            await this.backend.fs.mkdir(destination, { recursive: true })
            for (const wf of this.automatorWorkflows) {
                await this.copyRecursive(hostPath.join(source, wf), hostPath.join(destination, wf))
            }
        } else if (this.hostApp.platform === Platform.Windows) {
            const exe = await this.executable()
            for (const key of this.registryKeys) {
                await this.registry('registry_create_key', { path: key.path })
                await this.registry('registry_create_key', { path: key.path + '\\command' })
                await this.setString(key.path, '', key.value)
                await this.setString(key.path, 'Icon', exe)
                await this.setString(key.path + '\\command', '', exe + ' ' + key.command)
            }

            for (const legacy of [
                'Software\\Classes\\Directory\\Background\\shell\\Open Tabby here',
                'Software\\Classes\\*\\shell\\Paste path into Tabby',
            ]) {
                if (await this.registry('registry_get_key', { path: legacy })) {
                    await this.registry('registry_delete_key', { path: legacy })
                }
            }
        }
    }

    async remove (): Promise<void> {
        if (this.hostApp.platform === Platform.macOS) {
            const destination = await this.workflowsDestination()
            for (const wf of this.automatorWorkflows) {
                await this.backend.fs.remove(hostPath.join(destination, wf), { recursive: true }).catch(() => null)
            }
        } else if (this.hostApp.platform === Platform.Windows) {
            for (const key of this.registryKeys) {
                await this.registry('registry_delete_key', { path: key.path })
            }
        }
    }

    private async updatePaths (): Promise<void> {
        // Update paths in case of an update
        if (this.hostApp.platform === Platform.Windows && await this.isInstalled()) {
            await this.install()
        }
    }

    private async executable (): Promise<string> {
        const info = await this.backend.system.appInfo()
        if (!info.executable) {
            throw new Error('The app executable path is unknown')
        }
        return info.executable
    }

    /** `<resources>/extras/automator-workflows` (Contents/Resources in the app bundle) */
    private async workflowsSource (): Promise<string> {
        const info = await this.backend.system.appInfo()
        const resources = info.resourcesDir ?? (info.executable ? hostPath.join(hostPath.dirname(hostPath.dirname(info.executable)), 'Resources') : null)
        if (!resources) {
            throw new Error('The app resources directory is unknown')
        }
        return hostPath.join(resources, 'extras', 'automator-workflows')
    }

    private async workflowsDestination (): Promise<string> {
        const home = hostInfo.homedir || (await this.backend.system.osInfo()).homedir
        return hostPath.join(home, 'Library', 'Services')
    }

    private async copyRecursive (from: string, to: string): Promise<void> {
        const stat = await this.backend.fs.stat(from)
        if (stat.isDirectory) {
            await this.backend.fs.mkdir(to, { recursive: true })
            for (const entry of await this.backend.fs.readDir(from)) {
                await this.copyRecursive(hostPath.join(from, entry.name), hostPath.join(to, entry.name))
            }
        } else {
            await this.backend.fs.writeFile(to, await this.backend.fs.readFile(from), { mode: stat.mode || undefined })
        }
    }

    private setString (path: string, name: string, value: string): Promise<unknown> {
        const regValue: RegValue = { type: 'sz', value }
        return this.registry('registry_set_value', { path, name, value: regValue })
    }

    /** `registry_*` commands of tabby-system, always on HKCU */
    private async registry<T = unknown> (cmd: string, args: Record<string, unknown>): Promise<T> {
        if (!(this.backend instanceof TauriBackend)) {
            throw new BackendNotSupportedError(cmd)
        }
        return this.backend.invoke<T>(cmd, { hive: 'HKCU', ...args })
    }
}
