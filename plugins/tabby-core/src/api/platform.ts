import { MenuItemOptions } from './menu'
import { Subject, Observable } from 'rxjs'

/* eslint-disable @typescript-eslint/no-unused-vars */
/** What to put on the clipboard; `html` is the rich-text alternative to `text`. */
export interface ClipboardContent {
    text: string
    html?: string
}

/** A native message dialog for `PlatformService.showMessageBox`. `defaultId` and `cancelId` are indexes into `buttons`. */
export interface MessageBoxOptions {
    type: 'warning'|'error'
    message: string
    detail?: string
    buttons: string[]
    defaultId?: number
    cancelId?: number
}

/** `response` is the index into `buttons` of the one chosen. */
export interface MessageBoxResult {
    response: number
}

/** One entry in a file picker's type filter. */
export interface FileFilter {
    name: string
    /** Without the dot */
    extensions: string[]
}

/** Options for `PlatformService.pickFile`. */
export interface PickFileOptions {
    title?: string
    filters?: FileFilter[]
    defaultPath?: string
}

/** An upload or download in progress. The source of the data drives it and the transfers UI reads its status and progress. */
export abstract class FileTransfer {
    /** Name of the file or directory, for display. */
    abstract getName (): string
    /** Expected size in bytes. */
    abstract getSize (): number
    /** Release the underlying file or stream. Also called by `cancel`. */
    abstract close (): void

    /** Bytes per second, measured over the last chunk only. */
    getSpeed (): number {
        return this.lastChunkSpeed
    }

    /** Bytes moved so far, including those of an earlier attempt this one continues. */
    getCompletedBytes (): number {
        return this.completedBytes
    }

    /** Free-form text set with `setStatus`, empty by default. */
    getStatus (): string {
        return this.status
    }

    /** The size set with `setTotalSize`, 0 until then. */
    getTotalSize (): number {
        return this.totalSize
    }

    /** True once marked completed or `getSize()` bytes have moved, unless cancelled. */
    isComplete (): boolean {
        return !this.cancelled && (this.completed || this.completedBytes >= this.getSize())
    }

    /** True after `cancel`. */
    isCancelled (): boolean {
        return this.cancelled
    }

    /** Marks the transfer cancelled and closes it; the code moving the data is expected to check `isCancelled`. */
    cancel (): void {
        this.cancelled = true
        this.close()
    }

    /** Sets the text `getStatus` returns. */
    setStatus (status: string): void {
        this.status = status
    }

    /** Records the byte count of a transfer whose size is only learned as it goes, such as a directory. */
    setTotalSize (size: number): void {
        this.totalSize = size
    }

    /** Marks the transfer finished even if fewer than `getSize()` bytes were counted. */
    setCompleted (completed: boolean): void {
        this.completed = completed
    }

    /**
     * Set by the transfer's source while an interrupted transfer can be picked up again; starts
     * that as a new transfer.
     */
    resume: (() => Promise<void>)|null = null

    /** For a transfer that continues an earlier one: the bytes that one already moved */
    protected startAt (bytes: number): void {
        this.completedBytes = bytes
        this.lastChunkStartTime = Date.now()
    }

    /** Implementations call this after moving each chunk; it updates the byte count and speed. */
    protected increaseProgress (bytes: number): void {
        if (!bytes) {
            return
        }
        this.completedBytes += bytes
        this.lastChunkSpeed = bytes * 1000 / (Date.now() - this.lastChunkStartTime)
        this.lastChunkStartTime = Date.now()
    }

    private completedBytes = 0
    private totalSize = 0
    private lastChunkStartTime = Date.now()
    private lastChunkSpeed = 0
    private cancelled = false
    private completed = false
    private status = ''
}

/** A file being saved to this machine, created by `PlatformService.startDownload`. */
export abstract class FileDownload extends FileTransfer {
    /** Append the next chunk to the destination. The caller awaits it before sending more. */
    abstract write (buffer: Uint8Array): Promise<void>

    /** Bytes the destination already holds; the source sends what follows them */
    getStartOffset (): number {
        return 0
    }

    /**
     * A new transfer of `size` bytes into the same destination, kept and continued when `append`
     * (from scratch if it holds no more than a part), else overwritten. Null where it can't be.
     */
    async reopen (_size: number, _append: boolean): Promise<FileDownload|null> {
        return null
    }
}

/** A directory tree being saved to this machine, created by `PlatformService.startDownloadDirectory`. */
export abstract class DirectoryDownload extends FileTransfer {
    /** Create a subdirectory, given relative to the download's root. */
    abstract createDirectory (relativePath: string): Promise<void>
    /** Create a file below the root and return the transfer its content is written to. */
    abstract createFile (relativePath: string, mode: number, size: number): Promise<FileDownload>
}

/** A local file being read for sending somewhere. */
export abstract class FileUpload extends FileTransfer {
    /** Unix permission bits to give the uploaded file. */
    abstract getMode (): number

