import { BaseTabComponent } from '../components/baseTab.component'
import { NewTabParameters } from '../services/tabs.service'

/** The saved state a tab can be recreated from; `type` tells the providers apart, other keys are the tab's own. */
export interface RecoveryToken {
    [_: string]: any
    type: string
    tabIcon?: string|null
    tabColor?: string|null
    tabPinned?: boolean
    tabCustomTitleVisible?: boolean
}

/**
 * Extend to enable recovery for your custom tab.
 * This works in conjunction with {@link BaseTabComponent.getRecoveryToken}
 *
 * Tabby will try to find any {@link TabRecoveryProvider} that is able to process
 * the recovery token previously returned by {@link BaseTabComponent.getRecoveryToken}.
 *
 * Recommended token format:
 *
 * ```json
 * {
 *   type: 'my-tab-type',
 *   foo: 'bar',
 * }
 * ```
 */
export abstract class TabRecoveryProvider <T extends BaseTabComponent> {
    /**
     * @param recoveryToken - a recovery token found in the saved tabs list
     * @returns `boolean` whether this {@link TabRecoveryProvider} can recover a tab from this token
     */

    abstract applicableTo (recoveryToken: RecoveryToken): Promise<boolean>

    /**
     * @param recoveryToken - a recovery token found in the saved tabs list
     * @returns {@link NewTabParameters} descriptor containing tab type and component inputs
     *          or `null` if this token is from a different tab type or is not supported
     */
    abstract recover (recoveryToken: RecoveryToken): Promise<NewTabParameters<T>>
}
