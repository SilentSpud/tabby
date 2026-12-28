import { Toaster as SonnerToaster, toast } from 'solid-sonner'
import type { JSX } from '@solidjs/web'
import { Injectable } from '../di'

export type ToastKind = 'info' | 'error'

/**
 * `NotificationsService` with the same API as the Angular one
 * (`notice`/`info`/`error`), backed by solid-sonner instead of ngx-toastr.
 * Behaviour kept from the ngx-toastr configuration: bottom-center,
 * duplicates suppressed while visible, `notice()` disappears after 1 s.
 * Render `<Toaster />` once in the app root.
 */
@Injectable({ providedIn: 'root' })
export class NotificationsService {
    static readonly NOTICE_DURATION = 1000
    static readonly DEFAULT_DURATION = 5000
    static readonly ASK_DURATION = 15000

    private visible = new Map<string, string | number>()

    /** A short-lived info toast */
    notice (text: string): void {
        this.show('info', text, undefined, NotificationsService.NOTICE_DURATION)
    }

    /** An info toast with an optional second line */
    info (text: string, details?: string): void {
        this.show('info', text, details, NotificationsService.DEFAULT_DURATION)
    }

    /** An error toast with an optional second line */
    error (text: string, details?: string): void {
        this.show('error', text, details, NotificationsService.DEFAULT_DURATION)
    }

    /**
     * A toast with one action button that doesn't take the focus (unlike a modal). Resolves true
     * when the button is clicked, false when the toast is dismissed or times out.
     */
    ask (text: string, details: string | undefined, actionLabel: string, duration = NotificationsService.ASK_DURATION): Promise<boolean> {
        return new Promise(resolve => {
            let answered = false
            const answer = (value: boolean) => {
                if (!answered) {
                    answered = true
                    resolve(value)
                }
            }
            toast(text, {
                description: details,
                duration,
                class: 'toast toast-info toast-ask',
                action: { label: actionLabel, onClick: () => answer(true) },
                onDismiss: () => answer(false),
                onAutoClose: () => answer(false),
            })
        })
    }

    /** Removes all toasts */
    clear (): void {
        toast.dismiss()
        this.visible.clear()
    }

    private show (kind: ToastKind, text: string, details: string | undefined, duration: number) {
        const key = `${kind}\u0000${text}\u0000${details ?? ''}`
        if (this.visible.has(key)) {
            return
        }
        const forget = () => {
            this.visible.delete(key)
        }
        const id = toast(text, {
            description: details,
            duration,
            class: `toast toast-${kind}`,
            onDismiss: forget,
            onAutoClose: forget,
        })
        this.visible.set(key, id)
    }
}

/** Toast outlet, rendered once by the app root */
export function Toaster (props: { position?: 'bottom-center' | 'top-center' | 'top-right' | 'bottom-right' }): JSX.Element {
    return <SonnerToaster
        position={props.position ?? 'bottom-center'}
        visibleToasts={5}
        toastOptions={{ class: 'toast' }}
        containerAriaLabel='Notifications'
    />
}
