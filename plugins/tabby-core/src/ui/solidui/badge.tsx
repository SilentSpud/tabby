import { omit } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from './utils'

/** Class builder behind `Badge`, for other elements styled as one */
export const badgeVariants = cva(
    'tw:inline-flex tw:items-center tw:rounded-md tw:border tw:border-solid tw:px-2 tw:py-0.5 tw:text-xs tw:font-semibold tw:whitespace-nowrap',
    {
        variants: {
            variant: {
                default: 'tw:border-transparent tw:bg-primary tw:text-primary-foreground',
                secondary: 'tw:border-transparent tw:bg-secondary tw:text-secondary-foreground',
                destructive: 'tw:border-transparent tw:bg-destructive tw:text-destructive-foreground',
                warning: 'tw:border-transparent tw:bg-warning tw:text-warning-foreground',
                success: 'tw:border-transparent tw:bg-success tw:text-success-foreground',
                info: 'tw:border-transparent tw:bg-info tw:text-info-foreground',
                outline: 'tw:border-border tw:text-foreground',
            },
        },
        defaultVariants: { variant: 'default' },
    },
)

/** Props of `Badge` */
export type BadgeProps = JSX.HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants> & { class?: string }

/** SolidUI's Badge */
export function Badge (props: BadgeProps): JSX.Element {
    const rest = omit(props, 'variant', 'class')
    return <span {...rest} class={cn(badgeVariants({ variant: props.variant }), props.class)} />
}
