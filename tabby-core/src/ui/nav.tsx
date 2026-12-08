import { omit } from 'solid-js'
import { Tabs, useTabsContext } from '@kobalte/core/tabs'
import type { JSX } from '@solidjs/web'

export interface NavProps {
    children?: JSX.Element
    /** Active item id (`[(activeId)]`); leave undefined for uncontrolled */
    value?: string
    defaultValue?: string
    onChange?: (value: string) => void
    orientation?: 'horizontal' | 'vertical'
    class?: string
}

/**
 * Bootstrap nav on Kobalte Tabs (arrow-key navigation, aria). Replaces
 * `ngbNav` + `ngbNavItem` + `ngbNavLink` + `ngbNavContent` + `[ngbNavOutlet]`:
 *
 * ```tsx
 * const [tab, setTab] = createSignal('general')
 * <Nav value={tab()} onChange={setTab}>
 *     <Nav.List class='nav-tabs'>
 *         <Nav.Link value='general'>{t('General')}</Nav.Link>
 *         <Nav.Link value='advanced'>{t('Advanced')}</Nav.Link>
 *     </Nav.List>
 *     <Nav.Content value='general'>...</Nav.Content>
 *     <Nav.Content value='advanced'>...</Nav.Content>
 * </Nav>
 * ```
 *
 * The list and the contents may sit in different parts of the layout (as
 * with `[ngbNavOutlet]`) as long as both are inside `<Nav>`. Without `value`
 * or `defaultValue` the first link is active.
 */
export function Nav (props: NavProps): JSX.Element {
    return <Tabs
        value={props.value}
        defaultValue={props.defaultValue}
        onChange={value => props.onChange?.(value)}
        orientation={props.orientation ?? 'horizontal'}
        activationMode='manual'
        class={props.class}
    >
        {props.children}
    </Tabs>
}

export interface NavListProps extends JSX.HTMLAttributes<HTMLDivElement> {
    /** `nav-tabs` (default), `nav-pills`, ... */
    class?: string
}

function NavList (props: NavListProps): JSX.Element {
    const rest = omit(props, 'class')
    return <Tabs.List {...rest as any} class={['nav', props.class ?? 'nav-tabs']} />
}

export interface NavLinkProps extends JSX.HTMLAttributes<HTMLButtonElement> {
    value: string
    disabled?: boolean
}

function NavLink (props: NavLinkProps): JSX.Element {
    const rest = omit(props, 'class', 'value', 'disabled')
    const tabs = useTabsContext()
    return <Tabs.Trigger
        {...rest as any}
        value={props.value}
        disabled={props.disabled}
        class={['nav-link', props.class, {
            active: tabs.listState().selectedKey() === props.value,
            disabled: !!props.disabled,
        }]}
    />
}

export interface NavContentProps extends JSX.HTMLAttributes<HTMLDivElement> {
    value: string
    /** Keep the content mounted while hidden (ngbNav `destroyOnHide: false`) */
    keepMounted?: boolean
}

function NavContent (props: NavContentProps): JSX.Element {
    const rest = omit(props, 'class', 'value', 'keepMounted')
    const tabs = useTabsContext()
    return <Tabs.Content
        {...rest as any}
        value={props.value}
        forceMount={props.keepMounted}
        class={['tab-pane', props.class, { active: tabs.listState().selectedKey() === props.value }]}
    />
}

Nav.List = NavList
Nav.Link = NavLink
Nav.Content = NavContent
