import { Injectable, PlatformService, ClipboardContent, Platform, MenuItemOptions, MessageBoxOptions, MessageBoxResult, DirectoryUpload, FileUpload, FileDownload, DirectoryDownload, FileUploadOptions, TranslateService, FileTransfer, PlatformTheme, type CLICommandStatus, Backend, hostPath, resolveInsideBase, hostInfo } from 'tabby-core'
import { readText, writeText, writeHtml } from '@tauri-apps/plugin-clipboard-manager'
import { open as openDialog, save as saveDialog, message as messageDialog } from '@tauri-apps/plugin-dialog'
import { openUrl, revealItemInDir } from '@tauri-apps/plugin-opener'
import { invoke } from '@tauri-apps/api/core'
import { Menu, MenuItemOptions as TauriMenuItemOptions, SubmenuOptions, CheckMenuItemOptions, PredefinedMenuItemOptions } from '@tauri-apps/api/menu'
import { LogicalPosition } from '@tauri-apps/api/dpi'
import { TauriHostAppService } from './hostApp.service'
import { TauriHostWindow } from './hostWindow.service'
import { TauriShellIntegrationService } from './shellIntegration.service'
import { tauriHost } from '../host'
import { mapMessageBoxButtons, resolveMessageBoxResult } from '../messageBox'

const CHUNK_SIZE = 256 * 1024

type TauriMenuItem = TauriMenuItemOptions|SubmenuOptions|CheckMenuItemOptions|PredefinedMenuItemOptions

@Injectable({ providedIn: 'root' })
export class TauriPlatformService extends PlatformService {
    supportsWindowControls = true
    private safeExternalSchemes = new Set(['http', 'https', 'ftp', 'mailto'])
    private configPath: string|null = null
    private winSCPPath: string|null = null
    private darkMedia = window.matchMedia('(prefers-color-scheme: dark)')

    constructor (
        private hostApp: TauriHostAppService,
        private hostWindow: TauriHostWindow,
        private shellIntegration: TauriShellIntegrationService,
        private translate: TranslateService,
        private backend: Backend,
    ) {
        super()

        this.backend.config.path().then(p => this.configPath = p).catch(() => null)

        this.hostWindow.window.onThemeChanged(() => {
            this.themeChanged.next(this.getTheme())
        }).catch(() => null)
        this.darkMedia.addEventListener('change', () => {
            this.themeChanged.next(this.getTheme())
        })
        this.hostWindow.window.onScaleChanged(() => {
            this.displayMetricsChanged.next()
        }).catch(() => null)

        if (this.hostApp.platform === Platform.Windows) {
            this.detectWinSCP().catch(() => null)
        }
    }

    async getAllFiles (dir: string, root: DirectoryUpload): Promise<DirectoryUpload> {
        const items = await this.backend.fs.readDir(dir)
        for (const item of items) {
            const itemPath = hostPath.join(dir, item.name)
            if (item.isDirectory) {
                root.pushChildren(await this.getAllFiles(itemPath, new DirectoryUpload(item.name)))
            } else {
                const file = new TauriFileUpload(itemPath, this.backend)
                await file.open()
                root.pushChildren(file)
                this.fileTransferStarted.next(file)
            }
        }
        return root
    }

    async readClipboard (): Promise<string> {
        try {
            return await readText()
        } catch {
            // Empty or non-text clipboard
            return ''
        }
    }

    setClipboard (content: ClipboardContent): void {
        const p = content.html ? writeHtml(content.html, content.text) : writeText(content.text)
        p.catch(error => console.error('Could not write to the clipboard:', error))
    }

    async installPlugin (name: string, version: string): Promise<void> {
        await this.backend.plugins.install(name, version)
    }

    async uninstallPlugin (name: string): Promise<void> {
        await this.backend.plugins.uninstall(name)
    }

    async isProcessRunning (_name: string): Promise<boolean> {
        // No process list command; used only for Pageant detection, which russh handles
        return false
    }

