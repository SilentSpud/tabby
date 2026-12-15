import { afterEach, describe, expect, it } from 'vitest'
import { Mounted, mount } from '../../../tabby-core/src/ui/test-utils'
import { HotkeyKbd, splitKeystroke } from './hotkeyKbd.component.tsx'

let mounted: Mounted | null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
})

describe('HotkeyKbd', () => {
    it('splits keystrokes into keys', () => {
        expect(splitKeystroke('Ctrl-Shift-T')).toEqual(['Ctrl', 'Shift', 'T'])
        expect(splitKeystroke('Ctrl--')).toEqual(['Ctrl', '-'])
        expect(splitKeystroke('-')).toEqual(['-'])
        expect(splitKeystroke('F11')).toEqual(['F11'])
    })

    it('draws a Kbd per key, grouped per keystroke', () => {
        mounted = mount(() => <HotkeyKbd strokes={['Ctrl-B', 'Shift--']} />)
        const groups = [...mounted.container.querySelectorAll('.stroke')]
        expect(groups.map(g => [...g.querySelectorAll('kbd')].map(k => k.textContent))).toEqual([['Ctrl', 'B'], ['Shift', '-']])
    })
})
