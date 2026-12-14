/** HTML stand-ins for the native context menus and dialogs Tauri would show */
import { sendToChannel } from './tauri'

export interface MenuItemSpec {
    text?: string
    enabled?: boolean
    checked?: boolean
    item?: string
    items?: MenuItemSpec[]
    handler?: unknown
    id?: string
}

const STYLE = `
.demo-menu { position: fixed; z-index: 100000; min-width: 200px; padding: 4px; border-radius: 6px;
  background: var(--bs-body-bg, #1e1f22); color: var(--bs-body-color, #ddd); font: 13px system-ui, sans-serif;
  border: 1px solid rgba(127,127,127,.35); box-shadow: 0 8px 24px rgba(0,0,0,.45); }
.demo-menu-item { position: relative; padding: 5px 24px 5px 26px; border-radius: 4px; cursor: default; white-space: nowrap; }
.demo-menu-item:hover:not(.disabled) { background: var(--bs-primary, #3b82f6); color: #fff; }
.demo-menu-item.disabled { opacity: .45; }
.demo-menu-item .check { position: absolute; left: 8px; }
.demo-menu-item.submenu::after { content: '›'; position: absolute; right: 8px; }
.demo-menu-sep { height: 1px; margin: 4px 6px; background: rgba(127,127,127,.35); }
.demo-dialog-backdrop { position: fixed; inset: 0; z-index: 100001; background: rgba(0,0,0,.45); display: flex; align-items: center; justify-content: center; }
.demo-dialog { min-width: 360px; max-width: 560px; padding: 20px; border-radius: 8px; background: var(--bs-body-bg, #1e1f22);
  color: var(--bs-body-color, #ddd); font: 14px system-ui, sans-serif; box-shadow: 0 12px 40px rgba(0,0,0,.5); }
.demo-dialog h3 { margin: 0 0 8px; font-size: 16px; }
.demo-dialog p { margin: 0 0 16px; white-space: pre-wrap; opacity: .85; }
.demo-dialog input { width: 100%; margin-bottom: 16px; }
.demo-dialog .buttons { display: flex; gap: 8px; justify-content: flex-end; }
`

let styled = false
let openMenu: HTMLElement|null = null

function ensureStyle (): void {
    if (!styled) {
        styled = true
        const style = document.createElement('style')
        style.textContent = STYLE
        document.head.append(style)
    }
}

function closeMenu (): void {
    openMenu?.remove()
    openMenu = null
}

function buildMenu (items: MenuItemSpec[], x: number, y: number): HTMLElement {
    const menu = document.createElement('div')
    menu.className = 'demo-menu'
    for (const item of items) {
        if (item.item === 'Separator') {
            const sep = document.createElement('div')
            sep.className = 'demo-menu-sep'
            menu.append(sep)
            continue
        }
        const row = document.createElement('div')
        row.className = 'demo-menu-item' + (item.enabled === false ? ' disabled' : '') + (item.items ? ' submenu' : '')
        if (item.checked) {
            const check = document.createElement('span')
            check.className = 'check'
            check.textContent = '✓'
            row.append(check)
        }
        row.append(document.createTextNode(item.text ?? ''))
        if (item.items) {
            let sub: HTMLElement|null = null
            row.addEventListener('mouseenter', () => {
                const rect = row.getBoundingClientRect()
                sub = buildMenu(item.items!, rect.right, rect.top - 4)
                row.append(sub)
            })
            row.addEventListener('mouseleave', () => sub?.remove())
        } else if (item.enabled !== false) {
            row.addEventListener('click', event => {
                event.stopPropagation()
                closeMenu()
                sendToChannel(item.handler, item.id ?? '')
            })
        }
        menu.append(row)
    }
    document.body.append(menu)
    const rect = menu.getBoundingClientRect()
    menu.style.left = `${Math.min(x, window.innerWidth - rect.width - 4)}px`
    menu.style.top = `${Math.min(y, window.innerHeight - rect.height - 4)}px`
    return menu
}

let lastPointer = { x: 100, y: 100 }
window.addEventListener('pointerdown', event => {
    lastPointer = { x: event.clientX, y: event.clientY }
    if (openMenu && !openMenu.contains(event.target as Node)) {
        closeMenu()
    }
}, true)
window.addEventListener('contextmenu', event => {
    lastPointer = { x: event.clientX, y: event.clientY }
}, true)
window.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
        closeMenu()
    }
}, true)

export function showMenu (items: MenuItemSpec[], at?: { x: number, y: number }|null): void {
    ensureStyle()
    closeMenu()
    const { x, y } = at ?? lastPointer
    openMenu = buildMenu(items, x, y)
}

function dialog (build: (box: HTMLElement, done: () => void) => void): void {
    ensureStyle()
    const backdrop = document.createElement('div')
    backdrop.className = 'demo-dialog-backdrop'
    const box = document.createElement('div')
    box.className = 'demo-dialog'
    backdrop.append(box)
    document.body.append(backdrop)
    build(box, () => backdrop.remove())
}

function button (label: string, primary: boolean, onClick: () => void): HTMLButtonElement {
    const b = document.createElement('button')
    b.className = `btn ${primary ? 'btn-primary' : 'btn-secondary'}`
    b.textContent = label
    b.addEventListener('click', onClick)
    return b
}

/** The dialog plugin's `message`: resolves to the clicked label */
export function messageBox (title: string, message: string, buttons: string[]): Promise<string> {
    return new Promise(resolve => dialog((box, done) => {
        const h = document.createElement('h3')
        h.textContent = title
        const p = document.createElement('p')
        p.textContent = message
        const row = document.createElement('div')
        row.className = 'buttons'
        buttons.forEach((label, i) => row.append(button(label, i === 0, () => {
            done()
            resolve(label)
        })))
        box.append(h, p, row)
        row.querySelector('button')?.focus()
    }))
}

/** A path for the file dialogs, typed into the demo's filesystem */
export function pathPrompt (title: string, initial: string, hint: string): Promise<string|null> {
    return new Promise(resolve => dialog((box, done) => {
        const h = document.createElement('h3')
        h.textContent = title
        const p = document.createElement('p')
        p.textContent = hint
        const input = document.createElement('input')
        input.className = 'form-control'
        input.value = initial
        const finish = (value: string|null) => {
            done()
            resolve(value)
        }
        input.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                finish(input.value)
            } else if (event.key === 'Escape') {
                finish(null)
            }
        })
        const row = document.createElement('div')
        row.className = 'buttons'
        row.append(button('OK', true, () => finish(input.value)), button('Cancel', false, () => finish(null)))
        box.append(h, p, input, row)
        input.focus()
        input.select()
    }))
}
