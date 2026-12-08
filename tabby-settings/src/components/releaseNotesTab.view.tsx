import { For } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { PlatformService, fastHtmlBind, formatDate, infiniteScroll, useService, type TabViewProps } from 'tabby-core'
import type { ReleaseNotesComponent } from './releaseNotesTab.component'
import './releaseNotesTab.component.scss'

/** View of [[ReleaseNotesComponent]] */
export function ReleaseNotesView (props: TabViewProps<ReleaseNotesComponent>): JSX.Element {
    const platform = useService(PlatformService)
    const tab = props.tab
    return <div class='release-notes' ref={infiniteScroll(() => tab.onScrolled(), { distance: 2, throttle: 50 })}>
        <div class='container'>
            <For each={tab.releases}>{release =>
                <div>
                    <h1>{release.name}</h1>
                    <div class='text-muted'>{release.version} / {formatDate(release.date)}</div>
                    <section ref={fastHtmlBind(() => release.content, url => platform.openExternal(url))} />
                </div>
            }</For>
        </div>
    </div>
}
