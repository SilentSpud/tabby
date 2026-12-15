import type { ConfigService, PlatformService } from 'tabby-core'

export interface XtermSelectionHost {
    getSelection (): string
    getSelectionAsHTML (): string
    copySelection (): void
}

/** Copying the selection, as text or HTML, and copy-on-select */
export class XtermClipboard {
    copyOnSelect = false
    /** A search moves the selection: that one isn't the user's to copy */
    private skipNextSelectionCopy = false

    constructor (
        private config: ConfigService,
        private platform: PlatformService,
        private host: XtermSelectionHost,
    ) { }

    selectionChanged (): void {
        if (this.host.getSelection()) {
            if (this.copyOnSelect && !this.skipNextSelectionCopy) {
                this.host.copySelection()
            }
            this.skipNextSelectionCopy = false
        }
    }

    /** Before a search selects its match */
    searching (): void {
        if (this.copyOnSelect) {
            this.skipNextSelectionCopy = true
        }
    }

    copy (): void {
        const text = this.host.getSelection()
        if (!text.trim().length) {
            return
        }
        if (text.length < 1024 * 32 && this.config.store.terminal.copyAsHTML) {
            this.platform.setClipboard({
                text: this.host.getSelection(),
                html: this.host.getSelectionAsHTML(),
            })
        } else {
            this.platform.setClipboard({
                text: this.host.getSelection(),
            })
        }
    }
}
