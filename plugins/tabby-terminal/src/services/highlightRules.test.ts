import { describe, expect, it } from 'vitest'
import { AsyncSubject, Subject } from 'rxjs'
import * as yaml from 'js-yaml'
import { HighlightRulesService } from './highlightRules.service'

/** A start of the service over `files`, with a config whose first `failingSaves` saves fail */
function start (files: Map<string, string>, legacy: unknown[], failingSaves = 0) {
    const ready = new AsyncSubject<boolean>()
    ready.next(true)
    ready.complete()
    let saves = 0
    const config = {
        ready$: ready,
        changed$: new Subject<void>(),
        store: { terminal: { highlight: { rules: legacy } } },
        save: async () => {
            if (saves++ < failingSaves) {
                throw new Error('disk full')
            }
        },
    }
    const log = { create: () => ({ info: () => null, warn: () => null, error: () => null, debug: () => null }) }
    const backend = {
        config: { dir: async () => '/cfg' },
        fs: {
            exists: async (path: string) => files.has(path),
            readTextFile: async (path: string) => files.get(path)!,
            writeFile: async (path: string, text: string) => { files.set(path, text) },
            mkdir: async () => null,
        },
    }
    return { service: new HighlightRulesService(config as any, log as any, backend as any), config }
}

describe('HighlightRulesService', () => {
    it('moves invalid rules out of the config once, even when saving the config failed', async () => {
        const invalid = { type: 'bogus', pattern: 'x' }
        const files = new Map<string, string>()
        await expect(start(files, [invalid], 1).service.ready).rejects.toThrow('disk full')

        // The config on disk still has them, so the next start moves them again
        const { service, config } = start(files, [invalid])
        await service.ready
        expect(config.store.terminal.highlight.rules).toEqual([])
        const doc = yaml.load([...files.values()][0]) as any
        expect((doc.rules ?? doc).filter((r: any) => r.type === 'bogus')).toHaveLength(1)
    })
})
