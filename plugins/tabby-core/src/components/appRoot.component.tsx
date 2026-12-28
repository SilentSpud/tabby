/* eslint-disable solid/no-innerhtml -- only bundled SVG icons (`?raw` imports) are inserted as HTML */
import { createEffect, createMemo, createSignal, For, onCleanup, onSettled, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { lastValueFrom } from 'rxjs'

import { useService, useServices } from '../di'
import { Button, Dropdown, ModalService, buttonVariants, cn, dropList, fastHtmlBind, tooltip, useObservable, useSubscription, useTranslate, type DropEvent } from '../ui'
import { BaseTabComponent } from './baseTab.component'
// must load before app.service: splitTab <-> app.service is a cycle that only resolves in this order
import { SplitTabComponent } from './splitTab.component'
import { AppService } from '../services/app.service'
import { ConfigService } from '../services/config.service'
import { CommandService } from '../services/commands.service'
import { HostAppService, Platform } from '../api/hostApp'
import { HostWindowService, effectiveFrame } from '../api/hostWindow'
import { PlatformService, type FileTransfer } from '../api/platform'
import { UpdaterService } from '../services/updater.service'
import { TabTransferService } from '../services/tabTransfer.service'
import { Command, CommandLocation } from '../api/commands'
import { APP_ROOT_SLOT, AppChromeService, type AppRootSlot } from '../api/appRoot'
import { hostInfo } from '../hostInfo'
import { TabBody } from './tabBody.component'
import { TabHeader, TAB_DRAG_GROUP } from './tabHeader.component'
import { TitleBar } from './titleBar.component'
import { WindowControls, maximizeOnDoubleClick } from './windowControls.component'
import { StartPage } from './startPage.component'
import { TransfersMenu } from './transfersMenu.component'
import { SafeModeModal } from './safeModeModal.component'
import { SideTabResizer } from './sideTabResizer.component'
import { parseSideTabWidth } from './sideTabWidth'
import { installDefaultContextMenu } from './defaultContextMenu'
import transfersIcon from '../icons/transfers.svg?raw'
import giftIcon from '../icons/gift.svg?raw'
import './appRoot.component.css'

/** A toolbar button: a {@link Command} shown in the tab bar's left or right button group */
function ToolbarButton (props: { command: Command }): JSX.Element {
    const platform = useService(PlatformService)
    return <div class='tw:flex'>
        <Button
            variant='ghost'
            size='icon'
            class='btn-tab-bar'
            data-command-id={props.command.id}
            ref={[
                tooltip(() => props.command.label),
                fastHtmlBind(() => props.command.icon, url => platform.openExternal(url)),
            ]}
            aria-label={props.command.label}
            onClick={() => props.command.run?.()}
        />
    </div>
}

function Slots (props: { slots: AppRootSlot[] }): JSX.Element {
    return <For each={props.slots}>{slot => {
        const Component = slot.component
        return <Component />
    }}</For>
}

/**
 * The application root (port of AppRootComponent), provided as
 * `ROOT_COMPONENT` by the tabby-core plugin: title bar, tab bar with
 * reorderable tab headers and toolbar buttons, the tab bodies or the start
 * page, and the slots plugins render beside them ({@link APP_ROOT_SLOT}).
 *
 * Startup wiring that is not visual (hotkeys, MRU commit, close requests,
 * `app.emitReady()`, the resize class) lives in the plugin's `bootstrap()`
 * in `plugins/tabby-core/src/index.ts`.
 */
export function AppRoot (): JSX.Element {
    const app = useService(AppService)
    const config = useService(ConfigService)
    const hostApp = useService(HostAppService)
    const hostWindow = useService(HostWindowService)
    const platform = useService(PlatformService)
    const commands = useService(CommandService)
    const modals = useService(ModalService)
    const chrome = useService(AppChromeService)
    const updater = useService(UpdaterService, { optional: true })
    // Also what opens the tabs other windows send here
    const tabTransfer = useService(TabTransferService)
    const slots = useServices(APP_ROOT_SLOT)
    const t = useTranslate()

    const ready = useObservable(config.ready$, false)
    const appearance = () => config.store.appearance
    const tabsLocation = (): string => appearance().tabsLocation
    const isMacOS = hostApp.platform === Platform.macOS
    const hasVerticalTabs = () => tabsLocation() === 'left' || tabsLocation() === 'right'
    /**
     * The frame the layout follows: `appearance.frame`, except that a frameless window on Windows
     * or Linux is laid out as `thin` (with drawn buttons) even when the config says `native`. The
     * app shell creates the window before the config is loaded, so the two can disagree (an
     * encrypted config, or a frame change waiting for a restart).
     */
    const frame = (): string => effectiveFrame(appearance().frame, hostApp.platform, hostWindow.decorated)
    const thinFrame = () => frame() === 'thin'
    /**
     * Frameless windows draw their own buttons on Windows and Linux. Electron
     * used the native Window Controls Overlay on Windows; Tauri has none.
     */
    const drawsWindowButtons = hostApp.platform === Platform.Windows || hostApp.platform === Platform.Linux

    /** Same rule as before, except that Windows now draws its own window buttons (no WCO in Tauri) */
    const isTitleBarNeeded = () => frame() === 'full'
        || !isMacOS
            && thinFrame()
            && tabsLocation() !== 'top'
            && (tabsLocation() !== 'bottom' || hostApp.platform === Platform.Windows)

    const showTitleBar = () => ready() && !hostWindow.isFullscreen && appearance().dock === 'off' && isTitleBarNeeded()
    const showTabBar = () => !hostWindow.isFullscreen || appearance().tabsInFullscreen
    const showInset = () => isMacOS
        && !hostWindow.isFullscreen
        && thinFrame()
        && (tabsLocation() === 'top' || tabsLocation() === 'left')
        && !chrome.isCornerClaimed('top-left')
    const showTabBarWindowControls = () => thinFrame()
        && !hasVerticalTabs()
        && drawsWindowButtons
        && (tabsLocation() === 'top' || hostApp.platform === Platform.Linux)
        && !isTitleBarNeeded()
        && !chrome.isCornerClaimed('top-right')
    const spaceIsDragRegion = () => thinFrame() && (!hasVerticalTabs() || !isMacOS)

    const startSlots = () => slots.filter(x => x.position === 'start').sort((a, b) => (a.weight ?? 0) - (b.weight ?? 0))
    const endSlots = () => slots.filter(x => x.position === 'end').sort((a, b) => (a.weight ?? 0) - (b.weight ?? 0))

    onCleanup(installDefaultContextMenu(platform, key => t(key)))

    // Host bindings of the old component, mirrored onto <app-root> for themes
    const vibrant = () => !!(ready() && appearance()?.vibrancy)
    const rootClasses = () => ({
        [`platform-${hostInfo.platform}`]: true,
        vibrant: vibrant(),
        'no-tabs': app.tabs.length === 0,
    })
    let root!: HTMLDivElement
    createEffect(rootClasses, classes => {
        const host = root.closest('app-root')
        if (!host) {
            return
        }
        for (const [name, on] of Object.entries(classes)) {
            host.classList.toggle(name, on)
        }
    })

    // Tab bodies keep their opening order, so reordering the tab bar never moves a tab's DOM
    const bodies = createMemo<BaseTabComponent[]>(previous => {
        const current = app.tabs
        const kept = (previous ?? []).filter(x => current.includes(x))
        return [...kept, ...current.filter(x => !kept.includes(x))]
    })

    // Tabs added after the first render animate in (was the Angular `animateTab` trigger)
    const initialTabs = new Set(app.tabs)
    let firstRenderDone = false
    onSettled(() => {
        firstRenderDone = true
    })
    const animateTabs = () => !hasVerticalTabs() && config.store.accessibility?.animations !== false

    // Toolbar buttons
    const [leftButtons, setLeftButtons] = createSignal<Command[]>([])
    const [rightButtons, setRightButtons] = createSignal<Command[]>([])
    const loadToolbarButtons = async () => {
        const all = await commands.getCommands({ tab: app.activeTab ?? undefined })
        setLeftButtons(all.filter(x => x.locations.includes(CommandLocation.LeftToolbar)))
        setRightButtons(all.filter(x => x.locations.includes(CommandLocation.RightToolbar)))
    }
    lastValueFrom(config.ready$).then(loadToolbarButtons).catch(error => console.error('Could not load toolbar buttons:', error))
    useSubscription(config.changed$, () => {
        loadToolbarButtons().catch(() => null)
    })

    // File transfers
    const [transfers, setTransfers] = createSignal<FileTransfer[]>([])
    const [transfersOpen, setTransfersOpen] = createSignal(false)
    useSubscription(platform.fileTransferStarted$, transfer => {
        // NgbDropdown.open() left the focus alone; Kobalte moves it into the menu, which
        // swallowed the keystrokes meant for the terminal (e.g. right after a ZMODEM transfer)
        const focused = document.activeElement
        setTransfers(list => [...list, transfer])
        setTransfersOpen(true)
        if (focused instanceof HTMLElement && focused !== document.body) {
            for (const delay of [0, 50, 200]) {
                setTimeout(() => {
                    if (focused.isConnected && document.activeElement !== focused && document.activeElement?.closest('.transfers-dropdown-menu')) {
                        focused.focus()
                    }
                }, delay)
            }
        }
    })
    const onTransfersChange = (list: FileTransfer[]) => {
        setTransfers(list)
        if (!list.length) {
            setTransfersOpen(false)
        }
    }

    // Updates
    const [updatesAvailable, setUpdatesAvailable] = createSignal(false)
    const updateCheck = setInterval(() => {
        if (ready() && config.store.enableAutomaticUpdates) {
            updater?.check().then(available => setUpdatesAvailable(available)).catch(() => null)
        }
    }, 3600 * 12 * 1000)
    onCleanup(() => clearInterval(updateCheck))

    // Safe mode
    onSettled(() => {
        const reason = (globalThis as any).safeModeReason
        if (reason) {
            modals.open(SafeModeModal, { error: reason }).result.catch(() => null)
        }
    })

    const onTabsReordered = (event: DropEvent<BaseTabComponent>) => {
        const tab = event.item
        if (event.isPointerOutsideWindow) {
            if (app.tabs.includes(tab) && tabTransfer.supported) {
                void tabTransfer.moveToWindowAtCursor(tab)
            }
            return
        }
        if (!app.tabs.includes(tab)) {
            // A pane dragged out of a split tab
            if (tab.parent instanceof SplitTabComponent) {
                tab.parent.removeTab(tab)
                app.wrapAndAddTab(tab)
            } else {
                return
            }
        }
        app.moveTabToIndex(tab, event.currentIndex)
    }

    // Left/right tab bar width: the drag's preview wins over the stored width until it ends
    const [dragWidth, setDragWidth] = createSignal<number|null>(null)
    const storedSideTabWidth = () => parseSideTabWidth(appearance().sideTabWidth)
    const sideTabWidth = () => dragWidth() ?? storedSideTabWidth()
    const saveSideTabWidth = (width: number|null) => {
        appearance().sideTabWidth = width
        config.save().catch(error => console.error('Could not save the tab bar width:', error))
    }

    const onTabBarDoubleClick = (event: MouseEvent) => {
        if (!isTitleBarNeeded()) {
            maximizeOnDoubleClick(hostWindow)(event)
        }
    }

    return <div
        ref={root}
        class={['app-root', rootClasses()]}
        onDragOver={e => e.preventDefault()}
        onDrop={e => e.preventDefault()}
    >
        <Show when={showTitleBar()}>
            <TitleBar
                hideControls={!drawsWindowButtons}
                inset={isMacOS && !hostWindow.isFullscreen}
            />
        </Show>

        <div class='window tw:flex'>
            <Show when={ready()}>
                <Slots slots={startSlots()} />
            </Show>
            <Show when={ready()}>
                <div class={['content', 'main', 'tw:h-full', {
                    'tabs-on-top': tabsLocation() === 'top' || hasVerticalTabs(),
                    'tabs-on-left': tabsLocation() === 'left',
                    'tabs-on-right': tabsLocation() === 'right',
                    'tabs-titlebar-enabled': isTitleBarNeeded(),
                }]} style={{ '--side-tab-width': hasVerticalTabs() && sideTabWidth() !== null ? `${sideTabWidth()}px` : undefined }}>
                    <Show when={showTabBar()}>
                        <div
                            class={['tab-bar', { 'tab-bar-no-controls-overlay': isMacOS }]}
                            data-testid='tab-bar'
                            onDblClick={onTabBarDoubleClick}
                        >
                            <Show when={showInset()}>
                                <div class='inset background' data-tauri-drag-region />
                            </Show>

                            <div
                                class='tabs'
                                ref={dropList<BaseTabComponent>({
                                    group: TAB_DRAG_GROUP,
                                    orientation: () => hasVerticalTabs() ? 'vertical' : 'horizontal',
                                    onDrop: onTabsReordered,
                                })}
                            >
                                <For each={app.tabs}>{(tab, index) =>
                                    <TabHeader
                                        tab={tab}
                                        index={index()}
                                        active={tab === app.activeTab}
                                        vertical={hasVerticalTabs()}
                                        animateEnter={firstRenderDone && !initialTabs.has(tab) && animateTabs()}
                                        onClick={() => app.selectTab(tab)}
                                    />
                                }</For>
                            </div>

                            <div class='tab-bar-buttons background tw:flex'>
                                <For each={leftButtons()}>{command => <ToolbarButton command={command} />}</For>

                                <Show when={!chrome.hideNativeTransfers}>
                                    <div class='transfers-dropdown tw:flex'>
                                        <Dropdown open={transfersOpen()} onOpenChange={setTransfersOpen} placement='bottom-end'>
                                            <Dropdown.Toggle
                                                class={cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'btn-tab-bar btn-transfers')}
                                                hidden={transfers().length === 0}
                                                ref={tooltip(() => t('File transfers'))}
                                                innerHTML={transfersIcon}
                                            />
                                            <Dropdown.Menu class='transfers-dropdown-menu' onFocusOutside={(e: Event) => e.preventDefault()}>
                                                <TransfersMenu
                                                    transfers={transfers()}
                                                    onTransfersChange={onTransfersChange}
                                                    vibrant={vibrant()}
                                                />
                                            </Dropdown.Menu>
                                        </Dropdown>
                                    </div>
                                </Show>
                            </div>

                            <div
                                class={['btn-space', 'background', {
                                    persistent: thinFrame() && showTabBarWindowControls(),
                                    drag: spaceIsDragRegion(),
                                }]}
                                data-tauri-drag-region={spaceIsDragRegion() ? '' : undefined}
                            />

                            <div class='tab-bar-buttons background tw:flex'>
                                <For each={rightButtons()}>{command => <ToolbarButton command={command} />}</For>
                                <Show when={updatesAvailable()}>
                                    <Button
                                        variant='ghost'
                                        size='icon'
                                        class='btn-tab-bar btn-update'
                                        ref={tooltip(() => t('Update available - Click to install'))}
                                        innerHTML={giftIcon}
                                        onClick={() => updater?.update()}
                                    />
                                </Show>
                            </div>

                            <Show when={showTabBarWindowControls()}>
                                <WindowControls class='background' />
                            </Show>
                        </div>
                    </Show>

                    <Show when={showTabBar() && hasVerticalTabs()}>
                        <SideTabResizer
                            location={tabsLocation()}
                            width={sideTabWidth()}
                            onPreview={setDragWidth}
                            onCommit={saveSideTabWidth}
                        />
                    </Show>

                    <div class='content'>
                        <Show when={app.tabs.length === 0}>
                            <StartPage class='content-tab content-tab-active' />
                        </Show>
                        <For each={bodies()}>{tab =>
                            <TabBody
                                tab={tab}
                                active={tab === app.activeTab}
                                class={['content-tab', tab === app.activeTab ? 'content-tab-active' : ''].join(' ')}
                            />
                        }</For>
                    </div>
                </div>
            </Show>
            <Show when={ready()}>
                <Slots slots={endSlots()} />
            </Show>
        </div>
    </div>
}
