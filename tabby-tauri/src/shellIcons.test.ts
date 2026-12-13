import { describe, expect, it } from 'vitest'
import { resolveShellIcon } from './shellIcons'

describe('resolveShellIcon', () => {
    it('inlines the bundled SVG for known shells and WSL distros', () => {
        expect(resolveShellIcon('cmd')).toMatch(/^\s*<svg/)
        expect(resolveShellIcon('wsl:Ubuntu')).toMatch(/^\s*<svg/)
        expect(resolveShellIcon('wsl:SomethingElse')).toBe(resolveShellIcon('wsl:Linux'))
    })

    it('passes other keys through and ignores empty ones', () => {
        expect(resolveShellIcon('nf nf-fa-terminal')).toBe('nf nf-fa-terminal')
        expect(resolveShellIcon(undefined)).toBeUndefined()
    })
})
