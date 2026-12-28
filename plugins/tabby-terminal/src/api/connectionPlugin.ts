import {
    Command, CommandContext, CommandProvider, HotkeyDescription, HotkeyProvider, Injector, NewTabParameters, ProfilesService, Provider, RecoveryToken,
    TabRecoveryProvider, TranslateService, Type,
} from 'tabby-core'

import { ConnectableTerminalTabComponent } from './connectableTerminalTab.component'

/** Arguments of {@link connectionTabProviders}. */
export interface ConnectionTabProvidersOptions<T extends ConnectableTerminalTabComponent<any>> {
    /** The profile type: recovery token `app:<type>-tab`, command `<type>:restart-session`, hotkey `restart-<type>-session` */
    type: string
    tab: Type<T>
    /** Name of the restart command and hotkey; pass it as an `_()` literal so `i18n:extract` finds it */
    restartLabel: string
    /** More hotkeys of the plugin, names as `_()` literals */
    hotkeys?: HotkeyDescription[]
}

/** Recovers tabs whose token type is `app:<type>-tab`, the one {@link ConnectableTerminalTabComponent.getRecoveryToken} writes */
export class ConnectionTabRecoveryProvider<T extends ConnectableTerminalTabComponent<any>> extends TabRecoveryProvider<T> {
    constructor (private injector: Injector, private type: string, private tab: Type<T>) { super() }

    async applicableTo (recoveryToken: RecoveryToken): Promise<boolean> {
        return recoveryToken.type === `app:${this.type}-tab`
    }

    async recover (recoveryToken: RecoveryToken): Promise<NewTabParameters<T>> {
        return {
            type: this.tab,
            inputs: {
                profile: this.injector.get(ProfilesService).getConfigProxyForProfile(recoveryToken.profile),
                savedState: recoveryToken.savedState,
            } as any,
        }
    }
}

/** Translates the names on each call, so they follow a language change */
export class ConnectionHotkeyProvider extends HotkeyProvider {
    constructor (private translate: TranslateService, private descriptions: HotkeyDescription[]) { super() }

    /** The hotkeys with their names translated into the current language. */
    async provide (): Promise<HotkeyDescription[]> {
        return this.descriptions.map(h => ({ id: h.id, name: this.translate.instant(h.name) }))
    }
}

/** "Restart current session" for the focused tab of one connection type */
export class RestartSessionCommandProvider<T extends ConnectableTerminalTabComponent<any>> extends CommandProvider {
    constructor (private translate: TranslateService, private type: string, private tab: Type<T>, private label: string) { super() }

    /** The restart command when the focused tab is of this connection type, else nothing. */
    async provide (context: CommandContext): Promise<Command[]> {
        const tab = context.tab
        if (!(tab instanceof this.tab)) {
            return []
        }
        return [{
            id: `${this.type}:restart-session`,
            label: this.translate.instant(this.label),
            locations: [],
            hotkey: `restart-${this.type}-session`,
            run: async () => tab.reconnect(),
        }]
    }
}

/** The tab recovery, hotkey and command providers a connection plugin registers */
export function connectionTabProviders<T extends ConnectableTerminalTabComponent<any>> (options: ConnectionTabProvidersOptions<T>): Provider[] {
    const { type, tab, restartLabel } = options
    const hotkeys = [...options.hotkeys ?? [], { id: `restart-${type}-session`, name: restartLabel }]
    return [
        { provide: TabRecoveryProvider, useFactory: (injector: Injector) => new ConnectionTabRecoveryProvider(injector, type, tab), deps: [Injector], multi: true },
        { provide: HotkeyProvider, useFactory: (translate: TranslateService) => new ConnectionHotkeyProvider(translate, hotkeys), deps: [TranslateService], multi: true },
        {
            provide: CommandProvider,
            useFactory: (translate: TranslateService) => new RestartSessionCommandProvider(translate, type, tab, restartLabel),
            deps: [TranslateService],
            multi: true,
        },
    ]
}
