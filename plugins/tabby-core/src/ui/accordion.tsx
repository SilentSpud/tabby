import { Accordion as KAccordion } from '@kobalte/core/accordion'
import type { JSX } from '@solidjs/web'
import { cn } from './solidui/utils'

/** Props of `Accordion` */
export interface AccordionProps {
    children?: JSX.Element
    /** Open item ids (controlled) */
    value?: string[]
    defaultValue?: string[]
    /** Runs with the open item ids after an item opens or closes */
    onChange?: (value: string[]) => void
    /** Allow several open items (ngbAccordion `closeOthers: false`), default false */
    multiple?: boolean
    /** Allow closing the last open item, default true */
    collapsible?: boolean
    class?: string
}

/**
 * Accordion on Kobalte Accordion. Replaces `ngb-accordion` +
 * `ngb-panel` + `ngbPanelTitle` + `ngbPanelContent`:
 *
 * ```tsx
 * <Accordion>
 *     <For each={plugins()}>{plugin =>
 *         <Accordion.Item value={plugin.name}>
 *             <Accordion.Header><strong>{plugin.name}</strong></Accordion.Header>
 *             <Accordion.Body>...</Accordion.Body>
 *         </Accordion.Item>
 *     }</For>
 * </Accordion>
 * ```
 */
export function Accordion (props: AccordionProps): JSX.Element {
    return <KAccordion
        value={props.value}
        defaultValue={props.defaultValue}
        onChange={value => props.onChange?.(value)}
        multiple={props.multiple ?? false}
        collapsible={props.collapsible ?? true}
        class={cn('tabby-accordion tw:overflow-hidden tw:rounded-md tw:border tw:border-solid tw:border-border', props.class)}
    >
        {props.children}
    </KAccordion>
}

/**
 * `keepMounted` keeps the body in the DOM while collapsed (ngbPanel
 * `destroyOnHide: false`), hidden while collapsed.
 */
function Item (props: { value: string, children?: JSX.Element, class?: string, disabled?: boolean, keepMounted?: boolean }): JSX.Element {
    return <KAccordion.Item value={props.value} disabled={props.disabled} forceMount={props.keepMounted} class={cn('tabby-accordion-item tw:bg-card tw:not-last:border-b tw:not-last:border-solid tw:not-last:border-border', props.class)}>
        {props.children}
    </KAccordion.Item>
}

function Header (props: { children?: JSX.Element, class?: string }): JSX.Element {
    return <KAccordion.Header as='h2' class='tabby-accordion-header tw:m-0 tw:text-base tw:font-normal'>
        <KAccordion.Trigger class={cn('tabby-accordion-button tw:group tw:flex tw:w-full tw:cursor-pointer tw:items-center tw:gap-2 tw:border-0 tw:bg-transparent tw:px-4 tw:py-3 tw:text-left tw:text-foreground tw:hover:bg-accent tw:data-expanded:bg-accent', props.class)}>
            {props.children}
            <svg class='tw:ml-auto tw:shrink-0 tw:transition-transform tw:group-data-expanded:rotate-180' viewBox='0 0 16 16' width='12' height='12' aria-hidden='true'>
                <path d='m2 5 6 6 6-6' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round' />
            </svg>
        </KAccordion.Trigger>
    </KAccordion.Header>
}

function Body (props: { children?: JSX.Element, class?: string }): JSX.Element {
    return <KAccordion.Content class='tabby-accordion-collapse tw:not-data-expanded:hidden'>
        <div class={cn('tabby-accordion-body tw:px-4 tw:py-3', props.class)}>{props.children}</div>
    </KAccordion.Content>
}

/** One section, identified by `value`; `keepMounted` keeps its body in the DOM, hidden while collapsed */
Accordion.Item = Item
/** The clickable heading of an item, with a chevron; goes inside `Accordion.Item` */
Accordion.Header = Header
/** The collapsible content of an item; goes inside `Accordion.Item` */
Accordion.Body = Body
