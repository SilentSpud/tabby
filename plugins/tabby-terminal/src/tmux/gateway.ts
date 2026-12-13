import colors from 'ansi-colors'
import { Subscription } from 'rxjs'
import { _, AppService, Injector, LogService, Logger, SplitContainer, SplitSpannerInfo, SplitTabComponent, TabsService, TranslateService } from 'tabby-core'
import type { BaseTerminalTabComponent } from '../api/baseTerminalTab.component'
import { TmuxControlMiddleware } from './middleware'
import { TmuxCommandResponse, TmuxLayoutNode, TmuxNotification, buildSendKeys, layoutPaneIds, parseLayout } from './protocol'
import { TmuxPaneTabComponent } from './paneTab'

const RESIZE_DEBOUNCE = 150

interface PaneState {
    id: number
    windowId: number
    tab: TmuxPaneTabComponent
    /** Until `capture-pane` answers: output is already in the capture */
    capturing: boolean
    size?: { columns: number, rows: number }
    closedByTmux: boolean
}

interface WindowState {
    id: number
    tab: SplitTabComponent
    layout: TmuxLayoutNode
    name: string
    closedByTmux: boolean
    recentSizes: string[]
    resizeTimer?: ReturnType<typeof setTimeout>
    layoutQueue: Promise<void>
    subscriptions: Subscription[]
}

/** One `tmux -CC` connection: maps tmux windows to tabs and panes to splits. See docs/tmux-control-mode.md */
export class TmuxGateway {
    private logger: Logger
    private app: AppService
    private tabsService: TabsService
    private translate: TranslateService
    private pending: { resolve: (r: TmuxCommandResponse) => void }[] = []
    private windows = new Map<number, WindowState>()
    private panes = new Map<number, PaneState>()
    private perWindowSize = true
    private ended = false
    private subscriptions: Subscription[] = []

    constructor (injector: Injector, private host: BaseTerminalTabComponent<any>, private control: TmuxControlMiddleware) {
        this.logger = injector.get(LogService).create('tmux')
        this.app = injector.get(AppService)
        this.tabsService = injector.get(TabsService)
        this.translate = injector.get(TranslateService)

        this.subscriptions.push(
            control.events$.subscribe(event => {
                if (event.kind === 'response') {
                    // flags 0: the command from tmux's own command line, not one of ours
                    if (event.response.flags & 1) {
                        this.pending.shift()?.resolve(event.response)
                    }
                } else {
                    this.onNotification(event.notification)
                }
            }),
            control.hostKey$.subscribe(action => {
                if (action === 'detach') {
                    this.detach()
                } else {
                    // Leaves even when tmux no longer answers
                    control.sendCommand('detach-client')
                    control.stop()
                }
            }),
            control.ended$.subscribe(() => this.teardown()),
        )
        this.subscriptions.push(host.destroyed$.subscribe(() => this.detach()))
    }

    async start (): Promise<void> {
        this.control.writeToHost(this.hostMessage(this.translate.instant(
            _('tmux control mode: windows open as tabs. Press q or Esc to detach, X to force quit.'),
        )))
        const [version] = (await this.command('display -p \'#{version}\'')).lines
        const m = /(\d+)\.(\d+)/.exec(version ?? '')
        this.perWindowSize = !m || Number(m[1]) > 3 || Number(m[1]) === 3 && Number(m[2]) >= 2
        this.logger.info(`tmux ${version}, per-window sizes: ${this.perWindowSize}`)

        if (this.host.size.columns && this.host.size.rows) {
            this.command(`refresh-client -C ${this.host.size.columns}x${this.host.size.rows}`)
        }
        await this.syncWindows()
    }

