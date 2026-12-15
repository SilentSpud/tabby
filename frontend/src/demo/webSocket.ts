/**
 * `ws_connect` for the demo: a real connection through the browser's `WebSocket`, framed as
 * crates/tabby-ws frames it, so WebSocket profiles reach real servers (ttyd, an echo server).
 * Headers, pings and the certificate option are what the browser can't do; they are ignored.
 */
import { CommandError, type CommandHandler } from './tauri'
import { openStream, type DemoStream } from './streams'

const BINARY = 0
const TEXT = 1
const CLOSE = 2
const ERROR = 3

function frame (kind: number, payload: Uint8Array): Uint8Array {
    const out = new Uint8Array(5 + payload.length)
    out[0] = kind
    new DataView(out.buffer).setUint32(1, payload.length)
    out.set(payload, 5)
    return out
}

export const webSocketCommands: Record<string, CommandHandler> = {
    ws_connect: async (args: { url: string, protocols?: string[], onData: unknown, onEvent: unknown }) => {
        const socket = await new Promise<WebSocket>((resolve, reject) => {
            let ws: WebSocket
            try {
                ws = new WebSocket(args.url, args.protocols?.length ? args.protocols : undefined)
            } catch (e) {
                reject(new CommandError('invalidArgument', String(e?.message ?? e)))
                return
            }
            ws.binaryType = 'arraybuffer'
            ws.onopen = () => resolve(ws)
            ws.onerror = () => reject(new CommandError('io', 'The server refused the connection or could not be reached'))
        })
        let buffer = new Uint8Array(0)
        const stream: DemoStream = openStream(args, () => {
            return {
                input: data => {
                    const joined = new Uint8Array(buffer.length + data.length)
                    joined.set(buffer)
                    joined.set(data, buffer.length)
                    buffer = joined
                    while (buffer.length >= 5) {
                        const length = new DataView(buffer.buffer, buffer.byteOffset).getUint32(1)
                        if (buffer.length < 5 + length) {
                            break
                        }
                        const kind = buffer[0]
                        const payload = buffer.slice(5, 5 + length)
                        buffer = buffer.slice(5 + length)
                        if (kind === TEXT) {
                            socket.send(new TextDecoder().decode(payload))
                        } else if (kind === BINARY) {
                            socket.send(payload)
                        } else if (kind === CLOSE) {
                            socket.close(payload.length >= 2 ? (payload[0] << 8) | payload[1] : 1000, new TextDecoder().decode(payload.subarray(2)))
                        }
                    }
                },
                dispose: () => socket.close(),
            }
        })
        // Straight away: the server may speak first, before the endpoint is attached
        socket.onmessage = event => {
            const data = event.data
            stream.write(typeof data === 'string'
                ? frame(TEXT, new TextEncoder().encode(data))
                : frame(BINARY, new Uint8Array(data as ArrayBuffer)))
        }
        socket.onerror = () => stream.write(frame(ERROR, new TextEncoder().encode('The connection was lost')))
        socket.onclose = event => {
            const reason = new TextEncoder().encode(event.reason)
            stream.write(frame(CLOSE, event.code === 1005 ? new Uint8Array(0) : Uint8Array.from([event.code >> 8, event.code & 0xff, ...reason])))
            stream.event('end')
        }
        return { id: stream.id, protocol: socket.protocol }
    },
}
