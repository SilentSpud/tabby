import { afterEach, describe, expect, it, vi } from 'vitest'
import 'tabby-core' // first, so that its import cycles resolve in the app's order
import { Subject } from 'rxjs'
import { Mounted, mount, settle } from '../ui/test-utils'
import { AppService } from '../services/app.service'
import { ConfigService } from '../services/config.service'
import { CommandService } from '../services/commands.service'
import { HostAppService, Platform } from '../api/hostApp'
import { PlatformService } from '../api/platform'
import type { BaseTabComponent } from './baseTab.component'
import { TabHeader } from './tabHeader.component'

let mounted: Mounted | null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
})

function render (active: boolean, terminal: Record<string, unknown> = {}) {
    const tab = {
        title: 'shell', customTitle: '', color: null, icon: null, pinned: false, effectivelyPinned: false,
        hasActivity: false, progress$: new Subject(),
    } as unknown as BaseTabComponent
    const platform = { popupContextMenu: vi.fn() }
    const app = { closeTab: vi.fn(), renameTab: vi.fn(), emitTabDragStarted: vi.fn(), emitTabDragEnded: vi.fn(), emitTabsChanged: vi.fn() }
    const commands = { buildContextMenu: vi.fn(async () => [{ label: 'Close' }]) }
    const onClick = vi.fn()
    mounted = mount(() => <TabHeader tab={tab} index={0} active={active} onClick={onClick} />, [
        { provide: AppService, useValue: app },
        { provide: ConfigService, useValue: { store: { terminal, appearance: {} } } },
        { provide: HostAppService, useValue: { platform: Platform.Windows } },
        { provide: PlatformService, useValue: platform },
        { provide: CommandService, useValue: commands },
    ])
    const header = mounted.container.querySelector('tab-header') as HTMLElement
    return { header, platform, app, onClick }
}

describe('TabHeader', () => {
    it('has no options button on an inactive tab, so a left click there just selects the tab', () => {
        const { header, platform, onClick } = render(false)
        expect(header.querySelector('.btn-tab-options')).toBeNull()
        // The close button stays (shown on hover)
        expect(header.querySelector('.btn-tab-close')).not.toBeNull()
        header.querySelector<HTMLElement>('.buttons')!.click()
        expect(onClick).toHaveBeenCalledTimes(1)
        expect(platform.popupContextMenu).not.toHaveBeenCalled()
    })

    it('still opens the menu on right click on an inactive tab', async () => {
        const { header, platform } = render(false)
        header.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
        await settle()
        expect(platform.popupContextMenu).toHaveBeenCalledWith([{ label: 'Close' }], expect.any(MouseEvent))
    })

    it('opens the menu from the active tab\'s options button without selecting the tab again', async () => {
        const { header, platform, onClick } = render(true)
        const button = header.querySelector<HTMLButtonElement>('.btn-tab-options')!
        expect(button).not.toBeNull()
        button.click()
        await settle()
        expect(platform.popupContextMenu).toHaveBeenCalledTimes(1)
        expect(onClick).not.toHaveBeenCalled()
    })

    it('leaves the second click of a double click on the options button to rename', async () => {
        const { header, platform, app } = render(true)
        const button = header.querySelector<HTMLButtonElement>('.btn-tab-options')!
        button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }))
        button.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }))
        await settle()
        expect(platform.popupContextMenu).not.toHaveBeenCalled()
        expect(app.renameTab).toHaveBeenCalledTimes(1)
    })

    it('hides the close button on inactive tabs only when asked, keeping its space', () => {
        const button = (active: boolean, terminal: Record<string, unknown>) => {
            mounted?.dispose()
            return render(active, terminal).header.querySelector<HTMLElement>('.btn-tab-close')!.style.visibility
        }
        expect(button(false, {})).toBe('')
        expect(button(false, { hideCloseButtonOnInactiveTabs: true })).toBe('hidden')
        expect(button(true, { hideCloseButtonOnInactiveTabs: true })).toBe('')
    })

    it('honours hideTabOptionsButton on the active tab', () => {
        const { header } = render(true, { hideTabOptionsButton: true })
        expect(header.querySelector('.btn-tab-options')).toBeNull()
    })
})
