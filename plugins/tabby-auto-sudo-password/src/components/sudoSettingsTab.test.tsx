import { afterEach, describe, expect, it, vi } from 'vitest'
import { lastValueFrom } from 'rxjs'
import { ConfigService, ProfilesService, bootstrapPlugins, type Injector } from 'tabby-core'
import { BOOTSTRAP_DATA } from '../../../../frontend/src/boot/boot'
import { builtinPlugins } from '../../../../frontend/src/builtins'
import { CONFIG_STORAGE_KEY, browserPlatformPlugin } from '../../../../frontend/src/platform/browser'
import { Mounted, mount, settle } from '../../../tabby-core/src/ui/test-utils'
import { SudoSettingsTab } from './sudoSettingsTab.component'

vi.mock('../../../tabby-core/src/ui/monaco', () => import('../../../tabby-core/src/ui/monaco.fake'))

async function boot (): Promise<Injector> {
    localStorage.clear()
    localStorage.setItem(CONFIG_STORAGE_KEY, 'enableWelcomeTab: false\n')
    const { injector } = await bootstrapPlugins(builtinPlugins(browserPlatformPlugin), {
        providers: [{ provide: BOOTSTRAP_DATA, useValue: { config: {}, executable: '', isMainWindow: true, windowID: 1, installedPlugins: [], userPluginsPath: '' } }],
    })
    await lastValueFrom(injector.get(ConfigService).ready$)
    return injector
}

let mounted: Mounted|null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
    document.body.innerHTML = ''
})

describe('SudoSettingsTab', () => {
    it('turns the alternate screen on per SSH or local profile, off by default', async () => {
        const injector = await boot()
        const config = injector.get(ConfigService)
        vi.spyOn(injector.get(ProfilesService), 'getProfiles').mockResolvedValue([
            { id: 'a', name: 'Web', type: 'ssh' },
            { id: 'b', name: 'Shell', type: 'local' },
            { id: 'c', name: 'Port', type: 'serial' },
            { id: 't', name: 'Template', type: 'ssh', isTemplate: true },
        ] as any)
        mounted = mount(() => <SudoSettingsTab />, [], injector)
        await settle(10)

        expect([...document.querySelectorAll('.form-line .title')].map(x => x.textContent)).toEqual(['Web', 'Shell'])
        const toggles = () => [...document.querySelectorAll<HTMLInputElement>('input[type=checkbox]')]
        expect(toggles().map(x => x.checked)).toEqual([false, false])
        expect(config.store.autoSudoPassword.altScreenProfiles).toEqual([])

        toggles()[1].click()
        await settle(10)
        expect(config.store.autoSudoPassword.altScreenProfiles).toEqual(['b'])
        expect(toggles().map(x => x.checked)).toEqual([false, true])
        toggles()[1].click()
        await settle(10)
        expect(config.store.autoSudoPassword.altScreenProfiles).toEqual([])
    })
})
