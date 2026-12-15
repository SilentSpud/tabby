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

/** Buffers shared by every match, grown as needed: palette searches run one per item per keystroke */
const scratch = { best: new Float64Array(0), from: new Int32Array(0), carry: new Float64Array(0) }

function reserve (size: number): void {
    if (scratch.best.length < size) {
        const length = Math.max(size, scratch.best.length * 2)
        scratch.best = new Float64Array(length)
        scratch.from = new Int32Array(length)
        scratch.carry = new Float64Array(length)
    }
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
    // Cheap rejection before the O(m·n) part
    for (let i = 0, j = 0; i < m; i++, j++) {
        j = t.indexOf(q[i], j)
        if (j < 0) {
            return null
        }
    }

    // best[i*n + j]: best score with query[i] matched at text[j], from[] where query[i - 1] went,
    // carry[] the bonus of the run of consecutive matches ending there
    reserve(m * n)
    const best = scratch.best, from = scratch.from, carry = scratch.carry
    for (let i = 0; i < m; i++) {
        const row = i * n
        const previous = row - n
        best.fill(-Infinity, row, row + n)
        from.fill(-1, row, row + n)
        carry.fill(0, row, row + n)
        // A gap from k costs (j - k - 2) extensions, so the best start maximizes best[k] + k · extension, kept as j moves
        let gap = -Infinity
        let gapFrom = -1
        for (let j = i; j < n; j++) {
            const k = j - 2
            if (i > 0 && k >= i - 1 && best[previous + k] !== -Infinity && best[previous + k] + k * GAP_EXTENSION_PENALTY > gap) {
                gap = best[previous + k] + k * GAP_EXTENSION_PENALTY
                gapFrom = k
            }
            if (t[j] !== q[i]) {
                continue
            }
            const bonus = boundaryBonus(text, j)
            if (i === 0) {
                best[row + j] = MATCH + bonus * FIRST_QUERY_CHAR_MULTIPLIER
                carry[row + j] = bonus
                continue
            }
            if (gapFrom >= 0) {
                best[row + j] = gap - (j - 2) * GAP_EXTENSION_PENALTY + MATCH + bonus - GAP_START_PENALTY
                from[row + j] = gapFrom
                carry[row + j] = bonus
            }
            const adjacent = best[previous + j - 1]
            if (adjacent !== -Infinity) {
                // A run keeps the bonus of the word start it began at
                const run = bonus >= BOUNDARY_BONUS && bonus > carry[previous + j - 1] ? bonus : carry[previous + j - 1]
                const score = adjacent + MATCH + Math.max(bonus, run, CONSECUTIVE_BONUS)
                if (score > best[row + j]) {
                    best[row + j] = score
                    from[row + j] = j - 1
                    carry[row + j] = run
                }
            }
        }
    }

    const last = (m - 1) * n
    let end = -1
    for (let j = 0; j < n; j++) {
        if (best[last + j] > (end < 0 ? -Infinity : best[last + end])) {
            end = j
        }
    }
    if (end < 0) {
        return null
    }
    const score = best[last + end]
    const positions = new Array<number>(m)
    for (let i = m - 1, j = end; i >= 0; i--) {
        positions[i] = j
        j = from[i * n + j]
    }
    // Shorter texts win ties: "Settings" over "Settings: Hotkeys" for "set"
    return { score: score - n * 0.01, positions }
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
