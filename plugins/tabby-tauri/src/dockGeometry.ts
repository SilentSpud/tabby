export interface Bounds {
    x: number
    y: number
    width: number
    height: number
}

export interface LogicalRect { x: number, y: number, width: number, height: number }

export interface DockScreen {
    id: number
    name: string
    bounds: LogicalRect
    workArea: LogicalRect
    primary: boolean
}

/** Monitors have no numeric id in Tauri; derive a stable one from the name and position */
export function monitorId (monitor: { name: string|null, position: { x: number, y: number } }): number {
    const key = `${monitor.name ?? ''}@${monitor.position.x},${monitor.position.y}`
    let hash = 0
    for (let i = 0; i < key.length; i++) {
        hash = Math.imul(31, hash) + key.charCodeAt(i) | 0
    }
    return Math.abs(hash)
}

export function toLogical (rect: { position: { x: number, y: number }, size: { width: number, height: number } }, scale: number): LogicalRect {
    return {
        x: rect.position.x / scale,
        y: rect.position.y / scale,
        width: rect.size.width / scale,
        height: rect.size.height / scale,
    }
}

/** Same geometry as the Electron implementation, in logical pixels */
export function computeDockBounds (
    side: 'left'|'right'|'top'|'bottom',
    workArea: LogicalRect,
    fill: number,
    space: number,
    minSize: [number, number],
): Bounds {
    fill = Math.min(fill, 1)
    space = Math.min(space, 1)
    const [minWidth, minHeight] = minSize
    const b: Bounds = { x: 0, y: 0, width: 0, height: 0 }
    if (side === 'left' || side === 'right') {
        b.width = Math.max(minWidth, Math.round(fill * workArea.width))
        b.height = Math.round(workArea.height * space)
    } else {
        b.width = Math.round(workArea.width * space)
        b.height = Math.max(minHeight, Math.round(fill * workArea.height))
    }
    if (side === 'right') {
        b.x = workArea.x + workArea.width - b.width
    } else if (side === 'left') {
        b.x = workArea.x
    } else {
        b.x = workArea.x + Math.round(workArea.width / 2 * (1 - space))
    }
    if (side === 'bottom') {
        b.y = workArea.y + workArea.height - b.height
    } else if (side === 'top') {
        b.y = workArea.y
    } else {
        b.y = workArea.y + Math.round(workArea.height / 2 * (1 - space))
    }
    return b
}
