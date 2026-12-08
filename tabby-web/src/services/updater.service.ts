import { Injectable, UpdaterService } from 'tabby-core'

/** tabby-web serves the app version it was deployed with; there is nothing to update */
@Injectable()
export class NullUpdaterService extends UpdaterService {
    async check (): Promise<boolean> {
        return false
    }

    // eslint-disable-next-line @typescript-eslint/no-empty-function
    async update (): Promise<void> { }
}
