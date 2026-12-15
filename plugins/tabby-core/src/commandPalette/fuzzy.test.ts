import { describe, expect, it } from 'vitest'
import { fuzzyMatch, highlightSegments } from './fuzzy'

const rank = (query: string, texts: string[]) => texts
    .map(text => ({ text, match: fuzzyMatch(query, text) }))
    .filter(x => x.match)
    .sort((a, b) => b.match!.score - a.match!.score)
    .map(x => x.text)

describe('fuzzyMatch', () => {
    it('matches subsequences case-insensitively and rejects the rest', () => {
        expect(fuzzyMatch('nt', 'New tab')?.positions).toEqual([0, 4])
        expect(fuzzyMatch('NEW', 'new tab')?.positions).toEqual([0, 1, 2])
        expect(fuzzyMatch('xyz', 'New tab')).toBeNull()
        expect(fuzzyMatch('tabs', 'tab')).toBeNull()
        expect(fuzzyMatch('ba', 'ab')).toBeNull()
    })

    it('matches everything with an empty query', () => {
        expect(fuzzyMatch('', 'anything')).toEqual({ score: 0, positions: [] })
    })

    it('prefers word starts over letters inside words', () => {
        // "s t" at the word starts, not the "st" in "first"
        expect(fuzzyMatch('st', 'first Split tab')?.positions).toEqual([6, 12])
        expect(fuzzyMatch('ct', 'Close tab')?.positions).toEqual([0, 6])
    })

    it('prefers runs of consecutive letters', () => {
        expect(fuzzyMatch('tab', 'to a tab')?.positions).toEqual([5, 6, 7])
    })

    it('treats camelCase humps as word starts', () => {
        expect(fuzzyMatch('sp', 'showProfiles')?.positions).toEqual([0, 4])
    })

    it('ranks prefix, word start and tight matches first', () => {
        expect(rank('set', ['Reset zoom', 'Settings', 'Select all', 'Settings: Hotkeys']).slice(0, 2)).toEqual(['Settings', 'Settings: Hotkeys'])
        expect(rank('split', ['Split right', 'Explode split tab', 'Spl it'])[0]).toBe('Split right')
        expect(rank('ct', ['Connect', 'Close tab', 'Copy text']).at(-1)).toBe('Connect')
    })
})

// The previous O(m·n²) matcher, to check the scores and positions stay the same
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
function referenceMatch (query: string, text: string): { score: number, positions: number[] }|null {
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

describe('fuzzyMatch against the previous matcher', () => {
    it('gives the same score and positions on random texts', () => {
        let seed = 42
        const random = (n: number) => {
            seed = (seed * 1103515245 + 12345) % 2147483648
            return seed % n
        }
        const alphabet = 'aAbBc -_.1'
        const word = (length: number) => Array.from({ length }, () => alphabet[random(alphabet.length)]).join('')
        let matched = 0
        for (let round = 0; round < 3000; round++) {
            const text = word(random(30))
            const query = word(1 + random(5))
            const expected = referenceMatch(query, text)
            expect(fuzzyMatch(query, text), `${query} in ${text}`).toEqual(expected)
            matched += expected ? 1 : 0
        }
        expect(matched).toBeGreaterThan(300)
    })
})

describe('highlightSegments', () => {
    it('splits a label into matched and unmatched runs', () => {
        expect(highlightSegments('New tab', [0, 1, 4])).toEqual([
            { text: 'Ne', match: true },
            { text: 'w ', match: false },
            { text: 't', match: true },
            { text: 'ab', match: false },
        ])
        expect(highlightSegments('abc', [])).toEqual([{ text: 'abc', match: false }])
        expect(highlightSegments('', [])).toEqual([])
    })
})
