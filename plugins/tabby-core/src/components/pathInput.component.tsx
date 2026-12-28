import { Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { useService } from '../di'
import { Button, Input, InputGroup, useTranslate } from '../ui'
import { PlatformService, type FileFilter } from '../api/platform'

/** Props of `PathInput` */
export interface PathInputProps {
    value?: string | null
    /** Runs on every keystroke, and with the picked path unless `onPick` is set */
    onInput?: (value: string) => void
    /** Takes the picked path instead of `onInput`, for fields that hold more than a path */
    onPick?: (path: string) => void
    mode?: 'directory' | 'file'
    /** File mode only */
    filters?: FileFilter[]
    /** The picker's title */
    title?: string
    /** Where the picker starts; the value by default */
    defaultPath?: string | null
    placeholder?: string
    disabled?: boolean
    id?: string
    'aria-label'?: string
    /** On the group */
    class?: string
    inputClass?: string
}

/** A text field for a local path, with a button for the native picker where the platform has one */
export function PathInput (props: PathInputProps): JSX.Element {
    const t = useTranslate()
    const platform = useService(PlatformService)

    const browse = async () => {
        const current = (props.defaultPath ?? props.value) || undefined
        const path = props.mode === 'file'
            ? await platform.pickFile({ title: props.title, filters: props.filters, defaultPath: current })
            : await platform.pickDirectory(props.title, undefined, current)
        if (path) {
            (props.onPick ?? props.onInput)?.(path)
        }
    }

    return <InputGroup class={props.class}>
        <Input
            id={props.id}
            class={props.inputClass}
            placeholder={props.placeholder}
            disabled={props.disabled}
            aria-label={props['aria-label']}
            value={props.value ?? ''}
            onInput={e => props.onInput?.(e.currentTarget.value)}
        />
        <Show when={platform.canPickPaths()}>
            <Button
                variant='secondary'
                size='icon'
                class='path-input-browse'
                title={t('Browse')}
                aria-label={t('Browse')}
                disabled={props.disabled}
                onClick={() => { browse().catch(() => null) }}
            >
                <i class='nf nf-fa-folder_open' />
            </Button>
        </Show>
    </InputGroup>
}
