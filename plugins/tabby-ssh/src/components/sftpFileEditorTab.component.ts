import {
    BaseTabComponent, Injectable, Injector, ModalService, NotificationsService, PlatformService, TranslateService, Version,
    confirmDiff, posixPath, type TabCloseResult,
} from 'tabby-core'
import type { SFTPSession } from '../session/sftp'
import { writeRemoteText } from '../sftpEdit'
import { SFTPFileEditorTabView } from './sftpFileEditorTab.view'

/**
 * A remote file opened for editing from the SFTP panel ("Edit in Tabby"). Saving shows a diff
 * against what was last loaded or saved, then writes the file back over SFTP.
 * Inputs: `sftp`, `path`, `savedContent`.
 */
@Injectable()
export class SFTPFileEditorTabComponent extends BaseTabComponent {
    static view = SFTPFileEditorTabView
    static hostTag = 'sftp-file-editor-tab'

    sftp: SFTPSession
    path: string

    /** The file as last read or written */
    get savedContent (): string { this.changed.track(); return this._savedContent }
    set savedContent (value: string) {
        const wasClean = this._content === null || this._content === this._savedContent
        this._savedContent = value
        if (wasClean) {
            this._content = value
        }
        this.changed.bump()
        this.updateTitle()
    }

    get content (): string { this.changed.track(); return this._content ?? this._savedContent }
    set content (value: string) { this._content = value; this.changed.bump(); this.updateTitle() }

    get dirty (): boolean { return this.content !== this.savedContent }
    get saving (): boolean { this.changed.track(); return this._saving }

    private _savedContent = ''
    private _content: string|null = null
    private _saving = false
    private changed = new Version('sftp-file-editor')

    constructor (
        injector: Injector,
        private modals: ModalService,
        private notifications: NotificationsService,
        private platform: PlatformService,
        private translate: TranslateService,
    ) {
        super(injector)
    }

    ngOnInit (): void {
        this.updateTitle()
    }

    get filename (): string {
        return posixPath.basename(this.path)
    }

    /** Asks with a diff, then writes. False when there was nothing to save, or the user cancelled */
    async save (): Promise<boolean> {
        if (this._saving) {
            return false
        }
        const edited = this.content
        if (edited === this._savedContent) {
            this.notifications.notice(this.translate.instant('There are no changes to save'))
            return false
        }
        this._saving = true
        this.changed.bump()
        try {
            const confirmed = await confirmDiff(this.modals, {
                title: this.translate.instant('Save {path}?', { path: this.path }),
                original: this._savedContent,
                modified: edited,
                filename: this.filename,
            })
            if (!confirmed) {
                return false
            }
            await writeRemoteText(this.sftp, this.path, edited)
            this.savedContent = edited
            this.notifications.notice(this.translate.instant('Saved {name}', { name: this.filename }))
            return true
        } catch (error) {
            this.notifications.error(this.translate.instant('Could not save {name}', { name: this.filename }), String(error?.message ?? error))
            return false
        } finally {
            this._saving = false
            this.changed.bump()
        }
    }

    async canClose (): Promise<TabCloseResult> {
        if (!this.dirty) {
            return true
        }
        const response = (await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant('{name} has unsaved changes', { name: this.filename }),
            detail: this.path,
            buttons: [
                this.translate.instant('Save'),
                this.translate.instant('Discard'),
                this.translate.instant('Cancel'),
            ],
            defaultId: 0,
            cancelId: 2,
        })).response
        if (response === 0) {
            return await this.save() ? 'confirmed' : false
        }
        return response === 1 ? 'confirmed' : false
    }

    private updateTitle (): void {
        if (this.path) {
            this.setTitle(`${this.dirty ? '● ' : ''}${this.filename}`)
        }
    }
}
