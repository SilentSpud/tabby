/** App updates; implemented by the platform adapter. */
export abstract class UpdaterService {
    /** Look for a newer version and resolve true if one is ready to be applied. */
    abstract check (): Promise<boolean>
    /** Apply the update found by `check`. */
    abstract update (): Promise<void>
}
