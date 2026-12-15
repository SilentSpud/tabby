import { Subject } from 'rxjs'
import { describe, expect, it } from 'vitest'
import { SerialSession } from './api'

describe('serial session start', () => {
    it('reports a failure in a service message, as the tab no longer writes it', async () => {
        const session = Object.create(SerialSession.prototype)
        const messages: string[] = []
        session.serviceMessage = new Subject<string>()
        session.serviceMessage.subscribe((msg: string) => messages.push(msg))
        session.logger = { info: () => null }
        session.profile = { options: { port: '' } }
        session.serialService = { listPorts: async () => [] }

        await expect(session.start()).rejects.toThrow('No serial ports found')
        // eslint-disable-next-line no-control-regex
        expect(messages.map(m => m.replace(/\x1b\[[0-9;]*m/g, ''))).toEqual([' X  No serial ports found'])
    })
})
