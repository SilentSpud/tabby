import type { JSX } from '@solidjs/web'
import type { TabViewProps } from './tabHost'
import type { SplitTabComponent } from './splitTab.component'
import './splitTab.view.scss'

/**
 * Minimal view of a split tab.
 *
 * Child panes are not rendered here: `SplitTabComponent` inserts each child's
 * host element straight into its own host element (`<split-tab>`) and
 * positions it in [[SplitTabComponent.layout]]. This view only adds an
 * overlay layer for decorations.
 *
 * TODO(ui-core): spanners (`_spanners`, `onSpannerAdjusted`,
 * `onSpannerResizing`), drop zones (`_dropZones`, `onTabDropped`, visible while
 * `_tabDragActive`) and pane labels (`getPaneGeometry`), reading them after
 * `tab.layoutVersion.track()`. Keep a single root element: the host element
 * also holds the child panes, so the view must not render a top-level list.
 */
export function SplitTabView (props: TabViewProps<SplitTabComponent>): JSX.Element {
    const paneCount = () => {
        props.tab.layoutVersion.track()
        return props.tab.getAllTabs().length
    }
    return <div class='split-tab-overlay' data-panes={paneCount()} />
}
