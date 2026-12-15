/** Progress reported via OSC 9;4 is removed if the program doesn't update it for this long */
export const REPORTED_PROGRESS_TIMEOUT = 15000

/**
 * The progress a percentage in output suggests: a number to show, null to clear it, or
 * undefined to leave it be (a percentage out of range)
 */
export function outputProgress (data: string, alternateScreen: boolean): number|null|undefined {
    const percentageMatch = /(^|[^\d])(\d+(\.\d+)?)%([^\d]|$)/.exec(data)
    if (!alternateScreen && percentageMatch) {
        const percentage = percentageMatch[3] ? parseFloat(percentageMatch[2]) : parseInt(percentageMatch[2])
        return percentage > 0 && percentage <= 100 ? percentage : undefined
    }
    return null
}

/** When the program last reported progress via OSC 9;4, which takes over from output-based detection */
export class ReportedProgress {
    private reportedAt = 0

    constructor (private now: () => number = Date.now) { }

    get detectingFromOutput (): boolean {
        return this.now() - this.reportedAt > REPORTED_PROGRESS_TIMEOUT
    }

    reported (progress: unknown): void {
        this.reportedAt = progress ? this.now() : 0
    }
}
