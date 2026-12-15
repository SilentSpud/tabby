import { Observable } from 'rxjs'
import { Injectable, _ } from 'tabby-core'
import { ConfigSyncPartProvider } from 'tabby-settings'
import { HighlightRulesService } from './services/highlightRules.service'

/** Carries `highlighting.yaml` through config sync */
@Injectable()
export class HighlightingSyncPartProvider extends ConfigSyncPartProvider {
    key = 'highlighting'
    title = _('Sync highlighting rules')

    constructor (private rules: HighlightRulesService) { super() }

    get changed$ (): Observable<void> { return this.rules.changed$ }

    read (): Promise<unknown> { return this.rules.exportForSync() }

    write (data: unknown): Promise<void> { return this.rules.importFromSync(data) }
}
