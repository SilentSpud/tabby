/**
 * An untranslated message (`_()`-marked English key) and its ICU params, for modules
 * with no injector; the caller translates it where it is shown.
 */
export interface TranslatableMessage {
    message: string
    params?: Record<string, unknown>
}
