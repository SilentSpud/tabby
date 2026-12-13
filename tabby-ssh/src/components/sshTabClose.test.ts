import { describe, expect, it } from 'vitest'
import { TranslateService, canCloseTabs } from 'tabby-core'
import { SSHTabComponent } from './sshTab.component'

/** Open SSH tabs whose close prompts all answer `response`; `boxes` collects every prompt */
function tabs (count: number, response: number) {
    const boxes: any[] = []
    const platform = { showMessageBox: async (options: any) => { boxes.push(options); return { response } } }
    const make = (host: string) => Object.assign(Object.create(SSHTabComponent.prototype) as SSHTabComponent, {
        session: { open: true },
        profile: { options: { host, warnOnClose: true } },
        config: { store: { ssh: { warnOnClose: true } } },
        translate: new TranslateService(),
        platform,
    })
    return { tabs: Array.from({ length: count }, (_, i) => make(`h${i}`)), boxes }
}

describe('SSH tab close prompt', () => {
    it('keeps two buttons for a single tab', async () => {
        const { tabs: [tab], boxes } = tabs(1, 0)
        expect(await tab.canClose()).toBe('confirmed')
        expect(boxes[0].message).toBe('Disconnect from h0?')
        expect(boxes[0].buttons).toEqual(['Disconnect', 'Do not close'])
    })

    it('asks once when "Disconnect all" is chosen in a group close', async () => {
        const { tabs: group, boxes } = tabs(3, 1)
        expect(await canCloseTabs(group)).toBe('confirmed')
        expect(boxes).toHaveLength(1)
        expect(boxes[0].buttons).toEqual(['Disconnect', 'Disconnect all', 'Do not close'])
        expect(boxes[0].cancelId).toBe(2)
    })

    it('asks for each tab on "Disconnect", and stops at "Do not close"', async () => {
        const each = tabs(3, 0)
        expect(await canCloseTabs(each.tabs)).toBe('confirmed')
        expect(each.boxes.map(x => x.message)).toEqual(['Disconnect from h0?', 'Disconnect from h1?', 'Disconnect from h2?'])

        const cancel = tabs(3, 2)
        expect(await canCloseTabs(cancel.tabs)).toBe(false)
        expect(cancel.boxes).toHaveLength(1)
    })
})
