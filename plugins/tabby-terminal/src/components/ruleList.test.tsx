import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSignal } from 'solid-js'
import { PlatformService, ProfilesService, moveItemInArray } from 'tabby-core'
import { Mounted, mount, settle } from '../../../tabby-core/src/ui/test-utils'
import { RuleList, createRuleListState } from './ruleList.component'
import { ProfileMultiSelect } from './profileMultiSelect.component'

interface Rule { id: string, name: string, enabled?: boolean }

let mounted: Mounted|null = null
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

const buttons = (label: string) => [...document.querySelectorAll<HTMLButtonElement>(`button[aria-label="${label}"]`)]
const names = () => [...document.querySelectorAll('.rule-name')].map(x => x.textContent)

function setup (variant: 'row'|'card', response = 0) {
    const [rules, setRules] = createSignal<Rule[]>([
        { id: 'a', name: 'A' },
        { id: 'b', name: 'B', enabled: false },
        { id: 'c', name: 'C' },
    ])
    const showMessageBox = vi.fn().mockResolvedValue({ response })
    const edit = (fn: (list: Rule[]) => void) => {
        const list = rules().map(r => ({ ...r }))
        fn(list)
        setRules(list)
    }
    mounted = mount(() => <RuleList
        variant={variant}
        rules={rules()}
        describe={r => `rule ${r.name}`}
        expandKey={variant === 'card' ? r => r.id : undefined}
        onEnabledChange={(i, v) => edit(list => { list[i].enabled = v })}
        onMove={(from, to) => edit(list => moveItemInArray(list, from, to))}
        onDelete={i => edit(list => list.splice(i, 1))}
        title={rule => <span class='rule-name'>{rule().name}</span>}
    >
        {(rule, index) => <div class='rule-body'>{index}: {rule().name}</div>}
    </RuleList>, [{ provide: PlatformService, useValue: { showMessageBox } }])
    return { rules, showMessageBox }
}

describe('RuleList', () => {
    it('reorders with the move buttons, disabled at the ends', async () => {
        const { rules } = setup('row')
        expect(names()).toEqual(['A', 'B', 'C'])
        expect(buttons('Move up').map(b => b.disabled)).toEqual([true, false, false])
        expect(buttons('Move down').map(b => b.disabled)).toEqual([false, false, true])

        buttons('Move down')[0].click()
        await settle()
        expect(rules().map(r => r.id)).toEqual(['b', 'a', 'c'])
        expect(names()).toEqual(['B', 'A', 'C'])
        buttons('Move up')[2].click()
        await settle()
        expect(rules().map(r => r.id)).toEqual(['b', 'c', 'a'])
    })

    it('toggles rules, treating a missing flag as enabled', async () => {
        const { rules } = setup('row')
        const toggles = () => [...document.querySelectorAll<HTMLInputElement>('input[aria-label="Enabled"], [aria-label="Enabled"] input')]
        expect(toggles().map(x => x.checked)).toEqual([true, false, true])
        toggles()[1].click()
        await settle()
        expect(rules()[1].enabled).toBe(true)
    })

    it('deletes only after confirming', async () => {
        const { rules, showMessageBox } = setup('row', 1)
        buttons('Delete')[1].click()
        await settle()
        expect(showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ message: 'Delete this rule?', detail: 'rule B' }))
        expect(rules()).toHaveLength(3)

        showMessageBox.mockResolvedValue({ response: 0 })
        buttons('Delete')[1].click()
        await settle()
        expect(rules().map(r => r.id)).toEqual(['a', 'c'])
        expect(names()).toEqual(['A', 'C'])
    })

    it('always shows a row\'s body', () => {
        setup('row')
        expect([...document.querySelectorAll('.rule-body')].map(x => x.textContent)).toEqual(['0: A', '1: B', '2: C'])
    })

    it('expands one card at a time and keeps it open while it moves', async () => {
        setup('card')
        const bodies = () => [...document.querySelectorAll('.rule-body')].map(x => x.textContent)
        expect(bodies()).toEqual([])

        const titles = () => [...document.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')]
        titles()[0].click()
        await settle()
        expect(bodies()).toEqual(['0: A'])
        expect(titles()[0].getAttribute('aria-expanded')).toBe('true')

        buttons('Edit')[2].click()
        await settle()
        expect(bodies()).toEqual(['2: C'])

        buttons('Move up')[2].click()
        await settle()
        expect(bodies()).toEqual(['1: C'])

        buttons('Edit')[1].click()
        await settle()
        expect(bodies()).toEqual([])
    })
})

