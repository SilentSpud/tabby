import { Injectable } from '../di'

/** A place to keep files such as private keys, referred to afterwards by an opaque key. */
@Injectable({ providedIn: 'root' })
export abstract class FileProvider {
    name: string

    /** Whether files can be stored here now. */
    async isAvailable (): Promise<boolean> {
        return true
    }

    /** Ask the user for a file, store it and resolve with the key to retrieve it by. */
    abstract selectAndStoreFile (description: string): Promise<string>
    /** Return the content stored under `key`; reject if the key isn't this provider's. */
    abstract retrieveFile (key: string): Promise<Uint8Array>
}