    /** Return the next chunk; an empty array means end of file. */
    abstract read (): Promise<Uint8Array>

    /** Reads the whole file into memory. */
    async readAll (): Promise<Uint8Array> {
        const result = new Uint8Array(this.getSize())
        let pos = 0
        while (true) {
            const buf = await this.read()
            if (!buf.length) {
                break
            }
            result.set(buf, pos)
            pos += buf.length
        }
        return result
    }
}

/** Options for `PlatformService.startUpload`. */
export interface FileUploadOptions {
    multiple: boolean
}

/** A tree of files to upload. The root made by `startUploadFromDragEvent` has an empty name. */
export class DirectoryUpload {
    private childrens: (FileUpload|DirectoryUpload)[] = []

    constructor (private name = '') {
        // Just set name for now.
    }

    /** The directory's own name, not a path. */
    getName (): string {
        return this.name
    }

    /** The files and subdirectories directly inside. */
    getChildrens (): (FileUpload|DirectoryUpload)[] {
        return this.childrens
    }

    /** Adds a file or subdirectory. */
    pushChildren (item: FileUpload|DirectoryUpload): void {
        this.childrens.push(item)
    }
}

/** The OS light or dark appearance. */
export type PlatformTheme = 'light'|'dark'

/** The `tabby` command as a symlink the app manages (macOS, the Linux AppImage) */
export interface CLICommandStatus {
    /** e.g. `/usr/local/bin/tabby` */
    link: string
    target: string
    installed: boolean
    /** Something else already has the link's name */
    conflict: boolean
    /** The link's folder is on PATH */
    onPath: boolean
}

/** OS integration that differs between the desktop app and Tabby Web, implemented by the platform adapter plugin. Optional features have defaults that are no-ops or throw. */
export abstract class PlatformService {
    supportsWindowControls = false

    /** Emits each new transfer, which is how it reaches the transfers UI. */
    get fileTransferStarted$ (): Observable<FileTransfer> { return this.fileTransferStarted }
    /** Emits when the display's scale or metrics change. */
    get displayMetricsChanged$ (): Observable<void> { return this.displayMetricsChanged }
    /** Emits when the OS light/dark appearance changes. */
    get themeChanged$ (): Observable<PlatformTheme> { return this.themeChanged }

    protected fileTransferStarted = new Subject<FileTransfer>()
    protected displayMetricsChanged = new Subject<void>()
    protected themeChanged = new Subject<PlatformTheme>()

    /** Async since Tauri has no synchronous IPC */
    abstract readClipboard (): Promise<string>
    /** Replace the clipboard content. */
    abstract setClipboard (content: ClipboardContent): void
    /** Return the config file's YAML text. The config service calls it on load. */
    abstract loadConfig (): Promise<string>
    /** Persist the config YAML. The config service calls it on save. */
    abstract saveConfig (content: string): Promise<void>

    /** Begin saving a file, with its Unix `mode` and `size` in bytes; `filePath` skips asking for a destination. Null when the user cancels. */
    abstract startDownload (name: string, mode: number, size: number, filePath?: string): Promise<FileDownload|null>
    /** Begin saving a directory tree. Null when the user cancels. */
    abstract startDownloadDirectory (name: string, estimatedSize?: number): Promise<DirectoryDownload|null>
    /** Open `paths` for reading, or ask the user to choose files when there are none. */
    abstract startUpload (options?: FileUploadOptions, paths?: string[]): Promise<FileUpload[]>
    /** Open a directory tree for upload from `paths`, or ask the user to choose one. */
    abstract startUploadDirectory (paths?: string[]): Promise<DirectoryUpload>

    /** Turns the files and folders of a drop into uploads; unless `multiple`, only the first item is taken. */
    async startUploadFromDragEvent (event: DragEvent, multiple = false): Promise<DirectoryUpload> {
        const result = new DirectoryUpload()

        if (!event.dataTransfer) {
            return Promise.resolve(result)
        }

        const traverseFileTree = (item: any, root: DirectoryUpload = result): Promise<void> => {
            return new Promise((resolve) => {
                if (item.isFile) {
                    item.file((file: File) => {
                        const transfer = new HTMLFileUpload(file)
                        this.fileTransferStarted.next(transfer)
                        root.pushChildren(transfer)
                        resolve()
                    })
                } else if (item.isDirectory) {
                    const dirReader = item.createReader()
                    const childrenFolder = new DirectoryUpload(item.name)
                    const readEntries = async (entries: any[]): Promise<void> => {
                        if (!entries.length) {
                            resolve()
                            return
                        }
                        for (const entry of entries) {
                            await traverseFileTree(entry, childrenFolder)
                        }
                        // Directory entries arrive in batches; only an empty batch marks the end.
                        dirReader.readEntries(readEntries)
                    }
                    dirReader.readEntries(readEntries)
                    root.pushChildren(childrenFolder)
                } else {
                    resolve()
                }
            })
        }

        const promises: Promise<void>[] = []

        const items = event.dataTransfer.items
        for (let i = 0; i < items.length; i++) {
            const item = items[i].webkitGetAsEntry()
            if (item) {
                promises.push(traverseFileTree(item))
                if (!multiple) {
                    break
                }
            }
        }
        return Promise.all(promises).then(() => result)
    }

