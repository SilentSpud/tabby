import { describe, expect, it } from 'vitest'
import { base64, createProtocol, KubernetesProtocol, parseK8sStatus, RawProtocol, TtydProtocol } from './protocols'

const bytes = (s: string) => new TextEncoder().encode(s)
const text = (b: unknown) => new TextDecoder().decode(b as Uint8Array)

describe('raw (attach addon) protocol', () => {
    it('sends UTF-8 input as text and anything else as binary', () => {
        const raw = new RawProtocol([])
        expect(raw.encodeInput(bytes('héllo'))).toBe('héllo')
        expect(raw.encodeInput(Uint8Array.of(0xff, 0x18))).toEqual(Uint8Array.of(0xff, 0x18))
    })

    it('can send all input as binary', () => {
        expect(new RawProtocol([], 'binary').encodeInput(bytes('a'))).toEqual(bytes('a'))
    })

    it('treats text and binary messages as output, with no handshake or resize', () => {
        const raw = new RawProtocol(['x'])
        expect(raw.subprotocols).toEqual(['x'])
        expect(raw.decode('ü').output).toEqual(bytes('ü'))
        expect(raw.decode(Uint8Array.of(1, 2)).output).toEqual(Uint8Array.of(1, 2))
        expect(raw.handshake()).toEqual([])
        expect(raw.encodeResize()).toBeNull()
    })
})

describe('ttyd protocol', () => {
    it('offers the tty subprotocol and sends the size and base64 credential first', () => {
        const ttyd = new TtydProtocol('user:pw')
        expect(ttyd.subprotocols).toEqual(['tty'])
        const [hello] = ttyd.handshake(80, 24)
        expect(JSON.parse(text(hello))).toEqual({ AuthToken: btoa('user:pw'), columns: 80, rows: 24 })
        expect(JSON.parse(text(new TtydProtocol().handshake(1, 2)[0])).AuthToken).toBe('')
    })

    it('prefixes input and resize commands', () => {
        const ttyd = new TtydProtocol()
        expect(text(ttyd.encodeInput(bytes('ls')))).toBe('0ls')
        expect(text(ttyd.encodeResize(120, 40))).toBe('1{"columns":120,"rows":40}')
    })

    it('unwraps output and titles and ignores preferences', () => {
        const ttyd = new TtydProtocol()
        expect(text(ttyd.decode(bytes('0$ ')).output)).toBe('$ ')
        expect(ttyd.decode(bytes('1bash (host)')).title).toBe('bash (host)')
        expect(ttyd.decode(bytes('2{}'))).toEqual({})
    })
})

describe('Kubernetes exec protocol', () => {
    it('offers the channel subprotocols and the token as a bearer subprotocol', () => {
        const k8s = new KubernetesProtocol('a+b/c=')
        expect(k8s.subprotocols.slice(0, 3)).toEqual(['v5.channel.k8s.io', 'v4.channel.k8s.io', 'channel.k8s.io'])
        expect(k8s.subprotocols[3]).toBe(`base64url.bearer.authorization.k8s.io.${base64(new TextEncoder().encode('a+b/c='), true)}`)
        expect(k8s.subprotocols[3]).not.toMatch(/[+/=]/)
        expect(new KubernetesProtocol().subprotocols).toHaveLength(3)
    })

    it('prefixes stdin and resize with their stream index', () => {
        const k8s = new KubernetesProtocol()
        expect(k8s.encodeInput(bytes('x'))).toEqual(Uint8Array.of(0, 0x78))
        const resize = k8s.encodeResize(100, 30) as Uint8Array
        expect(resize[0]).toBe(4)
        expect(JSON.parse(text(resize.subarray(1)))).toEqual({ Width: 100, Height: 30 })
    })

    it('demultiplexes stdout, stderr and the status channel', () => {
        const k8s = new KubernetesProtocol()
        expect(k8s.decode(Uint8Array.of(1))).toEqual({})
        expect(text(k8s.decode(Uint8Array.of(1, 0x61)).output)).toBe('a')
        expect(text(k8s.decode(Uint8Array.of(2, 0x62)).output)).toBe('b')
        const failure = JSON.stringify({ status: 'Failure', details: { causes: [{ reason: 'ExitCode', message: '3' }] } })
        expect(k8s.decode(Uint8Array.from([3, ...bytes(failure)])).status).toEqual({ success: false, message: 'exit code 3' })
    })

    it('parses v4 statuses and plain v1 errors', () => {
        expect(parseK8sStatus('{"status":"Success"}')).toEqual({ success: true, message: '' })
        expect(parseK8sStatus('{"status":"Failure","message":"no such pod"}')).toEqual({ success: false, message: 'no such pod' })
        expect(parseK8sStatus('oops')).toEqual({ success: false, message: 'oops' })
    })
})

describe('createProtocol', () => {
    it('picks the codec by mode', () => {
        expect(createProtocol('raw', {})).toBeInstanceOf(RawProtocol)
        expect(createProtocol('ttyd', {})).toBeInstanceOf(TtydProtocol)
        expect(createProtocol('k8s', {})).toBeInstanceOf(KubernetesProtocol)
    })
})
