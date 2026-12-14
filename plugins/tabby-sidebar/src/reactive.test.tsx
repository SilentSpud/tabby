import { describe, expect, it } from 'vitest'
import { For } from 'solid-js'
import { mount, settle } from '../../tabby-core/src/ui/test-utils'
import { ReactiveController } from './reactive'

class Counter extends ReactiveController {
    count = 0
    items: { name: string, on: boolean }[] = [{ name: 'a', on: false }]
    map = new Map<string, number>()
    calls = 0

    increment (): void {
        this.count++
    }

    toggle (i: number): void {
        this.items[i].on = !this.items[i].on
    }

    setInMap (k: string, v: number): void {
        this.map.set(k, v)
    }

    async later (): Promise<void> {
        await new Promise(r => setTimeout(r, 5))
        this.map.set('later', 1)
    }

    /** Called from a template: must not loop */
    label (): string {
        this.calls++
        return `n=${this.count}`
    }

    get doubled (): number {
        return this.count * 2
    }
}

describe('ReactiveController', () => {
    it('re-renders after field writes, in-place mutations and async methods', async () => {
        const c = new Counter()
        const { container, dispose } = mount(() => <div>
            <span data-testid='count'>{c.count}</span>
            <span data-testid='doubled'>{c.doubled}</span>
            <span data-testid='label'>{c.label()}</span>
            <span data-testid='map'>{[...c.map.keys()].join(',')}</span>
            <For each={c.items}>{item => <b>{c.w(item).on ? 'on' : 'off'}</b>}</For>
        </div>)
        const text = (id: string) => container.querySelector(`[data-testid=${id}]`)!.textContent
        expect(text('count')).toBe('0')

        c.increment()
        await settle()
        expect(text('count')).toBe('1')
        expect(text('doubled')).toBe('2')
        expect(text('label')).toBe('n=1')

        c.count = 5
        await settle()
        expect(text('count')).toBe('5')

        c.setInMap('x', 1)
        await settle()
        expect(text('map')).toBe('x')

        c.toggle(0)
        await settle()
        expect(container.querySelector('b')!.textContent).toBe('on')

        await c.later()
        await settle()
        expect(text('map')).toBe('x,later')

        // Template calls never schedule a render of their own
        const before = c.calls
        await settle(10)
        expect(c.calls).toBe(before)
        dispose()
    })

    it('keeps `this` as the proxy in callbacks', async () => {
        class Timer extends ReactiveController {
            ticks = 0
            start (): void {
                setTimeout(() => { this.ticks++ }, 1)
            }
        }
        const t = new Timer()
        const { container, dispose } = mount(() => <i>{t.ticks}</i>)
        t.start()
        await settle(10)
        expect(container.textContent).toBe('1')
        dispose()
    })
})