    getWinSCPPath (): string|null {
        return this.winSCPPath
    }

    async exec (app: string, argv: string[]): Promise<void> {
        await this.backend.process.spawnDetached({ command: app, args: argv })
    }

    isShellIntegrationSupported (): boolean {
        return this.shellIntegration.isSupported()
    }

    async isShellIntegrationInstalled (): Promise<boolean> {
        return this.shellIntegration.isInstalled()
    }

    async installShellIntegration (): Promise<void> {
        await this.shellIntegration.install()
    }

    async uninstallShellIntegration (): Promise<void> {
        await this.shellIntegration.remove()
    }

    async getCLICommandStatus (): Promise<CLICommandStatus|null> {
        return invoke<CLICommandStatus|null>('cli_command_status')
    }

    async installCLICommand (): Promise<CLICommandStatus> {
        return invoke<CLICommandStatus>('cli_command_install')
    }

    async uninstallCLICommand (): Promise<CLICommandStatus> {
        return invoke<CLICommandStatus>('cli_command_uninstall')
    }

    async loadConfig (): Promise<string> {
        return this.backend.config.read()
    }

    async saveConfig (content: string): Promise<void> {
        await this.hostApp.saveConfig(content)
    }

    getConfigPath (): string|null {
        return this.configPath
    }

    showItemInFolder (p: string): void {
        revealItemInDir(p).catch(error => console.error('Could not reveal', p, error))
    }

    async openExternal (url: string): Promise<void> {
        const scheme = this.getExternalScheme(url)
        if (scheme && this.safeExternalSchemes.has(scheme)) {
            await openUrl(url)
        } else {
            await this.confirmAndOpenExternal(url)
        }
    }

    private getExternalScheme (url: string): string | null {
        try {
            const protocol = new URL(url.trim()).protocol
            return protocol ? protocol.replace(':', '').toLowerCase() : null
        } catch {
            return null
        }
    }

    private async confirmAndOpenExternal (url: string): Promise<void> {
        const scheme = this.getExternalScheme(url)
        const result = await this.showMessageBox({
            type: 'warning',
            message: this.translate.instant(`Open this app-specific "${scheme}" URI?`),
            detail: url,
            buttons: [
                this.translate.instant('Open'),
                this.translate.instant('Cancel'),
            ],
            defaultId: 0,
            cancelId: 1,
        })

        if (result.response === 0) {
            // opener's URL scope only allows http(s)/mailto/tel; `open_path` hands any URL to the OS
            await this.backend.process.openPath(url)
        }
    }

    openPath (p: string): void {
        // `open_path` (tabby-system) rather than the opener plugin, whose path scope would need widening
        this.backend.process.openPath(p).catch(error => console.error('Could not open', p, error))
    }

    getOSRelease (): string {
        return tauriHost.osInfo?.release ?? hostInfo.release
    }

    getAppVersion (): string {
        return tauriHost.appInfo?.version ?? '0.0.0'
    }

    async listFonts (): Promise<string[]> {
        try {
            return await this.backend.system.listFonts()
        } catch (error) {
            console.error('Could not list fonts:', error)
            return []
        }
    }

    popupContextMenu (menu: MenuItemOptions[], event?: MouseEvent): void {
        Menu.new({ items: menu.map(item => this.toTauriMenuItem(item)) as any })
            .then(m => m.popup(event ? new LogicalPosition(event.clientX, event.clientY) : undefined))
            .catch(error => console.error('Could not show the context menu:', error))
    }

    private toTauriMenuItem (item: MenuItemOptions): TauriMenuItem {
        if (item.type === 'separator') {
            return { item: 'Separator' }
        }
        if (item.submenu) {
            return {
                text: item.label,
                enabled: item.enabled ?? true,
                items: item.submenu.map(x => this.toTauriMenuItem(x)) as any,
            }
        }
        const action = () => item.click?.()
        if (item.type === 'checkbox' || item.type === 'radio') {
            return { text: item.label, enabled: item.enabled ?? true, checked: !!item.checked, action }
        }
        return { text: item.label, enabled: item.enabled ?? true, action }
    }

