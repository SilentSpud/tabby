import { omit } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from './utils'

/** Class builder behind `Alert` */
export const alertVariants = cva(
    'tw:relative tw:flex tw:items-center tw:gap-3 tw:w-full tw:rounded-lg tw:border tw:border-solid tw:px-4 tw:py-3 tw:mb-3 tw:text-sm',
    {
        variants: {
            variant: {
                default: 'tw:border-border tw:bg-card tw:text-foreground',
                info: 'tw:border-info/50 tw:bg-info/10 tw:text-foreground',
                warning: 'tw:border-warning/50 tw:bg-warning/10 tw:text-foreground',
                destructive: 'tw:border-destructive/50 tw:bg-destructive/10 tw:text-foreground',
            },
        },
        defaultVariants: { variant: 'default' },
    },
)

/** Props of `Alert` */
export type AlertProps = JSX.HTMLAttributes<HTMLDivElement> & VariantProps<typeof alertVariants> & { class?: string }

/** SolidUI's Alert */
export function Alert (props: AlertProps): JSX.Element {
    const rest = omit(props, 'variant', 'class')
    return <div role='alert' {...rest} class={cn(alertVariants({ variant: props.variant }), props.class)} />
}