    /** Opens tabs for every window of the attached session, closing ones that are gone */
    private async syncWindows () {
        const response = await this.command('list-windows -F \'#{window_id} #{window_active} #{window_layout} #{window_name}\'')
        const seen = new Set<number>()
        let active: WindowState|null = null
        for (const line of response.lines) {
            const [id, isActive, layout, ...name] = line.split(' ')
            const windowId = Number(id.slice(1))
            seen.add(windowId)
            const window = await this.openWindow(windowId, layout, name.join(' '))
            if (window && isActive === '1') {
                active = window
            }
        }
        for (const window of [...this.windows.values()]) {
            if (!seen.has(window.id)) {
                this.closeWindow(window.id)
            }
        }
        if (active) {
            this.app.selectTab(active.tab)
        }
    }

    private async openWindow (id: number, layout: string, name: string): Promise<WindowState|null> {
        const existing = this.windows.get(id)
        if (existing) {
            await this.applyLayout(existing, layout)
            return existing
        }
        let node: TmuxLayoutNode
        try {
            node = parseLayout(layout)
        } catch (e) {
            this.logger.error(e)
            return null
        }
        const tab = this.tabsService.create({ type: SplitTabComponent })
        const window: WindowState = {
            id, tab, layout: node, name, closedByTmux: false, recentSizes: [], layoutQueue: Promise.resolve(), subscriptions: [],
        }
        this.windows.set(id, window)
        this.app.addTabRaw(tab)
        window.subscriptions.push(
            tab.destroyed$.subscribe(() => {
                this.windows.delete(id)
                clearTimeout(window.resizeTimer)
                window.subscriptions.forEach(s => s.unsubscribe())
                if (!window.closedByTmux && !this.ended) {
                    this.command(`kill-window -t @${id}`)
                }
            }),
            tab.splitAdjusted$.subscribe(spanner => this.onSpannerAdjusted(window, spanner)),
        )
        await this.applyLayout(window, layout)
        return window
    }

    private closeWindow (id: number) {
        const window = this.windows.get(id)
        if (!window) {
            return
        }
        window.closedByTmux = true
        for (const pane of this.panes.values()) {
            if (pane.windowId === id) {
                pane.closedByTmux = true
            }
        }
        window.tab.destroy()
    }

    /** Layouts are applied one at a time per window: setLayout awaits the tab's first render */
    private applyLayout (window: WindowState, layout: string): Promise<void> {
        window.layoutQueue = window.layoutQueue.then(() => this.applyLayoutNow(window, layout)).catch(e => this.logger.error('Applying layout failed', e))
        return window.layoutQueue
    }

    private async applyLayoutNow (window: WindowState, layout: string) {
        if (!this.windows.has(window.id)) {
            return
        }
        const node = parseLayout(layout)
        window.layout = node
        const ids = new Set(layoutPaneIds(node))
        const created: PaneState[] = []

        const build = (n: TmuxLayoutNode): SplitContainer|TmuxPaneTabComponent => {
            if (n.kind === 'pane') {
                let pane = this.panes.get(n.paneId)
                if (pane && pane.windowId !== window.id) {
                    // Moved from another window (join-pane): a tab can't sit in two splits
                    pane.closedByTmux = true
                    pane.tab.destroy()
                    pane = undefined
                }
                if (!pane) {
                    pane = this.createPane(n.paneId, window)
                    created.push(pane)
                }
                return pane.tab
            }
            const container = new SplitContainer()
            container.orientation = n.orientation
            container.children = n.children.map(build)
            // Each child's share includes the border cell after it
            const total = (n.orientation === 'h' ? n.width : n.height) + 1
            container.ratios = n.children.map(c => ((n.orientation === 'h' ? c.width : c.height) + 1) / total)
            return container
        }
        const built = build(node)
        let root: SplitContainer
        if (built instanceof SplitContainer) {
            root = built
        } else {
            root = new SplitContainer()
            root.children = [built]
            root.ratios = [1]
        }

        const vanished = [...this.panes.values()].filter(p => p.windowId === window.id && !ids.has(p.id))
        for (const pane of vanished) {
            pane.closedByTmux = true
            this.panes.delete(pane.id)
        }
        await window.tab.setLayout(root)
        for (const pane of vanished) {
            pane.tab.destroy()
        }
        for (const pane of created) {
            pane.tab.setTitle(window.name)
            this.capturePane(pane)
        }
    }

