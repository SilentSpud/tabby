import { describe, expect, it } from 'vitest'
import { BaseComponent } from './base.component'

describe('BaseComponent lifecycle names', () => {
    it('ngOnInit/ngOnDestroy run onInit/onDestroy overrides', () => {
        const calls: string[] = []
        class New extends BaseComponent {
            onInit () { calls.push('init') }
            onDestroy () { calls.push('destroy'); super.onDestroy() }
        }
        const c = new New()
        void c.ngOnInit()
        c.ngOnDestroy()
        expect(calls).toEqual(['init', 'destroy'])
    })

    it('ng overrides that call super reach the onInit/onDestroy chain once', () => {
        const calls: string[] = []
        class Base extends BaseComponent {
            onInit () { calls.push('base init') }
            onDestroy () { calls.push('base destroy'); super.onDestroy() }
        }
        class Old extends Base {
            ngOnInit () { calls.push('old init'); return super.ngOnInit() }
            ngOnDestroy () { calls.push('old destroy'); super.ngOnDestroy() }
        }
        const c = new Old()
        let destroyed = 0
        ;(c as any).destroyed$.subscribe({ complete: () => destroyed++ })
        void c.ngOnInit()
        c.ngOnDestroy()
        expect(calls).toEqual(['old init', 'base init', 'old destroy', 'base destroy'])
        expect(destroyed).toBe(1)
    })
})
