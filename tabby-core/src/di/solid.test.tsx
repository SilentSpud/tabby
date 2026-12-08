import { afterEach, describe, expect, it } from 'vitest'
import { createSignal, flush, Show } from 'solid-js'
import { render } from '@solidjs/web'
import { Injectable, InjectionToken, Injector, InjectorProvider, inject, useInjector, useService, useServices } from './index'

const NAME = new InjectionToken<string>('name')
const ITEMS = new InjectionToken<string>('items')

@Injectable()
class Greeter {
    name = inject(NAME)
    destroyed = false
    greet () { return `hi ${this.name}` }
    ngOnDestroy () { this.destroyed = true }
}

let dispose: (() => void) | null = null
afterEach(() => {
    dispose?.()
    dispose = null
    document.body.innerHTML = ''
})

function renderInto (ui: () => any) {
    const root = document.createElement('div')
    document.body.append(root)
    dispose = render(ui, root)
    flush()
    return root
}

describe('Solid integration', () => {
    it('inject(), useService() and useServices() read the nearest provider', () => {
        const injector = Injector.create([
            { provide: NAME, useValue: 'root' },
            { provide: ITEMS, useValue: 'a', multi: true },
            { provide: ITEMS, useValue: 'b', multi: true },
        ])
        function View () {
            const viaInject = inject(NAME)
            const viaHook = useService(NAME)
            const missing = useService(Greeter, { optional: true })
            const items = useServices(ITEMS)
            return <p>{viaInject}/{viaHook}/{String(missing as unknown)}/{items.join(',')}/{String(useInjector() === injector)}</p>
        }
        const root = renderInto(() => <InjectorProvider value={injector}><View /></InjectorProvider>)
        expect(root.textContent).toBe('root/root/null/a,b/true')
    })

    it('providers create a child injector that is destroyed with the subtree', () => {
        const injector = Injector.create([{ provide: NAME, useValue: 'root' }])
        let greeter: Greeter | null = null
        const [show, setShow] = createSignal(true)
        function View () {
            greeter = useService(Greeter)
            return <p>{greeter.greet()}</p>
        }
        const root = renderInto(() => <InjectorProvider value={injector}>
            <Show when={show()}>
                <InjectorProvider providers={[Greeter, { provide: NAME, useValue: 'child' }]}>
                    <View />
                </InjectorProvider>
            </Show>
        </InjectorProvider>)
        expect(root.textContent).toBe('hi child')
        expect(injector.get(Greeter, null)).toBeNull()
        setShow(false)
        flush()
        expect(greeter!.destroyed).toBe(true)
    })

    it('services are not owned by the component that first injected them', () => {
        @Injectable({ providedIn: 'root' })
        class Counter {
            value = createSignal(0)
        }
        const injector = Injector.create([])
        const [show, setShow] = createSignal(true)
        let counter: Counter | null = null
        function View () {
            counter = useService(Counter)
            return <span>{counter.value[0]()}</span>
        }
        renderInto(() => <InjectorProvider value={injector}><Show when={show()}><View /></Show></InjectorProvider>)
        setShow(false)
        flush()
        // The signal still works after the first consumer was disposed
        counter!.value[1](5)
        flush()
        expect(counter!.value[0]()).toBe(5)
        expect(injector.get(Counter)).toBe(counter)
    })
})
