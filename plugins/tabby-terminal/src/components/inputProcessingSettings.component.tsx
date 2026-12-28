import type { JSX } from '@solidjs/web'
import { _, useTranslate } from 'tabby-core'
import type { InputProcessingOptions } from '../middleware/inputProcessing'
import { FormLine, ValueSelect } from 'tabby-settings'

const BACKSPACE_MODES: { key: InputProcessingOptions['backspace'], name: string }[] = [
    { key: 'backspace', name: _('Pass-through') },
    { key: 'ctrl-h', name: 'Ctrl-H' },
    { key: 'ctrl-?', name: 'Ctrl-?' },
    { key: 'delete', name: 'Delete (CSI 3~)' },
]

/** Props of {@link InputProcessingSettings}. */
export interface InputProcessingSettingsProps {
    options: InputProcessingOptions
    /** Applies an edit to the stored options; `fn` mutates the draft it is given. */
    update: (fn: (draft: InputProcessingOptions) => void) => void
}

/** Backspace key mode (was `input-processing-settings`) */
export function InputProcessingSettings (props: InputProcessingSettingsProps): JSX.Element {
    const t = useTranslate()
    return <FormLine title={t('Backspace key mode')}>
        <ValueSelect
            options={BACKSPACE_MODES.map(mode => ({ value: mode.key, label: t(mode.name) }))}
            value={props.options.backspace}
            onChange={key => props.update(o => { o.backspace = key })}
        />
    </FormLine>
}
