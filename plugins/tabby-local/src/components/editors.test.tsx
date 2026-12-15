import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStore, flush } from 'solid-js'
import { Mounted, mount, settle } from '../../../tabby-core/src/ui/test-utils'
import { PlatformService } from '../../../tabby-core/src/api/platform'
import type { SessionOptions } from '../api'
import { CommandLineEditor } from './commandLineEditor.component'
import { EnvironmentEditor } from './environmentEditor.component'

let mounted: Mounted | null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
    document.body.innerHTML = ''
})

function typeInto (input: HTMLInputElement, value: string) {
    input.value = value
    input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    flush()
}

const platform = { canPickPaths: () => true, pickFile: vi.fn(async (_options?: { defaultPath?: string }) => '/opt/my tools/ssh') }

describe('CommandLineEditor', () => {
    it('switches between one command line and separate arguments', () => {
        const [options, setOptions] = createStore({ command: 'ssh', args: ['-p', '22'] } as unknown as SessionOptions)
        mounted = mount(() => <CommandLineEditor options={options} update={fn => setOptions(o => { fn(o) })} />,
            [{ provide: PlatformService, useValue: platform }])
        const root = mounted.container
        const modes = () => root.querySelectorAll<HTMLButtonElement>('.command-line-mode button')
        const fields = () => root.querySelectorAll<HTMLInputElement>('input')

        expect(fields().length).toBe(1)
        expect(fields()[0].value).toBe('ssh -p 22')
        expect(modes()[0].getAttribute('aria-pressed')).toBe('true')

        modes()[1].click()
        flush()
        expect([...fields()].map(x => x.value)).toEqual(['ssh', '-p', '22'])

        typeInto(fields()[2], '2222 x')
        modes()[0].click()
        flush()
        expect(fields()[0].value).toBe('ssh -p \'2222 x\'')
    })

    it('swaps the program for a browsed one and keeps the arguments', async () => {
        const [options, setOptions] = createStore({ command: 'ssh', args: ['-p', '22'] } as unknown as SessionOptions)
        mounted = mount(() => <CommandLineEditor options={options} update={fn => setOptions(o => { fn(o) })} />,
            [{ provide: PlatformService, useValue: platform }])
        mounted.container.querySelector<HTMLButtonElement>('.path-input-browse')!.click()
        await settle()
        expect(platform.pickFile.mock.calls[0][0]?.defaultPath).toBe('ssh')
        expect(options.command).toBe('/opt/my tools/ssh')
        expect(options.args).toEqual(['-p', '22'])
        expect(mounted.container.querySelector('input')!.value).toBe('\'/opt/my tools/ssh\' -p 22')
    })
})

describe('EnvironmentEditor', () => {
    it('edits, removes and adds the PATH example', () => {
        let model: Record<string, string> = {}
        mounted = mount(() => <EnvironmentEditor value={{ FOO: 'bar' }} onChange={v => { model = v }} />)
        const root = mounted.container
        const value = root.querySelectorAll<HTMLInputElement>('input')[1]
        typeInto(value, 'baz')
        value.dispatchEvent(new FocusEvent('blur'))
        expect(model).toEqual({ FOO: 'baz' })

        root.querySelector<HTMLButtonElement>('.environment-example')!.click()
        flush()
        expect(Object.keys(model)).toEqual(['FOO', 'PATH'])
        expect(root.querySelector('.environment-example')).toBeNull()

        root.querySelector<HTMLButtonElement>('button[aria-label="Remove"]')!.click()
        flush()
        expect(Object.keys(model)).toEqual(['PATH'])
    })
})
