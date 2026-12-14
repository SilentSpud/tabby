import { Switch as KSwitch } from '@kobalte/core/switch'
import type { JSX } from '@solidjs/web'
import { cn } from './utils'

export interface SwitchProps {
    checked: boolean
    onChange: (checked: boolean) => void
    disabled?: boolean
    label?: JSX.Element
    class?: string
    'aria-label'?: string
}

/** SolidUI's Switch on Kobalte */
export function Switch (props: SwitchProps): JSX.Element {
    return <KSwitch
        class={cn('tw:inline-flex tw:items-center tw:gap-2', props.class)}
        checked={props.checked}
        onChange={v => props.onChange(v)}
        disabled={props.disabled}
    >
        <KSwitch.Input class='tw:peer' aria-label={props['aria-label']} />
        <KSwitch.Control class='tw:inline-flex tw:h-5 tw:w-9 tw:shrink-0 tw:cursor-pointer tw:items-center tw:rounded-full tw:border-2 tw:border-solid tw:border-transparent tw:bg-input tw:transition-colors tw:peer-focus-visible:outline-2 tw:peer-focus-visible:outline-offset-2 tw:peer-focus-visible:outline-ring tw:data-checked:bg-primary tw:data-disabled:cursor-not-allowed tw:data-disabled:opacity-50'>
            <KSwitch.Thumb class='tw:pointer-events-none tw:block tw:size-4 tw:rounded-full tw:bg-foreground tw:shadow-sm tw:transition-transform tw:translate-x-0 tw:data-checked:translate-x-4 tw:data-checked:bg-primary-foreground' />
        </KSwitch.Control>
        {props.label && <KSwitch.Label class='tw:text-sm tw:font-medium tw:m-0 tw:cursor-pointer tw:data-disabled:opacity-70'>{props.label}</KSwitch.Label>}
    </KSwitch>
}
