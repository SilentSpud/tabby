import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSignal, flush } from 'solid-js'
import { Injectable, inject } from '../di'
import { ModalDismissReasons, ModalHost, ModalService, useActiveModal } from './modal'
import { Mounted, keydown, mount, settle } from './test-utils'
import { autofocus } from './refs'

@Injectable({ providedIn: 'root' })
class Greeter {
    greet (name: string) { return `Hello ${name}` }
}

function NameModal (props: { name: string }) {
    const modal = useActiveModal<string>()
    const greeter = inject(Greeter)
    const [value, setValue] = createSignal(props.name)
    return <>
        <div class='modal-header'><h3>{greeter.greet(props.name)}</h3></div>
        <div class='modal-body'>
            <input aria-label='name' value={value()} onInput={e => setValue(e.currentTarget.value)} />
        </div>
        <div class='modal-footer'>
            <button onClick={() => modal.close(value())}>OK</button>
            <button onClick={() => modal.dismiss('cancel')}>Cancel</button>
        </div>
    </>
}

let mounted: Mounted | null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
})

function setup () {
    mounted = mount(() => <ModalHost />)
    return { modals: mounted.injector.get(ModalService) }
}

describe('ModalService', () => {
    it('renders a component with props in modal markup and resolves on close', async () => {
        const { modals } = setup()
        const ref = modals.open(NameModal, { name: 'Ada' }, { size: 'lg' })
        await settle()

        expect(document.querySelector('.tabby-modal-backdrop')).toBeInTheDocument()
        expect(document.querySelector('.tabby-modal .tabby-modal-dialog.tw\\:max-w-\\[800px\\] .tabby-modal-content')).toBeInTheDocument()
        expect(document.querySelector('[role=dialog]')).toBeInTheDocument()
        expect(document.querySelector('h3')!.textContent).toBe('Hello Ada')

        const input = document.querySelector<HTMLInputElement>('input[aria-label=name]')!
        input.value = 'Grace'
        input.dispatchEvent(new InputEvent('input', { bubbles: true }))
        flush()
        ;[...document.querySelectorAll('button')].find(x => x.textContent === 'OK')!.click()

        await expect(ref.result).resolves.toBe('Grace')
        expect(ref.closed).toBe(true)
        await settle()
        expect(document.querySelector('.tabby-modal')).toBeNull()
        expect(modals.hasOpenModals()).toBe(false)
    })

    it('focuses the autofocus element rather than the first tabbable one', async () => {
        const { modals } = setup()
        function Header () {
            return <div><button>first</button><input aria-label='target' ref={autofocus} /></div>
        }
        modals.open(Header, {})
        await settle()
        await new Promise(resolve => setTimeout(resolve, 20))
        expect(document.activeElement).toBe(document.querySelector('input[aria-label=target]'))
    })

    it('gives focus back to the element focused before it opened', async () => {
        const { modals } = setup()
        const outside = document.createElement('textarea')
        document.body.append(outside)
        outside.focus()
        const ref = modals.open(NameModal, { name: 'x' })
        await settle()
        ;(document.querySelector('input[aria-label=name]') as HTMLElement).focus()
        ref.dismiss('esc')
        await settle()
        await new Promise(resolve => setTimeout(resolve, 10))
        expect(document.activeElement).toBe(outside)
        outside.remove()
    })

    it('rejects on dismiss', async () => {
        const { modals } = setup()
        const ref = modals.open(NameModal, { name: 'x' })
        await settle()
        ;[...document.querySelectorAll('button')].find(x => x.textContent === 'Cancel')!.click()
        await expect(ref.result).rejects.toBe('cancel')
    })

    it('dismisses the topmost modal on Escape only', async () => {
        const { modals } = setup()
        const first = modals.open(NameModal, { name: 'first' })
        await settle()
        const second = modals.open(NameModal, { name: 'second' })
        await settle()
        expect(document.querySelectorAll('.tabby-modal-content')).toHaveLength(2)

        const zIndexes = [...document.querySelectorAll<HTMLElement>('.tabby-modal')].map(x => Number(x.style.zIndex))
        expect(zIndexes[1]).toBeGreaterThan(zIndexes[0])

        keydown(document.activeElement ?? document.body, 'Escape')
        await settle()
        await expect(second.result).rejects.toBe(ModalDismissReasons.Esc)
        expect(first.closed).toBe(false)
        expect(document.querySelectorAll('.tabby-modal-content')).toHaveLength(1)

        keydown(document.activeElement ?? document.body, 'Escape')
        await settle()
        await expect(first.result).rejects.toBe(ModalDismissReasons.Esc)
    })

    it('keyboard: false ignores Escape; beforeDismiss can veto', async () => {
        const { modals } = setup()
        const ref = modals.open(NameModal, { name: 'x' }, { keyboard: false })
        await settle()
        keydown(document.activeElement ?? document.body, 'Escape')
        await settle()
        expect(ref.closed).toBe(false)
        ref.close('done')

        let allow = false
        const vetoed = modals.open(NameModal, { name: 'y' }, { beforeDismiss: () => allow })
        await settle()
        keydown(document.activeElement ?? document.body, 'Escape')
        await settle()
        expect(vetoed.closed).toBe(false)
        allow = true
        keydown(document.activeElement ?? document.body, 'Escape')
        await settle()
        expect(vetoed.closed).toBe(true)
    })

    it('runs guards from the modal itself on Escape, one attempt at a time, but not on dismiss()', async () => {
        const { modals } = setup()
        let answer: ((allow: boolean) => void) | null = null
        let asked = 0
        function GuardedModal () {
            useActiveModal().guardDismiss(() => {
                asked++
                return new Promise<boolean>(resolve => { answer = resolve })
            })
            return <input aria-label='guarded' />
        }
        const ref = modals.open(GuardedModal, {})
        await settle()

        keydown(document.activeElement ?? document.body, 'Escape')
        await settle()
        keydown(document.activeElement ?? document.body, 'Escape')
        await settle()
        expect(asked).toBe(1)
        answer!(false)
        await settle()
        expect(ref.closed).toBe(false)

        keydown(document.activeElement ?? document.body, 'Escape')
        await settle()
        expect(asked).toBe(2)
        answer!(true)
        await expect(ref.result).rejects.toBe(ModalDismissReasons.Esc)

        const direct = modals.open(GuardedModal, {})
        await settle()
        direct.dismiss('cancel')
        await expect(direct.result).rejects.toBe('cancel')
        expect(asked).toBe(2)
    })

    it('moves focus into the modal', async () => {
        const { modals } = setup()
        modals.open(NameModal, { name: 'x' })
        await vi.waitFor(() => expect(document.querySelector('.tabby-modal-content')!.contains(document.activeElement)).toBe(true))
    })

    it('dismissAll and per-modal providers', async () => {
        const { modals } = setup()
        @Injectable()
        class Scoped { value = 'scoped' }
        function ScopedModal () {
            return <p class='scoped'>{inject(Scoped).value}</p>
        }
        const a = modals.open(ScopedModal, {}, { providers: [Scoped] })
        const b = modals.open(NameModal, { name: 'b' })
        await settle()
        expect(document.querySelector('.scoped')!.textContent).toBe('scoped')
        modals.dismissAll('all')
        await expect(a.result).rejects.toBe('all')
        await expect(b.result).rejects.toBe('all')
    })
})
