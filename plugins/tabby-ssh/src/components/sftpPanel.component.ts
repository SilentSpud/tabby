import {
    Injectable, FileUpload, DirectoryUpload, DirectoryDownload, MenuItemOptions, NotificationsService, PlatformService,
    CommandService, CommandLocation, ModalService, EventEmitter, Version, posixPath as path,
} from 'tabby-core'
import { SFTPSession, SFTPFile } from '../session/sftp'
import type { SSHSession } from '../session/ssh'
import { SFTPCreateDirectoryModal } from './sftpCreateDirectoryModal.component'
import { sftpListingCache } from './sftpListingCache'
import { SFTPPanelView } from './sftpPanel.view'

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
 * The SFTP file browser: state and actions (navigation, upload, download,
 * context menu). Its Solid view is {@link SFTPPanelView} (`static view`); mount
 * it with `<SFTPPanel session=… />` from `sftpPanel.view.tsx`, or pass an
 * existing instance (`<SFTPPanel panel=… />`).
 *
 * Kept as a class, as in the Angular version, because plugins subclass it,
 * narrow with `instanceof`, use `SFTPPanelComponent['sftp']` as a type, and
 * receive it as `context.sftpPanel` in SFTP item commands.
 *
 * Inputs (`session`, `path`) are plain fields set
 * before `ngOnInit()`. Outputs are `EventEmitter`s (`closed`, `pathChange`).
 * Fields the view shows are reactive (getters backed by a `Version`).
 */
@Injectable()
export class SFTPPanelComponent {
    /** The Solid component that renders an instance; subclasses may replace it. */
    static view = SFTPPanelView

    /** Input: the SSH connection to browse */
    session: SSHSession
    readonly closed = new EventEmitter<void>()
    readonly pathChange = new EventEmitter<string>()

    protected changed = new Version('sftp-panel')
    private _sftp: SFTPSession
    private _path = '/'
    private _fileList: SFTPFile[]|null = null
    private _filteredFileList: SFTPFile[] = []
    private _pathSegments: PathSegment[] = []
    private _editingPath: string|null = null
    private _showFilter = false
    private _filterText = ''
    private navigationGeneration = 0
    private _connecting = false
    private _connectionError: string|null = null

    /** The open SFTP channel, set once {@link connect} succeeds. */
    get sftp (): SFTPSession { this.changed.track(); return this._sftp }
    set sftp (value: SFTPSession) { this._sftp = value; this.changed.bump() }
    /** Input and output (`[(path)]`) */
    get path (): string { this.changed.track(); return this._path }
    set path (value: string) { this._path = value; this.changed.bump() }
    /** The current directory's entries, directories first; null while loading. */
    get fileList (): SFTPFile[]|null { this.changed.track(); return this._fileList }
    set fileList (value: SFTPFile[]|null) { this._fileList = value; this.changed.bump() }
    /** The entries the view shows: {@link fileList} narrowed by the filter. */
    get filteredFileList (): SFTPFile[] { this.changed.track(); return this._filteredFileList }
    set filteredFileList (value: SFTPFile[]) { this._filteredFileList = value; this.changed.bump() }
    /** Breadcrumbs of the current path, from the top, without the root. */
    get pathSegments (): PathSegment[] { this.changed.track(); return this._pathSegments }
    set pathSegments (value: PathSegment[]) { this._pathSegments = value; this.changed.bump() }
    /** The text of the path input, or null when the path is shown as breadcrumbs. */
    get editingPath (): string|null { this.changed.track(); return this._editingPath }
    set editingPath (value: string|null) { this._editingPath = value; this.changed.bump() }
    /** Whether the name filter is open. */
    get showFilter (): boolean { this.changed.track(); return this._showFilter }
    set showFilter (value: boolean) { this._showFilter = value; this.changed.bump() }
    /** The name filter, matched case-insensitively as a substring. */
    get filterText (): string { this.changed.track(); return this._filterText }
    set filterText (value: string) { this._filterText = value; this.changed.bump() }
    /** True while (re)opening the SFTP channel */
    get connecting (): boolean { this.changed.track(); return this._connecting }
    set connecting (value: boolean) { this._connecting = value; this.changed.bump() }
    /** Why the SFTP channel could not be opened, or why it went away; null while it works */
    get connectionError (): string|null { this.changed.track(); return this._connectionError }
    set connectionError (value: string|null) { this._connectionError = value; this.changed.bump() }
    /** Whether file actions can run: the channel is open */
    get connected (): boolean { return !!this.sftp && !this.connecting && this.connectionError === null }

