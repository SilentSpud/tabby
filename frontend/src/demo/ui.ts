/** HTML stand-ins for the native dialogs Tauri would show */

const STYLE = `
  background: var(--theme-bg, #1e1f22); color: var(--theme-fg, #ddd); font: 13px system-ui, sans-serif;
  border: 1px solid rgba(127,127,127,.35); box-shadow: 0 8px 24px rgba(0,0,0,.45); }
.demo-dialog-backdrop { position: fixed; inset: 0; z-index: 100001; background: rgba(0,0,0,.45); display: flex; align-items: center; justify-content: center; }
.demo-dialog { min-width: 360px; max-width: 560px; padding: 20px; border-radius: 8px; background: var(--theme-bg, #1e1f22);
  color: var(--theme-fg, #ddd); font: 14px system-ui, sans-serif; box-shadow: 0 12px 40px rgba(0,0,0,.5); }
.demo-dialog h3 { margin: 0 0 8px; font-size: 16px; }
.demo-dialog p { margin: 0 0 16px; white-space: pre-wrap; opacity: .85; }
.demo-dialog input { box-sizing: border-box; width: 100%; margin-bottom: 16px; padding: 4px 10px; border-radius: 6px;
  border: 1px solid rgba(127,127,127,.35); background: transparent; color: inherit; font: inherit; }
.demo-dialog .buttons { display: flex; gap: 8px; justify-content: flex-end; }
.demo-dialog button { padding: 6px 12px; border: 0; border-radius: 6px; cursor: pointer; font: inherit;
  background: rgba(127,127,127,.25); color: inherit; }
.demo-dialog button.primary { background: var(--theme-primary, #3b82f6); color: #fff; }
`

let styled = false

function ensureStyle (): void {
    if (!styled) {
        styled = true
        const style = document.createElement('style')
        style.textContent = STYLE
        document.head.append(style)
    }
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
    b.className = primary ? 'primary' : ''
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
