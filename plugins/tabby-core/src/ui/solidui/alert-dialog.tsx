import { Show, omit } from 'solid-js'
import type { ComponentProps, JSX } from '@solidjs/web'
import * as AlertDialogPrimitive from '@ui-sdk/solid/alert-dialog'
import type { VariantProps } from 'class-variance-authority'
import { useTranslate } from '../i18n'
import { buttonVariants } from './button'
import { cn } from './utils'

export { createAlertDialogController } from '@ui-sdk/solid/alert-dialog'
export type { AlertDialogController } from '@ui-sdk/solid/alert-dialog'

/** SolidUI's AlertDialog: a modal question that waits for an answer; outside presses don't close it */
export const AlertDialog = AlertDialogPrimitive.AlertDialog
/** Props of `AlertDialog` */
export type AlertDialogProps = AlertDialogPrimitive.AlertDialogProps

/** Props of `AlertDialogTrigger` */
export type AlertDialogTriggerProps = Omit<ComponentProps<typeof AlertDialogPrimitive.AlertDialogTrigger>, 'class'> & { class?: string }

/** A button that opens the surrounding `AlertDialog` */
export function AlertDialogTrigger (props: AlertDialogTriggerProps): JSX.Element {
    return <AlertDialogPrimitive.AlertDialogTrigger {...props} class={props.class} />
}

/** Props of `AlertDialogContent` */
export type AlertDialogContentProps = Omit<ComponentProps<typeof AlertDialogPrimitive.AlertDialogContent>, 'class' | 'children'> & {
    class?: string
    children?: JSX.Element
}

/** The dialog and the dim behind it, drawn like ModalService's modals */
export function AlertDialogContent (props: AlertDialogContentProps): JSX.Element {
    const rest = omit(props, 'class')
    return <>
        <AlertDialogPrimitive.AlertDialogBackdrop class='tabby-alert-dialog-backdrop tw:fixed tw:inset-0 tw:bg-black/50' />
        <AlertDialogPrimitive.AlertDialogContent
            {...rest}
            class={cn(
                'tabby-alert-dialog tw:fixed tw:left-1/2 tw:top-1/2 tw:flex tw:w-[calc(100%-1rem)] tw:max-w-[500px] tw:-translate-x-1/2 tw:-translate-y-1/2 tw:flex-col tw:gap-4',
                'tw:rounded-lg tw:border tw:border-solid tw:border-border tw:bg-background tw:p-4 tw:text-foreground tw:shadow-lg tw:outline-none',
                props.class,
            )}
        />
    </>
}

type DivProps = JSX.HTMLAttributes<HTMLDivElement> & { class?: string }

/** Groups the title and description inside `AlertDialogContent` */
export function AlertDialogHeader (props: DivProps): JSX.Element {
    const rest = omit(props, 'class')
    return <div {...rest} class={cn('tw:flex tw:flex-col tw:gap-2', props.class)} />
}

/** The button row at the bottom of `AlertDialogContent` */
export function AlertDialogFooter (props: DivProps): JSX.Element {
    const rest = omit(props, 'class')
    return <div {...rest} class={cn('tw:flex tw:flex-wrap tw:items-center tw:justify-end tw:gap-2', props.class)} />
}

/** Props of `AlertDialogTitle` */
export type AlertDialogTitleProps = Omit<ComponentProps<typeof AlertDialogPrimitive.AlertDialogTitle>, 'class'> & { class?: string }

/** The dialog's heading */
export function AlertDialogTitle (props: AlertDialogTitleProps): JSX.Element {
    return <AlertDialogPrimitive.AlertDialogTitle {...props} class={cn('tw:m-0 tw:text-lg tw:font-semibold tw:leading-tight', props.class)} />
}

/** Props of `AlertDialogDescription` */
export type AlertDialogDescriptionProps = Omit<ComponentProps<typeof AlertDialogPrimitive.AlertDialogDescription>, 'class'> & { class?: string }

/** Secondary text under the title */
export function AlertDialogDescription (props: AlertDialogDescriptionProps): JSX.Element {
    return <AlertDialogPrimitive.AlertDialogDescription {...props} class={cn('tw:m-0 tw:text-sm tw:text-muted-foreground', props.class)} />
}

/** Props of `AlertDialogAction` and `AlertDialogCancel` */
export type AlertDialogActionProps = Omit<ComponentProps<typeof AlertDialogPrimitive.AlertDialogClose>, 'class'> & VariantProps<typeof buttonVariants> & { class?: string }

/**
 * The agreeing answer: closes the dialog with the value `confirm`. An `action` runs first,
 * and a Promise it returns keeps the dialog open until it settles.
 */
export function AlertDialogAction (props: AlertDialogActionProps): JSX.Element {
    const rest = omit(props, 'variant', 'size', 'class')
    return <AlertDialogPrimitive.AlertDialogClose
        value='confirm'
        {...rest}
        class={cn(buttonVariants({ variant: props.variant, size: props.size }), props.class)}
    />
}

/** The other answer; it has focus when the dialog opens */
export function AlertDialogCancel (props: AlertDialogActionProps): JSX.Element {
    const rest = omit(props, 'variant', 'size', 'class')
    return <AlertDialogPrimitive.AlertDialogClose
        value='cancel'
        {...rest}
        class={cn(buttonVariants({ variant: props.variant ?? 'outline', size: props.size }), props.class)}
    />
}

/** Props of `ConfirmDialog` */
export interface ConfirmDialogProps {
    open: boolean
    /** Runs when the dialog asks to open or close; update `open` from it */
    onOpenChange?: (open: boolean) => void
    /** Runs whenever the dialog closes, confirmed or not */
    onClose?: () => void
    title: JSX.Element
    description?: JSX.Element
    confirmLabel?: JSX.Element
    cancelLabel?: JSX.Element
    /** Draws the confirm button as destructive, for deletions */
    destructive?: boolean
    /** Runs before the dialog closes; a returned Promise keeps it open, pending, until it settles */
    onConfirm: () => unknown
    /**
     * Renders in place instead of in a portal on `<body>`. Needed inside a ModalService modal,
     * which hides what lies outside it from screen readers and from the pointer.
     */
    inline?: boolean
}

/** A controlled yes/no AlertDialog */
export function ConfirmDialog (props: ConfirmDialogProps): JSX.Element {
    const t = useTranslate()
    return <AlertDialog
        open={props.open}
        onOpenChange={open => {
            props.onOpenChange?.(open)
            if (!open) {
                props.onClose?.()
            }
        }}
    >
        <AlertDialogContent inline={props.inline}>
            <AlertDialogHeader>
                <AlertDialogTitle>{props.title}</AlertDialogTitle>
                <Show when={props.description}>
                    <AlertDialogDescription>{props.description}</AlertDialogDescription>
                </Show>
            </AlertDialogHeader>
            <AlertDialogFooter>
                <AlertDialogCancel>{props.cancelLabel ?? t('Cancel')}</AlertDialogCancel>
                <AlertDialogAction variant={props.destructive ? 'destructive' : 'default'} action={() => props.onConfirm()}>
                    {props.confirmLabel ?? t('OK')}
                </AlertDialogAction>
            </AlertDialogFooter>
        </AlertDialogContent>
    </AlertDialog>
}