    /** Path of the config file, or null where there is none to show. */
    getConfigPath (): string|null {
        return null
    }

    /** Reveal a file in the system file manager. */
    showItemInFolder (path: string): void {
        throw new Error('Not implemented')
    }

    /** Whether a process with this name is running; false where that can't be checked. */
    async isProcessRunning (name: string): Promise<boolean> {
        return false
    }

    /** Install a plugin package at the given version. */
    async installPlugin (name: string, version: string): Promise<void> {
        throw new Error('Not implemented')
    }

    /** Remove an installed plugin package. */
    async uninstallPlugin (name: string): Promise<void> {
        throw new Error('Not implemented')
    }

    /** Path to the WinSCP executable, or null if it isn't installed. */
    getWinSCPPath (): string|null {
        throw new Error('Not implemented')
    }

    /** Run a program with the given arguments. */
    async exec (app: string, argv: string[]): Promise<void> {
        throw new Error('Not implemented')
    }

    /** Whether the OS shell integration (such as file manager menu entries) can be installed here. */
    isShellIntegrationSupported (): boolean {
        return false
    }

    /** Whether the OS shell integration is currently installed. */
    async isShellIntegrationInstalled (): Promise<boolean> {
        return false
    }

    /** Register Tabby with the OS shell. Only if `isShellIntegrationSupported`. */
    async installShellIntegration (): Promise<void> {
        throw new Error('Not implemented')
    }

    /** Undo `installShellIntegration`. */
    async uninstallShellIntegration (): Promise<void> {
        throw new Error('Not implemented')
    }

    /** `null` where the app doesn't manage the command (the installer or package does) */
    async getCLICommandStatus (): Promise<CLICommandStatus|null> {
        return null
    }

    /** Creates the `tabby` command link and returns the resulting status. */
    async installCLICommand (): Promise<CLICommandStatus> {
        throw new Error('Not implemented')
    }

    /** Removes the `tabby` command link and returns the resulting status. */
    async uninstallCLICommand (): Promise<CLICommandStatus> {
        throw new Error('Not implemented')
    }

    /** Open a local file or directory with its default application. */
    openPath (path: string): void {
        throw new Error('Not implemented')
    }

    /** The current OS appearance; `dark` unless the platform overrides it. */
    getTheme (): PlatformTheme {
        return 'dark'
    }

    /** Cached by the platform adapter at boot, so it can stay synchronous */
    abstract getOSRelease (): string
    /** Cached by the platform adapter at boot, so it can stay synchronous */
    abstract getAppVersion (): string
    /** Open a URL in the system browser or its registered handler. */
    abstract openExternal (url: string): Promise<void>
    /** Names of the installed font families, for the font pickers. */
    abstract listFonts (): Promise<string[]>
    /** Route otherwise unhandled errors to `handler`. */
    abstract setErrorHandler (handler: (_: any) => void): void
    /** Show a context menu, positioned from `event` when given. */
    abstract popupContextMenu (menu: MenuItemOptions[], event?: MouseEvent): void
    /** Show a modal dialog and resolve with the chosen button. */
    abstract showMessageBox (options: MessageBoxOptions): Promise<MessageBoxResult>
    /** Ask the user for a directory; null if cancelled. */
    abstract pickDirectory (title?: string, buttonLabel?: string, defaultPath?: string): Promise<string | null>

    /** Whether `pickDirectory` and `pickFile` open a native picker; the browser has none */
    canPickPaths (): boolean {
        return false
    }

    /** Ask the user for a file path; null if cancelled or there is no picker. */
    async pickFile (options?: PickFileOptions): Promise<string | null> {
        return null
    }
    /** Exit the application. */
    abstract quit (): void
}

/** A `FileUpload` over a browser `File`, as received from a drop or file input. */
export class HTMLFileUpload extends FileUpload {
    private stream: ReadableStream
    private reader: ReadableStreamDefaultReader

    constructor (private file: File) {
        super()
        this.stream = this.file.stream()
        this.reader = this.stream.getReader()
    }

    getName (): string {
        return this.file.name
    }

    getMode (): number {
        return 0o644
    }

    getSize (): number {
        return this.file.size
    }

    async read (): Promise<Uint8Array> {
        const result: any = await this.reader.read()
        if (result.done || !result.value) {
            return new Uint8Array(0)
        }
        const chunk = new Uint8Array(result.value)
        this.increaseProgress(chunk.length)
        return chunk
    }

    /** Does nothing for a browser file. */
    bringToFront (): void { }

    close (): void { }
}
