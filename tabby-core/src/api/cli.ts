import type { PlatformService } from './platform'
import type { TranslateService } from '../ui/i18n'

export interface CLIEvent {
    argv: {
        _: string[],
        // Commands are hardcoded for now
        directory?: string,
        command?: string[],
        profileName?: string,
        text?: string,
        escape?: boolean,
        providerId?: string,
        query?: string,
        debug?: boolean,
        hidden?: boolean,
        profileNumber?: number,
        /**
         * Parsed from a `tabby://` link rather than the command line. Any web page can open one,
         * so a handler confirms with the user before acting on it.
         */
        fromUrl?: boolean,
    }
    cwd: string
    secondInstance: boolean
}

export abstract class CLIHandler {
    priority: number
    firstMatchOnly: boolean

    abstract handle (event: CLIEvent): Promise<boolean>
}

/**
 * Asks before acting on a `tabby://` link (`event.argv.fromUrl`): any web page can open one, and
 * opening a shell in a folder the page chose or connecting to a host it chose is not harmless.
 * Resolves true when the user agrees.
 */
export async function confirmLinkAction (platform: Pick<PlatformService, 'showMessageBox'>, translate: Pick<TranslateService, 'instant'>, target: string): Promise<boolean> {
    const result = await platform.showMessageBox({
        type: 'warning',
        message: translate.instant('A tabby:// link wants to open "{target}". Continue?', { target }),
        buttons: [
            translate.instant('Open'),
            translate.instant('Cancel'),
        ],
        defaultId: 0,
        cancelId: 1,
    })
    return result.response === 0
}
