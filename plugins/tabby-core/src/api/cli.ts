/** A command line or `tabby://` link to act on; `argv._[0]` is the subcommand. */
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
         * so a handler confirms with the user before acting on it (`LinkConfirmationService`).
         */
        fromUrl?: boolean,
    }
    cwd: string
    secondInstance: boolean
}

/** Handles command line events. Handlers run in descending `priority`; once one has matched, later `firstMatchOnly` ones are skipped. */
export abstract class CLIHandler {
    priority: number
    firstMatchOnly: boolean

    /** Act on the event if it is one this handler knows, and resolve true if it did. */
    abstract handle (event: CLIEvent): Promise<boolean>
}
