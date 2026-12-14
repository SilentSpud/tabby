import { Show } from 'solid-js'
import { Button, HostAppService, Platform, useService, useTranslate, type TabViewProps } from 'tabby-core'
import { BaseTerminalTabView, TerminalToolbar } from 'tabby-terminal'
import type { SerialTabComponent } from './serialTab.component'
import './serialTab.component.scss'

/** View of [[SerialTabComponent]]: the terminal and its toolbar */
export function SerialTabView (props: TabViewProps<SerialTabComponent>) {
    const t = useTranslate()
    const hostApp = useService(HostAppService)
    const tab = props.tab
    const isOpen = () => !!tab.liveSession?.open

    return <BaseTerminalTabView tab={tab} class='serial-tab'>
        <TerminalToolbar tab={tab}>
            <Show when={isOpen()} fallback={<i class='nf nf-xs nf-fa-circle tw:text-destructive tw:me-2' />}>
                <i class='nf nf-xs nf-fa-circle tw:text-success tw:me-2' />
            </Show>
            <strong>{tab.profile.options.port} ({tab.baudRate})</strong>

            <div class='tw:me-auto' />

            <Show when={isOpen() && hostApp.platform !== Platform.Web}>
                <Button variant='link' size='sm' class='tw:me-4' onClick={() => tab.changeBaudRate()}>
                    <span>{t('Change baud rate')}</span>
                </Button>
            </Show>

            <Show when={isOpen()} fallback={
                <Button variant='link' size='sm' class='serial-connect' onClick={() => tab.reconnect()}>
                    <i class='nf nf-fa-plug' />
                    <span>{t('Connect')}</span>
                </Button>
            }>
                <Button variant='link' size='sm' class='tw:me-2' onClick={() => tab.disconnect()}>
                    <i class='nf nf-fa-xmark' />
                    <span>{t('Disconnect')}</span>
                </Button>
                <Button variant='link' size='sm' onClick={() => tab.reconnect()}>
                    <i class='nf nf-fa-arrow_rotate_right' />
                    <span>{t('Reconnect')}</span>
                </Button>
            </Show>
        </TerminalToolbar>
    </BaseTerminalTabView>
}
