import { describe, expect, it, vi } from 'vitest'
import * as yaml from 'js-yaml'
import { encryptedConfigEnvelope, pickShellSettings, SHELL_SETTING_PATHS } from './shellSettings'
import { ConfigService } from './config.service'
import { effectiveFrame } from '../api/hostWindow'
import { Platform } from '../api/hostApp'

const decrypted = {
    version: 8,
    appearance: { frame: 'native', dock: 'top', dockFill: 0.6, fontSize: 12, tabsLocation: 'left' },
    hideTray: true,
    electronFlags: [['force_high_performance_gpu']],
    hacks: { disableGPU: false, globalHotkey: false, disableVibrancyWhileDragging: true },
    language: 'de-DE',
    terminal: { identification: 'wt', font: 'Mono' },
    profiles: [{ type: 'ssh', options: { host: 'secret.example', password: 'hunter2' } }],
    vault: { contents: 'opaque' },
    encrypted: true,
    configSync: { token: 'sync-token' },
}

describe('pickShellSettings', () => {
    it('copies only the settings the app shell reads', () => {
        expect(pickShellSettings(decrypted)).toEqual({
            appearance: { frame: 'native', dock: 'top', dockFill: 0.6 },
            hideTray: true,
            electronFlags: [['force_high_performance_gpu']],
            hacks: { disableGPU: false, globalHotkey: false },
            language: 'de-DE',
            terminal: { identification: 'wt' },
        })
    })

    it('leaves out unset keys and tolerates odd shapes', () => {
        expect(pickShellSettings({})).toEqual({})
        expect(pickShellSettings(null)).toEqual({})
        expect(pickShellSettings({ appearance: null, hacks: 'x', language: null })).toEqual({})
    })

    it('returns copies, not references into the store', () => {
        const store = { electronFlags: [['a']] }
        const picked = pickShellSettings(store)
        picked.electronFlags[0].push('b')
        expect(store.electronFlags).toEqual([['a']])
    })
})

describe('encryptedConfigEnvelope', () => {
    it('is the vault, the sync settings and the plaintext shell settings, nothing else', () => {
        const envelope = encryptedConfigEnvelope({ contents: 'new' }, { token: 't' }, decrypted)
        expect(envelope).toEqual({
            ...pickShellSettings(decrypted),
            vault: { contents: 'new' },
            encrypted: true,
            configSync: { token: 't' },
        })
        const text = yaml.dump(envelope)
        expect(text).not.toContain('hunter2')
        expect(text).not.toContain('secret.example')
        expect(text).not.toContain('fontSize')
    })
})

/** A ConfigService with only what `maybeEncryptConfig` and `refreshShellSettings` touch */
function configService (saved: string[]) {
    const service = Object.create(ConfigService.prototype)
    service.platform = { saveConfig: vi.fn(async (text: string) => { saved.push(text) }) }
    service.vault = {
        load: async () => ({ config: {} }),
        encrypt: async (vault: any) => ({ encryptedFrom: Object.keys(vault.config).sort() }),
    }
    return service
}

describe('ConfigService and encrypted configs', () => {
    it('writes the shell settings in plaintext next to the vault', async () => {
        const service = configService([])
        const result = await service.maybeEncryptConfig(structuredClone(decrypted))
        expect(result.encrypted).toBe(true)
        expect(result.configSync).toEqual({ token: 'sync-token' })
        expect(result.appearance).toEqual({ frame: 'native', dock: 'top', dockFill: 0.6 })
        expect(result.hideTray).toBe(true)
        expect(result.profiles).toBeUndefined()
        // The vault still holds the whole config
        expect(result.vault.encryptedFrom).toContain('profiles')
        expect(result.vault.encryptedFrom).toContain('appearance')
    })

    it('leaves plain configs alone', async () => {
        const service = configService([])
        const plain = { appearance: { frame: 'native' } }
        expect(await service.maybeEncryptConfig(plain)).toBe(plain)
    })

    it('rewrites an encrypted config whose plaintext copy is missing, keeping the vault', async () => {
        const saved: string[] = []
        const service = configService(saved)
        const onDisk = { vault: { contents: 'opaque' }, encrypted: true, configSync: { token: 'sync-token' } }
        await service.refreshShellSettings(onDisk, decrypted)
        expect(saved).toHaveLength(1)
        expect(yaml.load(saved[0])).toEqual(encryptedConfigEnvelope(onDisk.vault, onDisk.configSync, decrypted))
    })

    it('does not rewrite a current copy, a plain config or an erased one', async () => {
        const saved: string[] = []
        const service = configService(saved)
        const onDisk = encryptedConfigEnvelope({ contents: 'opaque' }, undefined, decrypted)
        await service.refreshShellSettings(onDisk, decrypted)
        await service.refreshShellSettings({ appearance: {} }, { appearance: {} })
        // "Erase config" after a failed decryption returns {}
        await service.refreshShellSettings({ vault: {}, encrypted: true }, {})
        expect(saved).toEqual([])
    })

    it('a failed rewrite does not stop the config from loading', async () => {
        const service = configService([])
        service.platform.saveConfig = vi.fn(async () => { throw new Error('read-only') })
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => null)
        await expect(service.refreshShellSettings({ vault: {}, encrypted: true }, decrypted)).resolves.toBeUndefined()
        expect(warn).toHaveBeenCalled()
        warn.mockRestore()
    })
})

describe('effectiveFrame', () => {
    it('lays out a frameless window as thin on Windows and Linux', () => {
        expect(effectiveFrame('native', Platform.Windows, false)).toBe('thin')
        expect(effectiveFrame('native', Platform.Linux, false)).toBe('thin')
    })

    it('otherwise follows the config', () => {
        expect(effectiveFrame('native', Platform.Windows, true)).toBe('native')
        expect(effectiveFrame('native', Platform.Windows, null)).toBe('native')
        expect(effectiveFrame('native', Platform.macOS, false)).toBe('native')
        expect(effectiveFrame('thin', Platform.Windows, true)).toBe('thin')
        expect(effectiveFrame('full', Platform.Linux, false)).toBe('full')
    })
})

describe('SHELL_SETTING_PATHS', () => {
    /** Every literal config path the Rust code reads through `ConfigState` */
    function rustConfigReads (): Set<string> {
        const sources = {
            ...import.meta.glob<string>('../../../../src-tauri/src/**/*.rs', { query: '?raw', import: 'default', eager: true }),
            ...import.meta.glob<string>('../../../../crates/tabby-system/src/**/*.rs', { query: '?raw', import: 'default', eager: true }),
        }
        const found = new Set<string>()
        for (const text of Object.values(sources)) {
            // Unit tests at the bottom of a file read made-up keys
            const source = text.split('#[cfg(test)]')[0]
            const re = /(?:config|ConfigState>\(\))\s*\.\s*get(?:_str|_bool|_f64)?\(\s*"([^"]+)"/g
            for (const m of source.matchAll(re)) {
                found.add(m[1])
            }
        }
        return found
    }

    it('covers every key the Rust side reads from config.yaml', () => {
        const reads = rustConfigReads()
        expect(reads.size).toBeGreaterThan(10)
        expect([...reads].filter(k => !SHELL_SETTING_PATHS.includes(k)).sort()).toEqual([])
    })
})