    async showMessageBox (options: MessageBoxOptions): Promise<MessageBoxResult> {
        const mapped = mapMessageBoxButtons(options)
        const result = await messageDialog(options.detail ?? '', {
            title: options.message,
            kind: options.type,
            buttons: mapped.buttons,
        })
        return { response: resolveMessageBoxResult(options, mapped, result) }
    }

    quit (): void {
        invoke('app_quit').catch(() => null)
    }

    async startUpload (options?: FileUploadOptions, paths?: string[]): Promise<FileUpload[]> {
        options ??= { multiple: false }

        if (!paths) {
            const result = await openDialog({ multiple: options.multiple, directory: false })
            if (!result) {
                return []
            }
            paths = Array.isArray(result) ? result : [result]
        }

        return Promise.all(paths.map(async p => {
            const transfer = new TauriFileUpload(p, this.backend)
            await transfer.open()
            this.fileTransferStarted.next(transfer)
            return transfer
        }))
    }

    async startUploadDirectory (paths?: string[]): Promise<DirectoryUpload> {
        if (!paths) {
            const result = await openDialog({ directory: true, multiple: false })
            if (!result) {
                return new DirectoryUpload()
            }
            paths = Array.isArray(result) ? result : [result]
        }

        const root = new DirectoryUpload()
        root.pushChildren(await this.getAllFiles(paths[0], new DirectoryUpload(hostPath.basename(paths[0]))))
        return root
    }

    async startDownload (name: string, mode: number, size: number, filePath?: string): Promise<FileDownload|null> {
        if (!filePath) {
            const result = await saveDialog({ defaultPath: name })
            if (!result) {
                return null
            }
            filePath = result
        }
        const transfer = new TauriFileDownload(filePath, mode, size, this.backend, t => this.fileTransferStarted.next(t))
        await transfer.open()
        this.fileTransferStarted.next(transfer)
        return transfer
    }

    async startDownloadDirectory (name: string, estimatedSize?: number): Promise<DirectoryDownload|null> {
        const selectedFolder = await this.pickDirectory(this.translate.instant('Select destination folder for {name}', { name }), this.translate.instant('Download here'))
        if (!selectedFolder) {
            return null
        }

        let downloadPath = resolveInsideBase(selectedFolder, name, hostPath)
        let counter = 1
        while (await this.backend.fs.exists(downloadPath)) {
            downloadPath = resolveInsideBase(selectedFolder, `${name} (${counter})`, hostPath)
            counter++
        }

        const transfer = new TauriDirectoryDownload(downloadPath, name, estimatedSize ?? 0, this.backend)
        await transfer.open()
        this.fileTransferStarted.next(transfer)
        return transfer
    }

    _registerFileTransfer (transfer: FileTransfer): void {
        this.fileTransferStarted.next(transfer)
    }

    setErrorHandler (handler: (_: any) => void): void {
        window.addEventListener('error', event => handler(event.error ?? event.message))
        window.addEventListener('unhandledrejection', event => handler(event.reason))
    }

    async pickDirectory (title?: string, _buttonLabel?: string): Promise<string | null> {
        const result = await openDialog({ title, directory: true, multiple: false })
        if (!result) {
            return null
        }
        return Array.isArray(result) ? result[0] ?? null : result
    }

    getTheme (): PlatformTheme {
        return this.darkMedia.matches ? 'dark' : 'light'
    }

    private async detectWinSCP (): Promise<void> {
        type RegValue = { type: string, value: any }
        try {
            const key = await (this.backend as any).invoke('registry_get_key', { hive: 'HKCR', path: 'WinSCP.Url\\DefaultIcon' }) as Record<string, RegValue>|null
            const value = key?.['']?.value
            if (typeof value === 'string') {
                const detected = value.split(',')[0].replace(/^"|"$/g, '')
                if (detected) {
                    this.winSCPPath = detected
                    return
                }
            }
        } catch { }
        for (const candidate of [
            'C:\\Program Files (x86)\\WinSCP\\WinSCP.exe',
            'C:\\Program Files\\WinSCP\\WinSCP.exe',
        ]) {
            if (await this.backend.fs.exists(candidate).catch(() => false)) {
                this.winSCPPath = candidate
                return
            }
        }
    }
}

