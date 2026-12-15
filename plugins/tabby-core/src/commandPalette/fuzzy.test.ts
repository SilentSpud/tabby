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
