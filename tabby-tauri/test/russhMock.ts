// A stand-in for the tabby-ssh plugin: records every invoke and lets tests answer them and
// push messages into the IPC channels the shim created.
import type { Backend, InvokeOptions } from '../src/russh'

export interface Call {
    command: string
    args: any
    options?: InvokeOptions
}

export interface MockChannel {
    onmessage: (message: any) => void
}

type Handler = (args: any, options?: InvokeOptions) => unknown

export class MockPlugin implements Backend {
    calls: Call[] = []
    handlers: Record<string, Handler> = {}

    invoke = async <T>(command: string, args?: any, options?: InvokeOptions): Promise<T> => {
        const name = command.replace(/^plugin:tabby-ssh\|/, '')
        if (name === command) {
            throw new Error(`not a tabby-ssh plugin command: ${command}`)
        }
        this.calls.push({ command: name, args, options })
        const handler = this.handlers[name]
        return (handler ? await handler(args, options) : undefined) as T
    }

    channel = <T>(onmessage: (message: T) => void): unknown => ({ onmessage } as MockChannel)

    on (command: string, handler: Handler): this {
        this.handlers[command] = handler
        return this
    }

    callsOf (command: string): Call[] {
        return this.calls.filter(c => c.command === command)
    }
}

export const tick = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))
