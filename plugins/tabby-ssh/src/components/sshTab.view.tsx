import { Show, createSignal } from 'solid-js'
import { Button, Drawer, DrawerContent, HostAppService, autofocus, Platform, useService, useTranslate, type TabViewProps } from 'tabby-core'
import { BaseTerminalTabView, TerminalToolbar } from 'tabby-terminal'
import type { SSHTabComponent } from './sshTab.component'
import type { SSHShellSession } from '../session/shell'
import type { SSHMoshSession } from '../session/moshSession'
import { SFTPPanel } from './sftpPanelHost'
import { KeyboardInteractiveAuthPanel } from './keyboardInteractiveAuthPanel.component'
import './sshTab.component.css'

/** View of [[SSHTabComponent]]: the terminal, its toolbar, the SFTP panel and the keyboard-interactive panel */
export function SSHTabView (props: TabViewProps<SSHTabComponent>) {
    const t = useTranslate()
    const hostApp = useService(HostAppService)
    const tab = props.tab
    const session = () => tab.liveSession as SSHShellSession|SSHMoshSession|null
    const isOpen = () => !!session()?.open
    const options = () => tab.profile.options
    const [root, setRoot] = createSignal<HTMLDivElement>()

    return <BaseTerminalTabView tab={tab} class='ssh-tab' ref={setRoot}>
        <TerminalToolbar tab={tab}>
            <Show when={isOpen()} fallback={<i class='nf nf-xs nf-fa-circle tw:me-2 tw:text-destructive' />}>
                <i class='nf nf-xs nf-fa-circle tw:me-2 tw:text-success' />
            </Show>
            <strong class='tw:me-auto' style={{ 'user-select': 'text', cursor: 'text' }} onClick={e => e.stopPropagation()}>
                {options().user && `${options().user}@`}{options().host}:{options().port}
            </strong>

            <Button variant='ghost' size='sm' class='tw:me-2' onClick={() => tab.reconnect()}>
                <i class='nf nf-fa-arrow_rotate_right' />
                <span>{t('Reconnect')}</span>
            </Button>

            <Show when={isOpen() && !tab.usesMosh}>
                <Button variant='ghost' size='sm' class='ssh-open-sftp tw:me-2' onClick={() => tab.openSFTP()}>
                    <i class='nf nf-fa-folder_open_o' />
                    <span>SFTP</span>
                </Button>
            </Show>

            <Show when={isOpen() && hostApp.platform !== Platform.Web && !tab.usesMosh}>
                <Button variant='ghost' size='sm' class='ssh-ports' onClick={() => tab.showPortForwarding()}>
                    <i class='nf nf-fa-plug' />
                    <span>{t('Ports')}</span>
                </Button>
            </Show>
        </TerminalToolbar>

        <Drawer within={root()} open={!!(tab.sftpPanelVisible && tab.sshSession)} onOpenChange={open => { tab.sftpPanelVisible = open }}>
            <DrawerContent class='sftp-drawer tw:h-[min(36rem,70vh)] tw:bg-[var(--theme-dark)]' aria-label='SFTP' onClick={e => e.stopPropagation()}>
                <Show when={tab.sshSession}>{session => <SFTPPanel
                    class='tw:min-h-0 tw:grow'
                    session={session()}
                    path={tab.sftpPath}
                    onPathChange={path => { tab.sftpPath = path }}
                    onClosed={() => { tab.sftpPanelVisible = false }}
                />}</Show>
            </DrawerContent>
        </Drawer>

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
                    <div class='tw:mb-1 tw:text-muted-foreground'>{options().user && `${options().user}@`}{options().host}:{options().port}</div>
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
