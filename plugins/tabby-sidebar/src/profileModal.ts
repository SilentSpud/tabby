import type { ModalRef, ModalService, PartialProfile, Profile, ProfileProvider } from 'tabby-core'
import { _ } from 'tabby-core'
import { editProfileModalComponent } from './host'

/**
 * The one place this plugin hands a profile to Tabby's own edit modal.
 *
 * Two callers open it: "New profile…" and "Edit…". The Angular version
 * assigned two `@Input`s by name and checked with `reflectComponentType()`
 * that the modal still declared them. The Solid modal takes props, so the
 * check is now only that tabby-settings exports the modal at all; the props
 * are passed under both the old input names and the Solid port's.
 */

export type ProfileModalVerdict = 'ok' | 'missing'

/**
 * Shown to the user when the modal is refused.
 *
 * This module has no injector access, so what is exported is the message
 * KEY — the English source string, doubling as the i18n table key — not a
 * translated string. The call sites run it through `translate.instant()`.
 */
export const PROFILE_MODAL_UNAVAILABLE = _('The Tabby profile window has changed — profile creation and editing are unavailable in this version')

export function checkProfileModalInputs (): ProfileModalVerdict {
    return typeof editProfileModalComponent() === 'function' ? 'ok' : 'missing'
}

/**
 * Opens the host's profile modal, or refuses to (`null`), so that the caller
 * can say what happened instead of leaving the user in front of nothing.
 * The modal resolves with the edited profile.
 */
export function openProfileModal (
    modals: ModalService,
    partialProfile: PartialProfile<Profile>,
    provider: ProfileProvider<Profile>,
): ModalRef<PartialProfile<Profile>>|null {
    const component = editProfileModalComponent()
    if (typeof component !== 'function') {
        return null
    }
    return modals.open(component, {
        profile: partialProfile,
        partialProfile,
        profileProvider: provider,
    }, { size: 'xl' }) as ModalRef<PartialProfile<Profile>>
}
