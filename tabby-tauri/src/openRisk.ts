/**
 * File types that the OS *runs* rather than shows when they are opened with
 * their default application: executables, installers, shortcuts and scripts
 * bound to an interpreter (Windows Script Host runs `.js` and `.vbs`, the
 * Python launcher runs `.py`, Finder runs `.command` in Terminal).
 */
const PROGRAM_EXTENSIONS: Record<string, string[]> = {
    Windows: [
        'exe', 'com', 'bat', 'cmd', 'scr', 'pif', 'cpl', 'msi', 'msp', 'mst', 'msc', 'hta', 'js', 'jse', 'vbs',
        'vbe', 'wsf', 'wsh', 'ws', 'ps1', 'psm1', 'lnk', 'url', 'reg', 'inf', 'scf', 'jar', 'py', 'pyw', 'pyz',
        'appref-ms', 'application', 'gadget', 'settingcontent-ms', 'library-ms', 'appx', 'appxbundle', 'msix',
        'msixbundle', 'chm', 'diagcab',
    ],
    macOS: ['app', 'command', 'tool', 'terminal', 'pkg', 'mpkg', 'jar', 'workflow', 'fileloc', 'webloc', 'inetloc'],
    Linux: ['desktop', 'appimage', 'jar'],
}

/**
 * Whether opening `fileName` with the OS default application on `platform`
 * (a `Platform` value) would run it. Windows ignores trailing dots and spaces
 * in names, so `x.exe.` is treated as `x.exe`.
 */
export function opensAsProgram (fileName: string, platform: string): boolean {
    const name = fileName.replace(/[. ]+$/, '').toLowerCase()
    const dot = name.lastIndexOf('.')
    if (dot < 0) {
        return false
    }
    return (PROGRAM_EXTENSIONS[platform] ?? []).includes(name.substring(dot + 1))
}
