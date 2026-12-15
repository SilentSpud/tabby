import { AppService, Injectable, NotificationsService, TranslateService, formatFileSize } from 'tabby-core'
import type { SFTPFile, SFTPSession } from '../session/sftp'
import { MAX_EDIT_SIZE, SFTPEditError, readRemoteText } from '../sftpEdit'
import { SFTPFileEditorTabComponent } from '../components/sftpFileEditorTab.component'

/** "Edit in Tabby": opens remote text files in an editor tab */
@Injectable({ providedIn: 'root' })
export class SFTPEditorService {
    /** Files still being read, so a second click joins the first instead of opening another tab */
    private opening = new WeakMap<SFTPSession, Map<string, Promise<SFTPFileEditorTabComponent|null>>>()

    private constructor (
        private app: AppService,
        private notifications: NotificationsService,
        private translate: TranslateService,
    ) { }

    /** The editor tab, or null when the file can't be edited (the user has been told why) */
    async edit (sftp: SFTPSession, item: SFTPFile): Promise<SFTPFileEditorTabComponent|null> {
        const existing = this.app.tabs.find(tab => tab instanceof SFTPFileEditorTabComponent && tab.sftp === sftp && tab.path === item.fullPath)
        if (existing) {
            this.app.selectTab(existing)
            return existing as SFTPFileEditorTabComponent
        }
        let pending = this.opening.get(sftp)
        if (!pending) {
            pending = new Map()
            this.opening.set(sftp, pending)
        }
        const inFlight = pending.get(item.fullPath)
        if (inFlight) {
            return inFlight
        }
        const opened = this.open(sftp, item)
        pending.set(item.fullPath, opened)
        try {
            return await opened
        } finally {
            pending.delete(item.fullPath)
        }
    }

    private async open (sftp: SFTPSession, item: SFTPFile): Promise<SFTPFileEditorTabComponent|null> {
        const name = item.name
        let content: string
        try {
            // A symlink's listing has the link's own size and type
            const target = item.isSymlink ? await sftp.stat(item.fullPath) : item
            if (target.isDirectory) {
                return null
            }
            content = await readRemoteText(sftp, item.fullPath, target.size)
        } catch (error) {
            if (error instanceof SFTPEditError && error.reason === 'too-large') {
                this.notifications.error(
                    this.translate.instant('{name} is too large to edit in Tabby', { name }),
                    this.translate.instant('Files up to {size} can be edited here. Download it instead.', { size: formatFileSize(MAX_EDIT_SIZE) }),
                )
            } else if (error instanceof SFTPEditError) {
                this.notifications.error(
                    this.translate.instant('{name} is not a text file', { name }),
                    this.translate.instant('Only UTF-8 text can be edited here. Download it instead.'),
                )
            } else {
                this.notifications.error(this.translate.instant('Could not open {name}', { name }), String(error?.message ?? error))
            }
            return null
        }
        return this.app.openNewTabRaw({
            type: SFTPFileEditorTabComponent,
            inputs: { sftp, path: item.fullPath, savedContent: content },
        })
    }
}
