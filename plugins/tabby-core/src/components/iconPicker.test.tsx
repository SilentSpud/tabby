import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flush } from 'solid-js'
import { ModalHost, ModalService } from '../ui/modal'
import { Mounted, keydown, mount, settle } from '../ui/test-utils'
import { loadNerdFontGlyphs } from '../icons'
import { IconPicker, IconPickerModal } from './iconPicker.component'

let mounted: Mounted | null = null
beforeEach(async () => {
    localStorage.clear()
    await loadNerdFontGlyphs()
})
afterEach(() => {
    mounted?.dispose()
    mounted = null
})

const search = () => document.querySelector<HTMLInputElement>('[data-testid=icon-picker-search]')!
const type = (value: string) => {
    search().value = value
    search().dispatchEvent(new Event('input', { bubbles: true }))
    flush()
}
const gridTiles = () => [...document.querySelectorAll<HTMLButtonElement>('.icon-picker-grid .icon-picker-tile')]

describe('IconPicker', () => {
    it('ranks exact name matches first and picks on click', async () => {
        const picked: string[] = []
        mounted = mount(() => <IconPicker value='fas fa-terminal' onPick={v => picked.push(v)} />)
        await settle()
        type('server')
        expect(gridTiles()[0].title).toBe('fa-server')
        gridTiles()[0].click()
        expect(picked).toEqual(['nf nf-fa-server'])
    })

    it('filters by icon set and highlights a saved Font Awesome icon', async () => {
        mounted = mount(() => <IconPicker value='fas fa-terminal' onPick={() => null} />)
        await settle()
        expect(document.querySelector('.icon-picker-tile.selected')!.getAttribute('title')).toBe('fa-terminal')
        const md = [...document.querySelectorAll<HTMLButtonElement>('.icon-picker-sets button')].find(b => b.textContent!.startsWith('Material Design'))!
        md.click()
        flush()
        expect(md.getAttribute('aria-pressed')).toBe('true')
        type('folder')
        expect(gridTiles().length).toBeGreaterThan(0)
        expect(gridTiles().every(t => t.title.startsWith('md-'))).toBe(true)
    })

    it('picks with the arrow keys and Enter, and remembers the pick', async () => {
        const picked: string[] = []
        mounted = mount(() => <IconPicker onPick={v => picked.push(v)} />)
        await settle()
        type('server')
        keydown(search(), 'ArrowRight')
        keydown(search(), 'ArrowRight')
        flush()
        const active = document.querySelector('.icon-picker-grid .icon-picker-tile.active')!.getAttribute('title')
        keydown(search(), 'Enter')
        expect(picked).toEqual([`nf nf-${active}`])
        expect(JSON.parse(localStorage.getItem('tabby.iconPicker.recent')!)).toEqual([`nf nf-${active}`])
    })

    it('says so when nothing matches', async () => {
        mounted = mount(() => <IconPicker onPick={() => null} />)
        await settle()
        type('zzzzqqq')
        expect(document.querySelector('.icon-picker-empty')!.textContent).toBe('No icons match')
    })
})

describe('IconPickerModal', () => {
    it('closes with the picked icon, or an empty value for "No icon"', async () => {
        mounted = mount(() => <ModalHost />)
        const modals = mounted.injector.get(ModalService)
        const first = modals.open<any, string>(IconPickerModal, { value: null })
        await settle(10)
        type('rocket')
        gridTiles()[0].click()
        await expect(first.result).resolves.toBe('nf nf-fa-rocket')

        const second = modals.open<any, string>(IconPickerModal, { value: 'nf nf-fa-rocket' })
        await settle(10)
        ;[...document.querySelectorAll('button')].find(b => b.textContent === 'No icon')!.click()
        await expect(second.result).resolves.toBe('')
    })
})
