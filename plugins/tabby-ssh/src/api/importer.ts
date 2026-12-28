import { PartialProfile } from 'tabby-core'
import { SSHProfile } from './interfaces'

/** Extend and register as a multi provider to offer profiles from an outside source as built-in SSH profiles. */
export abstract class SSHProfileImporter {
    /** Return the imported profiles; called whenever the built-in profiles are listed. A rejection is logged and skipped. */
    abstract getProfiles (): Promise<PartialProfile<SSHProfile>[]>
}

/** Extend and register as a multi provider to offer private keys that logins try automatically. */
export abstract class AutoPrivateKeyLocator {
    /** Return `[name, key file contents]` pairs; called while planning a login. */
    abstract getKeys (): Promise<[string, Uint8Array][]>
}