class TauriFileUpload extends FileUpload {
    private size = 0
    private mode = 0o644
    private position = 0

    constructor (private filePath: string, private backend: Backend) {
        super()
    }

    async open (): Promise<void> {
        const stat = await this.backend.fs.stat(this.filePath)
        this.size = stat.size
        this.mode = stat.mode
        this.setTotalSize(this.size)
    }

    getName (): string {
        return hostPath.basename(this.filePath)
    }

    getMode (): number {
        return this.mode
    }

    getSize (): number {
        return this.size
    }

    async read (): Promise<Uint8Array> {
        if (this.isCancelled()) {
            return new Uint8Array(0)
        }
        const chunk = await this.backend.fs.readFile(this.filePath, { offset: this.position, length: CHUNK_SIZE })
        this.position += chunk.length
        this.increaseProgress(chunk.length)
        if (this.getCompletedBytes() >= this.getSize()) {
            this.setCompleted(true)
        }
        return chunk
    }

    close (): void { }
}

class TauriFileDownload extends FileDownload {
    constructor (
        private filePath: string,
        private mode: number,
        private size: number,
        private backend: Backend,
        /** Shows a transfer that `reopen()` starts */
        private publish: (transfer: FileTransfer) => void = () => null,
        private startOffset = 0,
    ) {
        super()
        this.setTotalSize(size)
        this.startAt(startOffset)
    }

    async open (): Promise<void> {
        if (!this.startOffset) {
            // Create or truncate
            await this.backend.fs.writeFile(this.filePath, new Uint8Array(0), { mode: this.mode })
        }
    }

    getStartOffset (): number {
        return this.startOffset
    }

    async reopen (size: number, append: boolean): Promise<FileDownload|null> {
        const held = append ? await this.backend.fs.stat(this.filePath).then(s => s.size).catch(() => 0) : 0
        const next = new TauriFileDownload(this.filePath, this.mode, size, this.backend, this.publish, held < size ? held : 0)
        await next.open()
        this.publish(next)
        return next
    }

    getName (): string {
        return hostPath.basename(this.filePath)
    }

    getSize (): number {
        return this.size
    }

    async write (buffer: Uint8Array): Promise<void> {
        await this.backend.fs.writeFile(this.filePath, buffer, { append: true })
        this.increaseProgress(buffer.length)
        if (this.getCompletedBytes() >= this.getSize()) {
            this.setCompleted(true)
        }
    }

    close (): void { }
}

class TauriDirectoryDownload extends DirectoryDownload {
    constructor (
        private basePath: string,
        private name: string,
        estimatedSize: number,
        private backend: Backend,
    ) {
        super()
        this.setTotalSize(estimatedSize)
    }

    async open (): Promise<void> {
        await this.backend.fs.mkdir(this.basePath, { recursive: true })
    }

    getName (): string {
        return this.name
    }

    getSize (): number {
        return this.getTotalSize()
    }

    async createDirectory (relativePath: string): Promise<void> {
        const fullPath = resolveInsideBase(this.basePath, relativePath, hostPath)
        await this.backend.fs.mkdir(fullPath, { recursive: true })
    }

    async createFile (relativePath: string, mode: number, size: number): Promise<FileDownload> {
        const fullPath = resolveInsideBase(this.basePath, relativePath, hostPath)
        await this.backend.fs.mkdir(hostPath.dirname(fullPath), { recursive: true })

        const fileDownload = new TauriFileDownload(fullPath, mode, size, this.backend)
        await fileDownload.open()
        return fileDownload
    }

    close (): void { }
}
