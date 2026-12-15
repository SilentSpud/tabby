import { Injectable, Backend, ConfigService, DetectedShell, LogService, Logger, TranslateService } from 'tabby-core'
import { ShellProvider, Shell } from 'tabby-local'
import { resolveShellIcon, translateShellName } from './shellIcons'

/**
 * All local shells, from `shells_detect`. The Rust side ports every tabby-electron shell
 * provider, including the hidden `default` shell and the `terminal.identification` env vars;
 * this provider resolves icon keys to SVGs and translates the default shell's name.
 */
@Injectable()
export class TauriShellProvider extends ShellProvider {
    /** A shell installed meanwhile shows up after this long at most, or on the next window focus */
    static readonly CACHE_TTL_MS = 60_000

    private logger: Logger
    private cache: { at: number, key: string, shells: Promise<DetectedShell[]> }|null = null

    constructor (
        private backend: Backend,
        private translate: TranslateService,
        private config: ConfigService,
        log: LogService,
    ) {
        super()
        this.logger = log.create('shells')
        // Detection walks the registry and the filesystem, and every profile list asks for it
        window.addEventListener('focus', () => this.invalidate())
    }

    invalidate (): void {
        this.cache = null
    }

    async provide (): Promise<Shell[]> {
        let detected: DetectedShell[]
        try {
            detected = await this.detect()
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

    private detect (): Promise<DetectedShell[]> {
        // The Rust side reads this setting to pick the shells' env vars
        const key = JSON.stringify(this.config.store?.terminal?.identification ?? null)
        const now = Date.now()
        if (!this.cache || this.cache.key !== key || now - this.cache.at > TauriShellProvider.CACHE_TTL_MS) {
            const shells = this.backend.system.detectShells()
            this.cache = { at: now, key, shells }
            // A failure is not cached
            shells.catch(() => {
                if (this.cache?.shells === shells) {
                    this.cache = null
                }
            })
        }
        return this.cache.shells
    }
}
