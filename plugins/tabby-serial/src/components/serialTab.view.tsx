import { Show } from 'solid-js'
import { HostAppService, Platform, useService, useTranslate, type TabViewProps } from 'tabby-core'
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
            <Show when={isOpen()} fallback={<i class='nf nf-xs nf-fa-circle text-danger me-2' />}>
                <i class='nf nf-xs nf-fa-circle text-success me-2' />
            </Show>
            <strong>{tab.profile.options.port} ({tab.baudRate})</strong>

            <div class='me-auto' />

            <Show when={isOpen() && hostApp.platform !== Platform.Web}>
                <button class='btn btn-sm btn-link me-3' onClick={() => tab.changeBaudRate()}>
                    <span>{t('Change baud rate')}</span>
                </button>
            </Show>

            <Show when={isOpen()} fallback={
                <button class='btn btn-sm btn-link serial-connect' onClick={() => tab.reconnect()}>
                    <i class='nf nf-fa-plug' />
                    <span>{t('Connect')}</span>
                </button>
            }>
                <button class='btn btn-sm btn-link me-2' onClick={() => tab.disconnect()}>
                    <i class='nf nf-fa-xmark' />
                    <span>{t('Disconnect')}</span>
                </button>
                <button class='btn btn-sm btn-link' onClick={() => tab.reconnect()}>
                    <i class='nf nf-fa-arrow_rotate_right' />
                    <span>{t('Reconnect')}</span>
                </button>
            </Show>
        </TerminalToolbar>
    </BaseTerminalTabView>
}
