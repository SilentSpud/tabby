import { createComponent, onCleanup, untrack } from 'solid-js'
import { Injector, useService, type Type } from 'tabby-core'
import type { SSHSession } from '../session/ssh'
import { SFTPPanelComponent } from './sftpPanel.component'
import { SFTPPanelView, type SFTPPanelViewProps } from './sftpPanel.view'

/** Props of {@link SFTPPanel}. */
export interface SFTPPanelProps {
    /** The connection to browse (ignored when `panel` is given) */
    session?: SSHSession
    /** Initial directory */
    path?: string
    /** Called on each navigation with the new directory. */
    onPathChange?: (path: string) => void
    /** Called when the user closes the panel. */
    onClosed?: () => void
    /** Use this instance instead of creating one */
    panel?: SFTPPanelComponent
    /** Class to instantiate (a subclass of {@link SFTPPanelComponent}); its `static view` renders it */
    panelType?: Type<SFTPPanelComponent>
    class?: string
}

/**
 * Mounts an SFTP panel: creates the {@link SFTPPanelComponent} (or takes the
 * given one), sets its inputs, runs `ngOnInit()`, wires the outputs, and
 * renders its `static view`.
 */
export function SFTPPanel (props: SFTPPanelProps) {
    const injector = useService(Injector)
    const panel = untrack(() => {
        if (props.panel) {
            return props.panel
        }
        const p = injector.instantiate(props.panelType ?? SFTPPanelComponent)
        p.session = props.session!
        p.path = props.path ?? '/'
        p.ngOnInit().catch(e => console.error('SFTP panel failed to open:', e))
        return p
    })
    const subscriptions = [
        panel.pathChange.subscribe(path => props.onPathChange?.(path)),
        panel.closed.subscribe(() => props.onClosed?.()),
    ]
    onCleanup(() => subscriptions.forEach(s => s.unsubscribe()))

    const view = ((panel.constructor as typeof SFTPPanelComponent).view ?? SFTPPanelView) as (p: SFTPPanelViewProps) => any
    return createComponent(view, {
        panel,
        get class () { return props.class },
    })
}
