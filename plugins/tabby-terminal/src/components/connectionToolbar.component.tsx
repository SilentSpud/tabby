import { Show } from 'solid-js'
import { Button, useTranslate } from 'tabby-core'
import type { ConnectableTerminalTabComponent } from '../api/connectableTerminalTab.component'

/** Props of {@link ConnectionStatusIcon}. */
export interface ConnectionStatusIconProps {
    open: boolean
}

/** Green dot while connected, red otherwise */
export function ConnectionStatusIcon (props: ConnectionStatusIconProps) {
    return <Show when={props.open} fallback={<i class='nf nf-xs nf-fa-circle tw:text-destructive tw:me-2' />}>
        <i class='nf nf-xs nf-fa-circle tw:text-success tw:me-2' />
    </Show>
}

/** Props of {@link ReconnectButton}. */
export interface ReconnectButtonProps {
    tab: ConnectableTerminalTabComponent<any>
    class?: string
}

/** Toolbar button that calls {@link ConnectableTerminalTabComponent.reconnect}. */
export function ReconnectButton (props: ReconnectButtonProps) {
    const t = useTranslate()
    return <Button variant='ghost' size='sm' class={props.class} onClick={() => props.tab.reconnect()}>
        <i class='nf nf-fa-arrow_rotate_right' />
        <span>{t('Reconnect')}</span>
    </Button>
}
