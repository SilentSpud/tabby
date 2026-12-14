import { describe, expect, it } from 'vitest'
import { ReplaySubject } from 'rxjs'
import { FileDownload, FileUpload, Logger } from 'tabby-core'
import { SCPChannel, SCPSession, parseSCPHeader, scpUploadHeader } from './scp'

const logger = { info: () => undefined } as unknown as Logger
const enc = (s: string) => new TextEncoder().encode(s)

/** A channel whose remote side is `script`, fed everything the client writes */
function fakeChannel (script: (input: AsyncGenerator<Uint8Array>, send: (d: Uint8Array|string) => void) => Promise<void>, stderr = '') {
    const data = new ReplaySubject<Uint8Array>()
    const extendedData = new ReplaySubject<[number, Uint8Array]>()
    const closed = new ReplaySubject<void>()
    const written: Uint8Array[] = []
    let wake: (() => void)|null = null
    let done = false
    async function* input () {
        while (true) {
            if (written.length) {
                yield written.shift()!
                continue
            }
            if (done) {
                return
            }
            await new Promise<void>(r => { wake = r })
        }
    }
    const channel: SCPChannel & { closedCalls: number } = {
        data$: data,
        extendedData$: extendedData,
        closed$: closed,
        closedCalls: 0,
        write: async d => { written.push(d.slice()); wake?.() },
        eof: async () => { done = true; wake?.() },
        close: async () => { channel.closedCalls++; done = true; wake?.() },
    }
    void script(input(), d => data.next(typeof d === 'string' ? enc(d) : d)).finally(() => {
        if (stderr) {
            extendedData.next([1, enc(stderr)])
        }
        closed.next()
        closed.complete()
    })
    return channel
}

/** Reads bytes from the client's writes, keeping what's left of a chunk */
function byteSource (input: AsyncGenerator<Uint8Array>) {
    let buf = new Uint8Array(0)
    return async (n: number): Promise<Uint8Array> => {
        while (buf.length < n) {
            const { value, done } = await input.next()
            if (done) {
                throw new Error('client closed')
            }
            const next = new Uint8Array(buf.length + value.length)
            next.set(buf)
            next.set(value, buf.length)
            buf = next
        }
        const out = buf.slice(0, n)
        buf = buf.slice(n)
        return out
    }
}

async function readLine (take: (n: number) => Promise<Uint8Array>): Promise<string> {
    let line = ''
    while (true) {
        const c = String.fromCharCode((await take(1))[0])
        if (c === '\n') {
            return line
        }
        line += c
    }
}

class MemoryUpload extends FileUpload {
    private chunks: Uint8Array[]
    closed = false
    constructor (private name: string, content: Uint8Array, private mode = 0o100755) {
        super()
        this.chunks = [content.slice(0, 3), content.slice(3)].filter(c => c.length)
        this.size = content.length
    }
    size: number
    getName () { return this.name }
    getSize () { return this.size }
    getMode () { return this.mode }
    close () { this.closed = true }
    async read () { return this.chunks.shift() ?? new Uint8Array(0) }
}

class MemoryDownload extends FileDownload {
    content: number[] = []
    closed = false
    constructor (private size: number) { super() }
    getName () { return 'x' }
    getSize () { return this.size }
    close () { this.closed = true }
    async write (b: Uint8Array) { this.content.push(...b) }
}

describe('SCP headers', () => {
    it('parses C lines', () => {
        expect(parseSCPHeader('0644 12 a b.txt')).toEqual({ mode: 0o644, size: 12, name: 'a b.txt' })
        expect(parseSCPHeader('0644 x a')).toBeNull()
        expect(parseSCPHeader('644 1 a')).toBeNull()
        expect(parseSCPHeader('0644 99999999999999999999 a')).toBeNull()
    })

    it('sends permission bits only and refuses names that leave the target', () => {
        expect(scpUploadHeader('f', 0o104755, 3)).toBe('C0755 3 f\n')
        for (const bad of ['', '.', '..', 'a/b', 'a\nb']) {
            expect(() => scpUploadHeader(bad, 0o644, 0)).toThrow()
        }
    })
})

