/* eslint-disable quote-props, @typescript-eslint/no-var-requires */

// webpack resolves these (svg-inline-loader); module-scoped so no Node typings are needed
declare const require: (path: string) => string

/** Icon keys from `shells_detect` (see crates/tabby-system/src/shells.rs) */
const iconMap: Record<string, string> = {
    'clink': require('./icons/clink.svg'),
    'cmd': require('./icons/cmd.svg'),
    'cmder': require('./icons/cmder.svg'),
    'cmder-powershell': require('./icons/cmder-powershell.svg'),
    'cygwin': require('./icons/cygwin.svg'),
    'git-bash': require('./icons/git-bash.svg'),
    'msys2': require('./icons/msys2.svg'),
    'powershell': require('./icons/powershell.svg'),
    'powershell-core': require('./icons/powershell-core.svg'),
    'vs2017': require('./icons/vs2017.svg'),
    'vs2019': require('./icons/vs2019.svg'),
    'vs2022': require('./icons/vs2022.svg'),
}

/** `wsl:<distro>` keys, same table as tabby-electron's WSL provider */
const wslIconMap: Record<string, string> = {
    'Alpine': require('./icons/alpine.svg'),
    'Debian': require('./icons/debian.svg'),
    'kali-linux': require('./icons/kali.svg'),
    'SLES-12': require('./icons/suse.svg'),
    'openSUSE-Leap-15-1': require('./icons/suse.svg'),
    'Ubuntu-16.04': require('./icons/ubuntu.svg'),
    'Ubuntu-18.04': require('./icons/ubuntu.svg'),
    'Ubuntu-22.04': require('./icons/ubuntu.svg'),
    'Ubuntu': require('./icons/ubuntu.svg'),
    'AlmaLinux-8': require('./icons/alma.svg'),
    'OracleLinux_7_9': require('./icons/oracle-linux.svg'),
    'OracleLinux_8_5': require('./icons/oracle-linux.svg'),
    'openEuler': require('./icons/open-euler.svg'),
    'Linux': require('./icons/linux.svg'),
    'docker-desktop': require('./icons/docker.svg'),
    'docker-desktop-data': require('./icons/docker.svg'),
}

/** Maps an icon key to inline SVG; anything else (e.g. `fas fa-terminal`) passes through */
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
    if (name === 'User default' || name === 'OS default') {
        return instant(name)
    }
    const m = /^OS default \((.*)\)$/.exec(name)
    if (m) {
        return instant('OS default ({name})', { name: m[1] })
    }
    return name
}
