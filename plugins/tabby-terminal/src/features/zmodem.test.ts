import { describe, expect, it } from 'vitest'
import * as ZModem from 'zmodem.js'
import { ConfigService, FileDownload, Injector, LogService, PlatformService, TranslateService, runInInjectionContext } from 'tabby-core'
import { ZModemMiddleware } from './zmodem'

/** Each char code is one byte (latin1), so control bytes and 0x8a survive */
const bytes = (s: string) => Uint8Array.from(s, c => c.charCodeAt(0))
const text = (chunks: Uint8Array[]) => chunks.map(c => String.fromCharCode(...c)).join('')

const logger = { debug () {}, info () {}, warn () {}, error () {}, log () {} }

class FakeDownload extends FileDownload {
    data: number[] = []
    closed = false
    constructor (private name: string, private size: number, private writeImpl?: (data: Uint8Array) => Promise<void>) { super() }
    getName () { return this.name }
    getSize () { return this.size }
    async write (data: Uint8Array) {
        await this.writeImpl?.(data)
        for (const b of data) {
            this.data.push(b)
        }
    }
    close () { this.closed = true }
}

interface SetupOptions {
    /** 0 accepts the ZMODEM prompt, 1 rejects it */
    response?: number
    maxDownloadSize?: number
    write?: (data: Uint8Array) => Promise<void>
    watermarks?: { high: number, low: number }
}

