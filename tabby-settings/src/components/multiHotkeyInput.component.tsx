import { For, Show } from 'solid-js'
import { dynamic } from '@solidjs/web'
import type { JSX } from '@solidjs/web'
import { ModalService, useService, useTranslate, type Hotkey } from 'tabby-core'
import { HotkeyInputModal } from './hotkeyInputModal.component'
import './multiHotkeyInput.component.scss'

// The theme styles `multi-hotkey-input` by tag name
const Host = dynamic(() => 'multi-hotkey-input')

/** Hotkeys with `strokes` always an array */
export interface NormalizedHotkey {
    strokes: string[]
    isDuplicate: boolean
}

export function normalizeHotkeys (hotkeys: Hotkey[]): NormalizedHotkey[] {
    return hotkeys.map(hotkey => ({ ...hotkey, strokes: typeof hotkey.strokes === 'string' ? [hotkey.strokes] : hotkey.strokes }))
}

export interface MultiHotkeyInputProps {
    hotkeys: Hotkey[]
    /** Was `(hotkeysChange)` */
    onHotkeysChange: (hotkeys: NormalizedHotkey[]) => void
}

/** A list of hotkey chips with edit, remove and "Add..." (was `<multi-hotkey-input>`) */
export function MultiHotkeyInput (props: MultiHotkeyInputProps): JSX.Element {
    const t = useTranslate()
    const modals = useService(ModalService)
    const hotkeys = () => normalizeHotkeys(props.hotkeys)

    const record = () => modals.open<Record<string, never>, string[]>(HotkeyInputModal, {}, { keyboard: false }).result

    const editItem = (index: number, event: MouseEvent) => {
        if (event.button !== 0) { return } // Ignore non-left clicks
        record().then(strokes => {
            const list = hotkeys()
            if (list[index]) {
                list[index] = { ...list[index], strokes }
                props.onHotkeysChange(list)
            }
        }, () => null)
    }

    const addItem = () => {
        record().then(strokes => {
            props.onHotkeysChange([...hotkeys(), { strokes, isDuplicate: false }])
        }, () => null)
    }

    const removeItem = (index: number, event: MouseEvent) => {
        if (event.button !== 0) { return } // Ignore non-left clicks
        props.onHotkeysChange(hotkeys().filter((_, i) => i !== index))
    }

    return <Host class='multi-hotkey-input'>
        <For each={hotkeys()}>{(hotkey, i) =>
            <div class='item'>
                <div class='body' onMouseDown={e => editItem(i(), e)}>
                    <For each={hotkey.strokes}>{stroke =>
                        <div class='stroke'>
                            <Show when={hotkey.isDuplicate} fallback={<span>{stroke}</span>}>
                                <span class='duplicate'>{stroke}</span>
                            </Show>
                        </div>
                    }</For>
                </div>
                <div class='remove' onMouseDown={e => removeItem(i(), e)}>&times;</div>
            </div>
        }</For>
        <div class='add' onClick={addItem}>{t('Add...')}</div>
    </Host>
}
