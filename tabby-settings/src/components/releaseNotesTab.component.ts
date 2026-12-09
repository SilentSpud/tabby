import { Backend, Injectable, Injector, BaseTabComponent, TranslateService, Version, _ } from 'tabby-core'
import { sanitizeHtml } from '../sanitize'
import { ReleaseNotesView } from './releaseNotesTab.view'

export interface Release {
    name: string
    version: string
    content: string
    date: Date
}

/** @hidden */
@Injectable()
export class ReleaseNotesComponent extends BaseTabComponent {
    static view = ReleaseNotesView
    static hostTag = 'release-notes-tab'

    get releases (): Release[] { this.releasesVersion.track(); return this._releases }
    private _releases: Release[] = []
    private releasesVersion = new Version('release-notes')
    private lastPage = 0
    private loading = false

    constructor (translate: TranslateService, injector: Injector, private backend: Backend) {
        super(injector)
        this.setTitle(translate.instant(_('Release notes')))
        this.loadReleases(1)
    }

    async loadReleases (page: number): Promise<void> {
        if (this.loading) {
            return
        }
        this.loading = true
        try {
            const response = await this.backend.http.request({
                url: `https://api.github.com/repos/SilentSpud/tabby/releases?page=${page}`,
                headers: { Accept: 'application/vnd.github.v3+json' },
            })
            if (response.status !== 200) {
                throw new Error(`GitHub answered ${response.status} ${response.statusText}`)
            }
            const releases = JSON.parse(response.body)
            // Only this tab renders Markdown: keep the parser out of the startup bundle
            const { marked } = await import('marked')
            this._releases = this._releases.concat(releases.map(r => ({
                name: r.name,
                version: r.tag_name,
                content: sanitizeHtml(marked.parse(r.body ?? '') as string),
                date: new Date(r.created_at),
            })))
            this.lastPage = page
            this.releasesVersion.bump()
        } catch (error) {
            console.error('Could not load release notes:', error)
        } finally {
            this.loading = false
        }
    }

    onScrolled (): void {
        this.loadReleases(this.lastPage + 1)
    }
}
