import { describe, expect, it } from 'vitest'
import { around, loadTranslations, tr } from './i18n'
import en from './locales/en.json'
import {
    defaultConfig, gatewayUpdate, joinProfileOptions, limitText, newTemporary, resolveVersion, shortTime, splitProfileOptions, temporaryCopy,
} from './logic'

const cfg = (id: number, version: string | null = null) =>
    ({ id, name: `c${id}`, last_used_with_version: version, created_at: '', modified_at: '' })
const ver = (version: string) => ({ version, plugins: [] })

describe('configs and versions', () => {
    it('F1: keeps the missing version when falling back', () => {
        const versions = [ver('1.0.200'), ver('1.0.100')]
        expect(resolveVersion(cfg(1, '1.0.50'), versions)).toEqual({ version: versions[0], missing: '1.0.50' })
        expect(resolveVersion(cfg(1, '1.0.100'), versions)).toEqual({ version: versions[1], missing: null })
        // A config never run has nothing to warn about
        expect(resolveVersion(cfg(1), versions).missing).toBeNull()
        expect(resolveVersion(cfg(1, ''), versions).missing).toBeNull()
        expect(resolveVersion(undefined, versions)).toEqual({ version: null, missing: null })
    })

    it('F4: a default config needs no configs', () => {
        expect(defaultConfig([], 3)).toBeNull()
        expect(defaultConfig([cfg(1), cfg(2)], 2)).toBe(2)
        expect(defaultConfig([cfg(1), cfg(2)], 9)).toBe(1)
    })

    it('F10: a temporary copy gets its own id and name', () => {
        const first = newTemporary([], '1.0.0')
        expect([first.id, first.name]).toEqual([-1, 'Temporary config'])
        const copy = temporaryCopy(first, [first])
        expect(copy).toMatchObject({ id: -2, name: 'Temporary config (copy)', last_used_with_version: '1.0.0' })
        const third = newTemporary([first, copy], null)
        expect([third.id, third.name]).toEqual([-3, 'Temporary config 3'])
    })
})

describe('forms', () => {
    it('F9: turning the gateway off clears both fields', () => {
        const off = { custom_connection_gateway: null, custom_connection_gateway_token: null }
        expect(gatewayUpdate(false, 'wss://gw', 'secret')).toEqual(off)
        expect(gatewayUpdate(true, '  ', 'secret')).toEqual(off)
        expect(gatewayUpdate(true, ' wss://gw ', '')).toEqual({ ...off, custom_connection_gateway: 'wss://gw' })
    })

    it('keeps profile options through the form', () => {
        const options = { host: 'h', port: 2222, jumpHost: 'shared:3' }
        const form = splitProfileOptions('ssh', options)
        expect(form).toMatchObject({ host: 'h', port: '2222', user: '' })
        expect(form.more).toContain('shared:3')
        expect(form.more).not.toContain('2222')
        expect(joinProfileOptions('ssh', form)).toEqual(options)
        // Changing the type keeps only the fields it has
        expect(joinProfileOptions('telnet', { ...form, user: 'ops', more: '' })).toEqual({ host: 'h', port: 2222 })
        for (const bad of [{ port: '0' }, { port: 'ssh' }, { port: '65536' }, { more: '[]' }, { more: '{' }]) {
            expect(() => joinProfileOptions('ssh', { ...form, more: '', ...bad }), JSON.stringify(bad)).toThrow()
        }
    })

    it('formats limits and times', () => {
        expect([limitText(1), limitText(3), limitText(null)]).toEqual(['1 connection', '3 connections', 'unlimited connections'])
        expect(shortTime('2026-11-02T09:14:00.000000Z')).toBe('2026-11-02 09:14')
    })
})

describe('translations', () => {
    const files = import.meta.glob<{ default: object }>('./locales/*.json', { eager: true })
    const flatten = (tree: object, prefix = ''): [string, string][] => Object.entries(tree).flatMap(([key, value]) =>
        typeof value === 'string' ? [[prefix + key, value] as [string, string]] : flatten(value, `${prefix}${key}.`))
    const marks = (text: string) => [...new Set(text.match(/%\{\w+\}/g))].sort()

    it('only translate English keys, with the same placeholders', () => {
        const english = new Map(flatten(en))
        expect(Object.keys(files).length).toBeGreaterThan(20)
        for (const [file, { default: tree }] of Object.entries(files)) {
            for (const [key, text] of flatten(tree)) {
                expect(english.has(key), `${file}: ${key} is not in en.json`).toBe(true)
                expect(marks(text), `${file}: ${key}`).toEqual(marks(english.get(key)!))
            }
        }
    })

    it('fall back to English', async () => {
        await loadTranslations('de-DE')
        expect(tr('main.settings')).toBe('Einstellungen')
        expect(tr('main.manage_configs')).toBe('Manage configs')
        await loadTranslations('en-US')
        expect(tr('main.settings')).toBe('Settings')
        expect(around('config.delete_confirm', 'name')).toEqual(['Delete ', '? This cannot be undone.'])
    })
})
