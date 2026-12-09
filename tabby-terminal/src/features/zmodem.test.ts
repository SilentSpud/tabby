import { describe, expect, it } from 'vitest'
import { Injector, LogService, PlatformService, TranslateService, runInInjectionContext } from 'tabby-core'
import { ZModemMiddleware } from './zmodem'

/** Each char code is one byte (latin1), so control bytes and 0x8a survive */
const bytes = (s: string) => Uint8Array.from(s, c => c.charCodeAt(0))
const text = (chunks: Uint8Array[]) => chunks.map(c => String.fromCharCode(...c)).join('')

const logger = { debug () {}, info () {}, warn () {}, error () {}, log () {} }

function setup () {
    const prompts: unknown[] = []
    const injector = Injector.create([
        { provide: LogService, useValue: { create: () => logger } },
        { provide: TranslateService, useValue: { instant: (x: string) => x } },
        {
            provide: PlatformService,
            useValue: {
                showMessageBox: async (options: unknown) => {
                    prompts.push(options)
                    return { response: 1 }
                },
            },
        },
    ])
    const middleware = runInInjectionContext(injector, () => new ZModemMiddleware())
    const terminal: Uint8Array[] = []
    middleware.outputToTerminal$.subscribe(x => terminal.push(x))
    return {
        middleware,
        prompts,
        terminal,
        feed: (...chunks: (string|Uint8Array)[]) => chunks.forEach(c => middleware.feedFromSession(typeof c === 'string' ? bytes(c) : c)),
        text: () => text(terminal),
    }
}

/** ZRQINIT as `sz` sends it: `**`, ZDLE, `B`, hex header, CR LF XON */
const ZRQINIT = '**\x18B00000000000000\r\x8a\x11'

describe('ZModemMiddleware', () => {
    it('passes plain output through without copying it', () => {
        const { feed, terminal, text } = setup()
        const chunk = new TextEncoder().encode('hello\r\nworld ✓\r\n')
        feed(chunk, 'more')
        expect(terminal[0]).toBe(chunk) // the same chunk object, not a copy
        expect(text()).toEqual(String.fromCharCode(...chunk) + 'more')
    })

    it('still detects a session start', async () => {
        const { feed, prompts } = setup()
        feed('$ sz file\r\n', ZRQINIT)
        await new Promise(resolve => setTimeout(resolve, 10))
        expect(prompts.length).toEqual(1)
    })

    it('detects a header split across chunks', async () => {
        const { feed, prompts } = setup()
        feed('prompt$ ', '**\x18B0', '0000000000000\r\x8a\x11')
        await new Promise(resolve => setTimeout(resolve, 10))
        expect(prompts.length).toEqual(1)
    })

    it('keeps output with a stray ZDLE intact', () => {
        const { feed, text, prompts } = setup()
        feed('a\x18b', 'plain after')
        expect(text()).toEqual('a\x18bplain after')
        expect(prompts.length).toEqual(0)
    })
})
