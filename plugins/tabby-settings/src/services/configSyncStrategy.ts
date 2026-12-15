/**
 * Config sync's decisions over parsed documents: what goes per setting, what merges and how. No I/O: the service
 * fetches, decrypts and writes.
 */
import * as yaml from 'js-yaml'
import type { StoredVault, Vault, VaultSecret } from 'tabby-core'
import { type Change, type DiffOptions, applyChanges, deepEqual, diffSettings, isPlainObject, mergeRemote } from '../syncDiff'
import { ConfigSyncHTTPError } from './configSyncApi'

/** Key of the parts' data in an encrypted config's synced document, encrypted like the vault */
export const ENCRYPTED_PARTS_KEY = 'encryptedSyncParts'

const OPTIONAL_CONFIG_PARTS = ['hotkeys', 'appearance', 'vault']

/** The vault's salt, IV and ciphertext only work together, so it never merges field by field */
const DIFF_OPTIONS: DiffOptions = { atomic: ['vault'] }

/** An encrypted synced document, decrypted for a three-way merge */
export interface OpenedDocument {
    config: any
    secrets: (VaultSecret & { id: string })[]
    parts: Record<string, unknown>
}

/** A synced document as the server holds it, without the local `configSync` */
export function parseDocument (content: string): any {
    const data = yaml.load(content)
    if (!isPlainObject(data)) {
        return {}
    }
    delete data.configSync
    return data
}

/** Sets on `target` the optional parts that don't sync here as `source` has them: the other side's copy stays */
export function keepUnsyncedParts (target: any, source: any, synced: Record<string, boolean|undefined>): void {
    for (const part of OPTIONAL_CONFIG_PARTS) {
        if (!synced[part]) {
            target[part] = source[part]
        }
    }
}

/** The base to diff against, when the server can merge it: never ciphertext */
export function perSettingBase (base: any|null): any|null {
    return base && !base.encrypted ? base : null
}

/** What changed locally since `base`, as the per-setting endpoint takes it */
export function localChanges (base: any, local: any): Change[] {
    return diffSettings(base, local, DIFF_OPTIONS)
}

/**
 * Why the server refused per-setting changes, or null for an error that fails the sync: `document` (409) when
 * this document can't merge (encrypted, unreadable), `endpoint` (404, 405) when the server may lack the endpoint
 */
export function perSettingRefusal (error: unknown): 'document'|'endpoint'|null {
    if (!(error instanceof ConfigSyncHTTPError) || ![404, 405, 409].includes(error.status)) {
        return null
    }
    return error.status === 409 ? 'document' : 'endpoint'
}

/** A whole upload refused because another client wrote since the revision it expected */
export function isRevisionConflict (error: unknown): boolean {
    return error instanceof ConfigSyncHTTPError && error.status === 412
}

/** `base` with `changes` applied, when the server's answer `remote` holds more: other clients' changes */
export function changedElsewhere (base: any, changes: Change[], remote: any): any|null {
    const expected = applyChanges(base, changes)
    return deepEqual(expected, remote) ? null : expected
}

/** `local` with what `remote` changed since `base`, or null when that changes nothing; local wins a clash */
export function mergeDocuments (base: any, local: any, remote: any): any|null {
    const { merged } = mergeRemote(base, local, remote, DIFF_OPTIONS)
    return deepEqual(merged, local) ? null : merged
}

/** Whether `local` holds changes `remote` lacks */
export function hasLocalChanges (remote: any, local: any): boolean {
    return localChanges(remote, local).length > 0
}

/** A whole-document merge needs a base, and all three sides encrypted or all three not */
export function canMergeWhole (base: any|null, local: any, remote: any): boolean {
    return !!base && !!base.encrypted === !!remote.encrypted && !!local.encrypted === !!remote.encrypted
}

/** An encrypted document's settings, secrets and parts; a secret's type and key are its id, so secrets merge one by one */
export async function openEncrypted (doc: any, decrypt: (stored: StoredVault) => Promise<Vault>): Promise<OpenedDocument> {
    const vault = await decrypt(doc.vault)
    const parts = doc[ENCRYPTED_PARTS_KEY] ? await decrypt(doc[ENCRYPTED_PARTS_KEY]) : null
    return {
        config: vault.config ?? {},
        secrets: (vault.secrets ?? []).map(secret => ({ ...secret, id: JSON.stringify([secret.type, secret.key]) })),
        parts: parts?.config ?? {},
    }
}

/**
 * Three-way merges opened documents. `vault` is the merged vault's content when the local side changed,
 * `pending` whether `remote` lacks something.
 */
export function mergeOpened (base: OpenedDocument, local: OpenedDocument, remote: OpenedDocument): { merged: OpenedDocument, vault: Vault|null, pending: boolean } {
    const { merged } = mergeRemote(base, local, remote)
    const vault = deepEqual(merged, local) ? null : {
        config: merged.config,
        secrets: merged.secrets.map(({ id: _id, ...secret }) => secret),
    }
    return { merged, vault, pending: !deepEqual(merged, remote) }
}
