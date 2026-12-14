import { Show } from 'solid-js'
import { Button, Dropdown, HostAppService, buttonVariants, autofocus, Platform, PlatformService, useService, useTranslate, type TabViewProps } from 'tabby-core'
import { BaseTerminalTabView, TerminalToolbar } from 'tabby-terminal'
import type { SSHTabComponent } from './sshTab.component'
import type { SSHShellSession } from '../session/shell'
import type { SSHMoshSession } from '../session/moshSession'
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
    const session = () => tab.liveSession as SSHShellSession|SSHMoshSession|null
    const isOpen = () => !!session()?.open
    const options = () => tab.profile.options

    return <BaseTerminalTabView tab={tab} class='ssh-tab'>
        <TerminalToolbar tab={tab}>
            <Show when={isOpen()} fallback={<i class='nf nf-xs nf-fa-circle tw:me-2 tw:text-destructive' />}>
                <i class='nf nf-xs nf-fa-circle tw:me-2 tw:text-success' />
            </Show>
            <strong class='tw:me-auto' style={{ 'user-select': 'text', cursor: 'text' }} onClick={e => e.stopPropagation()}>
                {options().user}@{options().host}:{options().port}
            </strong>

            <Show when={session() && !session()!.supportsWorkingDirectory() && !tab.usesMosh}>
                <div class='tw:me-2'>
                    <Dropdown placement='bottom-end'>
                        <Dropdown.Toggle class={buttonVariants({ variant: 'link', size: 'sm' })}>
                            <i class='nf nf-fa-lightbulb_o tw:text-primary' />
                        </Dropdown.Toggle>
                        <Dropdown.Menu>
                            <Dropdown.Item onSelect={() => platform.openExternal(CWD_DETECTION_HELP_URL)}>
                                <div class='tw:me-auto'>
                                    <strong>{t('Working directory detection')}</strong>
                                    <div>{t('Learn how to allow Tabby to detect remote shell\'s working directory.')}</div>
                                </div>
                                <i class='nf nf-fa-arrow_right tw:ms-6' />
                            </Dropdown.Item>
                        </Dropdown.Menu>
                    </Dropdown>
                </div>
            </Show>

            <Button variant='link' size='sm' class='tw:me-2' onClick={() => tab.reconnect()}>
                <i class='nf nf-fa-arrow_rotate_right' />
                <span>{t('Reconnect')}</span>
            </Button>

            <Show when={isOpen() && !tab.usesMosh}>
                <Button variant='link' size='sm' class='ssh-open-sftp tw:me-2' onClick={() => tab.openSFTP()}>
                    <i class='nf nf-fa-folder_open_o' />
                    <span>SFTP</span>
                </Button>
            </Show>

            <Show when={isOpen() && hostApp.platform !== Platform.Web && !tab.usesMosh}>
                <Button variant='link' size='sm' class='ssh-ports' onClick={() => tab.showPortForwarding()}>
                    <i class='nf nf-fa-plug' />
                    <span>{t('Ports')}</span>
                </Button>
            </Show>
        </TerminalToolbar>

        <Show when={tab.sftpPanelVisible && tab.sshSession}>
            <div class='sftp-panel-container terminal-panel-slide tw:bg-[var(--theme-dark)]' onClick={e => e.stopPropagation()}>
                <SFTPPanel
                    class='tw:h-full'
                    session={tab.sshSession!}
                    path={tab.sftpPath}
                    cwdDetectionAvailable={session()?.supportsWorkingDirectory() ?? false}
                    onPathChange={path => { tab.sftpPath = path }}
                    onClosed={() => { tab.sftpPanelVisible = false }}
                />
            </div>
        </Show>

        <Show when={tab.reconnectDialogMessage !== null}>
            <div class='ssh-reconnect-overlay'>
                <div
                    class='ssh-reconnect-dialog tw:bg-[var(--theme-dark)]'
                    role='alertdialog'
                    aria-labelledby='ssh-reconnect-title'
                    onClick={e => e.stopPropagation()}
                    onKeyDown={e => {
                        if (e.key === 'Escape') {
                            e.stopPropagation()
                            tab.dismissReconnectDialog()
                        }
                    }}
                >
                    <h5 class='tw:mb-2 tw:text-lg tw:font-semibold' id='ssh-reconnect-title'>
                        <i class='nf nf-fa-plug tw:me-2 tw:text-destructive' />
                        {t('Disconnected')}
                    </h5>
                    <div class='tw:mb-1 tw:text-muted-foreground'>{options().user}@{options().host}:{options().port}</div>
                    <div class='ssh-reconnect-message tw:mb-4'>{tab.reconnectDialogMessage}</div>
                    <div class='tw:flex tw:justify-end tw:gap-2'>
                        <Button variant='secondary' class='ssh-reconnect-close' onClick={() => tab.destroy()}>
                            {t('Close tab')}
                        </Button>
                        <Button class='ssh-reconnect-retry' ref={autofocus} onClick={() => tab.reconnect()}>
                            <i class='nf nf-fa-arrow_rotate_right' />
                            {t('Reconnect')}
                        </Button>
                    </div>
                </div>
            </div>
        </Show>

        {/* Keyed: the panel reads its prompt once, so a new round must remount it */}
        <Show when={tab.activeKIPrompt} keyed>{prompt =>
            <KeyboardInteractiveAuthPanel
                class='tw:bg-[var(--theme-dark)]'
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
