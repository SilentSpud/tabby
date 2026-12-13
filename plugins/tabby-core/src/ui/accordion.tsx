import { createContext, useContext } from 'solid-js'
import { Accordion as KAccordion, useAccordionContext } from '@kobalte/core/accordion'
import type { JSX } from '@solidjs/web'

export interface AccordionProps {
    children?: JSX.Element
    /** Open item ids (controlled) */
    value?: string[]
    defaultValue?: string[]
    onChange?: (value: string[]) => void
    /** Allow several open items (ngbAccordion `closeOthers: false`), default false */
    multiple?: boolean
    /** Allow closing the last open item, default true */
    collapsible?: boolean
    class?: string
}

/**
 * Bootstrap accordion on Kobalte Accordion. Replaces `ngb-accordion` +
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
        class={['accordion', props.class]}
    >
        {props.children}
    </KAccordion>
}

const ItemValueContext = createContext<() => string>(() => '')

/**
 * `keepMounted` keeps the body in the DOM while collapsed (ngbPanel
 * `destroyOnHide: false`), hidden with Bootstrap's `.collapse`.
 */
function Item (props: { value: string, children?: JSX.Element, class?: string, disabled?: boolean, keepMounted?: boolean }): JSX.Element {
    return <KAccordion.Item value={props.value} disabled={props.disabled} forceMount={props.keepMounted} class={['accordion-item', props.class]}>
        <ItemValueContext value={() => props.value}>
            {props.children}
        </ItemValueContext>
    </KAccordion.Item>
}

function Header (props: { children?: JSX.Element, class?: string }): JSX.Element {
    const value = useContext(ItemValueContext)
    const accordion = useAccordionContext()
    const expanded = () => accordion.listState().selectionManager().isSelected(value())
    return <KAccordion.Header as='h2' class='accordion-header'>
        <KAccordion.Trigger class={['accordion-button', props.class, { collapsed: !expanded() }]}>
            {props.children}
        </KAccordion.Trigger>
    </KAccordion.Header>
}

function Body (props: { children?: JSX.Element, class?: string }): JSX.Element {
    const value = useContext(ItemValueContext)
    const accordion = useAccordionContext()
    const expanded = () => accordion.listState().selectionManager().isSelected(value())
    return <KAccordion.Content class={['accordion-collapse collapse', { show: expanded() }]}>
        <div class={['accordion-body', props.class]}>{props.children}</div>
    </KAccordion.Content>
}

Accordion.Item = Item
Accordion.Header = Header
Accordion.Body = Body
