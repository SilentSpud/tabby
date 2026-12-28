import type { JSX } from '@solidjs/web'
import * as SliderPrimitive from '@ui-sdk/solid/slider'
import { cn } from './utils'

/** Props of `Slider` */
export interface SliderProps {
    value: number
    /** Runs on every step of a drag or a key */
    onChange?: (value: number) => void
    /** Runs once the drag or key press that changed the value ends; for saving */
    onCommit?: (value: number) => void
    min?: number
    max?: number
    step?: number
    disabled?: boolean
    class?: string
    id?: string
    'aria-label'?: string
}

/** SolidUI's Slider: one value on a thin track with a round thumb */
export function Slider (props: SliderProps): JSX.Element {
    return <SliderPrimitive.Slider<number>
        value={props.value}
        onValueChange={v => props.onChange?.(v)}
        onValueCommit={v => props.onCommit?.(v)}
        min={props.min}
        max={props.max}
        step={props.step}
        disabled={props.disabled}
        id={props.id}
        class={cn('tw:relative tw:flex tw:w-full tw:items-center tw:select-none tw:data-disabled:opacity-50', props.class)}
    >
        <SliderPrimitive.SliderControl class='tw:flex tw:h-5 tw:w-full tw:cursor-pointer tw:items-center tw:data-disabled:cursor-not-allowed'>
            <SliderPrimitive.SliderTrack class='tw:h-1.5 tw:w-full tw:rounded-full tw:bg-input'>
                <SliderPrimitive.SliderIndicator class='tw:rounded-full tw:bg-primary' />
                <SliderPrimitive.SliderThumb
                    aria-label={props['aria-label']}
                    class='tw:block tw:size-4 tw:rounded-full tw:border tw:border-solid tw:border-primary tw:bg-background tw:shadow-sm tw:transition-shadow tw:hover:ring-4 tw:hover:ring-ring/30 tw:has-focus-visible:ring-4 tw:has-focus-visible:ring-ring/50'
                />
            </SliderPrimitive.SliderTrack>
        </SliderPrimitive.SliderControl>
    </SliderPrimitive.Slider>
}