    constructor (
        protected modals: ModalService,
        protected notifications: NotificationsService,
        public platform: PlatformService,
        protected commands: CommandService,
    ) { }

    /**
     * Opens the SFTP channel and lists `path`. Rejects when the channel cannot be opened (subclasses
     * rely on that); the error is also kept in `connectionError` for the view, which offers
     * {@link retry}.
     */
    async ngOnInit (): Promise<void> {
        await this.connect()
    }

    /** Opens the SFTP channel again after it failed or closed. Errors show in the panel. */
    async retry (): Promise<void> {
        if (this._connecting) {
            return
        }
        await this.connect().catch(error => console.warn('SFTP panel could not reconnect:', error))
    }

    /** Opens the SFTP channel and lists `path`, falling back to `/` if it cannot be listed. Rejects if the channel cannot be opened. */
    protected async connect (): Promise<void> {
        this.connecting = true
        this.connectionError = null
        let sftp: SFTPSession
        try {
            sftp = await this.session.openSFTP()
        } catch (error) {
            this.connectionError = error instanceof Error ? error.message : String(error)
            throw error
        } finally {
            this.connecting = false
        }
        this.sftp = sftp
        sftp.changed$.subscribe(changed => this.onRemoteChange(changed))
        sftp.closed$.subscribe({
            complete: () => {
                if (this._sftp === sftp && this._connectionError === null) {
                    this.connectionError = 'The SFTP channel was closed'
                }
            },
        })
        try {
            await this.navigate(this._path)
        } catch (error) {
            console.warn('Could not navigate to', this._path, ':', error)
            this.notifications.error(error.message)
            await this.navigate('/')
        }
    }

    /** Lists the directory again, even when a recent listing is kept */
    async refresh (): Promise<void> {
        await this.navigate(this._path, true, true)
    }

    private onRemoteChange (changed: string): void {
        sftpListingCache(this.session).invalidate(changed)
        const directory = path.dirname(changed)
        if (directory !== this._path) {
            return
        }
        // A change often comes with a navigation of its own (after an upload); a burst needs one read
        const generation = this.navigationGeneration
        setTimeout(() => {
            if (generation === this.navigationGeneration && this._path === directory && this._sftp) {
                this.navigate(directory, false)
            }
        }, 300)
    }

