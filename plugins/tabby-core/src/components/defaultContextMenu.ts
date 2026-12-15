import type { MenuItemOptions } from '../api/menu'
import type { PlatformService } from '../api/platform'

type TextField = HTMLInputElement | HTMLTextAreaElement

const TEXT_INPUT = /^(text|search|url|tel|email|password|number|)$/

function textField (target: EventTarget|null): TextField|null {
    if (target instanceof HTMLTextAreaElement) {
        return target
    }
    if (target instanceof HTMLInputElement && TEXT_INPUT.test(target.type)) {
        return target
    }
    return null
}

/** Replaces the selection (or inserts at the caret) the way typing does, so Solid's onInput sees it */
function insertText (field: TextField, text: string) {
    field.focus()
    const start = field.selectionStart ?? field.value.length
    const end = field.selectionEnd ?? start
    field.setRangeText(text, start, end, 'end')
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
}

/**
 * The menu for a right-click no component handled: the browser's own menu never shows. Text
 * fields get the edit commands, selected text gets Copy, and anything else no menu at all.
 */
export function buildDefaultContextMenu (event: MouseEvent, platform: PlatformService, t: (key: string) => string): MenuItemOptions[] {
    const field = textField(event.target)
    if (field) {
        const selected = field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)
        // Revealing a password through the clipboard is what a masked field is meant to prevent
        const masked = field instanceof HTMLInputElement && field.type === 'password'
        const editable = !field.readOnly && !field.disabled
        return [
            {
                label: t('Cut'),
                enabled: editable && !masked && !!selected,
                click: () => {
                    platform.setClipboard({ text: selected })
                    insertText(field, '')
                },
            },
            {
                label: t('Copy'),
                enabled: !masked && !!selected,
                click: () => platform.setClipboard({ text: selected }),
            },
            {
                label: t('Paste'),
                enabled: editable,
                click: () => {
                    platform.readClipboard().then(text => insertText(field, text), () => null)
                },
            },
            { type: 'separator' },
            {
                label: t('Select all'),
                enabled: !!field.value,
                click: () => {
                    field.focus()
                    field.select()
                },
            },
        ]
    }
    const selection = window.getSelection()?.toString() ?? ''
    if (selection) {
        return [{ label: t('Copy'), click: () => platform.setClipboard({ text: selection }) }]
    }
    return []
}

/** Installs the fallback on the window, after every component's own handler has had its turn */
export function installDefaultContextMenu (platform: PlatformService, t: (key: string) => string): () => void {
    const handler = (event: MouseEvent) => {
        if (event.defaultPrevented) {
            return
        }
        event.preventDefault()
        const menu = buildDefaultContextMenu(event, platform, t)
        if (menu.length) {
            platform.popupContextMenu(menu, event)
        }
    }
    window.addEventListener('contextmenu', handler)
    return () => window.removeEventListener('contextmenu', handler)
}
