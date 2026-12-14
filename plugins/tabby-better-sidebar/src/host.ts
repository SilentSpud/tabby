/**
 * Everything this package takes from the other UI packages (tabby-ssh,
 * tabby-terminal, tabby-settings), in one module.
 *
 * Only their non-visual API is used: tab classes for `instanceof`, the SSH
 * session type and the port forwarding types. The profile editor is reached
 * through `openEditProfileModal()` below and the settings tab through the
 * `SETTINGS_TAB` token of tabby-core.
 *
 * Tests mock this one module instead of three packages.
 */
import * as tabbySettings from 'tabby-settings'

export { SSHTabComponent, PortForwardType, SSHTunnelSessionsService } from 'tabby-ssh'
export type { SSHSession, ForwardedPortConfig, SSHTunnelSession } from 'tabby-ssh'
export { BaseTerminalTabComponent } from 'tabby-terminal'
export { SettingsTabProvider } from 'tabby-settings'

/**
 * tabby-settings' profile editor modal, under whichever name its Solid port
 * exports it. `null` when it exports none, which `hostCompat.ts` reports.
 */
export function editProfileModalComponent (): any {
    const s = tabbySettings as any
    return s.EditProfileModal ?? s.EditProfileModalComponent ?? null
}
