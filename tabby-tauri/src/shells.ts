import { Injectable } from '@angular/core'
import { Backend, DetectedShell, LogService, Logger, TranslateService } from 'tabby-core'
import { ShellProvider, Shell } from 'tabby-local'
import { resolveShellIcon, translateShellName } from './shellIcons'

/**
 * All local shells, from `shells_detect`. The Rust side ports every tabby-electron shell
 * provider, including the hidden `default` shell and the `terminal.identification` env vars;
 * this provider resolves icon keys to SVGs and translates the default shell's name.
 */
@Injectable()
export class TauriShellProvider extends ShellProvider {
    private logger: Logger

    constructor (
        private backend: Backend,
        private translate: TranslateService,
        log: LogService,
    ) {
        super()
        this.logger = log.create('shells')
    }

    async provide (): Promise<Shell[]> {
        let detected: DetectedShell[]
        try {
            detected = await this.backend.system.detectShells()
        } catch (error) {
            this.logger.error('Shell detection failed:', error)
            return []
        }
        return detected.map(shell => ({
            ...shell,
            name: translateShellName(shell.name, (key, params) => this.translate.instant(key, params)),
            env: { ...shell.env ?? {} },
            icon: resolveShellIcon(shell.icon),
        }))
    }
}