describe('ProfileMultiSelect', () => {
    it('loads profiles on open and toggles them, or picks all', async () => {
        const getProfiles = vi.fn().mockResolvedValue([
            { id: 'p1', name: 'One' },
            { id: 'p2', name: 'Two', group: 'g' },
            { id: 't', name: 'Template', isTemplate: true },
        ])
        const profilesService = { getProfiles, resolveProfileGroupName: (g: string) => g.toUpperCase() }
        const [selected, setSelected] = createSignal<string[]>(['p1'])
        mounted = mount(() => <ProfileMultiSelect selected={selected()} onChange={setSelected} />, [{ provide: ProfilesService, useValue: profilesService }])

        const toggle = document.querySelector('button[aria-haspopup]')!
        expect(toggle.textContent).toContain('1 profile')
        expect(getProfiles).not.toHaveBeenCalled()

        click(toggle)
        await settle(10)
        expect(getProfiles).toHaveBeenCalled()
        const items = () => [...document.querySelectorAll<HTMLElement>('.profile-multi-select [role=menuitem]')]
        expect(items().map(x => x.textContent)).toEqual(['All profiles', 'One', 'G / Two'])

        click(items()[2])
        await settle(10)
        expect(selected()).toEqual(['p1', 'p2'])
        click(items()[1])
        await settle(10)
        expect(selected()).toEqual(['p2'])
        click(items()[0])
        await settle(10)
        expect(selected()).toEqual([])
    })

    it('accumulates toggles made before the parent re-renders', async () => {
        const getProfiles = vi.fn().mockResolvedValue([{ id: 'p1', name: 'One' }, { id: 'p2', name: 'Two' }])
        const profilesService = { getProfiles, resolveProfileGroupName: (g: string) => g }
        const [selected, setSelected] = createSignal<string[]>([])
        mounted = mount(() => <ProfileMultiSelect selected={selected()} onChange={setSelected} />, [{ provide: ProfilesService, useValue: profilesService }])
        click(document.querySelector('button[aria-haspopup]')!)
        await settle(10)
        const items = [...document.querySelectorAll<HTMLElement>('.profile-multi-select [role=menuitem]')]
        click(items[1])
        click(items[2])
        await settle(10)
        expect(selected()).toEqual(['p1', 'p2'])
    })
})

describe('createRuleListState', () => {
    function setup () {
        const stored: Rule[] = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]
        const write = vi.fn((list: Rule[]) => { stored.splice(0, stored.length, ...list) })
        return { stored, write, state: createRuleListState<Rule>({ read: () => stored, write }) }
    }

    it('edits the stored rules and hands back copies', () => {
        const { stored, write, state } = setup()
        const first = stored[0]
        state.update(0, r => { r.name = 'X' })
        expect(stored[0]).toBe(first)
        expect(first.name).toBe('X')
        expect(state.rules()[0]).not.toBe(first)
        expect(state.rules()[0]).toEqual(first)
        expect(write).toHaveBeenCalledTimes(1)
    })

    it('adds, moves and deletes, bumping the revision each time', async () => {
        const { stored, state } = setup()
        state.add({ id: 'c', name: 'C' })
        state.move(2, 0)
        state.delete(1)
        expect(stored.map(r => r.id)).toEqual(['c', 'b'])
        await settle()
        expect(state.revision()).toBe(3)
    })
})
