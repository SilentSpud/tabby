import { describe, expect, it } from 'vitest'
import { GENERAL_SECTION, applyElectronImport, convertElectronIcons, describeElectronConfig, parseElectronConfig } from './electronImport'

const source = describeElectronConfig(parseElectronConfig(`
version: 8
language: de-DE
profiles:
  - { id: a, name: Prod, type: ssh, group: g1 }
  - { id: b, name: Shell, type: local }
groups:
  - { id: g1, name: Servers }
  - { id: g2, name: Unused }
hotkeys:
  new-tab: [Ctrl-T]
terminal:
  fontSize: 16
vault: { contents: OLD }
pluginBlacklist: [x]
`))

describe('Electron config import', () => {
    it('lists profiles with their folder, and settings by section', () => {
        expect(source.profiles.map(p => [p.name, p.type, p.groupName])).toEqual([['Prod', 'ssh', 'Servers'], ['Shell', 'local', '']])
        expect(source.sections.map(s => s.key)).toEqual([GENERAL_SECTION, 'hotkeys', 'terminal', 'vault'])
        expect(source.sections[0].keys).toEqual(['language'])
    })

    it('merges only what was chosen, bringing a profile\'s folder along', () => {
        const current = {
            profiles: [{ id: 'a', name: 'Old prod' }, { id: 'c', name: 'Mine' }],
            terminal: { fontSize: 12, fontFamily: 'Mono' },
            vault: { contents: 'NEW' },
        }
        const result = applyElectronImport(current, source, { profiles: new Set([0]), sections: new Set(['terminal']) })
        expect(result.profiles.map(p => p.name)).toEqual(['Prod', 'Mine'])
        expect(result.groups).toEqual([{ id: 'g1', name: 'Servers' }])
        expect(result.terminal).toEqual({ fontSize: 16, fontFamily: 'Mono' })
        expect(result.vault).toEqual({ contents: 'NEW' })
        expect(result.hotkeys).toBeUndefined()
        expect(current.terminal.fontSize).toBe(12)
    })

    it('replaces the vault whole', () => {
        const result = applyElectronImport({ vault: { contents: 'NEW', keySalt: 's' } }, source, { profiles: new Set(), sections: new Set(['vault', GENERAL_SECTION]) })
        expect(result.vault).toEqual({ contents: 'OLD' })
        expect(result.language).toBe('de-DE')
    })

    it('converts the icons of profiles and groups', () => {
        const store = { profiles: [{ icon: 'fas fa-a' }, { name: 'none' }], groups: [{ icon: 'fas fa-b' }] }
        convertElectronIcons(store, icon => icon.toUpperCase())
        expect(store).toEqual({ profiles: [{ icon: 'FAS FA-A' }, { name: 'none' }], groups: [{ icon: 'FAS FA-B' }] })
    })
})