    /**
     * Lists `newPath` and emits `pathChange`. With `fallbackOnError`, an unreadable directory sends the panel back to the previous one.
     * @param fresh - Read the directory even when a recent listing is kept
     */
    async navigate (newPath: string, fallbackOnError = true, fresh = false): Promise<void> {
        const generation = ++this.navigationGeneration
        const previousPath = this._path
        this.path = newPath
        this.pathChange.next(newPath)

        this.clearFilter()

        let p = newPath
        const segments: PathSegment[] = []
        while (p !== '/' && p !== '.') {
            segments.unshift({
                name: path.basename(p),
                path: p,
            })
            const parent = path.dirname(p)
            if (parent === p) {
                break
            }
            p = parent
        }
        this.pathSegments = segments

        const cache = sftpListingCache(this.session)
        const kept = fresh ? null : cache.get(newPath)
        if (kept) {
            this.fileList = kept
            this.updateFilteredList()
            return
        }

        this.fileList = null
        this.filteredFileList = []
        let files: SFTPFile[]
        try {
            files = await this._sftp.readdir(newPath)
            if (generation !== this.navigationGeneration) {
                return
            }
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
        files.sort((a, b) =>
            dirKey(b) - dirKey(a) ||
            a.name.localeCompare(b.name))
        cache.set(newPath, files)
        this.fileList = files

        this.updateFilteredList()
    }

    /** Maps a file extension to a category such as `code` or `image`, or `unknown`. */
    getFileType (fileExtension: string): string {
        const codeExtensions = ['js', 'ts', 'py', 'java', 'cpp', 'h', 'cs', 'html', 'css', 'rb', 'php', 'swift', 'go', 'kt', 'sh', 'json', 'cc', 'c', 'xml']
        const imageExtensions = ['jpg', 'jpeg', 'png', 'gif', 'bmp']
        const pdfExtensions = ['pdf']
        const archiveExtensions = ['zip', 'rar', 'tar', 'gz']
        const wordExtensions = ['doc', 'docx']
        const videoExtensions = ['mp4', 'avi', 'mkv', 'mov']
        const powerpointExtensions = ['ppt', 'pptx']
        const textExtensions = ['txt', 'log']
        const audioExtensions = ['mp3', 'wav', 'flac']
        const excelExtensions = ['xls', 'xlsx']

        const lowerCaseExtension = fileExtension.toLowerCase()

        if (codeExtensions.includes(lowerCaseExtension)) {
            return 'code'
        } else if (imageExtensions.includes(lowerCaseExtension)) {
            return 'image'
        } else if (pdfExtensions.includes(lowerCaseExtension)) {
            return 'pdf'
        } else if (archiveExtensions.includes(lowerCaseExtension)) {
            return 'archive'
        } else if (wordExtensions.includes(lowerCaseExtension)) {
            return 'word'
        } else if (videoExtensions.includes(lowerCaseExtension)) {
            return 'video'
        } else if (powerpointExtensions.includes(lowerCaseExtension)) {
            return 'powerpoint'
        } else if (textExtensions.includes(lowerCaseExtension)) {
            return 'text'
        } else if (audioExtensions.includes(lowerCaseExtension)) {
            return 'audio'
        } else if (excelExtensions.includes(lowerCaseExtension)) {
            return 'excel'
        } else {
            return 'unknown'
        }
    }

    /** Icon classes for an entry, by kind and extension. */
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

            switch (fileType) {
                case 'unknown':
                    return 'nf nf-fa-file'
                default:
                    return `nf nf-fa-file_${fileType === 'archive' ? 'zipper' : fileType}`
            }
        }
        return 'nf nf-fa-file'
    }

    /** Navigates to the parent directory. */
    goUp (): void {
        this.navigate(path.dirname(this._path))
    }

    /** What activating an entry does: enters a directory or a link to one, downloads anything else. */
    async open (item: SFTPFile): Promise<void> {
        if (item.isDirectory) {
            await this.navigate(item.fullPath)
        } else if (item.isSymlink) {
            const target = path.resolve(this._path, await this._sftp.readlink(item.fullPath))
            const stat = await this._sftp.stat(target)
            if (stat.isDirectory) {
                await this.navigate(item.fullPath)
            } else {
                await this.download(item.fullPath, stat.mode, stat.size)
            }
        } else {
            await this.download(item.fullPath, item.mode, item.size)
        }
    }

    /** Downloads a file or a whole folder, following symlinks. */
    async downloadItem (item: SFTPFile): Promise<void> {
        if (item.isDirectory) {
            await this.downloadFolder(item)
            return
        }

        if (item.isSymlink) {
            const target = path.resolve(this._path, await this._sftp.readlink(item.fullPath))
            const stat = await this._sftp.stat(target)
            if (stat.isDirectory) {
                await this.downloadFolder(item)
                return
            }
            await this.download(item.fullPath, stat.mode, stat.size)
            return
        }

        await this.download(item.fullPath, item.mode, item.size)
    }

    /** Asks for a name, creates that directory here and navigates into it. */
    async openCreateDirectoryModal (): Promise<void> {
        const directoryName = await this.modals.open<Record<string, never>, string>(SFTPCreateDirectoryModal).result.catch(() => null)
        if (directoryName?.trim()) {
            const target = path.join(this._path, directoryName)
            this._sftp.mkdir(target).then(() => {
                this.notifications.notice('The directory was created successfully')
                this.navigate(target)
            }).catch(() => {
                this.notifications.error('The directory could not be created')
            })
        }
    }

    /** Asks for files and uploads them into the current directory. */
    async upload (): Promise<void> {
        const transfers = await this.platform.startUpload({ multiple: true })
        await Promise.all(transfers.map(t => this.uploadOne(t)))
    }

    /** Asks for a local folder and uploads its contents into the current directory. */
    async uploadFolder (): Promise<void> {
        const transfer = await this.platform.startUploadDirectory()
        await this.uploadOneFolder(transfer)
    }

    /** Uploads a directory tree into the current directory; `accumPath` is the subpath reached by the recursion. */
    async uploadOneFolder (transfer: DirectoryUpload, accumPath = ''): Promise<void> {
        const savedPath = this._path
        for (const t of transfer.getChildrens()) {
            if (t instanceof DirectoryUpload) {
                try {
                    await this._sftp.mkdir(path.join(savedPath, accumPath, t.getName()))
                } catch {
                    // Intentionally ignoring errors from making duplicate dirs.
                }
                await this.uploadOneFolder(t, path.join(accumPath, t.getName()))
            } else {
                await this._sftp.upload(path.join(savedPath, accumPath, t.getName()), t)
            }
        }
        if (this._path === savedPath) {
            await this.navigate(this._path)
        }
    }

    /** Uploads one file into the current directory, then relists it if still shown. */
    async uploadOne (transfer: FileUpload): Promise<void> {
        const savedPath = this._path
        await this._sftp.upload(path.join(savedPath, transfer.getName()), transfer)
        if (this._path === savedPath) {
            await this.navigate(this._path)
        }
    }

    /** Asks where to save and downloads a file, reporting a failure; `mode` and `size` describe the remote file. */
    async download (itemPath: string, mode: number, size: number): Promise<void> {
        const transfer = await this.platform.startDownload(path.basename(itemPath), mode, size)
        if (!transfer) {
            return
        }
        try {
            await this._sftp.download(itemPath, transfer)
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            // `isCancelled()` can't tell: a failed transfer is cancelled too
            if (message !== 'Download cancelled') {
                this.notifications.error(`Failed to download ${path.basename(itemPath)}: ${message}`)
            }
        }
    }

    /** Asks where to save and downloads a directory recursively. */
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

    private async calculateFolderSizeAndUpdate (folder: SFTPFile, transfer: DirectoryDownload) {
        let totalSize = 0
        const items = await this._sftp.readdir(folder.fullPath)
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
        const items = await this._sftp.readdir(folder.fullPath)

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
                await this._sftp.download(item.fullPath, fileDownload)
            }
        }
    }

    /** The entry's permissions in `ls -l` style. */
    getModeString (item: SFTPFile): string {
        return modeString(item.mode)
    }

    /** The menu of an entry, assembled from commands at `CommandLocation.SFTPItemMenu`. */
    async buildContextMenu (item: SFTPFile): Promise<MenuItemOptions[]> {
        return this.commands.buildContextMenu([{ sftpItem: item, sftpPanel: this }], CommandLocation.SFTPItemMenu)
    }

    /** Pops up {@link buildContextMenu} at the pointer. */
    async showContextMenu (item: SFTPFile, event: MouseEvent): Promise<void> {
        event.preventDefault()
        this.platform.popupContextMenu(await this.buildContextMenu(item), event)
    }

    /** Turns the breadcrumbs into an input holding the current path. */
    editPath (): void {
        this.editingPath = this._path
    }

    /** Navigates to the typed path and leaves path editing. */
    confirmPath (): void {
        if (this._editingPath === null) {
            return
        }
        this.navigate(this._editingPath)
        this.editingPath = null
    }

    /** Asks the host to close the panel by emitting `closed`. */
    close (): void {
        this.closed.emit()
    }

    /** Closes the filter and shows all entries again. */
    clearFilter (): void {
        this.showFilter = false
        this.filterText = ''
        this.updateFilteredList()
    }

    /** Reapplies the filter; the view calls it as the text changes. */
    onFilterChange (): void {
        this.updateFilteredList()
    }

    /** Recomputes {@link filteredFileList} from the listing and the filter. */
    protected updateFilteredList (): void {
        if (!this._fileList) {
            this.filteredFileList = []
            return
        }

        if (!this._showFilter || this._filterText.trim() === '') {
            this.filteredFileList = this._fileList
            return
        }

        const query = this._filterText.toLowerCase()
        this.filteredFileList = this._fileList.filter(item => item.name.toLowerCase().includes(query))
    }
}

/** `ls -l`-style permission string (with setuid/setgid shown as S/G) */
export function modeString (mode: number): string {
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
        result += mode & c[i] ? s[i] : e[i]
    }
    return result
}
