// A stand-in for the app's `ssh_*` / `sftp_*` / `stream_*` commands: records every invoke and
// lets tests answer them and push messages into the IPC channels the shim created.
import type { Backend, InvokeOptions } from '../src/russh'
import type { IPCChannel, IPCChannelConstructor } from '../src/ipc'

export interface Call {
    command: string
    args: any
    options?: InvokeOptions
}

export interface MockChannel {
    onmessage: (message: any) => void
}

type Handler = (args: any, options?: InvokeOptions) => unknown

let nextChannelId = 1

class MockIPCChannel<T> implements IPCChannel<T> {
    id = nextChannelId++
    onmessage: (message: T) => void

    constructor (onmessage?: (message: T) => void) {
        this.onmessage = onmessage ?? (() => undefined)
    }
}

export class MockPlugin implements Backend {
    calls: Call[] = []
    handlers: Record<string, Handler> = {}

    invoke = async <T>(command: string, args?: any, options?: InvokeOptions): Promise<T> => {
        if (command.startsWith('plugin:')) {
            throw new Error(`commands are app commands, not plugin commands: ${command}`)
        }
        this.calls.push({ command, args, options })
        const handler = this.handlers[command]
        return (handler ? await handler(args, options) : undefined) as T
    }

    Channel = MockIPCChannel as unknown as IPCChannelConstructor

    on (command: string, handler: Handler): this {
        this.handlers[command] = handler
        return this
    }

    callsOf (command: string): Call[] {
        return this.calls.filter(c => c.command === command)
    }
}

export const tick = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))
