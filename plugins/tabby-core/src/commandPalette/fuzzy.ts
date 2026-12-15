export interface FuzzyMatch {
    score: number
    /** Indices of the matched characters in the text, ascending */
    positions: number[]
}

export interface HighlightSegment {
    text: string
    match: boolean
}

const SEPARATORS = ' -_:/\\.,()[]@>'

// fzf's weights: a match is worth 16, word starts add half that, gaps cost a little
const MATCH = 16
const BOUNDARY_BONUS = 8
const START_BONUS = 10
const CAMEL_BONUS = 7
const CONSECUTIVE_BONUS = 4
const FIRST_QUERY_CHAR_MULTIPLIER = 2
const GAP_START_PENALTY = 3
const GAP_EXTENSION_PENALTY = 1

function boundaryBonus (text: string, index: number): number {
    if (index === 0) {
        return START_BONUS
    }
    const previous = text[index - 1]
    const current = text[index]
    if (SEPARATORS.includes(previous)) {
        return BOUNDARY_BONUS
    }
    // camelCase humps and letter-digit transitions
    if (previous.toLowerCase() === previous && current.toLowerCase() !== current || /\d/.test(current) && !/\d/.test(previous)) {
        return CAMEL_BONUS
    }
    return 0
}

/**
 * Matches `query` as a case-insensitive subsequence of `text`, preferring word starts and
 * runs of consecutive characters (fzf's scheme, simplified). Null when it isn't one.
 */
export function fuzzyMatch (query: string, text: string): FuzzyMatch|null {
    const q = query.toLowerCase()
    const t = text.toLowerCase()
    const m = q.length
    const n = t.length
    if (!m) {
        return { score: 0, positions: [] }
    }
    if (m > n) {
        return null
    }
    // Cheap rejection before the quadratic part
    for (let i = 0, j = 0; i < m; i++, j++) {
        j = t.indexOf(q[i], j)
        if (j < 0) {
            return null
        }
    }

    // best[i][j]: best score with query[i] matched at text[j], from[i][j] where query[i - 1] went,
    // carry[i][j] the bonus of the run of consecutive matches ending there
    const best: Float64Array[] = []
    const from: Int32Array[] = []
    const carry: Float64Array[] = []
    for (let i = 0; i < m; i++) {
        const row = new Float64Array(n).fill(-Infinity)
        const back = new Int32Array(n).fill(-1)
        const runs = new Float64Array(n)
        for (let j = i; j < n; j++) {
            if (t[j] !== q[i]) {
                continue
            }
            const bonus = boundaryBonus(text, j)
            if (i === 0) {
                row[j] = MATCH + bonus * FIRST_QUERY_CHAR_MULTIPLIER
                runs[j] = bonus
                continue
            }
            const previous = best[i - 1]
            for (let k = i - 1; k < j; k++) {
                if (previous[k] === -Infinity) {
                    continue
                }
                let score: number
                let run: number
                if (k === j - 1) {
                    // A run keeps the bonus of the word start it began at
                    run = bonus >= BOUNDARY_BONUS && bonus > carry[i - 1][k] ? bonus : carry[i - 1][k]
                    score = previous[k] + MATCH + Math.max(bonus, run, CONSECUTIVE_BONUS)
                } else {
                    run = bonus
                    score = previous[k] + MATCH + bonus - GAP_START_PENALTY - (j - k - 2) * GAP_EXTENSION_PENALTY
                }
                if (score > row[j]) {
                    row[j] = score
                    back[j] = k
                    runs[j] = run
                }
            }
        }
        best.push(row)
        from.push(back)
        carry.push(runs)
    }

    let end = -1
    for (let j = 0; j < n; j++) {
        if (best[m - 1][j] > (end < 0 ? -Infinity : best[m - 1][end])) {
            end = j
        }
    }
    if (end < 0) {
        return null
    }
    const positions = new Array<number>(m)
    for (let i = m - 1, j = end; i >= 0; i--) {
        positions[i] = j
        j = from[i][j]
    }
    // Shorter texts win ties: "Settings" over "Settings: Hotkeys" for "set"
    return { score: best[m - 1][end] - n * 0.01, positions }
}

/** Splits `text` into runs of matched and unmatched characters */
export function highlightSegments (text: string, positions: readonly number[]): HighlightSegment[] {
    const matched = new Set(positions)
    const segments: HighlightSegment[] = []
    for (let i = 0; i < text.length; i++) {
        const match = matched.has(i)
        const last = segments[segments.length - 1]
        if (last && last.match === match) {
            last.text += text[i]
        } else {
            segments.push({ text: text[i], match })
        }
    }
    return segments
}
