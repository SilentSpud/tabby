import { describe, expect, it } from 'vitest'
import { cleanStatusText, summarizeProgramStatus } from './programStatus'

const describeState = (s: string) => s

describe('summarizeProgramStatus', () => {
    it('shows nothing for no records or idle ones', () => {
        expect(summarizeProgramStatus([], describeState)).toBeNull()
        expect(summarizeProgramStatus([{ id: '', state: 'idle' }], describeState)).toBeNull()
    })

    it('picks the most urgent record, the latest among equals', () => {
        const status = summarizeProgramStatus([
            { id: '', state: 'working', effectiveApp: 'build' },
            { id: 'a', state: 'blocked', kind: 'question', effectiveApp: 'agent', title: 'Overwrite?' },
            { id: 'b', state: 'error', effectiveApp: 'tests' },
        ], describeState)
        expect(status).toEqual({ state: 'blocked', label: 'blocked - agent - Overwrite?' })
        expect(summarizeProgramStatus([
            { id: 'a', state: 'working', title: 'first' },
            { id: 'b', state: 'working', title: 'second', progress: 40 },
        ], describeState)).toEqual({ state: 'working', label: 'working - second (40%)' })
    })

    it('strips direction overrides and invisible formatting from program text', () => {
        expect(cleanStatusText('safe‮txt.exe​  name')).toBe('safetxt.exe name')
    })
})
