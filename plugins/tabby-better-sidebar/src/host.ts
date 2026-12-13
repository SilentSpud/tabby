/**
 * Everything this package takes from the other UI packages (tabby-ssh,
 * tabby-terminal, tabby-settings), in one module.
 *
 * Only their non-visual API is used: tab classes for `instanceof`, the SSH
 * and SFTP session classes and the port forwarding types. Their Angular
 * components are gone with the Solid port; what the sidebar took from them
 * (tabby-ssh's `SFTPPanelComponent`, which its SFTP browser subclassed) is
 * now its own code (`sftpPanelBase.ts`). The profile editor is reached
 * through `openEditProfileModal()` below and the settings tab through the
 * `SETTINGS_TAB` token of tabby-core.
 *
 * Tests mock this one module instead of three packages.
 */
import * as tabbySettings from 'tabby-settings'

export { SSHTabComponent, SFTPSession, PortForwardType, SSHTunnelSessionsService } from 'tabby-ssh'
export type { SFTPFile, SSHSession, ForwardedPortConfig, SSHTunnelSession } from 'tabby-ssh'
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
