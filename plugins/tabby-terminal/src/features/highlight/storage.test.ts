import { describe, expect, it } from 'vitest'
import { AsyncSubject, Subject } from 'rxjs'
import { HighlightRulesService } from '../../services/highlightRules.service'
import { HighlightRule } from './rules'
import { RulesDocumentError, joinConfigPath, mergeRules, parseRulesDocument, serializeRules } from './storage'

describe('rules file format', () => {
    it('round-trips rules through YAML', () => {
        const rules: HighlightRule[] = [
            { pattern: '\\bERROR\\b', regex: true, caseSensitive: true, foreground: '#ffffff', background: '#c62828' },
            { pattern: 'ok', foreground: '#00ff00', background: null, enabled: false, profiles: ['ssh:1'] },
        ]
        const text = serializeRules(rules)
        expect(text).toMatch(/^# /)
        expect(parseRulesDocument(text)).toEqual({ rules, problems: [] })
    })

    it('accepts JSON and a bare list', () => {
        expect(parseRulesDocument('{"rules": [{"pattern": "x"}]}').rules).toEqual([{ pattern: 'x' }])
        expect(parseRulesDocument('- pattern: x\n- pattern: y\n').rules).toHaveLength(2)
        expect(parseRulesDocument('').rules).toEqual([])
    })

    it('skips invalid rules and says why', () => {
        const result = parseRulesDocument(JSON.stringify([
            { pattern: 'fine' },
            { pattern: 3 },
            { pattern: 'x', foreground: 'red' },
            { pattern: 'x', regex: 'yes' },
            'nope',
            { type: 'sparkles' },
            { pattern: 'x', profiles: 'all' },
        ]))
        expect(result.rules).toEqual([{ pattern: 'fine' }])
        expect(result.problems.map(p => [p.index, p.message])).toEqual([
            [2, '"pattern" must be text'],
            [3, '"{field}" must be a color like #ff0000'],
            [4, '"{field}" must be true or false'],
            [5, 'A rule must be a mapping of fields'],
            [6, 'Unknown rule type "{type}"'],
            [7, '"profiles" must be a list of profile IDs'],
        ])
        expect(result.problems[0].raw).toEqual({ pattern: 3 })
    })

    it('drops unknown fields', () => {
        expect(parseRulesDocument('- pattern: x\n  evil: true\n').rules).toEqual([{ pattern: 'x' }])
    })

    it('rejects documents that aren\'t rule lists', () => {
        expect(() => parseRulesDocument('rules: 3')).toThrow(RulesDocumentError)
        expect(() => parseRulesDocument('"just text"')).toThrow(RulesDocumentError)
        expect(() => parseRulesDocument('rules: [')).toThrow(RulesDocumentError)
        expect(() => parseRulesDocument('version: 99\nrules: []')).toThrow(RulesDocumentError)
    })

    it('merges without duplicates', () => {
        const existing: HighlightRule[] = [{ pattern: 'a', background: '#ff0000' }]
        const result = mergeRules(existing, [
            { pattern: 'a', background: '#0000ff' },
            { pattern: 'a', regex: true },
            { pattern: 'b' },
            { pattern: 'b' },
        ])
        expect(result.added).toEqual([{ pattern: 'a', regex: true }, { pattern: 'b' }])
        expect(result.duplicates).toHaveLength(2)
        expect(result.rules).toHaveLength(3)
        // Exact: only identical rules are dropped
        expect(mergeRules(existing, [{ pattern: 'a', background: '#0000ff' }], 'exact').added).toHaveLength(1)
        const replaced = mergeRules([...existing, { pattern: 'z' }], [{ pattern: 'a', background: '#0000ff' }, { pattern: 'c' }], 'replace')
        expect(replaced.rules).toEqual([{ pattern: 'a', background: '#0000ff' }, { pattern: 'z' }, { pattern: 'c' }])
        expect(replaced.duplicates).toHaveLength(1)
    })

    it('joins paths with the directory\'s separator', () => {
        expect(joinConfigPath('C:\\Users\\me\\tabby', 'h.yaml')).toBe('C:\\Users\\me\\tabby\\h.yaml')
        expect(joinConfigPath('/home/me/.config/tabby/', 'h.yaml')).toBe('/home/me/.config/tabby/h.yaml')
    })
})

function fakes (files: Record<string, string>, configRules: unknown[]|undefined, hasDir = true) {
    const ready = new AsyncSubject<boolean>()
    ready.next(true)
    ready.complete()
    const changed = new Subject<void>()
    const store = { terminal: { highlight: { enabled: true, rules: configRules } } }
    const config = {
        ready$: ready,
        changed$: changed,
        store,
        saves: 0,
        async save () {
            this.saves++
            changed.next()
        },
    }
    const backend = {
        config: { dir: async () => {
            if (!hasDir) {
                throw new Error('not supported')
            }
            return '/cfg'
        } },
        fs: {
            exists: async (p: string) => p in files,
            readTextFile: async (p: string) => {
                if (!(p in files)) {
                    throw new Error('ENOENT')
                }
                return files[p]
            },
            writeFile: async (p: string, data: string) => { files[p] = data },
            mkdir: async () => undefined,
        },
    }
    const log = { create: () => ({ info: () => null, warn: () => null, error: () => null }) }
    const service = new HighlightRulesService(config as any, log as any, backend as any)
    return { service, config, files }
}

describe('HighlightRulesService', () => {
    const PATH = '/cfg/highlighting.yaml'

    it('moves rules from the config into the file, keeping the file\'s own', async () => {
        const { service, config, files } = fakes(
            { [PATH]: serializeRules([{ pattern: 'from-file' }]) },
            [{ pattern: 'from-config', background: '#ff0000' }, { pattern: 'from-file' }, { bogus: 1 }],
        )
        await service.ready
        expect(service.rules.map(r => (r as HighlightRule).pattern)).toEqual(['from-file', 'from-config'])
        expect(config.store.terminal.highlight.rules).toEqual([])
        expect(config.saves).toBe(1)
        const onDisk = parseRulesDocument(files[PATH])
        expect(onDisk.rules.map(r => (r as HighlightRule).pattern)).toEqual(['from-file', 'from-config'])
        // Not a valid rule, but not lost either
        expect(onDisk.problems.map(p => p.raw)).toEqual([{ bogus: 1 }])
    })

    it('creates the file from the config on first load', async () => {
        const { service, files } = fakes({}, [{ pattern: 'x', background: '#ff0000' }])
        await service.ready
        expect(service.filePath).toBe(PATH)
        expect(parseRulesDocument(files[PATH]).rules).toEqual([{ pattern: 'x', background: '#ff0000' }])
    })

    it('saves edits to the file', async () => {
        const { service, files } = fakes({}, [])
        await service.ready
        expect(files[PATH]).toBeUndefined()
        service.rules.push({ pattern: 'new' })
        await service.save()
        expect(parseRulesDocument(files[PATH]).rules).toEqual([{ pattern: 'new' }])
    })

    it('moves rules that reappear in the config later', async () => {
        const { service, config } = fakes({}, [])
        await service.ready
        config.store.terminal.highlight.rules = [{ pattern: 'synced' }]
        config.changed$.next()
        await service.save()
        expect(service.rules.map(r => (r as HighlightRule).pattern)).toEqual(['synced'])
        expect(config.store.terminal.highlight.rules).toEqual([])
    })

    it('leaves a broken file and the config alone', async () => {
        const broken = 'rules: [\n'
        const { service, config, files } = fakes({ [PATH]: broken }, [{ pattern: 'kept' }])
        await service.ready
        expect(service.loadProblem?.message).toBe('Not valid YAML or JSON: {error}')
        expect(config.store.terminal.highlight.rules).toEqual([{ pattern: 'kept' }])
        await expect(service.save()).rejects.toThrow()
        expect(files[PATH]).toBe(broken)
    })

    it('keeps the rules in the config where there is no config directory', async () => {
        const { service, config, files } = fakes({}, [{ pattern: 'web' }], false)
        await service.ready
        expect(service.filePath).toBeNull()
        expect(service.rules).toBe(config.store.terminal.highlight.rules)
        service.rules.push({ pattern: 'more' })
        await service.save()
        expect(config.saves).toBe(1)
        expect(Object.keys(files)).toEqual([])
    })

    it('hands its rules to config sync and takes a synced copy', async () => {
        const { service, files } = fakes({ [PATH]: serializeRules([{ pattern: 'here' }]) }, [])
        await service.ready
        expect(await service.exportForSync()).toEqual([{ pattern: 'here' }])
        await service.importFromSync([{ pattern: 'synced' }, { bogus: 1 }])
        expect(service.rules).toEqual([{ pattern: 'synced' }])
        const onDisk = parseRulesDocument(files[PATH])
        expect(onDisk.rules).toEqual([{ pattern: 'synced' }])
        expect(onDisk.problems.map(p => p.raw)).toEqual([{ bogus: 1 }])
    })

    it('leaves config sync to the config where the rules live in it', async () => {
        const { service } = fakes({}, [{ pattern: 'web' }], false)
        await service.ready
        expect(await service.exportForSync()).toBeNull()
    })
})
