import type { JSX } from '@solidjs/web'
import { cn } from './utils'

/** SolidUI's Separator (decorative) */
export function Separator (props: { orientation?: 'horizontal' | 'vertical', class?: string }): JSX.Element {
    return <div
        role='none'
        class={cn('tw:shrink-0 tw:bg-border', props.orientation === 'vertical' ? 'tw:h-full tw:w-px' : 'tw:h-px tw:w-full', props.class)}
    />
}
