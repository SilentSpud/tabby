import corePlugin, { definePlugin, ConfigProvider, TabRecoveryProvider, HotkeyProvider, ProfileProvider, CommandProvider } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'
import terminalPlugin from 'tabby-terminal'

import { SSHTabComponent } from './components/sshTab.component'
import { SFTPPanelComponent } from './components/sftpPanel.component'

import { SSHConfigProvider } from './config'
import { SSHSettingsTabProvider } from './settings'
import { RecoveryProvider } from './recoveryProvider'
import { SSHHotkeyProvider } from './hotkeys'
import { SSHProfilesService } from './profiles'
import { CommonSFTPContextMenu } from './sftpContextMenu'
import { SSHCommandProvider } from './commands'

/** @hidden */
export default definePlugin({
    id: 'tabby-ssh',
    imports: [corePlugin, terminalPlugin],
    providers: [
        { provide: ConfigProvider, useClass: SSHConfigProvider, multi: true },
        { provide: SettingsTabProvider, useClass: SSHSettingsTabProvider, multi: true },
        { provide: TabRecoveryProvider, useClass: RecoveryProvider, multi: true },
        { provide: HotkeyProvider, useClass: SSHHotkeyProvider, multi: true },
        { provide: CommandProvider, useExisting: SSHCommandProvider, multi: true },
        { provide: ProfileProvider, useExisting: SSHProfilesService, multi: true },
        { provide: CommandProvider, useExisting: CommonSFTPContextMenu, multi: true },
    ],
})

export * from './api'
/** Replaces the IPC behind the SSH client (the browser build answers it with WebAssembly) */
export { setBackend as setSSHBackend } from './russh'
export type { Backend as SSHBackend } from './russh'
export { SFTPSession } from './session/sftp'
export type { SFTPFile, SFTPFileHandle } from './session/sftp'
export { SFTPPanelComponent, SSHTabComponent }
export { SFTPPanelView } from './components/sftpPanel.view'
export { SFTPPanel } from './components/sftpPanelHost'
export type { SFTPPanelProps } from './components/sftpPanelHost'
export { SSHTabView } from './components/sshTab.view'
export { PasswordStorageService } from './services/passwordStorage.service'
export { SSHKnownHostsService } from './services/sshKnownHosts.service'
export { SSHService } from './services/ssh.service'
export { SSHTunnelSessionsService } from './services/sshTunnelSessions.service'
export type { SSHTunnelSession, SSHTunnelSessionState } from './services/sshTunnelSessions.service'
export { SSHProfilesService }
export { SSHSession, KeyboardInteractivePrompt } from './session/ssh'
export { SSHShellSession } from './session/shell'
export { ForwardedPort } from './session/forwards'
export { KeyboardInteractiveAuthPanel, KeyboardInteractiveAuthComponent } from './components/keyboardInteractiveAuthPanel.component'
export { KeyboardInteractiveAuthModal } from './components/keyboardInteractiveAuthModal.component'
export { HostKeyPromptModal } from './components/hostKeyPromptModal.component'
export { SFTPCreateDirectoryModal } from './components/sftpCreateDirectoryModal.component'
export { SFTPDeleteModal } from './components/sftpDeleteModal.component'
export { SFTPFileEditorTabComponent } from './components/sftpFileEditorTab.component'
export { SFTPEditorService } from './services/sftpEditor.service'
export { SSHPortForwardingModal } from './components/sshPortForwardingModal.component'
export { SSHPortForwardingConfig } from './components/sshPortForwardingConfig.component'
export { SSHProfileSettings } from './components/sshProfileSettings.component'
export { SSHSettingsTab } from './components/sshSettingsTab.component'
