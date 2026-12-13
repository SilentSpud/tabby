import { Subject } from 'rxjs'
import {
    CommandLocation, CommandService, DirectoryDownload, DirectoryUpload, FileUpload, MenuItemOptions, ModalService,
    NotificationsService, PlatformService, PromptModal, posixPath as path,
} from 'tabby-core'
import type { SFTPFile, SFTPSession, SSHSession } from './host'
import { ReactiveController } from './reactive'

/** POSIX file mode bits (Node's `constants`) */
const C = {
    S_IFDIR: 0o40000,
    S_IRUSR: 0o400, S_IWUSR: 0o200, S_IXUSR: 0o100,
    S_IRGRP: 0o40, S_IWGRP: 0o20, S_IXGRP: 0o10,
    S_IROTH: 0o4, S_IWOTH: 0o2, S_IXOTH: 0o1,
}

export interface PathSegment {
    name: string
    path: string
}

/**
 * The SFTP panel logic the sidebar's browser is built on.
 *
 * The browser used to subclass tabby-ssh's Angular `SFTPPanelComponent` and
 * replace its template. That component is a Solid view now, which cannot be
 * subclassed, so its logic lives here, unchanged apart from DI: navigation,
 * opening, uploads and downloads, the mode string and the context menu.
 *
 * Also passed as `sftpPanel` to the `SFTPItemMenu` command providers
 * (tabby-ssh and tabby-tauri), which call `sftp`, `path`, `navigate()`,
 * `openCreateDirectoryModal()`, `downloadFolder()` and `downloadItem()`.
 *
 * `@Input()`s (`session`, `path`, `cwdDetectionAvailable`) are plain fields
 * set by whoever creates the panel, before `ngOnInit()`.
 */
export class SftpPanelBase extends ReactiveController {
    session: SSHSession
    readonly closed = new Subject<void>()
    sftp: SFTPSession
    fileList: SFTPFile[]|null = null
    filteredFileList: SFTPFile[] = []
    path = '/'
    readonly pathChange = new Subject<string>()
    pathSegments: PathSegment[] = []
    cwdDetectionAvailable = false
    editingPath: string|null = null
    showFilter = false
    filterText = ''
    private navigationGeneration = 0

    constructor (
        protected modals: ModalService,
        private notifications: NotificationsService,
        public platform: PlatformService,
        private commands: CommandService,
    ) {
        super()
    }

    async ngOnInit (): Promise<void> {
        this.sftp = await this.session.openSFTP()
        try {
            await this.navigate(this.path)
        } catch (error) {
            console.warn('Could not navigate to', this.path, ':', error)
            this.notifications.error(error.message)
            await this.navigate('/')
        }
    }

    async navigate (newPath: string, fallbackOnError = true): Promise<void> {
        const generation = ++this.navigationGeneration
        const previousPath = this.path
        this.path = newPath
        this.pathChange.next(this.path)

        this.clearFilter()

        let p = newPath
        this.pathSegments = []
        while (p !== '/' && p !== '.') {
            this.pathSegments.unshift({
                name: path.basename(p),
                path: p,
            })
            const parent = path.dirname(p)
            if (parent === p) {
                break
            }
            p = parent
        }

        this.fileList = null
        this.filteredFileList = []
        try {
            const files = await this.sftp.readdir(this.path)
            if (generation !== this.navigationGeneration) {
                return
            }
            this.fileList = files
        } catch (error) {
            if (generation !== this.navigationGeneration) {
                return
            }
            this.notifications.error(error instanceof Error ? error.message : String(error))
            if (previousPath && fallbackOnError) {
                await this.navigate(previousPath, false)
            } else {
                // Never leave the panel stuck on "Loading" when a directory cannot be read
                this.fileList = []
                this.updateFilteredList()
            }
            return
        }

        const dirKey = (a: SFTPFile) => a.isDirectory ? 1 : 0
        this.fileList.sort((a, b) =>
            dirKey(b) - dirKey(a) ||
            a.name.localeCompare(b.name))

        this.updateFilteredList()
    }

