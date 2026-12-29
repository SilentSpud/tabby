import { describe, expect, it, vi } from 'vitest'
import 'tabby-core' // first, so that its import cycles resolve in the app's order
import { Subject } from 'rxjs'
import { Injector } from '../di'
import { COMMAND_PALETTE, CommandService } from './commands.service'

describe('CommandService.showSelector', () => {
    it('opens the palette provided under its token', async () => {
        const show = vi.fn(async () => undefined)
        const injector = Injector.create({ providers: [{ provide: COMMAND_PALETTE, useValue: { show } }] })
        const service = new CommandService({} as any, {} as any, injector, null, [], [], { hotkey$: new Subject<string>() } as any)
        await service.showSelector()
        expect(show).toHaveBeenCalledOnce()
    })
})
