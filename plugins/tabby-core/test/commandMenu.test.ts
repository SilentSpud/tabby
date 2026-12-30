import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Command, CommandLocation, CommandService, type MenuItemOptions } from 'tabby-core'

const { TabBodyMenu, TabHeaderMenu } = CommandLocation

/** The service without its injected dependencies */
function serviceWith (getCommands: (context: { tab?: string }) => Promise<unknown[]>): any {
    return Object.assign(Object.create(CommandService.prototype), { getCommands })
}

test('legacy menu items keep checkbox-ness and disabled state through commands', async () => {
    const items: MenuItemOptions[] = [
        { label: 'Plain', click: () => {} },
        { label: 'Unticked', type: 'checkbox', click: () => {} },
        { label: 'Ticked', type: 'radio', checked: true, click: () => {} },
        { label: 'Greyed', enabled: false, click: () => {} },
    ]
    const commands = items.flatMap(x => Command.fromMenuItem(x))
    assert.equal(commands[3].run, undefined)

    const service = serviceWith(async () => commands)
    const menu = await service.buildContextMenu([{}], TabBodyMenu)
    assert.deepEqual(menu.map((x: MenuItemOptions) => [x.label, x.type, x.checked, x.enabled]), [
        ['Plain', undefined, undefined, true],
        ['Unticked', 'checkbox', false, true],
        ['Ticked', 'checkbox', true, true],
        ['Greyed', undefined, undefined, false],
    ])
})

test('each context adds its own sections in order, and the first context keeps a shared command', async () => {
    const ran: string[] = []
    const command = (id: string, group: string, owner: string) => ({ id, label: id, group, locations: [TabHeaderMenu], run: () => ran.push(`${id}@${owner}`) })
    const byContext = new Map([
        // Already sorted by weight, as getCommands() returns them
        ['tab', [command('rename', 'common', 'tab'), command('new', 'new', 'tab'), command('color', 'common', 'tab'), command('close', 'close', 'tab')]],
        ['pane', [command('save', 'save', 'pane'), command('new', 'new', 'pane'), command('close', 'close', 'pane'), command('split', 'close', 'pane')]],
    ])
    const service = serviceWith(async context => byContext.get(context.tab!)!)
    const menu = await service.buildContextMenu([{ tab: 'tab' }, { tab: 'pane' }], TabHeaderMenu)

    assert.deepEqual(menu.map((x: MenuItemOptions) => x.type === 'separator' ? '|' : x.label), [
        'rename', 'color', '|', 'new', '|', 'close', '|', 'save', '|', 'split',
    ])
    menu.find((x: MenuItemOptions) => x.label === 'close').click()
    assert.deepEqual(ran, ['close@tab'])
})

test('commands without an ID or locations do not break or swallow each other', async () => {
    const commands = [
        { label: 'One', locations: [TabBodyMenu], run: () => {} },
        { label: 'Two', locations: [TabBodyMenu], run: () => {} },
        { label: 'Elsewhere', locations: [], run: () => {} },
    ]
    const service = serviceWith(async () => commands)
    const menu = await service.buildContextMenu([{}, {}], TabBodyMenu)
    assert.deepEqual(menu.filter((x: MenuItemOptions) => x.type !== 'separator').map((x: MenuItemOptions) => x.label), ['One', 'Two', 'One', 'Two'])
})

test('legacy items with non-Latin labels get distinct IDs', () => {
    const ids = [{ label: '复制' }, { label: '粘贴' }, { label: 'Copy' }].flatMap(x => Command.fromMenuItem(x)).map(x => x.id)
    assert.equal(new Set(ids).size, 3)
    assert.equal(ids[2], 'legacy:copy')
})
