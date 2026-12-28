import { onSettled } from 'solid-js'
import type { JSX } from '@solidjs/web'
import type { BaseTabComponent } from './baseTab.component'
import '../ui/elements'
import './tabBody.component.css'

/** Props of `TabBody` */
export interface TabBodyProps {
    tab: BaseTabComponent
    active: boolean
    class?: string
}

/**
 * Hosts a top-level tab: moves the tab's host element (its rendered view)
 * into this element. Unmounting a TabBody only detaches the host element, so
 * a tab can move between containers without losing its DOM state. The view
 * itself is disposed when the tab is destroyed.
 */
export function TabBody (props: TabBodyProps): JSX.Element {
    let container!: HTMLElement
    // After the first render, so the container is in the document when the
    // tab's view is created and `ngAfterViewInit()` runs. The tab is fixed for
    // this TabBody (the parent's <For> is keyed by tab).
    onSettled(() => {
        const tab = props.tab
        tab.insertIntoContainer(container)
        return () => {
            if (tab.hostElement?.parentElement === container) {
                tab.removeFromContainer()
            }
        }
    })
    return <tab-body class={['tab-body', props.class, { active: props.active }]} ref={container} />
}
