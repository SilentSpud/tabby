import { Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { useService } from '../di'
import { HostWindowService } from '../api/hostWindow'
import { WindowControls, maximizeOnDoubleClick } from './windowControls.component'
import '../ui/elements'
import './titleBar.component.css'

/** Props of `TitleBar` */
export interface TitleBarProps {
    /** Hide the window buttons (macOS draws its own traffic lights) */
    hideControls?: boolean
    /** Leave room for the macOS traffic lights */
    inset?: boolean
}

/**
 * Port of `<title-bar>`: the custom title bar of a frameless window. The
 * title is a Tauri drag region (`data-tauri-drag-region`), which also
 * maximizes on a double click.
 */
export function TitleBar (props: TitleBarProps): JSX.Element {
    const hostWindow = useService(HostWindowService)
    return <title-bar class={{ inset: !!props.inset }}>
        <div class='title' data-tauri-drag-region onDblClick={maximizeOnDoubleClick(hostWindow)}>Tabby</div>
        <Show when={!props.hideControls}>
            <WindowControls />
        </Show>
    </title-bar>
}
