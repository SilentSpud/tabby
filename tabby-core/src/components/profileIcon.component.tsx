import { Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { useService } from '../di'
import { fastHtmlBind } from '../ui/refs'
import { PlatformService } from '../api/platform'
import '../ui/elements'
import './profileIcon.component.scss'

export interface ProfileIconProps {
    /** A Font Awesome class list (`fas fa-terminal`) or raw HTML/SVG (starts with `<`) */
    icon?: string | null
    color?: string | null
    class?: string
}

/**
 * Port of `<profile-icon>` (ProfileIconComponent): a Font Awesome icon in the
 * profile's colour, or a custom HTML/SVG icon.
 */
export function ProfileIcon (props: ProfileIconProps): JSX.Element {
    const platform = useService(PlatformService, { optional: true })
    const isHTML = () => props.icon?.startsWith('<') ?? false
    return <profile-icon class={props.class}>
        <Show when={!isHTML()}>
            <i class={['icon', 'fa-fw', props.icon ?? '']} style={{ color: props.color ?? undefined }} />
        </Show>
        <Show when={isHTML() && props.icon}>
            <div class='icon' ref={fastHtmlBind(() => props.icon, url => platform?.openExternal(url))} />
        </Show>
    </profile-icon>
}