    getFileType (fileExtension: string): string {
        const types: [string, string[]][] = [
            ['code', ['js', 'ts', 'py', 'java', 'cpp', 'h', 'cs', 'html', 'css', 'rb', 'php', 'swift', 'go', 'kt', 'sh', 'json', 'cc', 'c', 'xml']],
            ['image', ['jpg', 'jpeg', 'png', 'gif', 'bmp']],
            ['pdf', ['pdf']],
            ['archive', ['zip', 'rar', 'tar', 'gz']],
            ['word', ['doc', 'docx']],
            ['video', ['mp4', 'avi', 'mkv', 'mov']],
            ['powerpoint', ['ppt', 'pptx']],
            ['text', ['txt', 'log']],
            ['audio', ['mp3', 'wav', 'flac']],
            ['excel', ['xls', 'xlsx']],
        ]
        const ext = fileExtension.toLowerCase()
        return types.find(([, exts]) => exts.includes(ext))?.[0] ?? 'unknown'
    }

    getIcon (item: SFTPFile): string {
        if (item.isDirectory) {
            return 'nf nf-fa-folder text-info'
        }
        if (item.isSymlink) {
            return 'nf nf-fa-link text-warning'
        }
        const fileMatch = /\.([^.]+)$/.exec(item.name)
        const extension = fileMatch ? fileMatch[1] : null
        if (extension !== null) {
            const fileType = this.getFileType(extension)
            return fileType === 'unknown' ? 'nf nf-fa-file' : `nf nf-fa-file_${fileType === 'archive' ? 'zipper' : fileType}`
        }
        return 'nf nf-fa-file'
    }

    goUp (): void {
        this.navigate(path.dirname(this.path))
    }

    async open (item: SFTPFile): Promise<void> {
        if (item.isDirectory) {
            await this.navigate(item.fullPath)
        } else if (item.isSymlink) {
            const target = path.resolve(this.path, await this.sftp.readlink(item.fullPath))
            const stat = await this.sftp.stat(target)
            if (stat.isDirectory) {
                await this.navigate(item.fullPath)
            } else {
                await this.download(item.fullPath, stat.mode, stat.size)
            }
        } else {
            await this.download(item.fullPath, item.mode, item.size)
        }
    }

    async downloadItem (item: SFTPFile): Promise<void> {
        if (item.isDirectory) {
            await this.downloadFolder(item)
            return
        }
        if (item.isSymlink) {
            const target = path.resolve(this.path, await this.sftp.readlink(item.fullPath))
            const stat = await this.sftp.stat(target)
            if (stat.isDirectory) {
                await this.downloadFolder(item)
                return
            }
            await this.download(item.fullPath, stat.mode, stat.size)
            return
        }
        await this.download(item.fullPath, item.mode, item.size)
    }

    async openCreateDirectoryModal (): Promise<void> {
        const result = await this.modals.open(PromptModal, { prompt: 'Directory name' }).result.catch(() => null) as { value?: string }|null
        const directoryName = result?.value
        if (directoryName?.trim()) {
            this.sftp.mkdir(path.join(this.path, directoryName)).then(() => {
                this.notifications.notice('The directory was created successfully')
                this.navigate(path.join(this.path, directoryName))
            }).catch(() => {
                this.notifications.error('The directory could not be created')
            })
        }
    }

    async upload (): Promise<void> {
        const transfers = await this.platform.startUpload({ multiple: true })
        await Promise.all(transfers.map(t => this.uploadOne(t)))
    }

    async uploadFolder (): Promise<void> {
        const transfer = await this.platform.startUploadDirectory()
        await this.uploadOneFolder(transfer)
    }

    async uploadOneFolder (transfer: DirectoryUpload, accumPath = ''): Promise<void> {
        const savedPath = this.path
        for (const t of transfer.getChildrens()) {
            if (t instanceof DirectoryUpload) {
                try {
                    await this.sftp.mkdir(path.join(this.path, accumPath, t.getName()))
                } catch {
                    // Intentionally ignoring errors from making duplicate dirs.
                }
                await this.uploadOneFolder(t, path.join(accumPath, t.getName()))
            } else {
                await this.sftp.upload(path.join(this.path, accumPath, t.getName()), t)
            }
        }
        if (this.path === savedPath) {
            await this.navigate(this.path)
        }
    }

    async uploadOne (transfer: FileUpload): Promise<void> {
        const savedPath = this.path
        await this.sftp.upload(path.join(this.path, transfer.getName()), transfer)
        if (this.path === savedPath) {
            await this.navigate(this.path)
        }
    }

    async download (itemPath: string, mode: number, size: number): Promise<void> {
        const transfer = await this.platform.startDownload(path.basename(itemPath), mode, size)
        if (!transfer) {
            return
        }
        this.sftp.download(itemPath, transfer)
    }

