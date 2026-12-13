import { describe, expect, it } from 'vitest'
import { ATTACH_TRANSCRIPT, NEW_SESSION_TRANSCRIPT, transcriptBytes } from './fixtures'
import { TMUX_DCS_START, TmuxControlEvent, TmuxControlParser, buildSendKeys, layoutPaneIds, parseLayout, parseNotification, quoteArgument, unescapeOutput } from './protocol'

const enc = new TextEncoder()
const dec = new TextDecoder()

function parseTranscript (transcript: string, chunkSize = Infinity): { events: TmuxControlEvent[], rest: Uint8Array } {
    const bytes = transcriptBytes(transcript)
    expect(Array.from(bytes.subarray(0, TMUX_DCS_START.length))).toEqual(Array.from(TMUX_DCS_START))
    const body = bytes.subarray(TMUX_DCS_START.length)
    const parser = new TmuxControlParser()
    const events: TmuxControlEvent[] = []
    const step = Math.min(chunkSize, body.length)
    for (let i = 0; i < body.length; i += step) {
        events.push(...parser.feed(body.subarray(i, i + step)))
    }
    return { events, rest: parser.takePending() }
}

const notifications = (events: TmuxControlEvent[]) => events.flatMap(e => e.kind === 'notification' ? [e.notification] : [])
const responses = (events: TmuxControlEvent[]) => events.flatMap(e => e.kind === 'response' ? [e.response] : [])

describe('TmuxControlParser', () => {
    it('parses a new-session transcript', () => {
        const { events, rest } = parseTranscript(NEW_SESSION_TRANSCRIPT)
        const resp = responses(events)
        expect(resp[0]).toEqual({ number: 272, flags: 0, error: false, lines: [] })
        expect(resp[1]).toEqual({ number: 278, flags: 1, error: false, lines: ['$0 @0 1 b25d,80x24,0,0,0 bash'] })
        expect(resp.find(r => r.number === 298)?.lines).toEqual(['echo hi', '', ''])
        expect(resp.find(r => r.number === 300)).toEqual({
            number: 300, flags: 1, error: true, lines: ['parse error: unknown command: bogus-command'],
        })
        // 12 commands; the empty line that detaches gets no block
        expect(resp.filter(r => r.flags & 1)).toHaveLength(12)

        const n = notifications(events)
        expect(n[0]).toEqual({ type: 'window-add', windowId: 0 })
        expect(n).toContainEqual({ type: 'session-changed', sessionId: 0, name: 'rec' })
        expect(n).toContainEqual({ type: 'window-pane-changed', windowId: 0, paneId: 2 })
        expect(n).toContainEqual({ type: 'window-renamed', windowId: 1, name: 'renamed' })
        expect(n).toContainEqual({ type: 'session-window-changed', sessionId: 0, windowId: 1 })
        expect(n).toContainEqual({ type: 'window-close', windowId: 1, unlinked: true })
        expect(n).toContainEqual({ type: 'layout-change', windowId: 1, layout: 'b260,80x24,0,0,3' })
        const output = n.find(x => x.type === 'output')
        expect(output?.type === 'output' && dec.decode(output.data)).toBe('echo hi\r\n')
        expect(n[n.length - 1]).toEqual({ type: 'exit', reason: null })
        expect(n.some(x => x.type === 'unknown')).toBe(false)
        expect(dec.decode(rest)).toBe('\x1b\\')
    })

    it('gives the same events for any chunking', () => {
        const whole = parseTranscript(NEW_SESSION_TRANSCRIPT)
        for (const size of [1, 2, 7, 64]) {
            expect(parseTranscript(NEW_SESSION_TRANSCRIPT, size)).toEqual(whole)
        }
    })

    it('keeps raw UTF-8 and decodes %extended-output', () => {
        const n = notifications(parseTranscript(ATTACH_TRANSCRIPT, 5).events)
        const outputs = n.flatMap(x => x.type === 'output' ? [{ paneId: x.paneId, text: dec.decode(x.data) }] : [])
        expect(outputs).toEqual([
            { paneId: 0, text: 'printf \'\\e[31mé€\\\\\\n\'\r\n' },
            { paneId: 1, text: 'echo x\r\n' },
            { paneId: 0, text: '\x1b[1;33mWARNING\x1b[0m\r\n' },
            { paneId: 2, text: '\x1b]3008;start=00000000-0000-0000-0000-000000000000;type=shell;user=user;hostname=host\x1b\\' },
        ])
        expect(n).toContainEqual({ type: 'sessions-changed' })
        expect(n[n.length - 1]).toEqual({ type: 'exit', reason: null })
    })

    it('stops parsing after %exit and returns what follows', () => {
        const parser = new TmuxControlParser()
        const events = parser.feed(enc.encode('%exit detached\n\x1b\\$ '))
        expect(notifications(events)).toEqual([{ type: 'exit', reason: 'detached' }])
        expect(parser.feed(enc.encode('%output %0 x\n'))).toEqual([])
        expect(dec.decode(parser.takePending())).toBe('\x1b\\$ %output %0 x\n')
    })

    it('does not end a block on a guard with another number', () => {
        const parser = new TmuxControlParser()
        const events = parser.feed(enc.encode('%begin 1 5 1\n%end 1 4 1\n%window-add @9\n%end 1 5 1\n'))
        expect(responses(events)).toEqual([{ number: 5, flags: 1, error: false, lines: ['%end 1 4 1', '%window-add @9'] }])
    })
})

