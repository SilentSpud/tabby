import { afterEach, describe, expect, it } from 'vitest'
import { createStore, flush, snapshot } from 'solid-js'
import { TranslateService } from 'tabby-core'
import { Mounted, mount, settle } from '../../../tabby-core/src/ui/test-utils'
import { StreamProcessingSettings, type StreamProcessingOptions } from './streamProcessingSettings.component.tsx'

let mounted: Mounted | null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
    document.body.innerHTML = ''
})

function click (el: Element) {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }))
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
}

// NativeSelect's triggers open a listbox; the mode dropdowns open menus
const toggles = () => [...document.querySelectorAll('button[aria-haspopup]:not([aria-haspopup=listbox])')]

describe('StreamProcessingSettings (worked example 2)', () => {
    function setup () {
        const [profile, setProfile] = createStore<{ options: StreamProcessingOptions }>({
            options: { inputMode: null, inputNewlines: null, outputMode: 'hex', outputNewlines: 'crlf' },
        })
        mounted = mount(() => <StreamProcessingSettings
            options={profile.options}
            update={fn => setProfile(p => fn(p.options))}
        />)
        return profile
    }

    it('shows the current modes', () => {
        setup()
        expect(toggles().map(x => x.textContent)).toEqual(['Normal', 'Hexadecimal'])
        const selects = document.querySelectorAll('select')
        expect(selects[0].selectedIndex).toBe(0)
        expect(selects[1].selectedIndex).toBe(4)
        expect(selects[1].value).toBe('Force CRLF')
    })

    it('updates the store from the dropdown and the select', async () => {
        const profile = setup()
        click(toggles()[0])
        await settle(10)
        const item = [...document.querySelectorAll('[role=menuitem]')].find(x => x.textContent?.startsWith('Line by line'))!
        expect(item.textContent).toContain('Line editor, input is sent after you press Enter')
        click(item)
        await settle(10)
        expect(profile.options.inputMode).toBe('readline')
        expect(toggles()[0].textContent).toBe('Line by line')

        const select = document.querySelectorAll('select')[1]
        select.selectedIndex = 0
        select.dispatchEvent(new Event('change', { bubbles: true }))
        flush()
        expect(snapshot(profile.options)).toEqual({ inputMode: 'readline', inputNewlines: null, outputMode: 'hex', outputNewlines: null })
    })

    it('translates labels', async () => {
        setup()
        const translate = mounted!.injector.get(TranslateService)
        translate.setTranslation('de-DE', { 'Input mode': 'Eingabemodus', Normal: 'Normal (de)' })
        await translate.use('de-DE')
        flush()
        expect(document.querySelector('.form-line .title')!.textContent).toBe('Eingabemodus')
        expect(toggles()[0].textContent).toBe('Normal (de)')
    })
})
