/* eslint-disable @typescript-eslint/no-explicit-any */
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { setTransport, BackendError, Transport } from '../src/io/transport'
import { installPlugin, pluginUrl, searchPlugins, uninstallPlugin } from '../src/plugins'
import { dragOutStart } from '../src/dragout'

afterEach(() => setTransport(null))

function recorder (reply: (cmd: string, args: any) => any): { calls: [string, any][], transport: Transport } {
    const calls: [string, any][] = []
    return {
        calls,
        transport: {
            channel: onmessage => ({ onmessage }),
            invoke: async (cmd, args) => {
                calls.push([cmd, args])
                return reply(cmd, args)
            },
        },
    }
}

test('plugin commands and errors', async () => {
    const r = recorder((cmd, args) => {
        if (cmd.endsWith('plugin_install') && args.name === 'tabby-bad') {
            throw { kind: 'unbundledDependencies', message: 'needs lodash' }
        }
        return cmd.endsWith('plugins_search') ? [{ name: 'x' }] : undefined
    })
    setTransport(r.transport)
    assert.deepEqual(await searchPlugins('foo'), [{ name: 'x' }])
    await uninstallPlugin('tabby-x')
    await assert.rejects(installPlugin('tabby-bad', '1.0.0'), (e: any) => e instanceof BackendError && e.kind === 'unbundledDependencies')
    assert.deepEqual(r.calls.map(c => c[0]), [
        'plugin:tabby-plugins|plugins_search',
        'plugin:tabby-plugins|plugin_uninstall',
        'plugin:tabby-plugins|plugin_install',
    ])
    assert.deepEqual(r.calls[2][1], { name: 'tabby-bad', version: '1.0.0' })
})

test('plugin URLs per platform', () => {
    assert.equal(pluginUrl('tabby-foo', 'dist/index.js', false), 'tabby-plugin://localhost/tabby-foo/dist/index.js')
    assert.equal(pluginUrl('tabby-foo', '/dist/a b.js', true), 'http://tabby-plugin.localhost/tabby-foo/dist/a%20b.js')
})

test('drag out', async () => {
    const r = recorder(() => ({ result: 'dropped' }))
    setTransport(r.transport)
    assert.equal(await dragOutStart(['/tmp/a.txt'], { mode: 'copy' }), 'dropped')
    assert.deepEqual(r.calls[0], ['plugin:tabby-dragout|drag_out_start', { paths: ['/tmp/a.txt'], icon: undefined, mode: 'copy' }])
})
