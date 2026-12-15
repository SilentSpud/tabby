import { describe, expect, it } from 'vitest'
import { REPORTED_PROGRESS_TIMEOUT, ReportedProgress, outputProgress } from './terminalProgress'

describe('outputProgress', () => {
    it('reads a percentage from output', () => {
        expect(outputProgress('Downloading 42%', false)).toBe(42)
        expect(outputProgress('[12.5%] building', false)).toBe(12.5)
        expect(outputProgress('100%\r\n', false)).toBe(100)
    })

    it('clears the progress without a percentage, or in the alternate screen', () => {
        expect(outputProgress('hello', false)).toBeNull()
        expect(outputProgress('42%', true)).toBeNull()
        expect(outputProgress('1042', false)).toBeNull()
    })

    it('leaves the progress alone for a percentage out of range', () => {
        expect(outputProgress('0%', false)).toBeUndefined()
        expect(outputProgress('150%', false)).toBeUndefined()
    })
})

describe('ReportedProgress', () => {
    it('holds off output-based detection while a report is fresh', () => {
        let now = 100_000
        const progress = new ReportedProgress(() => now)
        expect(progress.detectingFromOutput).toBe(true)
        progress.reported({ value: 50 })
        expect(progress.detectingFromOutput).toBe(false)
        now += REPORTED_PROGRESS_TIMEOUT + 1
        expect(progress.detectingFromOutput).toBe(true)
        progress.reported({ value: 50 })
        progress.reported(null)
        expect(progress.detectingFromOutput).toBe(true)
    })
})
