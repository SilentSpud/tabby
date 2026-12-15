/**
 * A drag preview built by hand (`*cdkDragPreview` was a template): the
 * item's icon, its name and an optional `+n` count, in a container with
 * the given class.
 */
export function dragPreview (className: string, icon: string|null|undefined, color: string|null|undefined, name: string, count?: number): HTMLElement {
    const root = document.createElement('div')
    root.className = className
    const iconBox = document.createElement('span')
    iconBox.className = 'profile-icon'
    if (icon?.startsWith('<')) {
        // Same trust as the row itself, which renders this markup too
        iconBox.innerHTML = icon
    } else {
        const i = document.createElement('i')
        i.className = `icon nf-fw ${icon ?? ''}`
        if (color) {
            i.style.color = color
        }
        iconBox.appendChild(i)
    }
    root.appendChild(iconBox)
    const label = document.createElement('span')
    label.className = 'tw:ms-2'
    label.textContent = name
    root.appendChild(label)
    if (count) {
        const badge = document.createElement('span')
        badge.className = 'drag-count'
        badge.textContent = `+${count}`
        root.appendChild(badge)
    }
    return root
}
