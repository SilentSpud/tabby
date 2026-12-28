import { _, Injectable, Inject, Optional, ProfileProvider, NewTabParameters, ConfigService, SplitTabComponent, AppService, PartialProfile } from 'tabby-core'
import deepClone from 'clone-deep'
import { TerminalTabComponent } from './components/terminalTab.component'
import { LocalProfileSettings } from './components/localProfileSettings.component'
import { ShellProvider, Shell, SessionOptions, LocalProfile } from './api'

/** The `local` profile type, built from the shells of every `ShellProvider` */
@Injectable({ providedIn: 'root' })
export class LocalProfilesService extends ProfileProvider<LocalProfile> {
    id = 'local'
    name = _('Local terminal')
    newProfileTitle = _('New Local Terminal')
    settingsComponent = LocalProfileSettings
    configDefaults = {
        options: {
            restoreFromPTYID: null,
            command: '',
            args: [],
            homeDirArgs: [],
            cwd: null,
            env: {
                __nonStructural: true,
            },
            width: null,
            height: null,
            shellType: null,
            pauseAfterExit: false,
            runAsAdministrator: false,
            fsBase: null,
        },
    }

    constructor (
        private app: AppService,
        private config: ConfigService,
        @Optional() @Inject(ShellProvider) private shellProviders: ShellProvider[]|null,
    ) {
        super()
    }

    /** One profile per detected shell, with the id `local:<shell id>` */
    async getBuiltinProfiles (): Promise<PartialProfile<LocalProfile>[]> {
        return (await this.getShells()).map(shell => ({
            id: `local:${shell.id}`,
            type: 'local',
            name: shell.name,
            icon: shell.icon,
            options: this.optionsFromShell(shell),
            isBuiltin: true,
        }))
    }

    /** A profile without a `cwd` takes the working directory of the focused local terminal */
    async getNewTabParameters (profile: LocalProfile): Promise<NewTabParameters<TerminalTabComponent>> {
        profile = deepClone({ ...profile })

        if (!profile.options.cwd) {
            if (this.app.activeTab instanceof TerminalTabComponent && this.app.activeTab.session) {
                profile.options.cwd = await this.app.activeTab.session.getWorkingDirectory() ?? null
            }
            if (this.app.activeTab instanceof SplitTabComponent) {
                const focusedTab = this.app.activeTab.getFocusedTab()

                if (focusedTab instanceof TerminalTabComponent && focusedTab.session) {
                    profile.options.cwd = await focusedTab.session.getWorkingDirectory() ?? null
                }
            }
        }

        return {
            type: TerminalTabComponent,
            inputs: {
                profile,
            },
        }
    }

    /** Shells from all enabled `ShellProvider`s */
    async getShells (): Promise<Shell[]> {
        const shellLists = await Promise.all(this.config.enabledServices(this.shellProviders ?? []).map(x => x.provide()))
        return shellLists.reduce((a, b) => a.concat(b), [])
    }

    /** Session options that start `shell`, with defaults for the rest */
    optionsFromShell (shell: Shell): SessionOptions {
        return {
            ...this.configDefaults.options,
            command: shell.command,
            args: shell.args ?? [],
            homeDirArgs: shell.homeDirArgs ?? [],
            env: shell.env,
            cwd: shell.cwd ?? null,
            shellType: shell.shellType ?? null,
            fsBase: shell.fsBase ?? null,
        }
    }

    /** Suggests the command as the name */
    getSuggestedName (profile: LocalProfile): string {
        return this.getDescription(profile)
    }

    /** The command the profile runs */
    getDescription (profile: PartialProfile<LocalProfile>): string {
        return profile.options?.command ?? ''
    }
}