    private createPane (id: number, window: WindowState): PaneState {
        const tab = this.tabsService.create({
            type: TmuxPaneTabComponent,
            inputs: { gateway: this, paneId: id, profile: this.host.profile },
        })
        const pane: PaneState = { id, windowId: window.id, tab, capturing: true, closedByTmux: false }
        this.panes.set(id, pane)
        tab.destroyed$.subscribe(() => {
            if (this.panes.get(id) === pane) {
                this.panes.delete(id)
            }
            if (pane.closedByTmux || this.ended) {
                return
            }
            // Closing the whole window tab destroys its panes first; kill-window covers them
            queueMicrotask(() => {
                if (this.windows.has(pane.windowId) && !this.ended) {
                    this.command(`kill-pane -t %${id}`)
                }
            })
        })
        return pane
    }

    private async capturePane (pane: PaneState) {
        const [content, cursor] = await this.commands([
            `capture-pane -p -e -t %${pane.id}`,
            `display -p -t %${pane.id} '#{cursor_x} #{cursor_y}'`,
        ])
        pane.capturing = false
        if (content.error || cursor.error) {
            return
        }
        const [x, y] = (cursor.lines[0] ?? '0 0').split(' ').map(Number)
        pane.tab.writeInitialContent(content.lines, x || 0, y || 0)
    }

    private onNotification (n: TmuxNotification) {
        switch (n.type) {
            case 'output': {
                const pane = this.panes.get(n.paneId)
                if (pane && !pane.capturing) {
                    pane.tab.session?.feedOutput(n.data)
                }
                break
            }
            case 'layout-change': {
                const window = this.windows.get(n.windowId)
                if (window) {
                    this.applyLayout(window, n.layout)
                }
                break
            }
            case 'window-add':
                this.command(`display -p -t @${n.windowId} '#{window_layout} #{window_name}'`).then(r => {
                    const [layout, ...name] = (r.lines[0] ?? '').split(' ')
                    if (!r.error && layout && !this.ended) {
                        this.openWindow(n.windowId, layout, name.join(' '))
                    }
                })
                break
            case 'window-close':
                this.closeWindow(n.windowId)
                break
            case 'window-renamed': {
                const window = this.windows.get(n.windowId)
                if (window) {
                    window.name = n.name
                    for (const pane of this.panes.values()) {
                        if (pane.windowId === n.windowId) {
                            pane.tab.setTitle(n.name)
                        }
                    }
                }
                break
            }
            case 'window-pane-changed': {
                const pane = this.panes.get(n.paneId)
                const window = this.windows.get(n.windowId)
                if (pane && window) {
                    window.tab.focus(pane.tab)
                }
                break
            }
            case 'session-changed':
                if (this.windows.size) {
                    this.syncWindows()
                }
                break
            case 'exit':
                if (n.reason) {
                    this.control.writeToHost(this.hostMessage(n.reason))
                }
                break
        }
    }

    /** @hidden called by a pane's session */
    sendKeys (paneId: number, data: Uint8Array): void {
        for (const command of buildSendKeys(paneId, data)) {
            this.command(command)
        }
    }

    /** @hidden called by a pane's session when its terminal was fitted */
    paneResized (paneId: number, columns: number, rows: number): void {
        const pane = this.panes.get(paneId)
        const window = pane && this.windows.get(pane.windowId)
        if (!pane || !window) {
            return
        }
        pane.size = { columns, rows }
        clearTimeout(window.resizeTimer)
        window.resizeTimer = setTimeout(() => this.resizeWindow(window), RESIZE_DEBOUNCE)
    }

