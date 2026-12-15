import type { TabViewProps } from 'tabby-core'
import { BaseTerminalTabView, ConnectionStatusIcon, ReconnectButton, TerminalToolbar } from 'tabby-terminal'
import type { TelnetTabComponent } from './telnetTab.component'

/** View of [[TelnetTabComponent]]: the terminal and its toolbar */
export function TelnetTabView (props: TabViewProps<TelnetTabComponent>) {
    const tab = props.tab
    return <BaseTerminalTabView tab={tab} class='telnet-tab'>
        <TerminalToolbar tab={tab}>
            <ConnectionStatusIcon open={!!tab.liveSession?.open} />
            <strong class='tw:me-auto'>{tab.profile.options.host}:{tab.profile.options.port}</strong>
            <ReconnectButton tab={tab} class='tw:me-2' />
        </TerminalToolbar>
    </BaseTerminalTabView>
}
