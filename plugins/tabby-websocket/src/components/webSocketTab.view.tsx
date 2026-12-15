import { Show } from 'solid-js'
import { Button, useTranslate, type TabViewProps } from 'tabby-core'
import { BaseTerminalTabView, TerminalToolbar } from 'tabby-terminal'
import { describeWebSocketUrl } from '../url'
import type { WebSocketTabComponent } from './webSocketTab.component'

/** View of [[WebSocketTabComponent]]: the terminal and its toolbar */
export function WebSocketTabView (props: TabViewProps<WebSocketTabComponent>) {
    const t = useTranslate()
    const tab = props.tab
    const isOpen = () => !!tab.liveSession?.open

    return <BaseTerminalTabView tab={tab} class='websocket-tab'>
        <TerminalToolbar tab={tab}>
            <Show when={isOpen()} fallback={<i class='nf nf-xs nf-fa-circle tw:text-destructive tw:me-2' />}>
                <i class='nf nf-xs nf-fa-circle tw:text-success tw:me-2' />
            </Show>
            <strong class='tw:me-auto'>{describeWebSocketUrl(tab.profile.options.url)}</strong>

            <Button variant='link' size='sm' class='tw:me-2' onClick={() => tab.reconnect()}>
                <i class='nf nf-fa-arrow_rotate_right' />
                <span>{t('Reconnect')}</span>
            </Button>
        </TerminalToolbar>
    </BaseTerminalTabView>
}
