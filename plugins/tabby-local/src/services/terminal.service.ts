import { Injectable, Logger, LogService, ConfigService, ProfilesService, PartialProfile, Backend } from 'tabby-core'
import { TerminalTabComponent } from '../components/terminalTab.component'
import { LocalProfile } from '../api'
import { resolveGuestCWD } from '../wslPath'
import { isDirectory } from '../util'

/** Opens local terminal tabs */
@Injectable({ providedIn: 'root' })
export class TerminalService {
    private logger: Logger

    /** @hidden */
    private constructor (
        private profilesService: ProfilesService,
        private config: ConfigService,
        private backend: Backend,
        log: LogService,
    ) {
        this.logger = log.create('terminal')
    }

    /** The profile chosen as default in the settings, else the first built-in local one */
    async getDefaultProfile (): Promise<PartialProfile<LocalProfile>> {
        const profiles = await this.profilesService.getProfiles()
        let profile = profiles.find(x => x.id === this.config.store.terminal.profile)
        if (!profile) {
            profile = profiles.filter(x => x.type === 'local' && x.isBuiltin)[0]
        }
        return profile
    }

    /**
     * Launches a new terminal with a specific shell and CWD
     * @param pause - Wait for a keypress when the shell exits
     */
    async openTab (profile?: PartialProfile<LocalProfile>|null, cwd?: string|null, pause?: boolean): Promise<TerminalTabComponent|null> {
        if (!profile) {
            profile = await this.getDefaultProfile()
        }

        const fullProfile = this.profilesService.getConfigProxyForProfile(profile)

        cwd = resolveGuestCWD(cwd ?? fullProfile.options.cwd, fullProfile.options.fsBase)

        if (cwd && !await isDirectory(this.backend, cwd)) {
            console.warn('Ignoring invalid CWD:', cwd)
            cwd = null
        }

        // Not the options: their environment and arguments can hold secrets, and info logs go to a file
        this.logger.info(`Starting profile ${fullProfile.name}`)
        const options = {
            ...fullProfile.options,
            pauseAfterExit: fullProfile.options.pauseAfterExit || pause,
            cwd: cwd ?? undefined,
        }

        return (await this.profilesService.openNewTabForProfile({
            ...fullProfile,
            options,
        })) as TerminalTabComponent|null
    }
}
