import type { JSX } from '@solidjs/web'
import { cn } from './utils'

/** Props of `Progress` */
export interface ProgressProps {
    /** 0 to 100 */
    value: number
    class?: string
    barClass?: string
    'aria-label'?: string
}

/** A thin progress bar; replaces Bootstrap's `.progress` */
export function Progress (props: ProgressProps): JSX.Element {
    const value = () => Math.max(0, Math.min(100, props.value))
    return <div
        role='progressbar'
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(value())}
        aria-label={props['aria-label']}
        class={cn('tw:h-[3px] tw:w-full tw:overflow-hidden tw:rounded-full tw:bg-accent', props.class)}
    >
        <div class={cn('tw:h-full tw:bg-primary tw:transition-[width]', props.barClass)} style={{ width: `${value()}%` }} />
    </div>
}