describe('parseNotification', () => {
    it('keeps spaces in names', () => {
        expect(parseNotification(enc.encode('%window-renamed @3 two words'))).toEqual({ type: 'window-renamed', windowId: 3, name: 'two words' })
    })

    it('handles empty %output and unknown notifications', () => {
        expect(parseNotification(enc.encode('%output %4 '))).toEqual({ type: 'output', paneId: 4, data: new Uint8Array() })
        expect(parseNotification(enc.encode('%client-detached /dev/pts/3'))).toEqual({ type: 'unknown', name: '%client-detached', line: '%client-detached /dev/pts/3' })
        expect(parseNotification(enc.encode('plain text'))).toBeNull()
    })
})

describe('unescapeOutput', () => {
    it('decodes octal escapes and passes other bytes through', () => {
        expect(Array.from(unescapeOutput(enc.encode('a\\033[0m\\134\\015\\012')))).toEqual(Array.from(enc.encode('a\x1b[0m\\\r\n')))
        expect(Array.from(unescapeOutput(Uint8Array.from([0x5c, 0x31, 0xff])))).toEqual([0x5c, 0x31, 0xff])
    })
})

describe('parseLayout', () => {
    it('parses nested splits', () => {
        const root = parseLayout('d67e,80x24,0,0{40x24,0,0,0,39x24,41,0[39x12,41,0,1,39x11,41,13,2]}')
        expect(root).toEqual({
            kind: 'split', orientation: 'h', width: 80, height: 24, x: 0, y: 0, children: [
                { kind: 'pane', width: 40, height: 24, x: 0, y: 0, paneId: 0 },
                {
                    kind: 'split', orientation: 'v', width: 39, height: 24, x: 41, y: 0, children: [
                        { kind: 'pane', width: 39, height: 12, x: 41, y: 0, paneId: 1 },
                        { kind: 'pane', width: 39, height: 11, x: 41, y: 13, paneId: 2 },
                    ],
                },
            ],
        })
        expect(layoutPaneIds(root)).toEqual([0, 1, 2])
    })

    it('parses a single pane and rejects garbage', () => {
        expect(parseLayout('b260,80x24,0,0,3')).toEqual({ kind: 'pane', width: 80, height: 24, x: 0, y: 0, paneId: 3 })
        expect(() => parseLayout('80x24,0,0,3')).toThrow()
        expect(() => parseLayout('b260,80x24,0,0{1x1,0,0,1')).toThrow()
        expect(() => parseLayout('b260,80x24,0,0,3x')).toThrow()
    })
})

describe('commands', () => {
    it('sends keys as hex in chunks', () => {
        expect(buildSendKeys(3, enc.encode('ls\r'))).toEqual(['send-keys -t %3 -H 6c 73 0d'])
        const big = buildSendKeys(1, new Uint8Array(600))
        expect(big).toHaveLength(3)
        expect(big[2].split(' ').length).toBe(4 + 88)
    })

    it('quotes arguments', () => {
        expect(quoteArgument('it\'s')).toBe('\'it\'\\\'\'s\'')
    })
})
