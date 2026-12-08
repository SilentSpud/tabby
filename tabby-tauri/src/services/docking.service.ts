import { Injectable, NgZone } from '@angular/core'
import { availableMonitors, cursorPosition, monitorFromPoint, primaryMonitor, Monitor } from '@tauri-apps/api/window'
import { ConfigService, DockingService, Screen, PlatformService } from 'tabby-core'
import { TauriHostWindow } from './hostWindow.service'
import { DockScreen, computeDockBounds, monitorId, toLogical } from '../dockGeometry'

@Injectable()
export class TauriDockingService extends DockingService {
    private screens: DockScreen[] = []

    constructor (
        private config: ConfigService,
        private zone: NgZone,
        private hostWindow: TauriHostWindow,
        platform: PlatformService,
    ) {
        super()
        this.screensChanged$.subscribe(() => this.repositionWindow())
        platform.displayMetricsChanged$.subscribe(() => {
            this.refreshScreens()
        })
        this.refreshScreens()
    }

    dock (): void {
        this.doDock().catch(error => console.error('Docking failed:', error))
    }

    getScreens (): Screen[] {
        return this.screens
    }

    private async doDock (): Promise<void> {
        const dockSide = this.config.store.appearance.dock

        if (dockSide === 'off' || !this.hostWindow.isMainWindow) {
            this.hostWindow.setAlwaysOnTop(false)
            return
        }

        await this.refreshScreens(false)
        let display = this.screens.find(x => x.id === this.config.store.appearance.dockScreen)
        display ??= await this.getCurrentScreen()
        if (!display) {
            return
        }

        const bounds = computeDockBounds(
            dockSide,
            display.workArea,
            this.config.store.appearance.dockFill,
            this.config.store.appearance.dockSpace,
            [200, 100],
        )

        this.hostWindow.setAlwaysOnTop(this.config.store.appearance.dockAlwaysOnTop)
        setTimeout(() => {
            this.hostWindow.setBounds(bounds).catch(error => console.error('Could not set window bounds:', error))
        })
    }

    private async refreshScreens (notify = true): Promise<void> {
        try {
            const [monitors, primary] = await Promise.all([availableMonitors(), primaryMonitor()])
            const primaryId = primary ? monitorId(primary) : null
            const screens = monitors
                .map(m => this.toScreen(m, primaryId))
                .sort((a, b) => a.bounds.x === b.bounds.x ? a.bounds.y - b.bounds.y : a.bounds.x - b.bounds.x)
            screens.forEach((s, index) => {
                s.name = s.primary ? 'Primary Display' : `Display ${index + 1}`
            })
            const changed = JSON.stringify(screens) !== JSON.stringify(this.screens)
            this.screens = screens
            if (changed && notify) {
                this.zone.run(() => this.screensChanged.next())
            }
        } catch (error) {
            console.warn('Could not list monitors:', error)
        }
    }

    private toScreen (m: Monitor, primaryId: number|null): DockScreen {
        const id = monitorId(m)
        return {
            id,
            name: m.name ?? '',
            primary: id === primaryId,
            bounds: toLogical({ position: m.position, size: m.size }, m.scaleFactor),
            workArea: toLogical(m.workArea, m.scaleFactor),
        }
    }

    private async getCurrentScreen (): Promise<DockScreen|undefined> {
        const cursor = await cursorPosition()
        const monitor = await monitorFromPoint(cursor.x, cursor.y)
        if (monitor) {
            const id = monitorId(monitor)
            return this.screens.find(s => s.id === id) ?? this.toScreen(monitor, null)
        }
        return this.screens.find(s => s.primary) ?? this.screens[0]
    }

    private async repositionWindow () {
        const position = await this.hostWindow.window.outerPosition()
        const scale = await this.hostWindow.window.scaleFactor()
        const x = position.x / scale
        const y = position.y / scale
        for (const screen of this.screens) {
            const b = screen.bounds
            if (x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) {
                return
            }
        }
        const primary = this.screens.find(s => s.primary) ?? this.screens[0]
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (primary) {
            const size = await this.hostWindow.window.outerSize()
            await this.hostWindow.setBounds({ x: primary.bounds.x, y: primary.bounds.y, width: size.width / scale, height: size.height / scale })
        }
    }
}
