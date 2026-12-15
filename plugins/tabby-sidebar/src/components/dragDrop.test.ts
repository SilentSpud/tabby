import { describe, expect, it } from 'vitest'
import { dragPreview } from './dragDrop'

describe('dragPreview', () => {
    it('renders icon, name and the extra count', () => {
        const el = dragPreview('profile-drag-preview', 'nf nf-fa-server', '#f00', 'web-1', 2)
        expect(el.className).toBe('profile-drag-preview')
        expect(el.querySelector('i')!.className).toContain('nf-fa-server')
        expect(el.textContent).toContain('web-1')
        expect(el.querySelector('.drag-count')!.textContent).toBe('+2')
    })

    it('takes SVG markup as is and leaves the count out when there is none', () => {
        const el = dragPreview('group-drag-preview', '<svg class="s"></svg>', null, 'Prod')
        expect(el.querySelector('svg.s')).toBeTruthy()
        expect(el.querySelector('.drag-count')).toBeNull()
    })
})
