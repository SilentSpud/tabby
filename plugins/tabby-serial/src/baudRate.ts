import { _, NotificationsService, SelectorService, TranslateService } from 'tabby-core'
import { BAUD_RATES } from './api'

/** The native backend takes the rate as a u32 */
export const MAX_BAUD_RATE = 0xffffffff

/** A typed-in baud rate: a positive whole number the backend accepts, or null */
export function parseBaudRate (input: string|undefined): number|null {
    const text = input?.trim() ?? ''
    if (!/^\d+$/.test(text)) {
        return null
    }
    const rate = Number(text)
    return rate > 0 && rate <= MAX_BAUD_RATE ? rate : null
}

/**
 * Asks for a baud rate: one of [[BAUD_RATES]], or any other rate typed into the filter.
 * Resolves null when the selector is dismissed or the typed rate is invalid (which is reported).
 */
export function selectBaudRate (
    selector: SelectorService,
    translate: TranslateService,
    notifications: NotificationsService,
): Promise<number|null> {
    return new Promise(resolve => {
        selector.show<number|undefined>(translate.instant(_('Baud rate')), [
            ...BAUD_RATES.map(x => ({ name: x.toString(), result: x, weight: x })),
            {
                name: translate.instant(_('Custom baud rate')),
                freeInputPattern: translate.instant(_('Use %s baud')),
                // The selector closes with `result` (undefined here), then passes the typed text
                callback: (query?: string) => {
                    const rate = parseBaudRate(query)
                    if (rate === null) {
                        notifications.error(translate.instant(_('Invalid baud rate: {input}'), { input: query?.trim() ?? '' }))
                    }
                    resolve(rate)
                },
            },
        ]).then(
            rate => {
                if (rate !== undefined) {
                    resolve(rate)
                }
            },
            () => resolve(null),
        )
    })
}
