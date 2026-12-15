import { For } from 'solid-js'
import { dynamic } from '@solidjs/web'
import type { JSX } from '@solidjs/web'
import { Button, Kbd, KbdGroup, ModalService, cn, useService, useTranslate, type Hotkey } from 'tabby-core'
import { HotkeyInputModal } from './hotkeyInputModal.component'
import './multiHotkeyInput.component.css'

const Host = dynamic(() => 'multi-hotkey-input')

/** Hotkeys with `strokes` always an array */
export interface NormalizedHotkey {
    strokes: string[]
    isDuplicate: boolean
}

function normalizeHotkeys (hotkeys: Hotkey[]): NormalizedHotkey[] {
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

    const editItem = (index: number) => {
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

    const removeItem = (index: number) => {
        props.onHotkeysChange(hotkeys().filter((_, i) => i !== index))
    }

    return <Host class='multi-hotkey-input'>
        <For each={hotkeys()}>{(hotkey, i) =>
            <div class={cn(
                'tw:inline-flex tw:flex-none tw:items-center tw:rounded-md tw:border tw:border-solid',
                hotkey.isDuplicate ? 'tw:border-destructive tw:bg-destructive/15' : 'tw:border-border',
            )}>
                <button type='button' onClick={() => editItem(i())} class={cn(
                    'tw:flex tw:h-6 tw:cursor-pointer tw:items-center tw:rounded-s-md tw:border-0 tw:bg-transparent tw:px-0.5 tw:focus-visible:outline-2 tw:focus-visible:outline-ring',
                    hotkey.isDuplicate ? 'tw:hover:bg-destructive/25' : 'tw:hover:bg-accent',
                )}>
                    <KbdGroup>
                        <For each={hotkey.strokes}>{stroke =>
                            <Kbd class={cn('stroke', hotkey.isDuplicate && 'tw:text-destructive')}>{stroke}</Kbd>
                        }</For>
                    </KbdGroup>
                </button>
                <Button variant='ghost' size='icon-sm' class='remove tw:size-6 tw:rounded-s-none' aria-label={t('Remove')}
                    onClick={() => removeItem(i())}>
                    <i class='nf nf-fa-xmark' />
                </Button>
            </div>
        }</For>
        <Button variant='ghost' size='sm' class='add tw:h-6 tw:px-2 tw:text-muted-foreground' onClick={addItem}>{t('Add...')}</Button>
    </Host>
}
