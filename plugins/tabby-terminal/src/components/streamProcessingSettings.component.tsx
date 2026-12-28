import { For } from 'solid-js'
import { Dropdown, NativeSelect, _, buttonVariants, cn, useTranslate } from 'tabby-core'

import type { InputMode, OutputMode, NewlineMode, StreamProcessingOptions } from '../middleware/streamProcessing'
export type { InputMode, OutputMode, NewlineMode, StreamProcessingOptions }

const INPUT_MODES: { key: InputMode, name: string, description: string }[] = [
    { key: null, name: _('Normal'), description: _('Input is sent as you type') },
    { key: 'local-echo', name: _('Local echo'), description: _('Immediately echoes your input locally') },
    { key: 'readline', name: _('Line by line'), description: _('Line editor, input is sent after you press Enter') },
    { key: 'readline-hex', name: _('Hexadecimal'), description: _('Send bytes by typing in hex values') },
]

const OUTPUT_MODES: { key: OutputMode, name: string, description: string }[] = [
    { key: null, name: _('Normal'), description: _('Output is shown as it is received') },
    { key: 'hex', name: _('Hexadecimal'), description: _('Output is shown as a hexdump') },
]

const NEWLINE_MODES: { key: NewlineMode, name: string }[] = [
    { key: null, name: _('Keep') },
    { key: 'strip', name: _('Strip') },
    { key: 'cr', name: _('Force CR') },
    { key: 'lf', name: _('Force LF') },
    { key: 'crlf', name: _('Force CRLF') },
    { key: 'implicit_cr', name: _('Implicit CR in every LF') },
    { key: 'implicit_lf', name: _('Implicit LF in every CR') },
]

/** Props of {@link StreamProcessingSettings}. */
export interface StreamProcessingSettingsProps {
    /** Read side: usually a field of a store (`profile.options`) */
    options: StreamProcessingOptions
    /**
     * Write side: applies a draft update. The Angular component mutated
     * `options` in place; Solid 2 stores are not mutated in place, so the
     * owner of the store passes its setter:
     * `update={fn => setProfile(p => fn(p.options))}`.
     */
    update: (fn: (draft: StreamProcessingOptions) => void) => void
}

function ModeDropdown<K> (props: { modes: { key: K, name: string, description: string }[], value: K, onSelect: (key: K) => void }) {
    const t = useTranslate()
    return <div class='tw:flex'>
        <Dropdown>
            <Dropdown.Toggle class={cn(buttonVariants({ variant: 'secondary' }), 'btn-tab-bar')} caret>
                {t(props.modes.find(x => x.key === props.value)?.name ?? '')}
            </Dropdown.Toggle>
            <Dropdown.Menu>
                <For each={props.modes}>
                    {mode => <Dropdown.Item class='tw:flex-col tw:items-start tw:gap-0' active={mode.key === props.value} onSelect={() => props.onSelect(mode.key)}>
                        <div>{t(mode.name)}</div>
                        <div class='tw:text-muted-foreground'>{t(mode.description)}</div>
                    </Dropdown.Item>}
                </For>
            </Dropdown.Menu>
        </Dropdown>
    </div>
}

/** `<option [ngValue]>` may be `null`; DOM option values are strings, so this selects by index */
function NewlineSelect (props: { value: NewlineMode, onChange: (mode: NewlineMode) => void }) {
    const t = useTranslate()
    return <NativeSelect onChange={e => props.onChange(NEWLINE_MODES[e.currentTarget.selectedIndex].key)}>
        <For each={NEWLINE_MODES}>
            {mode => <option selected={mode.key === props.value}>{t(mode.name)}</option>}
        </For>
    </NativeSelect>
}

/**
 * Solid port of StreamProcessingSettingsComponent (worked example 2 in
 * docs/migration/SOLID_PORTING.md): a settings form with dropdowns built
 * from lists, `<select [(ngModel)]>` with `null` values, and translations.
 */
export function StreamProcessingSettings (props: StreamProcessingSettingsProps) {
    const t = useTranslate()
    return <>
        <div class='form-line'>
            <div class='header'><div class='title'>{t('Input mode')}</div></div>
            <ModeDropdown modes={INPUT_MODES} value={props.options.inputMode} onSelect={key => props.update(o => { o.inputMode = key })} />
        </div>
        <div class='form-line'>
            <div class='header'><div class='title'>{t('Input newlines')}</div></div>
            <NewlineSelect value={props.options.inputNewlines} onChange={mode => props.update(o => { o.inputNewlines = mode })} />
        </div>
        <div class='form-line'>
            <div class='header'><div class='title'>{t('Output mode')}</div></div>
            <ModeDropdown modes={OUTPUT_MODES} value={props.options.outputMode} onSelect={key => props.update(o => { o.outputMode = key })} />
        </div>
        <div class='form-line'>
            <div class='header'><div class='title'>{t('Output newlines')}</div></div>
            <NewlineSelect value={props.options.outputNewlines} onChange={mode => props.update(o => { o.outputNewlines = mode })} />
        </div>
    </>
}
