import type { TabViewProps } from 'tabby-core'
import { BaseTerminalTabView, ConnectionStatusIcon, ReconnectButton, TerminalToolbar } from 'tabby-terminal'
import { describeWebSocketUrl } from '../url'
import type { WebSocketTabComponent } from './webSocketTab.component'

/** View of [[WebSocketTabComponent]]: the terminal and its toolbar */
export function WebSocketTabView (props: TabViewProps<WebSocketTabComponent>) {
    const tab = props.tab
    return <BaseTerminalTabView tab={tab} class='websocket-tab'>
        <TerminalToolbar tab={tab}>
            <ConnectionStatusIcon open={!!tab.liveSession?.open} />
            <strong class='tw:me-auto'>{describeWebSocketUrl(tab.profile.options.url)}</strong>
            <ReconnectButton tab={tab} class='tw:me-2' />
        </TerminalToolbar>
    </BaseTerminalTabView>
}
