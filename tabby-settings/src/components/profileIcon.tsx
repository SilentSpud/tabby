import { Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { PlatformService, fastHtmlBind, useService } from 'tabby-core'
import iconsData from '../../../tabby-core/src/icons.json'
import './profileIcon.scss'

/** Every Font Awesome class pair (`fas fa-x`) offered by the icon pickers */
export const ICON_CLASSES: string[] = Object.keys(iconsData).sort().flatMap(
    icon => (iconsData as Record<string, string[]>)[icon].map(style => `fa${style[0]} fa-${icon}`),
)

export function searchIcons (term: string, limit?: number): string[] {
    const query = term.trim().toLowerCase()
    const found = query ? ICON_CLASSES.filter(v => v.toLowerCase().includes(query)) : ICON_CLASSES
    return limit ? found.slice(0, limit) : found
}

/**
 * A profile or group icon: Font Awesome classes, or inline HTML/SVG when it
 * starts with `<` (port of tabby-core's `<profile-icon>`; switch to ui-core's
 * component once it is exported from tabby-core).
 */
export function ProfileIcon (props: { icon?: string|null, color?: string|null, class?: string }): JSX.Element {
    const platform = useService(PlatformService, { optional: true })
    const isHTML = () => props.icon?.startsWith('<') ?? false
    return <span class={['profile-icon', props.class]}>
        <Show when={isHTML()} fallback={<i class={['icon fa-fw', props.icon ?? '']} style={{ color: props.color ?? undefined }} />}>
            <span class='icon' ref={fastHtmlBind(() => props.icon, url => platform?.openExternal(url))} />
        </Show>
    </span>
}