function setup (options: SetupOptions = {}) {
    const prompts: unknown[] = []
    const downloads: FakeDownload[] = []
    const injector = Injector.create([
        { provide: LogService, useValue: { create: () => logger } },
        { provide: TranslateService, useValue: { instant: (x: string) => x } },
        { provide: ConfigService, useValue: { store: { terminal: { zmodemMaxDownloadSize: options.maxDownloadSize ?? 0 } } } },
        {
            provide: PlatformService,
            useValue: {
                showMessageBox: async (box: unknown) => {
                    prompts.push(box)
                    return { response: options.response ?? 1 }
                },
                startDownload: async (name: string, _mode: number, size: number) => {
                    const download = new FakeDownload(name, size, options.write)
                    downloads.push(download)
                    return download
                },
            },
        },
    ])
    const middleware = runInInjectionContext(injector, () => new ZModemMiddleware(options.watermarks))
    const pressure: boolean[] = []
    middleware.backpressure$.subscribe(x => pressure.push(x))
    const terminal: Uint8Array[] = []
    middleware.outputToTerminal$.subscribe(x => terminal.push(x))
    const sent: Uint8Array[] = []
    middleware.outputToSession$.subscribe(x => sent.push(x))
    return {
        middleware,
        /** Every backpressure$ state, starting with the initial false */
        pressure,
        prompts,
        downloads,
        terminal,
        feed: (...chunks: (string|Uint8Array)[]) => chunks.forEach(c => middleware.feedFromSession(typeof c === 'string' ? bytes(c) : c)),
        text: () => text(terminal),
        /** Everything sent to the session */
        sent: () => sent.flatMap(c => [...c]),
        /** Terminal output without SGR sequences */
        // eslint-disable-next-line no-control-regex
        plain: () => text(terminal).replace(/\x1b\[[0-9;]*m/g, ''),
    }
}

/** Plays `sz`: a zmodem.js sender wired to the middleware, both directions asynchronous */
async function connectSender (env: ReturnType<typeof setup>, options: { replaceOO?: string } = {}): Promise<any> {
    let sender: any = null
    let resolveSender!: (s: any) => void
    const ready = new Promise(resolve => { resolveSender = resolve })
    env.middleware.outputToSession$.subscribe(data => setTimeout(() => {
        if (!sender) {
            const header = ZModem.Header.parse([...data])?.[0]
            if (header?.NAME !== 'ZRINIT') {
                return
            }
            sender = new (ZModem.Session as any).Send(header)
            sender.set_sender((out: number[]) => setTimeout(() => {
                const oo = out.length === 2 && out[0] === 79 && out[1] === 79
                env.middleware.feedFromSession(oo && options.replaceOO !== undefined ? bytes(options.replaceOO) : Uint8Array.from(out))
            }))
            resolveSender(sender)
        } else if (!sender.has_ended()) {
            try {
                sender.consume([...data])
            } catch { }
        }
    }))
    env.feed(ZRQINIT)
    return ready
}

const until = async (what: string, fn: () => boolean) => {
    for (let i = 0; i < 200 && !fn(); i++) {
        await new Promise(resolve => setTimeout(resolve, 10))
    }
    if (!fn()) {
        throw new Error(`timed out waiting for ${what}`)
    }
}

const sessionDone = /ZMODEM +(Complete|Session failed)/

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

    describe('downloads', () => {
        const payload = (n: number) => Uint8Array.from({ length: n }, (_, i) => i % 251)
        const done = async (env: ReturnType<typeof setup>) => until('session end', () => sessionDone.test(env.plain()))

        it('saves a file and reports it as received', async () => {
            const env = setup({ response: 0 })
            const sender = await connectSender(env)
            const xfer = await sender.send_offer({ name: 'a.bin', size: 300000 })
            await xfer.end([...payload(300000)])
            await sender.close()
            await done(env)
            expect(env.plain()).toMatch(/Received +a\.bin/)
            expect(env.plain()).toMatch(/ZMODEM +Complete/)
            expect(env.downloads[0].closed).toBe(true)
            expect(Uint8Array.from(env.downloads[0].data)).toEqual(payload(300000))
        })

        it('reports a write failure instead of "Received"', async () => {
            const env = setup({ response: 0, write: async () => { throw new Error('disk full') } })
            const sender = await connectSender(env)
            const xfer = await sender.send_offer({ name: 'a.bin', size: 1000 })
            await xfer.end([...payload(1000)])
            await sender.close()
            await done(env)
            expect(env.plain()).toMatch(/Error +a\.bin: disk full/)
            expect(env.plain()).toMatch(/ZMODEM +Session failed: disk full/)
            expect(env.plain()).not.toMatch(/Received/)
            expect(env.downloads[0].isCancelled()).toBe(true)
        })

        it('keeps receiving the next file after one fails', async () => {
            let calls = 0
            const env = setup({ response: 0, write: async () => {
                if (!calls++) {
                    throw new Error('disk full')
                }
            } })
            const sender = await connectSender(env)
            let xfer = await sender.send_offer({ name: 'a.bin', size: 1000 })
            await xfer.end([...payload(1000)])
            xfer = await sender.send_offer({ name: 'b.bin', size: 10 })
            await xfer.end([...payload(10)])
            await sender.close()
            await done(env)
            expect(env.plain()).toMatch(/Error +a\.bin: disk full/)
            expect(env.plain()).toMatch(/Received +b\.bin/)
            expect(env.plain()).toMatch(/Session failed: disk full/)
            expect(Uint8Array.from(env.downloads[1].data)).toEqual(payload(10))
        })

        it('skips an offer over the size limit without asking where to save it', async () => {
            const env = setup({ response: 0, maxDownloadSize: 1 })
            const sender = await connectSender(env)
            expect(await sender.send_offer({ name: 'big.bin', size: 2 * 1024 * 1024 })).toBeUndefined()
            await sender.close()
            await done(env)
            expect(env.plain()).toMatch(/Rejected +big\.bin: larger than the maximum download size/)
            expect(env.downloads).toEqual([])
        })

        it('cancels a file that grows past the size limit despite a small offer', async () => {
            const env = setup({ response: 0, maxDownloadSize: 1 })
            const sender = await connectSender(env)
            const xfer = await sender.send_offer({ name: 'liar.bin', size: 10 })
            xfer.send([...payload(1024 * 1024 + 1)])
            await until('error', () => /Error +liar\.bin/.test(env.plain()))
            expect(env.plain()).toMatch(/Error +liar\.bin: larger than the maximum download size/)
            expect(env.plain()).not.toMatch(/Received/)
            expect(env.downloads[0].isCancelled()).toBe(true)
            expect(env.downloads[0].data.length).toBeLessThanOrEqual(1024 * 1024)
            env.middleware.close()
        })

        it('ends cleanly when sz exits without "OO"', async () => {
            const env = setup({ response: 0 })
            const sender = await connectSender(env, { replaceOO: 'prompt$ ' })
            const xfer = await sender.send_offer({ name: 'a.bin', size: 10 })
            await xfer.end([...payload(10)])
            await sender.close()
            await done(env)
            expect(env.plain()).toMatch(/ZMODEM +Complete\s+prompt\$ $/)
            expect(env.plain()).not.toMatch(/Error/)
            expect(env.sent()).not.toContain(0x08) // abort() ends with backspaces
            env.feed('after')
            expect(env.plain()).toMatch(/prompt\$ after$/)
        })

        it('cancels downloads in progress when the tab closes', async () => {
            const env = setup({ response: 0, write: () => new Promise(() => null) })
            const sender = await connectSender(env)
            const xfer = await sender.send_offer({ name: 'a.bin', size: 1000000 })
            xfer.send([...payload(200000)])
            await until('download started', () => env.downloads.length > 0)
            env.middleware.close()
            await until('canceled', () => env.downloads[0].isCancelled())
        })
    })

    describe('backpressure', () => {
        const payload = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 7) % 253)
        // A 128 KiB batch stays in flight after a cancel, so the low mark sits at or above it
        const watermarks = { high: 512 * 1024, low: 128 * 1024 }

        function gatedWrites () {
            let open!: () => void
            const gate = new Promise<void>(resolve => { open = resolve })
            return { write: () => gate, open }
        }

        it('holds credit while writes lag and releases it once they catch up', async () => {
            const gate = gatedWrites()
            const env = setup({ response: 0, watermarks, write: gate.write })
            const sender = await connectSender(env)
            const xfer = await sender.send_offer({ name: 'big.bin', size: 2 * 1024 * 1024 })
            const sent = xfer.end([...payload(2 * 1024 * 1024)])
            await until('pressure', () => env.pressure.at(-1) === true)
            gate.open()
            await sent
            await sender.close()
            await until('session end', () => /ZMODEM +(Complete|Session failed)/.test(env.plain()))
            expect(env.plain()).toMatch(/Received +big\.bin/)
            expect(env.pressure).toEqual([false, true, false])
            expect(Uint8Array.from(env.downloads[0].data)).toEqual(payload(2 * 1024 * 1024))
        }, 30000) // a 2 MiB transfer overruns the 5 s default on a busy CI runner

        it('lets go when the transfer is canceled', async () => {
            const env = setup({ response: 0, watermarks, write: () => new Promise(() => null) })
            const sender = await connectSender(env)
            const xfer = await sender.send_offer({ name: 'big.bin', size: 2 * 1024 * 1024 })
            xfer.send([...payload(1024 * 1024)])
            await until('pressure', () => env.pressure.at(-1) === true)
            env.middleware.feedFromTerminal(Uint8Array.of(3))
            await until('released', () => env.pressure.at(-1) === false)
            await until('canceled', () => env.downloads[0].isCancelled())
            env.middleware.close()
        })

        it('lets go when the tab closes', async () => {
            const env = setup({ response: 0, watermarks, write: () => new Promise(() => null) })
            const sender = await connectSender(env)
            const xfer = await sender.send_offer({ name: 'big.bin', size: 2 * 1024 * 1024 })
            xfer.send([...payload(1024 * 1024)])
            await until('pressure', () => env.pressure.at(-1) === true)
            env.middleware.close()
            expect(env.pressure.at(-1)).toBe(false)
        })

        it('never holds for plain output', () => {
            const env = setup({ watermarks })
            env.feed('hello\r\n'.repeat(100000))
            expect(env.pressure).toEqual([false])
        })
    })
})
