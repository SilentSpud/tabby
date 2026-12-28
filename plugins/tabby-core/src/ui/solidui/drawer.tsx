import { createEffect, omit } from 'solid-js'
import type { ComponentProps, JSX } from '@solidjs/web'
import * as DrawerPrimitive from '@ui-sdk/solid/drawer'
import { useTranslate } from '../i18n'
import { cn } from './utils'
import './drawer.css'

export { createDrawerController } from '@ui-sdk/solid/drawer'
export type { DrawerController } from '@ui-sdk/solid/drawer'

/** Props of `Drawer` */
export type DrawerProps = ComponentProps<typeof DrawerPrimitive.Drawer> & {
    /** Covers only this element, its backdrop included, instead of the whole window */
    within?: HTMLElement
}

/** SolidUI's Drawer: a sheet that slides in from an edge (`side`, the bottom by default) and can be swiped away */
export function Drawer (props: DrawerProps): JSX.Element {
    const rest = omit(props, 'within')
    // The sheet sits in the top layer at `position: fixed`, so it is confined by pinning its inset to the element's box
    createEffect(() => props.within, element => {
        if (!element) {
            return
        }
        const update = () => {
            const box = element.getBoundingClientRect()
            const view = element.ownerDocument.documentElement
            element.style.setProperty('--tabby-drawer-inset', `${box.top}px ${view.clientWidth - box.right}px ${view.clientHeight - box.bottom}px ${box.left}px`)
        }
        update()
        element.classList.add('tabby-drawer-within')
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
        observer?.observe(element)
        window.addEventListener('resize', update)
        return () => {
            observer?.disconnect()
            window.removeEventListener('resize', update)
            element.classList.remove('tabby-drawer-within')
            element.style.removeProperty('--tabby-drawer-inset')
        }
    })
    return <DrawerPrimitive.Drawer {...rest} container={props.within ?? props.container} />
}

/** Props of `DrawerTrigger` */
export type DrawerTriggerProps = Omit<ComponentProps<typeof DrawerPrimitive.DrawerTrigger>, 'class'> & { class?: string }

/** A bare button; style it with `buttonVariants()` */
export function DrawerTrigger (props: DrawerTriggerProps): JSX.Element {
    return <DrawerPrimitive.DrawerTrigger {...props} class={props.class} />
}

/** Props of `DrawerContent` */
export type DrawerContentProps = Omit<ComponentProps<typeof DrawerPrimitive.DrawerContent>, 'class' | 'children'> & {
    class?: string
    children?: JSX.Element
    /** Leaves out the grabber, for a drawer that only closes from its own controls */
    noHandle?: boolean
}

/** The sheet, the dim behind it and a grabber; size it with `class` */
export function DrawerContent (props: DrawerContentProps): JSX.Element {
    const rest = omit(props, 'class', 'children', 'noHandle')
    const t = useTranslate()
    return <>
        <DrawerPrimitive.DrawerBackdrop class='tabby-drawer-backdrop tw:fixed tw:inset-0 tw:bg-black/50' />
        <DrawerPrimitive.DrawerContent
            {...rest}
            class={cn(
                'tabby-drawer tw:flex tw:flex-col tw:border tw:border-solid tw:border-border tw:bg-background tw:text-foreground tw:shadow-lg tw:outline-none',
                'tw:data-[side=bottom]:rounded-t-lg tw:data-[side=top]:rounded-b-lg tw:data-[side=left]:rounded-e-lg tw:data-[side=right]:rounded-s-lg',
                props.class,
            )}
        >
            {!props.noHandle && <DrawerPrimitive.DrawerHandle
                aria-label={t('Resize')}
                class='tabby-drawer-handle tw:mx-auto tw:my-2 tw:h-1.5 tw:w-12 tw:shrink-0 tw:cursor-grab tw:rounded-full tw:border-0 tw:bg-muted-foreground/40 tw:p-0'
            />}
            {props.children}
        </DrawerPrimitive.DrawerContent>
    </>
}

type TitleProps = Omit<ComponentProps<typeof DrawerPrimitive.DrawerTitle>, 'class'> & { class?: string }

/** Heading inside `DrawerContent` */
export function DrawerTitle (props: TitleProps): JSX.Element {
    return <DrawerPrimitive.DrawerTitle {...props} class={cn('tw:m-0 tw:text-lg tw:font-semibold tw:leading-tight', props.class)} />
}

type DescriptionProps = Omit<ComponentProps<typeof DrawerPrimitive.DrawerDescription>, 'class'> & { class?: string }

/** Secondary text inside `DrawerContent` */
export function DrawerDescription (props: DescriptionProps): JSX.Element {
    return <DrawerPrimitive.DrawerDescription {...props} class={cn('tw:m-0 tw:text-sm tw:text-muted-foreground', props.class)} />
}

/** Props of `DrawerClose` */
export type DrawerCloseProps = Omit<ComponentProps<typeof DrawerPrimitive.DrawerClose>, 'class'> & { class?: string }

/** A bare button that closes the drawer; style it with `buttonVariants()` */
export function DrawerClose (props: DrawerCloseProps): JSX.Element {
    return <DrawerPrimitive.DrawerClose {...props} class={props.class} />
}
