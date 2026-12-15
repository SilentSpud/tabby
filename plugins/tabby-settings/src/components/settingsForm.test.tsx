import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSignal } from 'solid-js'
import { ConfigProxy, ConfigService } from 'tabby-core'
import { mount, settle, type Mounted } from '../../../tabby-core/src/ui/test-utils'
import { ConfigToggle, FormLine, RadioButtons, ToggleLine, ValueSelect, createConfigSaver } from '../api'

let mounted: Mounted|null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
    vi.useRealTimers()
})

function fakeConfig (real: any = {}) {
    const defaults = {
        recoverTabs: true,
        terminal: { copyOnSelect: false, hideTabIndex: false, programStatus: null as boolean|null },
        configSync: { parts: { __nonStructural: true } },
    }
    return {
        real,
        store: new ConfigProxy(real, defaults as any) as any,
        save: vi.fn(),
        requestRestart: vi.fn(),
    }
}

function mountWith (config: ReturnType<typeof fakeConfig>, ui: () => any): HTMLElement {
    mounted = mount(ui, [{ provide: ConfigService, useValue: config }])
    return mounted.container
}

const switches = (root: HTMLElement) => [...root.querySelectorAll<HTMLInputElement>('input[type=checkbox]')]

describe('FormLine', () => {
    it('renders the title, an optional description and the control', () => {
        mounted = mount(() => <>
            <FormLine class='tw:ms-12' title='Title' description='Description'><button>Go</button></FormLine>
            <FormLine title='Bare'><span /></FormLine>
        </>)
        const [full, bare] = [...mounted.container.querySelectorAll('.form-line')]
        expect(full.className).toBe('form-line tw:ms-12')
        expect(full.querySelector('.header > .title')!.textContent).toBe('Title')
        expect(full.querySelector('.header > .description')!.textContent).toBe('Description')
        expect(full.querySelector(':scope > button')).toBeInTheDocument()
        expect(bare.className).toBe('form-line')
        expect(bare.querySelector('.description')).toBeNull()
    })
})

describe('ToggleLine', () => {
    it('is a FormLine with a toggle that can be disabled', async () => {
        const [on, setOn] = createSignal(false)
        mounted = mount(() => <ToggleLine title='T' checked={on()} disabled={on()} onChange={setOn} />)
        const [input] = switches(mounted.container)
        input.click()
        await settle()
        expect(on()).toBe(true)
        expect(mounted.container.querySelector('.form-line .tabby-toggle')).toHaveClass('active', 'disabled')
    })
})

