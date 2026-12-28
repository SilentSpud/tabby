import { Inject, Injectable } from '../di'
import { TranslateService } from '../ui/i18n'
import { FileProvider, NotificationsService, SelectorService } from '../api'

/** Stores and retrieves files through the registered {@link FileProvider}s. */
@Injectable({ providedIn: 'root' })
export class FileProvidersService {
    /** @hidden */
    private constructor (
        private selector: SelectorService,
        private notifications: NotificationsService,
        private translate: TranslateService,
        @Inject(FileProvider) private fileProviders: FileProvider[],
    ) { }

    /** Picks a provider, has the user choose a file and resolves with its key. */
    async selectAndStoreFile (description: string): Promise<string> {
        return this.selectProvider().then(p => {
            return p.selectAndStoreFile(description)
        })
    }

    /** Returns the file from the first provider that has `key`; throws if none does. */
    async retrieveFile (key: string): Promise<Uint8Array> {
        for (const p of this.fileProviders) {
            try {
                return await p.retrieveFile(key)
            } catch {
                continue
            }
        }
        throw new Error('Not found')
    }

    /** The only available provider, or the one the user picks; throws if none is available. */
    async selectProvider (): Promise<FileProvider> {
        const providers: FileProvider[] = []
        await Promise.all(this.fileProviders.map(async p => {
            if (await p.isAvailable()) {
                providers.push(p)
            }
        }))
        if (!providers.length) {
            this.notifications.error(this.translate.instant('Vault master passphrase needs to be set to allow storing secrets'))
            throw new Error('No available file providers')
        }
        if (providers.length === 1) {
            return providers[0]
        }
        return this.selector.show(
            this.translate.instant('Select file storage'),
            providers.map(p => ({
                name: p.name,
                result: p,
            })),
        )
    }
}
