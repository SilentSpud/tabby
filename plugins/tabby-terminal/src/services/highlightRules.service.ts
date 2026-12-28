import { Observable, Subject, lastValueFrom } from 'rxjs'
import { Backend, ConfigService, _, Inject, Injectable, LogService, Logger, Optional, Version } from 'tabby-core'
import { AnyHighlightRule } from '../features/highlight/rules'
import {
    HIGHLIGHT_RULES_FILE, RuleProblem, isRuleProblem, RulesDocumentError, joinConfigPath, mergeRules, parseRulesDocument, serializeRules, validateRule,
} from '../features/highlight/storage'

const CHANNEL_NAME = 'tabby-highlight-rules'

/**
 * Highlighting rules, kept in `highlighting.yaml` in the config directory so they can be shared
 * on their own. Where there is no filesystem (Tabby Web, the browser build) they stay in the
 * config under `terminal.highlight.rules`. Rules found in the config next to a rules file are
 * moved into it.
 */
@Injectable({ providedIn: 'root' })
export class HighlightRulesService {
    /** Resolves once the rules are loaded and any rules in the config were moved */
    readonly ready: Promise<void>

    private mode: 'pending'|'file'|'config' = 'pending'
    private path: string|null = null
    private fileRules: AnyHighlightRule[] = []
    /** Entries of the file that aren't valid rules; written back as they were */
    private unparsed: unknown[] = []
    private lastText: string|null = null
    private problem: RuleProblem|null = null
    private version = new Version('highlightRules')
    private changed = new Subject<void>()
    private queue = Promise.resolve()
    private logger: Logger

    constructor (
        private config: ConfigService,
        log: LogService,
        @Optional() @Inject(Backend) private backend: Backend|null,
    ) {
        this.logger = log.create('highlightRules')
        this.ready = this.init()
    }

    /** Fires after the rules change, here or in another window */
    get changed$ (): Observable<void> { return this.changed }

    /** The rules in priority order. Edit them in place, then call {@link save} (reactive) */
    get rules (): AnyHighlightRule[] {
        this.version.track()
        if (this.mode === 'file') {
            return this.fileRules
        }
        return this.config.store?.terminal?.highlight?.rules ?? []
    }

    /** The rules file, or null where the rules are kept in the config (reactive) */
    get filePath (): string|null {
        this.version.track()
        return this.path
    }

    /** Why the rules file couldn't be read; saving is refused until it is fixed (reactive) */
    get loadProblem (): RuleProblem|null {
        this.version.track()
        return this.problem
    }

    /** Replaces the whole list */
    async setRules (rules: AnyHighlightRule[]): Promise<void> {
        await this.ready
        if (this.mode === 'file') {
            this.fileRules = rules
        } else {
            this.config.store.terminal.highlight.rules = rules
        }
        await this.save()
    }

    /** The rules for config sync; `null` where they already live in the config */
    async exportForSync (): Promise<unknown[]|null> {
        await this.ready
        if (this.mode !== 'file' || this.problem) {
            return null
        }
        return JSON.parse(JSON.stringify([...this.fileRules, ...this.unparsed]))
    }

    /** Replaces the rules with a synced copy; entries that aren't valid rules are kept as they are */
    async importFromSync (raw: unknown): Promise<void> {
        await this.ready
        if (this.mode !== 'file' || !Array.isArray(raw)) {
            return
        }
        await this.enqueue(async () => {
            const rules: AnyHighlightRule[] = []
            const invalid: unknown[] = []
            for (const item of raw) {
                const rule = validateRule(item)
                if (isRuleProblem(rule)) {
                    invalid.push(item)
                } else {
                    rules.push(rule)
                }
            }
            // A file that wouldn't parse is replaced: the synced copy is the user's own rules
            this.problem = null
            this.fileRules = rules
            this.unparsed = invalid
            await this.writeFile()
        })
    }

    /** Writes the rules to where they are stored: the rules file, or the config where there is no filesystem. */
    async save (): Promise<void> {
        await this.ready
        if (this.mode === 'config') {
            this.version.bump()
            await this.config.save()
            return
        }
        await this.enqueue(() => this.writeFile())
    }

    private enqueue (fn: () => Promise<void>): Promise<void> {
        const result = this.queue.then(fn)
        this.queue = result.catch(() => undefined)
        return result
    }

