import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSignal, flush } from 'solid-js'
import { PlatformService } from '../api/platform'
import { Mounted, mount, settle } from '../ui/test-utils'
import { PathInput } from './pathInput.component'

let mounted: Mounted | null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
})

function platformStub (canPick: boolean) {
    return {
        canPickPaths: () => canPick,
        pickDirectory: vi.fn(async () => '/home/user/projects'),
        pickFile: vi.fn(async () => '/home/user/.ssh/id_ed25519'),
    }
}

function setup (platform: ReturnType<typeof platformStub>, props: { mode?: 'directory' | 'file', initial?: string } = {}) {
    const [value, setValue] = createSignal(props.initial ?? '')
    mounted = mount(() => <PathInput
        mode={props.mode}
        value={value()}
        onInput={setValue}
        filters={[{ name: 'Executables', extensions: ['exe'] }]}
    />, [{ provide: PlatformService, useValue: platform }])
    const input = mounted.container.querySelector('input')!
    const button = mounted.container.querySelector<HTMLButtonElement>('.path-input-browse')
    return { value, input, button }
}

describe('PathInput', () => {
    it('fills the value with the picked directory, starting at the current one', async () => {
        const platform = platformStub(true)
        const { value, input, button } = setup(platform, { initial: '/tmp' })
        button!.click()
        await settle()
        expect(platform.pickDirectory).toHaveBeenCalledWith(undefined, undefined, '/tmp')
        expect(value()).toBe('/home/user/projects')
        expect(input.value).toBe('/home/user/projects')
    })

    it('opens the file picker with the filters in file mode', async () => {
        const platform = platformStub(true)
        const { value, button } = setup(platform, { mode: 'file' })
        button!.click()
        await settle()
        expect(platform.pickFile).toHaveBeenCalledWith({ title: undefined, filters: [{ name: 'Executables', extensions: ['exe'] }], defaultPath: undefined })
        expect(platform.pickDirectory).not.toHaveBeenCalled()
        expect(value()).toBe('/home/user/.ssh/id_ed25519')
    })

    it('keeps the value when the picker is cancelled', async () => {
        const platform = platformStub(true)
        platform.pickDirectory.mockResolvedValueOnce(null as any)
        const { value, button } = setup(platform, { initial: '/srv' })
        button!.click()
        await settle()
        expect(value()).toBe('/srv')
    })

    it('has no button when the platform cannot pick, and still takes typing', () => {
        const { value, input, button } = setup(platformStub(false))
        expect(button).toBeNull()
        input.value = '/var/log'
        input.dispatchEvent(new Event('input', { bubbles: true }))
        flush()
        expect(value()).toBe('/var/log')
    })
})
