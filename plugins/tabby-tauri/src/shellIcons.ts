
// Inline SVG markup of every bundled icon, keyed by file name
const svgFiles = import.meta.glob<string>('./icons/*.svg', { query: '?raw', import: 'default', eager: true })

function svg (name: string): string {
    return svgFiles[`./icons/${name}.svg`]
}

/** Icon keys from `shells_detect` (see crates/tabby-system/src/shells.rs) */
const iconMap: Record<string, string> = {
    'clink': svg('clink'),
    'cmd': svg('cmd'),
    'cmder': svg('cmder'),
    'cmder-powershell': svg('cmder-powershell'),
    'cygwin': svg('cygwin'),
    'git-bash': svg('git-bash'),
    'msys2': svg('msys2'),
    'powershell': svg('powershell'),
    'powershell-core': svg('powershell-core'),
    'vs2017': svg('vs2017'),
    'vs2019': svg('vs2019'),
    'vs2022': svg('vs2022'),
}

/** `wsl:<distro>` keys, same table as the old Electron WSL provider */
const wslIconMap: Record<string, string> = {
    'Alpine': svg('alpine'),
    'Debian': svg('debian'),
    'kali-linux': svg('kali'),
    'SLES-12': svg('suse'),
    'openSUSE-Leap-15-1': svg('suse'),
    'Ubuntu-16.04': svg('ubuntu'),
    'Ubuntu-18.04': svg('ubuntu'),
    'Ubuntu-22.04': svg('ubuntu'),
    'Ubuntu': svg('ubuntu'),
    'AlmaLinux-8': svg('alma'),
    'OracleLinux_7_9': svg('oracle-linux'),
    'OracleLinux_8_5': svg('oracle-linux'),
    'openEuler': svg('open-euler'),
    'Linux': svg('linux'),
    'docker-desktop': svg('docker'),
    'docker-desktop-data': svg('docker'),
}

/** Maps an icon key to inline SVG; anything else (e.g. `nf nf-fa-terminal`) passes through */
export function resolveShellIcon (key?: string|null): string|undefined {
    if (!key) {
        return undefined
    }
    if (key.startsWith('wsl:')) {
        return wslIconMap[key.slice(4)] ?? wslIconMap.Linux
    }
    return iconMap[key] ?? key
}

/** The Rust side names default shells in English; route them through the translation catalog */
export function translateShellName (name: string, instant: (key: string, params?: Record<string, string>) => string): string {
    if (name === 'User default') {
        return instant('User default')
    }
    if (name === 'OS default') {
        return instant('OS default')
    }
    const m = /^OS default \((.*)\)$/.exec(name)
    if (m) {
        return instant('OS default ({name})', { name: m[1] })
    }
    return name
}
