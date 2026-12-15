import { ConfigProvider } from 'tabby-core'

/** @hidden */
export class AutoSudoPasswordConfigProvider extends ConfigProvider {
    defaults = {
        autoSudoPassword: {
            /** IDs of the profiles whose sudo prompts count on the alternate screen (tmux, screen) too */
            altScreenProfiles: [],
        },
    }
}

/** Whether a profile's sudo prompts count on the alternate screen too */
export function matchesAltScreen (store: any, profileId: string|null|undefined): boolean {
    return !!profileId && !!store.autoSudoPassword?.altScreenProfiles?.includes(profileId)
}
