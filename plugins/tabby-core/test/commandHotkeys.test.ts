import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CommandService } from 'tabby-core'

/** The service without its injected dependencies */
function serviceWith (fields: object): any {
    return Object.assign(Object.create(CommandService.prototype), fields)
}

interface Tab { name: string, parent?: Tab, pinned?: boolean }
const split: Tab = { name: 'split' }, pane: Tab = { name: 'pane', parent: split }

function fixture () {
    const ran: string[][] = [], calls = new Map<string, number>()
    const provider = (name: string, fn: (context: { tab?: Tab }) => unknown[]) => ({ provide: async (context: { tab?: Tab }) => { calls.set(name, (calls.get(name) ?? 0) + 1); return fn(context) } })
    const providers = [
        // Like core:close-tab: only bound for the top-level tab, and disabled when pinned
        provider('core', ({ tab }) => tab && !tab.parent ? [{ id: 'close-tab', hotkey: 'close-tab', run: tab.pinned ? undefined : async () => ran.push(['close-tab', tab.name]) }] : []),
        // Offered in every tab context: the focused pane must win
        provider('terminal', ({ tab }) => tab ? [{ id: 'paste', hotkey: 'paste', run: async () => ran.push(['paste', tab.name]) }] : []),
    ]
    const service = serviceWith({
        hotkeyProviders: new Map(),
        unclaimedHotkeys: new Map(),
        commandProviders: providers,
        config: { enabledServices: (x: unknown) => x },
        getActiveContexts: () => [{}, { tab: split }, { tab: pane }],
    })
    return { service, ran, calls }
}

test('runs the bound command in the most specific matching context', async () => {
    const f = fixture()
    await f.service.runHotkey('paste')
    await f.service.runHotkey('close-tab')
    assert.deepEqual(f.ran, [['paste', 'pane'], ['close-tab', 'split']])
})

test('a command without run is a no-op, as is an unbound hotkey', async () => {
    const f = fixture()
    split.pinned = true
    try {
        await f.service.runHotkey('close-tab')
        await f.service.runHotkey('nonexistent')
    } finally {
        split.pinned = false
    }
    assert.deepEqual(f.ran, [])
})

test('only asks the providers that answered a hotkey before', async () => {
    const f = fixture()
    await f.service.runHotkey('paste')
    f.calls.clear()
    await f.service.runHotkey('paste')
    assert.deepEqual([...f.calls.keys()], ['terminal'])
    assert.deepEqual(f.ran, [['paste', 'pane'], ['paste', 'pane']])
})

test('a hotkey nobody claimed is not asked about again straight away', async () => {
    const f = fixture()
    await f.service.runHotkey('ctrl-c')
    f.calls.clear()
    await f.service.runHotkey('ctrl-c')
    assert.equal(f.calls.size, 0)

    f.service.unclaimedHotkeys.set('ctrl-c', Date.now() - 5000)
    await f.service.runHotkey('ctrl-c')
    assert.deepEqual([...f.calls.keys()], ['core', 'terminal'])
})
