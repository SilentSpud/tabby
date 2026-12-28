import { For } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { PlatformService, fastHtmlBind, formatDate, infiniteScroll, useService, type TabViewProps } from 'tabby-core'
import type { ReleaseNotesComponent } from './releaseNotesTab.component'
import './releaseNotesTab.component.css'

/** View of {@link ReleaseNotesComponent} */
export function ReleaseNotesView (props: TabViewProps<ReleaseNotesComponent>): JSX.Element {
    const platform = useService(PlatformService)
    const tab = props.tab
    return <div class='release-notes' ref={infiniteScroll(() => tab.onScrolled(), { distance: 2, throttle: 50 })}>
        <div class='tw:container tw:mx-auto tw:px-3'>
            <For each={tab.releases}>{release =>
                <div>
                    <h1 class='tw:text-4xl tw:font-medium tw:leading-tight'>{release.name}</h1>
                    <div class='tw:text-muted-foreground'>{release.version} / {formatDate(release.date)}</div>
                    <section ref={fastHtmlBind(() => release.content, url => platform.openExternal(url))} />
                </div>
            }</For>
        </div>
    </div>
}
