import { Injectable, Inject } from '../di'
import { ConfigService } from './config.service'
import { PlatformService, BOOTSTRAP_DATA, HostAppService } from '../api'
import type { BootstrapData } from '../api'
import { hostInfo } from '../hostInfo'

/** Links back to the project. */
@Injectable({ providedIn: 'root' })
export class HomeBaseService {
    appVersion: string

    /** @hidden */
    private constructor (
        private config: ConfigService,
        private platform: PlatformService,
        private hostApp: HostAppService,
        @Inject(BOOTSTRAP_DATA) private bootstrapData: BootstrapData,
    ) {
        this.appVersion = platform.getAppVersion()
    }

    /** Opens the project page in the browser. */
    openGitHub (): void {
        this.platform.openExternal('https://github.com/SilentSpud/tabby')
    }

    /** Opens a new issue prefilled with the version, platform and third-party plugins. */
    reportBug (): void {
        let body = `Version: ${this.appVersion}\n`
        body += `Platform: ${this.hostApp.platform} ${hostInfo.arch} ${this.platform.getOSRelease()}\n`
        const plugins = this.bootstrapData.installedPlugins.filter(x => !x.isBuiltin).map(x => x.name)
        body += `Plugins: ${plugins.join(', ') || 'none'}\n`
        body += `Frontend: ${this.config.store.terminal?.frontend}\n\n`
        this.platform.openExternal(`https://github.com/SilentSpud/tabby/issues/new?body=${encodeURIComponent(body)}`)
    }
}
