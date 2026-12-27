// Glyphs of Symbols Nerd Font 3.5.1 (https://www.nerdfonts.com, MIT; its Font Awesome glyphs: OFL 1.1, CC BY 4.0).
// `public/fonts/symbols-nerd-font-subset.woff2` holds only these: after adding one, regenerate it from the release's
// `SymbolsNerdFont-Regular.ttf` with `pyftsubset <ttf> --unicodes=<every codepoint below> --flavor=woff2`.
export const ICONS = {
    gear: ['fa-gear', '\uf013'],
    signIn: ['fa-right_to_bracket', '\uf2f6'],
    signOut: ['fa-right_from_bracket', '\uf2f5'],
    plus: ['fa-plus', '\uf067'],
    file: ['fa-file', '\uf15b'],
    save: ['fa-floppy_disk', '\uf0c7'],
    warning: ['fa-triangle_exclamation', '\uf071'],
    copy: ['fa-copy', '\uf0c5'],
    trash: ['fa-trash', '\uf1f8'],
    circle: ['fa-circle', '\uf111'],
    close: ['fa-xmark', '\uf00d'],
    check: ['fa-check', '\uf00c'],
    heart: ['fa-heart', '\uf004'],
    gift: ['fa-gift', '\uf06b'],
    key: ['fa-key', '\uf084'],
    users: ['fa-users', '\uf0c0'],
    shield: ['fa-shield_halved', '\ued25'],
    merge: ['fa-code_merge', '\uf17f'],
    server: ['fa-server', '\uf233'],
    box: ['fa-box', '\ued75'],
    history: ['fa-clock_rotate_left', '\uf1da'],
    back: ['fa-arrow_left', '\uf060'],
    rotate: ['fa-rotate', '\uf2f1'],
    plug: ['fa-plug', '\uf1e6'],
    chevronDown: ['fa-chevron_down', '\uf078'],
    chevronLeft: ['fa-chevron_left', '\uf053'],
    chevronRight: ['fa-chevron_right', '\uf054'],
    search: ['fa-magnifying_glass', '\uf002'],
    github: ['fa-github', '\uf09b'],
    gitlab: ['fa-gitlab', '\uf296'],
    google: ['fa-google', '\uf1a0'],
    microsoft: ['fa-microsoft', '\ued04'],
    openid: ['fa-openid', '\uf19b'],
} as const

export type Icon = keyof typeof ICONS

/** The icon for a provider's `icon` name, or the first word of its id */
export function providerIcon (name: string): Icon {
    return ['github', 'gitlab', 'google', 'microsoft', 'openid'].includes(name) ? name as Icon : 'key'
}
