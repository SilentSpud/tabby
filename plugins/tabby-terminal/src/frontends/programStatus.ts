import type { IProgramStatusRecord } from '@xterm/addon-program-status'
import type { TabStatus } from 'tabby-core'

/** The most urgent wins: a blocked subtask matters more than its parent working */
const URGENCY: Record<TabStatus['state'], number> = { blocked: 4, error: 3, working: 2, done: 1 }

const MAX_LABEL = 200

/** Text from the program, minus direction overrides and invisible formatting that could disguise it */
export function cleanStatusText (text: string): string {
    return text.replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim()
}

/** One status for the tab from the OSC 7501 records; null when nothing is shown (idle or none) */
export function summarizeProgramStatus (records: ReadonlyArray<IProgramStatusRecord>, describe: (state: TabStatus['state']) => string): TabStatus|null {
    let best: IProgramStatusRecord|null = null
    for (const record of records) {
        if (record.state === 'idle') {
            continue
        }
        // Records run oldest to newest, so the latest of equal urgency wins
        if (!best || URGENCY[record.state] >= URGENCY[best.state as TabStatus['state']]) {
            best = record
        }
    }
    if (!best) {
        return null
    }
    const state = best.state as TabStatus['state']
    const parts = [best.effectiveApp, best.title, best.message].map(x => cleanStatusText(x ?? '')).filter(x => x)
    let label = [describe(state), ...parts].join(' - ')
    if (best.progress != null && (state === 'working' || state === 'blocked')) {
        label += ` (${best.progress}%)`
    }
    if (label.length > MAX_LABEL) {
        label = label.slice(0, MAX_LABEL - 1) + '…'
    }
    return { state, label }
}
