import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { useService } from '../di'
import { dragState, draggable, dropList, useSubscription, useTranslate } from '../ui'
import { AppService } from '../services/app.service'
import { HotkeysService } from '../services/hotkeys.service'
import type { TabViewProps } from './tabHost'
import type { BaseTabComponent } from './baseTab.component'
import type { SplitTabComponent, SplitSpannerInfo, SplitDropZoneInfo } from './splitTab.component'
import { moveSpanner } from './splitContainer'
import '../ui/elements'
import './splitTab.view.css'
import './splitTabSpanner.component.css'
import './splitTabDropZone.component.css'
import './splitTabPaneLabel.component.css'

/** Drag-and-drop group of tab headers, drop zones and pane labels (same value as TAB_DRAG_GROUP in tabHeader.component) */
const TAB_DRAG_GROUP = 'app-tabs'

/** Was SelfPositioningComponent.setDimensions() */
function positionStyle (x: number, y: number, w: number, h: number, unit = '%'): JSX.CSSProperties {
    return {
        left: `${x}${unit}`,
        top: `${y}${unit}`,
        width: w ? `${w}${unit}` : undefined,
        height: h ? `${h}${unit}` : undefined,
    }
}

/**
 * View of a split tab: spanners between panes (drag to resize, double click
 * to equalize), drop zones that appear while a tab is dragged, and pane
 * labels (custom titles, and the "rearrange panes" overlay whose labels can
 * be dragged onto drop zones or the tab bar).
 *
 * Child panes are not rendered here: `SplitTabComponent` inserts each child's
 * host element straight into its own host element (`<split-tab>`) and
 * positions it in {@link SplitTabComponent.layout}. This view is a single overlay
 * element next to them, and reads the layout after
 * `tab.layoutVersion.track()`.
 */
export function SplitTabView (props: TabViewProps<SplitTabComponent>): JSX.Element {
    const layout = <T, >(read: () => T) => () => {
        props.tab.layoutVersion.track()
        return read()
    }
    const spanners = layout(() => props.tab._spanners)
    const dropZones = layout(() => props.tab._dropZones)
    const panes = layout(() => props.tab.getAllTabs())

    return <div class='split-tab-overlay' data-panes={panes().length}>
        <For each={spanners()}>{spanner => <SplitTabSpanner parent={props.tab} spanner={spanner} />}</For>
        <For each={dropZones()}>{zone => <SplitTabDropZone parent={props.tab} zone={zone} />}</For>
        <For each={panes()}>{pane => <SplitTabPaneLabel parent={props.tab} tab={pane} />}</For>
    </div>
}

/** Port of `<split-tab-spanner>` */
function SplitTabSpanner (props: { parent: SplitTabComponent, spanner: SplitSpannerInfo }): JSX.Element {
    const t = useTranslate()
    const [active, setActive] = createSignal(false)
    const container = () => props.spanner.container
    const index = () => props.spanner.index
    const vertical = () => container().orientation === 'v'
    const marginOffset = -5
    let element!: HTMLElement

    const position = () => {
        props.parent.layoutVersion.track()
        const c = container()
        const offset = c.getOffsetRatio(index())
        return vertical()
            ? positionStyle(c.x, c.y + c.h * offset, c.w, 0)
            : positionStyle(c.x + c.w * offset, c.y, 0, c.h)
    }

    const reset = () => {
        const c = container()
        const ratio = (c.ratios[index() - 1] + c.ratios[index()]) / 2
        c.ratios[index() - 1] = ratio
        c.ratios[index()] = ratio
        props.parent.onSpannerAdjusted(props.spanner)
    }

    let cleanupDrag: (() => void) | null = null
    onCleanup(() => cleanupDrag?.())

    const onMouseDown = (event: MouseEvent) => {
        if (event.button !== 0) {
            return
        }
        const parentElement = element.parentElement
        if (!parentElement) {
            return
        }
        setActive(true)
        props.parent.onSpannerResizing(true)
        const isVertical = vertical()
        const start = isVertical ? event.pageY : event.pageX
        let current = start
        const oldPosition = isVertical ? element.offsetTop : element.offsetLeft

        const bounds = parentElement.getBoundingClientRect()
        const at = isVertical
            ? (event.clientX - bounds.left) / bounds.width * 100
            : (event.clientY - bounds.top) / bounds.height * 100
        const segment = event.shiftKey ? props.parent.getSpannerSegment(props.spanner, at) : null
        if (segment) {
            Object.assign(element.style, isVertical
                ? { left: `${segment.start}%`, width: `${segment.end - segment.start}%` }
                : { top: `${segment.start}%`, height: `${segment.end - segment.start}%` })
        }

        const dragHandler = (dragEvent: MouseEvent) => {
            current = isVertical ? dragEvent.pageY : dragEvent.pageX
            const newPosition = oldPosition + (current - start)
            if (isVertical) {
                element.style.top = `${newPosition - marginOffset}px`
            } else {
                element.style.left = `${newPosition - marginOffset}px`
            }
        }

        const offHandler = () => {
            cleanupDrag?.()
            setActive(false)
            props.parent.onSpannerResizing(false)

            const extent = isVertical ? parentElement.clientHeight : parentElement.clientWidth
            if (segment) {
                if (current !== start) {
                    props.parent.resizeSpannerSegment(props.spanner, at, (current - start) / extent * 100)
                }
                // The spanner may be gone after the restructure; if not, it spans its container again
                Object.assign(element.style, position())
                return
            }

            if (moveSpanner(props.spanner, (current - start) / extent * 100)) {
                props.parent.onSpannerAdjusted(props.spanner)
            } else {
                // Nothing changed, so the reactive position won't be re-applied: restore it
                Object.assign(element.style, position())
            }
        }

        document.addEventListener('mouseup', offHandler, { passive: true })
        // The overlay takes no pointer events, so moves over the panes only reach the document
        document.addEventListener('mousemove', dragHandler)
        cleanupDrag = () => {
            document.removeEventListener('mouseup', offHandler)
            document.removeEventListener('mousemove', dragHandler)
            cleanupDrag = null
        }
    }

    return <split-tab-spanner
        ref={element}
        class={{ active: active(), h: !vertical(), v: vertical() }}
        style={position()}
        title={t('Drag to resize, Shift+drag to resize only the panes beside this part, double-click to even out')}
        onMouseDown={onMouseDown}
        onDblClick={reset}
    />
}

