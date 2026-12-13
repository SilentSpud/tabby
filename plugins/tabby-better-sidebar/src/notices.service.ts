import { toast } from 'solid-sonner'
import { Injectable } from 'tabby-core'

/**
 * How long a notice stays up. Tabby's own `notice()` hard-codes
 * a one-second duration, which is fine for "copied to clipboard" and far
 * too short for anything the user has to act on: "the file changed on the
 * server", "re-drag it to get the current version". Those were being missed.
 */
const NOTICE_TIMEOUT = 8000

/** Errors stay longer still: they usually carry a server message worth reading. */
const ERROR_TIMEOUT = 15000

/**
 * Notifications that last long enough to be read.
 *
 * Goes to solid-sonner's `toast()` directly rather than to
 * `NotificationsService`, whose `notice()` fixes the duration and offers no
 * way to change it. Same module instance and the same classes as Tabby's own
 * toasts (`toast toast-info|error`), so they stack with them and look
 * identical; only the timing differs.
 */
@Injectable({ providedIn: 'root' })
export class SidebarPlusNoticesService {
    notice (text: string, details?: string): void {
        toast(text, { description: details, duration: NOTICE_TIMEOUT, class: 'toast toast-info' })
    }

    error (text: string, details?: string): void {
        toast(text, { description: details, duration: ERROR_TIMEOUT, class: 'toast toast-error' })
    }
}
