import { Injectable } from '../di'
import { HostWindowService } from '../api/hostWindow'
import type { CLIEvent } from '../api/cli'
import { ModalService } from '../ui/modal'
import { NotificationsService } from '../ui/notifications'
import { TranslateService } from '../ui/i18n'
import { showConfirmModal } from '../components/confirmModal.component'
import { ConfigService } from './config.service'

/** Commands that `tabby://` links (and the command line) can run, as stored in `linkConfirmations` */
export type LinkAction = 'open'|'quickConnect'|'profile'|'recent'|'run'|'paste'

/** `ask` shows a prompt; `allow` and `deny` are what "Don't ask again" stores */
export type LinkConfirmation = 'ask'|'allow'|'deny'

/** Every {@link LinkAction}. */
export const LINK_ACTIONS: LinkAction[] = ['open', 'quickConnect', 'profile', 'recent', 'run', 'paste']

/**
 * Run a command and paste text into the terminal: these also ask on the command line, and a link
 * always asks for them (it can be blocked, never allowed for good) - a page that could run
 * commands or type into a shell without asking could do anything.
 */
const COMMAND_ACTIONS: ReadonlySet<LinkAction> = new Set(['run', 'paste'])

/**
 * Confirms commands that come from `tabby://` links before they are carried out. Any web page can
 * open such a link, so opening a shell in a folder the page chose, connecting to a host it chose
 * or opening a profile asks first. The prompt has a "Don't ask again" checkbox that stores the
 * answer per action in `linkConfirmations`; Settings → Application lists and resets them.
 *
 * Commands from the command line don't ask, except `run` and `paste`, which always did.
 */
@Injectable({ providedIn: 'root' })
export class LinkConfirmationService {
    /** @hidden */
    constructor (
        private config: ConfigService,
        private modals: ModalService,
        private hostWindow: HostWindowService,
        private notifications: NotificationsService,
        private translate: TranslateService,
    ) { }

    /** The stored answer for `action` */
    get (action: LinkAction): LinkConfirmation {
        const value = this.config.store.linkConfirmations?.[action]
        return value === 'allow' || value === 'deny' ? value : 'ask'
    }

    /** Stores the answer for `action` and saves the config. */
    set (action: LinkAction, value: LinkConfirmation): void {
        this.config.store.linkConfirmations ??= {}
        this.config.store.linkConfirmations[action] = value
        this.config.save()
    }

    /** Whether "Don't ask again" may allow `action` for the given source */
    canRemember (action: LinkAction, fromUrl: boolean): boolean {
        return !(fromUrl && COMMAND_ACTIONS.has(action))
    }

    /**
     * Resolves true if `event` may go ahead: asks unless it comes from the command line or the
     * user answered for good before.
     * @param message - The question, naming what will be opened or run
     * @param okLabel - The label of the button that goes ahead
     */
    async confirm (event: CLIEvent, action: LinkAction, message: string, okLabel: string): Promise<boolean> {
        const fromUrl = !!event.argv.fromUrl
        if (!fromUrl && !COMMAND_ACTIONS.has(action)) {
            return true
        }
        const stored = this.get(action)
        if (stored === 'deny') {
            this.notifications.notice(this.translate.instant('Blocked a "{action}" request. You can allow it in Settings > Application.', { action }))
            return false
        }
        const canRemember = this.canRemember(action, fromUrl)
        if (stored === 'allow' && canRemember) {
            return true
        }

        this.hostWindow.bringToFront()
        const result = await showConfirmModal(this.modals, {
            message,
            buttons: [okLabel, this.translate.instant('Cancel')],
            defaultId: 0,
            cancelId: 1,
            checkboxLabel: canRemember ? this.translate.instant('Don\'t ask again') : undefined,
        })
        const confirmed = result.response === 0
        if (canRemember && result.checkboxChecked) {
            this.set(action, confirmed ? 'allow' : 'deny')
        }
        return confirmed
    }
}
