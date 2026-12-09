import { Show } from 'solid-js'
import { Dropdown, HostAppService, Platform, PlatformService, useService, useTranslate, type TabViewProps } from 'tabby-core'
import { BaseTerminalTabView, TerminalToolbar } from 'tabby-terminal'
import type { SSHTabComponent } from './sshTab.component'
import type { SSHShellSession } from '../session/shell'
import { SFTPPanel } from './sftpPanelHost'
import { KeyboardInteractiveAuthPanel } from './keyboardInteractiveAuthPanel.component'
import './sshTab.component.scss'
import { CWD_DETECTION_HELP_URL } from '../config'

/** View of [[SSHTabComponent]]: the terminal, its toolbar, the SFTP panel and the keyboard-interactive panel */
export function SSHTabView (props: TabViewProps<SSHTabComponent>) {
    const t = useTranslate()
    const hostApp = useService(HostAppService)
    const platform = useService(PlatformService)
    const tab = props.tab
    const session = () => tab.liveSession as SSHShellSession|null
    const isOpen = () => !!session()?.open
    const options = () => tab.profile.options

    return <BaseTerminalTabView tab={tab} class='ssh-tab'>
        <TerminalToolbar tab={tab}>
            <Show when={isOpen()} fallback={<i class='fas fa-xs fa-circle text-danger me-2' />}>
                <i class='fas fa-xs fa-circle text-success me-2' />
            </Show>
            <strong class='me-auto' style={{ 'user-select': 'text', cursor: 'text' }} onClick={e => e.stopPropagation()}>
                {options().user}@{options().host}:{options().port}
            </strong>

            <Show when={session() && !session()!.supportsWorkingDirectory()}>
                <div class='me-2'>
                    <Dropdown placement='bottom-end'>
                        <Dropdown.Toggle class='btn btn-sm btn-link'>
                            <i class='far fa-lightbulb text-primary' />
                        </Dropdown.Toggle>
                        <Dropdown.Menu class='bg-dark'>
                            <Dropdown.Item class='d-flex align-items-center' onSelect={() => platform.openExternal(CWD_DETECTION_HELP_URL)}>
                                <div class='me-auto'>
                                    <strong>{t('Working directory detection')}</strong>
                                    <div>{t('Learn how to allow Tabby to detect remote shell\'s working directory.')}</div>
                                </div>
                                <i class='fas fa-arrow-right ms-4' />
                            </Dropdown.Item>
                        </Dropdown.Menu>
                    </Dropdown>
                </div>
            </Show>

            <button class='btn btn-sm btn-link me-2' onClick={() => tab.reconnect()}>
                <i class='fas fa-redo' />
                <span>{t('Reconnect')}</span>
            </button>

            <Show when={isOpen()}>
                <button class='btn btn-sm btn-link me-2 ssh-open-sftp' onClick={() => tab.openSFTP()}>
                    <i class='far fa-folder-open' />
                    <span>SFTP</span>
                </button>
            </Show>

            <Show when={isOpen() && hostApp.platform !== Platform.Web}>
                <button class='btn btn-sm btn-link ssh-ports' onClick={() => tab.showPortForwarding()}>
                    <i class='fas fa-plug' />
                    <span>{t('Ports')}</span>
                </button>
            </Show>
        </TerminalToolbar>

        <Show when={tab.sftpPanelVisible && tab.sshSession}>
            <div class='sftp-panel-container terminal-panel-slide bg-dark' onClick={e => e.stopPropagation()}>
                <SFTPPanel
                    class='h-100'
                    session={tab.sshSession!}
                    path={tab.sftpPath}
                    cwdDetectionAvailable={session()?.supportsWorkingDirectory() ?? false}
                    onPathChange={path => { tab.sftpPath = path }}
                    onClosed={() => { tab.sftpPanelVisible = false }}
                />
            </div>
        </Show>

        {/* Keyed: the panel reads its prompt once, so a new round must remount it */}
        <Show when={tab.activeKIPrompt} keyed>{prompt =>
            <KeyboardInteractiveAuthPanel
                class='bg-dark'
                prompt={prompt}
                profile={tab.profile}
                onDone={() => {
                    tab.activeKIPrompt = null
                    tab.frontend?.focus()
                }}
            />
        }</Show>
    </BaseTerminalTabView>
}
