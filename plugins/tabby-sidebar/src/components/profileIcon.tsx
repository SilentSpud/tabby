import { Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { fastHtmlBind, iconClass } from 'tabby-core'
import './profileIcon.scss'

export interface ProfileIconProps {
    icon?: string|null
    color?: string|null
    class?: string
}

/**
 * tabby-core's `profile-icon` (Nerd Font or legacy Font Awesome classes, or inline SVG/HTML
 * when the value starts with `<`), as a local Solid component so the sidebar
 * does not depend on the name tabby-core's port gives it. The root is
 * `span.profile-icon`; the sidebar's SCSS targets that class where it used
 * to target the `profile-icon` tag.
 */
export function ProfileIcon (props: ProfileIconProps): JSX.Element {
    const isHTML = () => props.icon?.startsWith('<') ?? false
    return <span class={['profile-icon', props.class]}>
        <Show when={!isHTML()}>
            <i class={['icon', 'nf-fw', iconClass(props.icon)]} style={{ color: props.color ?? undefined }} />
        </Show>
        <Show when={isHTML() && props.icon}>
            <span class='icon' ref={fastHtmlBind(() => props.icon ?? '', () => null)} />
        </Show>
    </span>
}