describe('ConfigToggle', () => {
    it('reads and writes a nested key, then saves', async () => {
        const config = fakeConfig()
        const root = mountWith(config, () => <ConfigToggle title='Copy' description='On select' path='terminal.copyOnSelect' />)
        expect(root.querySelector('.form-line .description')!.textContent).toBe('On select')
        const [input] = switches(root)
        expect(input.checked).toBe(false)
        input.click()
        await settle()
        expect(config.real.terminal.copyOnSelect).toBe(true)
        expect(config.save).toHaveBeenCalledTimes(1)
        expect(config.requestRestart).not.toHaveBeenCalled()
        expect(input.checked).toBe(true)
    })

    it('reads top-level keys and their defaults', async () => {
        const config = fakeConfig()
        const root = mountWith(config, () => <ConfigToggle title='Restore' path='recoverTabs' />)
        const [input] = switches(root)
        expect(input.checked).toBe(true)
        input.click()
        await settle()
        expect(config.store.recoverTabs).toBe(false)
    })

    it('inverts the stored value', async () => {
        const config = fakeConfig()
        const root = mountWith(config, () => <ConfigToggle title='Show tab numbers' path='terminal.hideTabIndex' invert />)
        const [input] = switches(root)
        expect(input.checked).toBe(true)
        input.click()
        await settle()
        expect(config.real.terminal.hideTabIndex).toBe(true)
        expect(input.checked).toBe(false)
    })

    it('shows `default` while the key is unset', async () => {
        const config = fakeConfig({ terminal: { copyOnSelect: false } })
        const root = mountWith(config, () => <>
            <ConfigToggle title='Status' path='terminal.programStatus' default />
            <ConfigToggle title='Part' path='configSync.parts.vault' default />
        </>)
        const [status, part] = switches(root)
        expect(status.checked).toBe(true)
        expect(part.checked).toBe(true)
        part.click()
        await settle()
        expect(config.store.configSync.parts.vault).toBe(false)
    })

    it('takes a custom save and asks for a restart', async () => {
        const config = fakeConfig()
        const save = vi.fn()
        const root = mountWith(config, () => <>
            <ConfigToggle title='A' path='terminal.copyOnSelect' save={save} />
            <ConfigToggle title='B' path='recoverTabs' requireRestart />
        </>)
        const [a, b] = switches(root)
        a.click()
        await settle()
        expect(save).toHaveBeenCalledTimes(1)
        expect(config.save).not.toHaveBeenCalled()
        b.click()
        await settle()
        expect(config.save).toHaveBeenCalledTimes(1)
        expect(config.requestRestart).toHaveBeenCalledTimes(1)
    })

    it('passes the class and the disabled state', () => {
        const config = fakeConfig()
        const root = mountWith(config, () => <ConfigToggle class='tw:ms-12' title='A' path='recoverTabs' disabled />)
        expect(root.querySelector('.form-line')).toHaveClass('tw:ms-12')
        expect(switches(root)[0].disabled).toBe(true)
    })
})

describe('RadioButtons', () => {
    it('selects among values of any type', async () => {
        const [value, setValue] = createSignal<boolean|null>(null)
        mounted = mount(() => <RadioButtons aria-label='mode' value={value()} onChange={setValue}
            options={[{ value: null, label: 'Auto' }, { value: true, label: 'On' }, { value: false, label: 'Off' }]} />)
        const group = mounted.container.querySelector('[aria-label=mode]')!
        const items = [...group.querySelectorAll<HTMLButtonElement>('button')]
        expect(items.map(i => i.textContent)).toEqual(['Auto', 'On', 'Off'])
        expect(items[0].getAttribute('aria-pressed')).toBe('true')
        items[2].click()
        await settle()
        expect(value()).toBe(false)
        expect(items[2].getAttribute('aria-pressed')).toBe('true')
    })
})

describe('ValueSelect', () => {
    it('selects non-string values by index', async () => {
        const onChange = vi.fn()
        mounted = mount(() => <ValueSelect value='altKey' onChange={onChange}
            options={[{ value: null, label: 'None' }, { value: 'altKey', label: 'Alt' }]} />)
        const select = mounted.container.querySelector('select')!
        expect(select.selectedIndex).toBe(1)
        select.selectedIndex = 0
        select.dispatchEvent(new Event('change', { bubbles: true }))
        await settle()
        expect(onChange).toHaveBeenCalledWith(null)
    })
})

describe('createConfigSaver', () => {
    it('debounces saves and keeps a pending restart until flushed', () => {
        vi.useFakeTimers()
        const config = { save: vi.fn(), requestRestart: vi.fn() } as any
        const saver = createConfigSaver(config, 500)
        saver.save()
        saver.save(true)
        vi.advanceTimersByTime(499)
        expect(config.save).not.toHaveBeenCalled()
        vi.advanceTimersByTime(1)
        expect(config.save).toHaveBeenCalledTimes(1)
        expect(config.requestRestart).toHaveBeenCalledTimes(1)
        saver.save()
        saver.flush()
        expect(config.save).toHaveBeenCalledTimes(2)
        expect(config.requestRestart).toHaveBeenCalledTimes(1)
        saver.flush()
        expect(config.save).toHaveBeenCalledTimes(2)
    })
})
