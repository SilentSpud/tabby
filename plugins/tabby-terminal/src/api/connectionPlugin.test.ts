import { describe, expect, it } from 'vitest'
import { CommandProvider, HotkeyProvider, Injector, ProfilesService, TabRecoveryProvider, TranslateService } from 'tabby-core'
import { ConnectableTerminalTabComponent } from './connectableTerminalTab.component'
import { connectionTabProviders } from './connectionPlugin'

abstract class FakeTab extends ConnectableTerminalTabComponent<any> { }
abstract class OtherTab extends ConnectableTerminalTabComponent<any> { }

function injector () {
    return Injector.create([
        { provide: TranslateService, useValue: new TranslateService() },
        { provide: ProfilesService, useValue: { getConfigProxyForProfile: (p: any) => ({ proxied: p }) } },
        connectionTabProviders({
            type: 'fake',
            tab: FakeTab as any,
            restartLabel: 'Restart current fake session',
            hotkeys: [{ id: 'fake', name: 'Show fake connections' }],
        }),
    ])
}

describe('connectionTabProviders', () => {
    it('recovers tokens of type app:<type>-tab only', async () => {
        const [recovery] = injector().get(TabRecoveryProvider as any) as unknown as TabRecoveryProvider<any>[]
        expect(await recovery.applicableTo({ type: 'app:fake-tab' } as any)).toBe(true)
        expect(await recovery.applicableTo({ type: 'app:telnet-tab' } as any)).toBe(false)
        expect(await recovery.recover({ type: 'app:fake-tab', profile: { id: 'p' }, savedState: 'state' } as any)).toEqual({
            type: FakeTab,
            inputs: { profile: { proxied: { id: 'p' } }, savedState: 'state' },
        })
    })

    it('lists the plugin hotkeys, then the restart one', async () => {
        const [hotkeys] = injector().get(HotkeyProvider as any) as unknown as HotkeyProvider[]
        expect(await hotkeys.provide()).toEqual([
            { id: 'fake', name: 'Show fake connections' },
            { id: 'restart-fake-session', name: 'Restart current fake session' },
        ])
    })

    it('offers the restart command on its own tabs only', async () => {
        const [commands] = injector().get(CommandProvider as any) as unknown as CommandProvider[]
        let reconnected = 0
        const tab = Object.create(FakeTab.prototype)
        tab.reconnect = async () => { reconnected++ }
        const [command] = await commands.provide({ tab })
        expect(command).toMatchObject({ id: 'fake:restart-session', hotkey: 'restart-fake-session', label: 'Restart current fake session' })
        await command.run!()
        expect(reconnected).toBe(1)
        expect(await commands.provide({ tab: Object.create(OtherTab.prototype) })).toEqual([])
    })
})

/** A tab with just what `connectSession` and `writeSessionClosed` touch */
function tab () {
    const self = Object.create(FakeTab.prototype)
    const written: string[] = []
    const spinner: string[] = []
    self.translate = new TranslateService()
    self.logger = { warn: () => null }
    self.write = (data: string) => { written.push(data) }
    self.setSession = (session: any) => { self.session = session }
    self.startSpinner = () => spinner.push('start')
    self.stopSpinner = () => spinner.push('stop')
    return { self, written, spinner }
}

describe('ConnectableTerminalTabComponent.connectSession', () => {
    it('leaves a failed start to the session, which has reported it', async () => {
        // Telnet's tab used to write the error again under the session's own " X Socket error"
        const { self, written, spinner } = tab()
        const session = { start: async () => { throw new Error('refused') } }
        expect(await self.connectSession(session)).toBe(false)
        expect(self.session).toBe(session)
        expect(written).toEqual([])
        expect(spinner).toEqual(['start', 'stop'])
    })

    it('reports a successful start', async () => {
        const { self, spinner } = tab()
        expect(await self.connectSession({ start: async () => undefined })).toBe(true)
        expect(spinner).toEqual(['start', 'stop'])
    })

    it('writes a translated "session closed" line', () => {
        const { self, written } = tab()
        self.writeSessionClosed('TELNET', 'example.com')
        self.writeSessionClosed('SERIAL')
        expect(written.map(stripColors)).toEqual([
            '\r\n TELNET  example.com: session closed\r\n',
            '\r\n SERIAL  session closed\r\n',
        ])
    })
})

function stripColors (s: string): string {
    // eslint-disable-next-line no-control-regex
    return s.replace(/\x1b\[[0-9;]*m/g, '')
}