describe('SCPSession', () => {
    it('uploads through scp -t', async () => {
        let command = ''
        const received: string[] = []
        const scp = new SCPSession(async c => {
            command = c
            return fakeChannel(async (input, send) => {
                const take = byteSource(input)
                send(new Uint8Array([0]))
                const header = await readLine(take)
                received.push(header)
                send(new Uint8Array([0]))
                const size = parseInt(header.split(' ')[1])
                received.push(new TextDecoder().decode(await take(size)))
                expect((await take(1))[0]).toBe(0)
                send(new Uint8Array([0]))
            })
        }, logger)
        const upload = new MemoryUpload('it\'s.txt', enc('hello world'))
        await scp.upload('/home/u/it\'s.txt', upload)
        expect(command).toBe(`scp -t -- '/home/u/it'\\''s.txt'`)
        expect(received).toEqual(['C0755 11 it\'s.txt', 'hello world'])
        expect(upload.closed).toBe(true)
        expect(upload.isCancelled()).toBe(false)
    })

    it('reports the server\'s refusal', async () => {
        const scp = new SCPSession(async () => fakeChannel(async (input, send) => {
            const take = byteSource(input)
            send(new Uint8Array([0]))
            await readLine(take)
            send('\x01scp: /root/f: Permission denied\n')
        }), logger)
        const upload = new MemoryUpload('f', enc('abc'))
        await expect(scp.upload('/root/f', upload)).rejects.toThrow('scp: /root/f: Permission denied')
        expect(upload.isCancelled()).toBe(true)
        expect(upload.getStatus()).toBe('scp: /root/f: Permission denied')
    })

    it('reports stderr when scp is missing', async () => {
        const scp = new SCPSession(async () => fakeChannel(async () => undefined, 'sh: scp: not found\n'), logger)
        await expect(scp.upload('/f', new MemoryUpload('f', enc('a')))).rejects.toThrow('sh: scp: not found')
    })

    it('downloads through scp -f', async () => {
        let command = ''
        const scp = new SCPSession(async c => {
            command = c
            return fakeChannel(async (input, send) => {
                const take = byteSource(input)
                expect((await take(1))[0]).toBe(0)
                send('C0600 10 ../evil\n')
                expect((await take(1))[0]).toBe(0)
                send('01234')
                send('56789\0')
                expect((await take(1))[0]).toBe(0)
            })
        }, logger)
        let header: unknown
        const download = new MemoryDownload(10)
        const result = await scp.download('/srv/data.bin', async h => {
            header = { ...h }
            return download
        })
        expect(command).toBe('scp -f -- /srv/data.bin')
        expect(header).toEqual({ name: 'data.bin', mode: 0o600, size: 10 })
        expect(result).toBe(download)
        expect(new TextDecoder().decode(new Uint8Array(download.content))).toBe('0123456789')
        expect(download.closed).toBe(true)
    })

    it('refuses directories and reports missing files', async () => {
        const dir = new SCPSession(async () => fakeChannel(async (input, send) => {
            await byteSource(input)(1)
            send('D0755 0 d\n')
        }), logger)
        await expect(dir.download('/d', async () => null)).rejects.toThrow('Directories cannot be downloaded')

        const missing = new SCPSession(async () => fakeChannel(async (input, send) => {
            await byteSource(input)(1)
            send('\x01scp: /nope: No such file or directory\n')
        }), logger)
        await expect(missing.download('/nope', async () => null)).rejects.toThrow('No such file or directory')
    })

    it('stops when no destination is picked', async () => {
        let channel: ReturnType<typeof fakeChannel>|undefined
        const scp = new SCPSession(async () => {
            channel = fakeChannel(async (input, send) => {
                await byteSource(input)(1)
                send('C0644 3 f\n')
            })
            return channel
        }, logger)
        expect(await scp.download('/f', async () => null)).toBeNull()
        expect(channel!.closedCalls).toBe(1)
    })
})
