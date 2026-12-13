export type QuoteShellType = 'unix'|'powershell'|'cmd'

/** Quotes a dropped path for the shell, like the old Electron PathDropDecorator */
export function quotePath (path: string, shellType: QuoteShellType): string {
    // eslint-disable-next-line no-control-regex -- strips control characters on purpose
    path = path.replace(/[\x00-\x1F\x7F]/g, '')

    if (shellType === 'powershell') {
        // double any single-quote-class chars already present
        return `'${path.replace(/['‘’‚‛]/g, m => m + m)}'`
    }

    if (shellType === 'cmd') {
        if (!path) {
            return '""'
        }
        const escaped = path
            .replace(/\^/g, '^^')
            .replace(/!/g, '^!')
            .replace(/"/g, '""')
            .replace(/%/g, '%%')
        return `"${escaped}"`
    }

    return `'${path.replace(/'/g, `'\\''`)}'`
}

export interface Rect { left: number, top: number, right: number, bottom: number }

/** Drag-drop positions are physical pixels relative to the webview; DOM rects are CSS pixels */
export function physicalToCss (position: { x: number, y: number }, devicePixelRatio: number): { x: number, y: number } {
    const ratio = devicePixelRatio || 1
    return { x: position.x / ratio, y: position.y / ratio }
}

export function rectContains (rect: Rect, point: { x: number, y: number }): boolean {
    return rect.right > rect.left && rect.bottom > rect.top &&
        point.x >= rect.left && point.x < rect.right && point.y >= rect.top && point.y < rect.bottom
}
