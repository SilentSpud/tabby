import { createContext, omit, useContext } from 'solid-js'
import { Tabs } from '@kobalte/core/tabs'
import type { JSX } from '@solidjs/web'
import { cn } from './solidui/utils'

/** Props of `Nav` */
export interface NavProps {
    children?: JSX.Element
    /** Active item id (`[(activeId)]`); leave undefined for uncontrolled */
    value?: string
    defaultValue?: string
    /** Runs with the id of the newly activated item */
    onChange?: (value: string) => void
    orientation?: 'horizontal' | 'vertical'
    class?: string
}

/**
 * Tab strip on Kobalte Tabs (arrow-key navigation, aria). Replaces
 * `ngbNav` + `ngbNavItem` + `ngbNavLink` + `ngbNavContent` + `[ngbNavOutlet]`:
 *
 * ```tsx
 * const [tab, setTab] = createSignal('general')
 * <Nav value={tab()} onChange={setTab}>
 *     <Nav.List>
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

export type NavVariant = 'tabs' | 'pills'

const NavVariantContext = createContext<() => NavVariant>(() => 'tabs')

/** Props of `Nav.List` */
export interface NavListProps extends JSX.HTMLAttributes<HTMLDivElement> {
    /** `tabs` (default): uppercase labels over an underline. `pills`: filled when selected */
    variant?: NavVariant
    class?: string
}

function NavList (props: NavListProps): JSX.Element {
    const rest = omit(props, 'class', 'variant')
    const variant = () => props.variant ?? 'tabs'
    return <NavVariantContext value={variant}>
        <Tabs.List {...rest as any} class={cn(
            'tabby-nav tw:flex tw:flex-wrap tw:data-[orientation=vertical]:flex-col',
            variant() === 'tabs' ? 'tw:mb-2.5 tw:gap-5' : 'tw:gap-1',
            props.class,
        )} />
    </NavVariantContext>
}

const LINK = 'tabby-nav-link tw:cursor-pointer tw:border-0 tw:bg-transparent tw:text-[var(--theme-fg-more)] tw:no-underline tw:outline-none tw:hover:text-[var(--theme-fg-less)] tw:focus-visible:outline-2 tw:focus-visible:outline-ring tw:data-disabled:pointer-events-none tw:data-disabled:opacity-50'
const LINK_VARIANTS = {
    tabs: 'tw:border-b-2 tw:border-solid tw:border-transparent tw:px-0 tw:py-1 tw:text-sm tw:font-bold tw:uppercase tw:data-selected:border-foreground tw:data-selected:text-foreground',
    pills: 'tw:rounded-md tw:px-3 tw:py-1.5 tw:text-left tw:data-selected:bg-primary tw:data-selected:text-primary-foreground tw:data-selected:hover:text-primary-foreground',
}

/** Props of `Nav.Link` */
export interface NavLinkProps extends JSX.HTMLAttributes<HTMLButtonElement> {
    value: string
    disabled?: boolean
}

function NavLink (props: NavLinkProps): JSX.Element {
    const rest = omit(props, 'class', 'value', 'disabled')
    const variant = useContext(NavVariantContext)
    return <Tabs.Trigger
        {...rest as any}
        value={props.value}
        disabled={props.disabled}
        class={cn(LINK, LINK_VARIANTS[variant()], props.class)}
    />
}

/** Props of `Nav.Content` */
export interface NavContentProps extends JSX.HTMLAttributes<HTMLDivElement> {
    value: string
    /** Keep the content mounted while hidden (ngbNav `destroyOnHide: false`) */
    keepMounted?: boolean
}

function NavContent (props: NavContentProps): JSX.Element {
    const rest = omit(props, 'class', 'value', 'keepMounted')
    return <Tabs.Content
        {...rest as any}
        value={props.value}
        forceMount={props.keepMounted}
        class={cn('tabby-tab-pane tw:not-data-selected:hidden', props.class)}
    />
}

/** The row or column of links; goes inside `Nav` */
Nav.List = NavList
/** One tab button inside `Nav.List`; `value` pairs it with a `Nav.Content` */
Nav.Link = NavLink
/** The panel shown while the link with the same `value` is active */
Nav.Content = NavContent
