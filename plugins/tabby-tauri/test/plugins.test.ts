import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { ipcErrorFields, setIPC, TauriIPC } from '../src/ipc'
import { PluginsError, searchPlugins } from '../src/plugins'

afterEach(() => setIPC(null))

function recorder (reply: (cmd: string, args: any) => any): { calls: [string, any][], ipc: TauriIPC } {
    const calls: [string, any][] = []
    return {
        calls,
        ipc: {
            Channel: class { id = 0; onmessage = () => undefined } as any,
            invoke: async (cmd, args) => {
                calls.push([cmd, args])
                return reply(cmd, args)
            },
        },
    }
}

test('searchPlugins: app command and error mapping', async () => {
    const r = recorder((_cmd, args) => {
        if (args.query === 'bad') {
            throw { kind: 'network', message: 'offline' }
        }
        return [{ name: 'x' }]
    })
    setIPC(r.ipc)
    assert.deepEqual(await searchPlugins('foo'), [{ name: 'x' }])
    await assert.rejects(searchPlugins('bad'), (e: any) => e instanceof PluginsError && e.kind === 'network' && e.message === 'offline')
    assert.deepEqual(r.calls, [['plugins_search', { query: 'foo' }], ['plugins_search', { query: 'bad' }]])
})

test('ipcErrorFields reads { kind, message } rejections', () => {
    assert.deepEqual(ipcErrorFields({ kind: 'notFound', message: 'gone' }), { kind: 'notFound', message: 'gone' })
    assert.deepEqual(ipcErrorFields({ message: 'no kind' }), { kind: undefined, message: 'no kind' })
    assert.equal(ipcErrorFields('plain string'), null)
    assert.equal(ipcErrorFields(null), null)
})
