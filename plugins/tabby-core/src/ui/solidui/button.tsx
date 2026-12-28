import { omit } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from './utils'

/** Class builder behind `Button`, for links and triggers drawn as buttons */
export const buttonVariants = cva(
    'tw:inline-flex tw:items-center tw:justify-center tw:gap-2 tw:whitespace-nowrap tw:rounded-md tw:border-0 tw:text-sm tw:font-medium tw:transition-colors tw:cursor-pointer tw:focus-visible:outline-2 tw:focus-visible:outline-offset-2 tw:focus-visible:outline-ring tw:disabled:pointer-events-none tw:disabled:opacity-50',
    {
        variants: {
            variant: {
                default: 'tw:bg-primary tw:text-primary-foreground tw:hover:bg-primary/90',
                destructive: 'tw:bg-destructive tw:text-destructive-foreground tw:hover:bg-destructive/90',
                warning: 'tw:bg-warning tw:text-warning-foreground tw:hover:bg-warning/90',
                info: 'tw:bg-info tw:text-info-foreground tw:hover:bg-info/90',
                success: 'tw:bg-success tw:text-success-foreground tw:hover:bg-success/90',
                outline: 'tw:border tw:border-solid tw:border-input tw:bg-transparent tw:text-foreground tw:hover:bg-accent tw:hover:text-accent-foreground',
                secondary: 'tw:bg-secondary tw:text-secondary-foreground tw:hover:bg-secondary/80',
                ghost: 'tw:bg-transparent tw:text-foreground tw:hover:bg-accent tw:hover:text-accent-foreground',
                // Tabby's link buttons carry an icon and sit in toolbars: never underlined, as Bootstrap's btn-link was here
                link: 'tw:bg-transparent tw:text-primary tw:no-underline tw:hover:bg-accent',
            },
            size: {
                default: 'tw:h-8 tw:px-3 tw:py-1.5',
                sm: 'tw:h-7 tw:px-2.5 tw:text-xs',
                lg: 'tw:h-10 tw:px-6',
                icon: 'tw:size-8',
                'icon-sm': 'tw:size-7 tw:text-xs',
            },
        },
        defaultVariants: {
            variant: 'default',
            size: 'default',
        },
    },
)

/** Props of `Button` */
export type ButtonProps = JSX.ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof buttonVariants> & {
    class?: string
}

/** SolidUI's Button */
export function Button (props: ButtonProps): JSX.Element {
    const rest = omit(props, 'variant', 'size', 'class')
    return <button
        type='button'
        {...rest}
        class={cn(buttonVariants({ variant: props.variant, size: props.size }), props.class)}
    />
}