    async downloadFolder (folder: SFTPFile): Promise<void> {
        try {
            const transfer = await this.platform.startDownloadDirectory(folder.name, 0)
            if (!transfer) {
                return
            }
            // Start background size calculation and download simultaneously
            const sizeCalculationPromise = this.calculateFolderSizeAndUpdate(folder, transfer)
            const downloadPromise = this.downloadFolderRecursive(folder, transfer, '')
            try {
                await Promise.all([sizeCalculationPromise, downloadPromise])
                transfer.setStatus('')
                transfer.setCompleted(true)
            } catch (error) {
                transfer.cancel()
                throw error
            } finally {
                transfer.close()
            }
        } catch (error) {
            this.notifications.error(`Failed to download folder: ${error.message}`)
            throw error
        }
    }

    private async calculateFolderSizeAndUpdate (folder: SFTPFile, transfer: DirectoryDownload): Promise<number> {
        let totalSize = 0
        const items = await this.sftp.readdir(folder.fullPath)
        for (const item of items) {
            if (item.isDirectory) {
                totalSize += await this.calculateFolderSizeAndUpdate(item, transfer)
            } else {
                totalSize += item.size
            }
            transfer.setTotalSize(totalSize)
        }
        return totalSize
    }

    private async downloadFolderRecursive (folder: SFTPFile, transfer: DirectoryDownload, relativePath: string): Promise<void> {
        const items = await this.sftp.readdir(folder.fullPath)
        for (const item of items) {
            if (transfer.isCancelled()) {
                throw new Error('Download cancelled')
            }
            const itemRelativePath = relativePath ? `${relativePath}/${item.name}` : item.name
            transfer.setStatus(itemRelativePath)
            if (item.isDirectory) {
                await transfer.createDirectory(itemRelativePath)
                await this.downloadFolderRecursive(item, transfer, itemRelativePath)
            } else {
                const fileDownload = await transfer.createFile(itemRelativePath, item.mode, item.size)
                await this.sftp.download(item.fullPath, fileDownload)
            }
        }
    }

    getModeString (item: SFTPFile): string {
        const s = 'SGdrwxrwxrwx'
        const e = '   ---------'
        const c = [
            0o4000, 0o2000, C.S_IFDIR,
            C.S_IRUSR, C.S_IWUSR, C.S_IXUSR,
            C.S_IRGRP, C.S_IWGRP, C.S_IXGRP,
            C.S_IROTH, C.S_IWOTH, C.S_IXOTH,
        ]
        let result = ''
        for (let i = 0; i < c.length; i++) {
            result += item.mode & c[i] ? s[i] : e[i]
        }
        return result
    }

    async buildContextMenu (item: SFTPFile): Promise<MenuItemOptions[]> {
        return this.commands.buildContextMenu([{ sftpItem: item, sftpPanel: this as any }], CommandLocation.SFTPItemMenu)
    }

    async showContextMenu (item: SFTPFile, event: MouseEvent): Promise<void> {
        event.preventDefault()
        this.platform.popupContextMenu(await this.buildContextMenu(item), event)
    }

    get shouldShowCWDTip (): boolean {
        return !window.localStorage.sshCWDTipDismissed
    }

    dismissCWDTip (): void {
        window.localStorage.sshCWDTipDismissed = 'true'
    }

    editPath (): void {
        this.editingPath = this.path
    }

    confirmPath (): void {
        if (this.editingPath === null) {
            return
        }
        this.navigate(this.editingPath)
        this.editingPath = null
    }

    close (): void {
        this.closed.next()
    }

    clearFilter (): void {
        this.showFilter = false
        this.filterText = ''
        this.updateFilteredList()
    }

    onFilterChange (): void {
        this.updateFilteredList()
    }

    protected updateFilteredList (): void {
        if (!this.fileList) {
            this.filteredFileList = []
            return
        }
        if (!this.showFilter || this.filterText.trim() === '') {
            this.filteredFileList = this.fileList
            return
        }
        this.filteredFileList = this.fileList.filter(item =>
            item.name.toLowerCase().includes(this.filterText.toLowerCase()),
        )
    }

    /** Called by the owner when the panel is destroyed (was Angular's). */
    ngOnDestroy (): void {
        this.closed.complete()
        this.pathChange.complete()
    }
}