    private async init () {
        await lastValueFrom(this.config.ready$)
        let dir: string|null = null
        try {
            dir = await this.backend?.config.dir() ?? null
        } catch {
            // Tabby Web and the browser build have no config directory
        }
        if (!dir) {
            this.mode = 'config'
            this.config.changed$.subscribe(() => this.notify())
            this.notify()
            return
        }
        this.path = joinConfigPath(dir, HIGHLIGHT_RULES_FILE)
        this.mode = 'file'
        await this.enqueue(() => this.reload())
        await this.enqueue(() => this.migrateFromConfig())
        // A config restored from a backup or synced from elsewhere can bring rules back
        this.config.changed$.subscribe(() => {
            this.enqueue(() => this.migrateFromConfig()).catch(error => this.logger.error('Could not move the highlighting rules out of the config:', error))
        })
        // The file may have been edited by hand or replaced with a shared one
        window.addEventListener('focus', () => {
            this.enqueue(() => this.reload()).catch(() => null)
        })
        if (typeof BroadcastChannel !== 'undefined') {
            const channel = new BroadcastChannel(CHANNEL_NAME)
            channel.onmessage = () => {
                this.enqueue(() => this.reload()).catch(() => null)
            }
            this.broadcast = () => channel.postMessage('changed')
        }
    }

    private broadcast = () => { }

    private notify () {
        this.version.bump()
        this.changed.next()
    }

    private async reload () {
        const fs = this.backend!.fs
        let text: string|null
        try {
            text = await fs.exists(this.path!) ? await fs.readTextFile(this.path!) : null
        } catch (error: any) {
            this.logger.error('Could not read', this.path, error)
            this.problem = { message: _('Could not read the file: {error}'), params: { error: error?.message ?? String(error) } }
            this.notify()
            return
        }
        if (text === this.lastText && this.lastText !== null) {
            return
        }
        this.lastText = text
        this.problem = null
        if (text === null) {
            this.fileRules = []
            this.unparsed = []
        } else {
            try {
                const parsed = parseRulesDocument(text)
                this.fileRules = parsed.rules
                this.unparsed = parsed.problems.map(p => p.raw)
                for (const p of parsed.problems) {
                    this.logger.warn(`Skipping highlighting rule ${p.index} in ${this.path}: ${p.message}`, p.params ?? '')
                }
            } catch (error) {
                if (!(error instanceof RulesDocumentError)) {
                    throw error
                }
                this.logger.error('Could not parse', this.path, error.problem)
                this.problem = error.problem
                this.fileRules = []
                this.unparsed = []
            }
        }
        this.notify()
    }

    private async writeFile () {
        if (this.problem) {
            throw new Error(`Not overwriting ${this.path}, which could not be read`)
        }
        const text = serializeRules(this.fileRules, this.unparsed)
        const dir = this.path!.slice(0, Math.max(this.path!.lastIndexOf('/'), this.path!.lastIndexOf('\\')))
        await this.backend!.fs.mkdir(dir, { recursive: true })
        await this.backend!.fs.writeFile(this.path!, text)
        this.lastText = text
        this.notify()
        this.broadcast()
    }

    /** Moves `terminal.highlight.rules` into the file; the config keeps them until the file is written and reads back */
    private async migrateFromConfig () {
        const highlight = this.config.store?.terminal?.highlight
        const legacy: unknown = highlight?.rules
        if (this.mode !== 'file' || this.problem || !Array.isArray(legacy) || !legacy.length) {
            return
        }
        const valid: AnyHighlightRule[] = []
        const invalid: unknown[] = []
        for (const raw of legacy) {
            const rule = validateRule(raw)
            if (isRuleProblem(rule)) {
                invalid.push(JSON.parse(JSON.stringify(raw)))
            } else {
                valid.push(rule)
            }
        }
        const merged = mergeRules(this.fileRules, valid, 'exact')
        this.fileRules = merged.rules
        // Already there when a failed config save left the rules behind last time
        const known = new Set(this.unparsed.map(item => JSON.stringify(item)))
        for (const item of invalid) {
            const key = JSON.stringify(item)
            if (!known.has(key)) {
                known.add(key)
                this.unparsed.push(item)
            }
        }
        await this.writeFile()

        const check = parseRulesDocument(await this.backend!.fs.readTextFile(this.path!))
        if (check.rules.length !== this.fileRules.length) {
            throw new Error(`${this.path} did not read back as written`)
        }
        highlight.rules = []
        await this.config.save()
        this.logger.info(`Moved ${legacy.length} highlighting rule(s) from the config to ${this.path}`)
    }
}
