import { describe, it, beforeEach, expect } from 'vitest'
import { withNativeDialog } from './nativeDialog'

let calls: string[]

beforeEach(() => {
    calls = []
    ;(globalThis as any).__TAURI_INTERNALS__ = {
        invoke: async (cmd: string, args: any) => {
            calls.push(`${cmd}:${args.open}`)
        },
        transformCallback: () => 0,
    }
})

describe('withNativeDialog', () => {
    it('brackets the dialog with open and close', async () => {
        const result = await withNativeDialog(async () => {
            calls.push('dialog')
            return 'picked'
        })
        expect(result).toBe('picked')
        expect(calls).toEqual(['window_native_dialog:true', 'dialog', 'window_native_dialog:false'])
    })

    it('reports the close when the dialog fails', async () => {
        await expect(withNativeDialog(async () => {
            throw new Error('denied')
        })).rejects.toThrow('denied')
        expect(calls).toEqual(['window_native_dialog:true', 'window_native_dialog:false'])
    })

    it('still opens the dialog when the host lacks the command', async () => {
        ;(globalThis as any).__TAURI_INTERNALS__.invoke = async () => {
            throw new Error('unknown command')
        }
        expect(await withNativeDialog(async () => 1)).toBe(1)
    })
})
