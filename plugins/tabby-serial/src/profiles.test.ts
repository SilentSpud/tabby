import { describe, expect, it } from 'vitest'
import { SerialProfilesService } from './profiles'

describe('serial verification targets', () => {
    it('names the device as the host', () => {
        const provider = Object.create(SerialProfilesService.prototype) as SerialProfilesService
        const target = provider.getVerificationTarget({ type: 'serial', id: 'p', options: { port: '/dev/ttyUSB0' } } as any)
        expect(target).toEqual({ type: 'serial', profileId: 'p', host: '/dev/ttyUSB0', port: null, user: null, connectionKey: null })
    })
})
