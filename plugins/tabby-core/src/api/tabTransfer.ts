import type { RecoveryToken } from './tabRecovery'

/**
 * A tab getting ready to move to another window (`BaseTabComponent.prepareTransfer()`):
 * docs/tabs-across-windows.md
 */
export interface TabTransfer {
    /** Recreates the tab, live, in the other window (through the tab recovery providers) */
    token: RecoveryToken
    /** The other window took the tab over: let go of its sessions without ending them */
    commit (): Promise<void>
    /** The move failed: carry on as before */
    cancel (): Promise<void>
}

/** Another window a tab can move to */
export interface TabTransferTarget {
    id: string
    title: string
}

/** A tab another window sent to this one */
export interface IncomingTabTransfer {
    id: number
    source: string
    token: RecoveryToken
}

/** How a tab sent to another window ended; `error` explains a failure. */
export interface TabTransferResult {
    id: number
    ok: boolean
    error?: string
}
