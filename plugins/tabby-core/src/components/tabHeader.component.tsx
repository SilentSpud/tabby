/* eslint-disable solid/no-innerhtml -- only bundled SVG icons (`?raw` imports) are inserted as HTML */
import { createSignal, Show, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { auditTime } from 'rxjs'

import { useService } from '../di'
import { Button, draggable, useObservable } from '../ui'
import { BaseTabComponent, TabProgress } from './baseTab.component'
// must load before app.service: splitTab <-> app.service is a cycle that only resolves in this order
import { SplitTabComponent } from './splitTab.component'
import { AppService } from '../services/app.service'
import { ConfigService } from '../services/config.service'
import { CommandService } from '../services/commands.service'
import { HostAppService, Platform } from '../api/hostApp'
import { PlatformService } from '../api/platform'
import { CommandContext, CommandLocation } from '../api/commands'
import type { MenuItemOptions } from '../api/menu'
import { ProfileIcon } from './profileIcon.component'
import { tabCloseButtonClicks } from './tabHeaderClose'
import tabOptionsIcon from '../icons/tab-options.svg?raw'
import '../ui/elements'
import './tabHeader.component.css'

/** Drag-and-drop group shared by the tab bar, split drop zones and pane labels (was `cdkAutoDropGroup='app-tabs'`) */
export const TAB_DRAG_GROUP = 'app-tabs'

/** Props of `TabHeader` */
export interface TabHeaderProps {
    tab: BaseTabComponent
    /** Position in the tab bar (shown as `index + 1`) */
    index: number
    active: boolean
    /** Laid out in a vertical tab bar (left/right) */
    vertical?: boolean
    /** Set to false to render a header that can't be dragged (default true) */
    draggable?: boolean
    class?: string
    /** Grow in from nothing when first rendered (tabs opened after startup) */
    animateEnter?: boolean
    /** Runs when the header is clicked */
    onClick?: (event: MouseEvent) => void
    /** Extra content after the buttons (was `ng-content`) */
    children?: JSX.Element
}

/** Context menu of a tab header, also used by the tab bar's options button */
export async function buildTabHeaderMenu (commands: CommandService, tab: BaseTabComponent): Promise<MenuItemOptions[]> {
    const contexts: CommandContext[] = [{ tab }]
    // Top-level tab menu
    if (tab instanceof SplitTabComponent) {
        const focused = tab.getFocusedTab()
        if (focused) {
            contexts.push({ tab: focused })
        }
    }
    return commands.buildContextMenu(contexts, CommandLocation.TabHeaderMenu)
}

/**
 * Port of `<tab-header>` (TabHeaderComponent): title, index, profile icon,
 * pin, colour bar, progress and activity indicators, rename on double click,
 * close on middle click, the tab context menu, and dragging (into the tab bar
 * to reorder, or onto split drop zones).
 */
export function TabHeader (props: TabHeaderProps): JSX.Element {
    const app = useService(AppService)
    const config = useService(ConfigService)
    const hostApp = useService(HostAppService)
    const platform = useService(PlatformService)
    const commands = useService(CommandService)

    const [entering, setEntering] = createSignal(untrack(() => !!props.animateEnter))
    const progress = useObservable<TabProgress>(() => props.tab.progress$.pipe(auditTime(300)), null)
    const terminalConfig = () => config.store.terminal ?? {}
    const showIndex = () => !terminalConfig().hideTabIndex
    const tintedBackground = () => props.active && props.tab.color
        ? `color-mix(in srgb, ${props.tab.color} 20%, var(--body-bg))`
        : undefined
    let closeButton: HTMLButtonElement | undefined
    const closeClicks = tabCloseButtonClicks({
        get tab () { return props.tab },
        get active () { return props.active },
        get terminal () { return terminalConfig() },
        get closeButton () { return closeButton },
    }, app)

    const onContextMenu = async (event: MouseEvent) => {
        event.preventDefault()
        event.stopPropagation()
        platform.popupContextMenu(await buildTabHeaderMenu(commands, props.tab), event)
    }

    const onDragStart = (tab: BaseTabComponent) => app.emitTabDragStarted(tab)
    const onDragEnd = () => {
        setTimeout(() => {
            app.emitTabDragEnded()
            app.emitTabsChanged()
        })
    }

    return <tab-header
        class={[props.class, {
            active: props.active,
            vertical: !!props.vertical,
            'flex-width': !!config.store.appearance.flexTabs,
            'fully-draggable': hostApp.platform !== Platform.macOS,
            'has-activity': props.tab.hasActivity,
            'animate-enter': entering(),
        }]}
        onAnimationEnd={() => setEntering(false)}
        style={{ 'background-color': tintedBackground() }}
        title={props.tab.customTitle || props.tab.title}
        ref={draggable<BaseTabComponent>({
            data: () => props.tab,
            disabled: () => props.draggable === false,
            onDragStart,
            onDragEnd,
        })}
        onClick={e => props.onClick?.(e)}
        onDblClick={e => {
            e.stopPropagation()
            closeClicks.onDoubleClick()
        }}
        onMouseDown={e => {
            closeClicks.onMouseDown(e)
            if (e.button === 1) {
                e.preventDefault()
            }
        }}
        onMouseUp={e => {
            if (e.button === 1) {
                app.closeTab(props.tab, true)
            }
        }}
        onContextMenu={onContextMenu}
    >
        <Show when={props.tab.color != null}>
            <div class='colorbar' style={{ 'background-color': props.tab.color ?? undefined }} />
        </Show>
        <Show when={progress() != null}>
            <div
                class={['progressbar', { indeterminate: progress() === 'indeterminate' }]}
                style={{ width: progress() === 'indeterminate' ? undefined : `${progress()}%` }}
            />
        </Show>
        <Show when={props.tab.hasActivity}>
            <div class='activity-indicator' />
        </Show>
        <Show when={props.tab.status}>
            {status => <div class={['status-indicator', `status-${status().state}`]} title={status().label} />}
        </Show>
        <div class='current-tab-indicator' />

        <Show when={showIndex()}>
            <div class='index'>{props.index + 1}</div>
        </Show>

        <Show when={terminalConfig().showTabProfileIcon && props.tab.icon}>
            <ProfileIcon icon={props.tab.icon} color={props.tab.color} />
        </Show>

        <Show when={props.tab.pinned}>
            <div class='pin-indicator'><i class='nf nf-fa-thumbtack' /></div>
        </Show>

        <div class={['name', { 'no-hover': (terminalConfig().hideCloseButton || closeClicks.hidden()) && terminalConfig().hideTabOptionsButton }]}>
            {props.tab.customTitle || props.tab.title}
        </div>

        <div class='buttons'>
            {/* Only on the active tab: on a narrow inactive tab the button covers most of it, and a
                click meant to switch tabs would open the menu. Right-click opens it on any tab. */}
            <Show when={props.active && !terminalConfig().hideTabOptionsButton}>
                <Button variant='ghost' size='icon-sm' class='btn-tab-options' innerHTML={tabOptionsIcon} onClick={e => {
                    e.stopPropagation()
                    // The second click of a double click on an inactive tab lands on this button, which
                    // the first click revealed: leave that to the header's double click (rename)
                    if (e.detail > 1) {
                        return
                    }
                    onContextMenu(e)
                }} />
            </Show>
            <Show when={!terminalConfig().hideCloseButton && !props.tab.effectivelyPinned}>
                <Button
                    variant='ghost'
                    size='icon-sm'
                    class='btn-tab-close'
                    ref={el => { closeButton = el }}
                    style={{ visibility: closeClicks.hidden() ? 'hidden' : undefined }}
                    onClick={e => {
                        e.stopPropagation()
                        closeClicks.onCloseButtonClick(e)
                    }}
                >&times;</Button>
            </Show>
        </div>
        {props.children}
    </tab-header>
}
