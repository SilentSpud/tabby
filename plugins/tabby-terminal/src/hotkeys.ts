import { Injectable, HotkeyDescription, HotkeyProvider, TranslateService } from 'tabby-core'

/** @hidden */
@Injectable()
export class TerminalHotkeyProvider extends HotkeyProvider {
    hotkeys: HotkeyDescription[] = [
        {
            id: 'copy',
            name: this.translate.instant('Copy to clipboard'),
        },
        {
            id: 'paste',
            name: this.translate.instant('Paste from clipboard'),
            repeat: true,
        },
        {
            id: 'select-all',
            name: this.translate.instant('Select all'),
        },
        {
            id: 'home',
            name: this.translate.instant('Beginning of the line'),
            repeat: true,
        },
        {
            id: 'end',
            name: this.translate.instant('End of the line'),
            repeat: true,
        },
        {
            id: 'previous-word',
            name: this.translate.instant('Jump to previous word'),
            repeat: true,
        },
        {
            id: 'next-word',
            name: this.translate.instant('Jump to next word'),
            repeat: true,
        },
        {
            id: 'delete-previous-word',
            name: this.translate.instant('Delete previous word'),
            repeat: true,
        },
        {
            id: 'delete-line',
            name: this.translate.instant('Delete entire line'),
            repeat: true,
        },
        {
            id: 'delete-next-word',
            name: this.translate.instant('Delete next word'),
            repeat: true,
        },
        {
            id: 'clear',
            name: this.translate.instant('Clear terminal'),
        },
        {
            id: 'zoom-in',
            name: this.translate.instant('Zoom in'),
            repeat: true,
        },
        {
            id: 'zoom-out',
            name: this.translate.instant('Zoom out'),
            repeat: true,
        },
        {
            id: 'reset-zoom',
            name: this.translate.instant('Reset zoom'),
        },
        {
            id: 'ctrl-c',
            name: this.translate.instant('Intelligent Ctrl-C (copy/abort)'),
            repeat: true,
        },
        {
            id: 'copy-current-path',
            name: this.translate.instant('Copy current path'),
        },
        {
            id: 'search',
            name: this.translate.instant('Search'),
        },
        {
            id: 'pane-focus-all',
            name: this.translate.instant('Focus all panes at once (broadcast)'),
        },
        {
            id: 'pane-toggle-broadcast',
            name: this.translate.instant('Mark or unmark the pane for broadcast to some panes'),
        },
        {
            id: 'pane-clear-broadcast',
            name: this.translate.instant('Clear pane broadcast marks'),
        },
        {
            id: 'focus-all-tabs',
            name: this.translate.instant('Focus all tabs at once (broadcast)'),
        },
        {
            id: 'scroll-to-top',
            name: this.translate.instant('Scroll terminal to top'),
        },
        {
            id: 'scroll-page-up',
            name: this.translate.instant('Scroll terminal one page up'),
            repeat: true,
        },
        {
            id: 'scroll-up',
            name: this.translate.instant('Scroll terminal one line up'),
            repeat: true,
        },
        {
            id: 'scroll-down',
            name: this.translate.instant('Scroll terminal one line down'),
            repeat: true,
        },
        {
            id: 'scroll-page-down',
            name: this.translate.instant('Scroll terminal one page down'),
            repeat: true,
        },
        {
            id: 'scroll-to-bottom',
            name: this.translate.instant('Scroll terminal to bottom'),
        },
        {
            id: 'reconnect-tab',
            name: this.translate.instant('Reconnect current tab (Serial/Telnet/SSH)'),
        },
        {
            id: 'disconnect-tab',
            name: this.translate.instant('Disconnect current tab (Serial/Telnet/SSH)'),
        },
        {
            id: 'switch-meta-option',
            name: this.translate.instant('Toggle the Option key between Meta and normal (macOS)'),
        },
        {
            id: 'debug-save-state',
            name: this.translate.instant('Save terminal state (debug)'),
        },
        {
            id: 'debug-load-state',
            name: this.translate.instant('Load terminal state (debug)'),
        },
        {
            id: 'debug-copy-state',
            name: this.translate.instant('Copy terminal state (debug)'),
        },
        {
            id: 'debug-paste-state',
            name: this.translate.instant('Paste terminal state (debug)'),
        },
        {
            id: 'debug-save-output',
            name: this.translate.instant('Save session output (debug)'),
        },
        {
            id: 'debug-load-output',
            name: this.translate.instant('Load session output (debug)'),
        },
        {
            id: 'debug-copy-output',
            name: this.translate.instant('Copy session output (debug)'),
        },
        {
            id: 'debug-paste-output',
            name: this.translate.instant('Paste session output (debug)'),
        },
        {
            id: 'insert-new-line',
            name: this.translate.instant('Insert new line'),
            repeat: true,
        },
    ]

    constructor (private translate: TranslateService) { super() }

    async provide (): Promise<HotkeyDescription[]> {
        return this.hotkeys
    }
}