/** Port of `<split-tab-drop-zone>`: accepts a dragged tab (header or pane label) and splits there */
function SplitTabDropZone (props: { parent: SplitTabComponent, zone: SplitDropZoneInfo }): JSX.Element {
    const [highlighted, setHighlighted] = createSignal(false)

    const canActivateFor = (tab: BaseTabComponent) => {
        const allTabs = props.parent.getAllTabs()
        const zone = props.zone
        return !(
            tab === props.parent ||
            allTabs.length === 1 && allTabs.includes(tab) ||
            zone.type === 'relative' && tab === zone.relativeTo ||
            zone.type === 'absolute' && tab === zone.container.children[zone.position]
        )
    }

    const draggedTab = createMemo(() => {
        const state = dragState()
        return state?.group === TAB_DRAG_GROUP ? state.data as BaseTabComponent : null
    })
    const active = () => {
        const tab = draggedTab()
        return !!tab && canActivateFor(tab)
    }

    return <split-tab-drop-zone
        class={{ active: active(), highlighted: highlighted() && active() }}
        style={positionStyle(props.zone.x, props.zone.y, props.zone.w, props.zone.h)}
    >
        <div ref={dropList<BaseTabComponent>({
            group: TAB_DRAG_GROUP,
            sortable: false,
            disabled: () => !active(),
            onEnter: () => setHighlighted(true),
            onExit: () => setHighlighted(false),
            onDrop: event => {
                setHighlighted(false)
                props.parent.onTabDropped(event.item, props.zone)
            },
        })} />
    </split-tab-drop-zone>
}

/** Port of `<split-tab-pane-label>`: custom pane title and the "rearrange panes" overlay */
function SplitTabPaneLabel (props: { parent: SplitTabComponent, tab: BaseTabComponent }): JSX.Element {
    const t = useTranslate()
    const hotkeys = useService(HotkeysService)
    const app = useService(AppService)
    const [active, setActive] = createSignal(false)

    useSubscription(hotkeys.hotkey$, hotkey => {
        if (hotkey === 'rearrange-panes' && props.parent.hasFocus) {
            setActive(true)
        }
    })
    useSubscription(hotkeys.hotkeyOff$, hotkey => {
        if (hotkey === 'rearrange-panes') {
            setActive(false)
        }
    })

    const geometry = () => {
        props.parent.layoutVersion.track()
        return props.parent.getPaneGeometry(props.tab)
    }
    const minimized = () => {
        props.parent.layoutVersion.track()
        const maximized = props.parent.getMaximizedTab()
        return !!maximized && maximized !== props.tab
    }
    const marked = () => {
        props.parent.layoutVersion.track()
        return props.parent.isMarkedForBroadcast(props.tab)
    }
    const swapSource = () => {
        props.parent.layoutVersion.track()
        return props.parent.getPaneSwapSource()
    }
    const style = () => {
        const g = geometry()
        return g ? positionStyle(g.x, g.y, g.w, g.h) : {}
    }

    return <split-tab-pane-label
        class={{ active: active(), positioned: !!geometry(), minimized: minimized(), 'broadcast-marked': marked() }}
        style={style()}
    >
        <Show when={swapSource()}>{source =>
            <div
                class={{ 'swap-overlay': true, source: source() === props.tab }}
                // Keeps focus in the terminal: the overlay can't take it, so a click would drop it on body
                onMouseDown={e => e.preventDefault()}
                onClick={() => source() === props.tab ? props.parent.cancelPaneSwap() : props.parent.finishPaneSwap(props.tab)}
            >
                <div class='swap-label'>
                    <i class='nf nf-fa-exchange tw:me-4' />
                    <span>{source() === props.tab ? t('Click the pane to swap with, or press Esc') : t('Swap with this pane')}</span>
                </div>
            </div>
        }</Show>
        <Show when={marked()}>
            <div class='broadcast-mark' title={t('Marked for broadcast')}>
                <i class='nf nf-fa-tower_broadcast' />
            </div>
        </Show>
        <Show when={props.tab.customTitle && props.tab.customTitleVisible}>
            <div class='custom-name'>{props.tab.customTitle}</div>
        </Show>
        <div class='rearrange-overlay'>
            <div class='rearrange-label' ref={draggable<BaseTabComponent>({
                data: () => props.tab,
                group: TAB_DRAG_GROUP,
                onDragStart: tab => app.emitTabDragStarted(tab),
                onDragEnd: () => {
                    setTimeout(() => {
                        app.emitTabDragEnded()
                        app.emitTabsChanged()
                    })
                },
            })}>
                <i class='nf nf-fa-window_maximize tw:me-4' />
                <span>{props.tab.displayTitle}</span>
            </div>
        </div>
    </split-tab-pane-label>
}