    /** Tells tmux the window size that fits the panes' terminals */
    private resizeWindow (window: WindowState) {
        const measure = (n: TmuxLayoutNode): { columns: number, rows: number }|null => {
            if (n.kind === 'pane') {
                return this.panes.get(n.paneId)?.size ?? null
            }
            const sizes = n.children.map(measure)
            if (sizes.some(s => !s)) {
                return null
            }
            const along = (s: { columns: number, rows: number }) => n.orientation === 'h' ? s.columns : s.rows
            const across = (s: { columns: number, rows: number }) => n.orientation === 'h' ? s.rows : s.columns
            const sum = sizes.reduce((a, s) => a + along(s!), 0) + sizes.length - 1
            const max = Math.max(...sizes.map(s => across(s!)))
            return n.orientation === 'h' ? { columns: sum, rows: max } : { columns: max, rows: sum }
        }
        const size = measure(window.layout)
        if (!size || size.columns < 1 || size.rows < 1) {
            return
        }
        const key = `${size.columns}x${size.rows}`
        // Rounding can make fit -> layout -> fit alternate between two sizes
        if (key === `${window.layout.width}x${window.layout.height}` || window.recentSizes.includes(key)) {
            return
        }
        window.recentSizes = [key, ...window.recentSizes].slice(0, 2)
        this.command(this.perWindowSize ? `refresh-client -C @${window.id}:${key}` : `refresh-client -C ${key}`)
    }

    /** A splitter was dragged: resize the pane before it to match */
    private onSpannerAdjusted (window: WindowState, spanner: SplitSpannerInfo) {
        const container = spanner.container
        const before = container.children[spanner.index - 1]
        const pane = before instanceof SplitContainer ? before.getAllTabs()[0] : before
        if (!(pane instanceof TmuxPaneTabComponent)) {
            return
        }
        const total = this.containerCells(window.layout, container, window.tab.root)
        if (!total) {
            return
        }
        const cells = Math.max(1, Math.round(container.ratios[spanner.index - 1] * (total + 1)) - 1)
        this.command(`resize-pane -t %${pane.paneId} ${container.orientation === 'h' ? '-x' : '-y'} ${cells}`)
    }

    /** Cell length of `container` along its orientation, found by walking both trees in step */
    private containerCells (node: TmuxLayoutNode, container: SplitContainer, current: SplitContainer|unknown): number|null {
        if (node.kind === 'pane') {
            return null
        }
        if (current === container) {
            return node.orientation === 'h' ? node.width : node.height
        }
        if (!(current instanceof SplitContainer)) {
            return null
        }
        for (let i = 0; i < node.children.length; i++) {
            const found = this.containerCells(node.children[i], container, current.children[i])
            if (found !== null) {
                return found
            }
        }
        return null
    }

    detach (): void {
        if (!this.ended && this.control.active) {
            // An empty line detaches this client
            this.control.sendCommand('')
        }
    }

    private command (command: string): Promise<TmuxCommandResponse> {
        return this.commands([command]).then(([r]) => r)
    }

    /** Runs commands as one line, so no output can arrive between them */
    private commands (commands: string[]): Promise<TmuxCommandResponse[]> {
        if (this.ended) {
            return Promise.resolve(commands.map(() => ({ number: -1, flags: 1, error: true, lines: [] })))
        }
        const responses = commands.map(() => new Promise<TmuxCommandResponse>(resolve => this.pending.push({ resolve })))
        this.control.sendCommand(commands.join(' ; '))
        return Promise.all(responses)
    }

    private teardown () {
        if (this.ended) {
            return
        }
        this.ended = true
        for (const p of this.pending) {
            p.resolve({ number: -1, flags: 1, error: true, lines: [] })
        }
        this.pending = []
        for (const id of [...this.windows.keys()]) {
            this.closeWindow(id)
        }
        this.subscriptions.forEach(s => s.unsubscribe())
        this.control.writeToHost(this.hostMessage(this.translate.instant(_('Detached from tmux'))))
    }

    private hostMessage (text: string): string {
        return `\r\n${colors.black.bgGreen(' tmux ')} ${text}\r\n`
    }
}
