import { Injectable, Backend, Command, CommandContext, CommandLocation, CommandProvider, PlatformService, TranslateService, bytesToHex, hostPath, randomBytes, resolveInsideBase } from 'tabby-core'
import { SFTPFile, SFTPSession } from 'tabby-ssh'

/** How often an edited file is checked for changes (there is no file watcher command) */
const POLL_INTERVAL = 1000

/** @hidden */
@Injectable({ providedIn: 'root' })
export class TauriEditSFTPContextMenu extends CommandProvider {
    constructor (
        private translate: TranslateService,
        private platform: PlatformService,
        private backend: Backend,
    ) {
        super()
    }

    async provide (context: CommandContext): Promise<Command[]> {
        const { sftpItem: item, sftpPanel: panel } = context
        if (!item || !panel) {
            return []
        }
        const commands: Command[] = [
            {
                id: 'electron:sftp-copy-full-path',
                group: 'electron:sftp-item',
                label: this.translate.instant('Copy full path'),
                locations: [CommandLocation.SFTPItemMenu],
                run: async () => this.platform.setClipboard({
                    text: item.fullPath,
                }),
            },
        ]
        if (!item.isDirectory) {
            commands.push({
                id: 'electron:sftp-edit-locally',
                group: 'electron:sftp-item',
                label: this.translate.instant('Edit locally'),
                locations: [CommandLocation.SFTPItemMenu],
                // Don't hold CommandService's serialized run queue for the whole transfer
                run: async () => { void this.edit(item, panel.sftp) },
            })
        }
        return commands
    }

    private async edit (item: SFTPFile, sftp: SFTPSession) {
        const tempDir = hostPath.join(await this.backend.fs.tempDir(), `tabby-edit-${bytesToHex(randomBytes(8))}`)
        // 0700, like tmp-promise's `dir()` in Electron: the copy must not be readable by other users
        await this.backend.fs.mkdir(tempDir, { private: true })
        const tempPath = resolveInsideBase(tempDir, item.name)
        const transfer = await this.platform.startDownload(item.name, item.mode, item.size, tempPath)
        if (!transfer) {
            return
        }
        await sftp.download(item.fullPath, transfer)
        await this.backend.process.openPath(tempPath)

        let last = await this.fingerprint(tempPath)
        let pending: string|null = null
        let uploading = false
        let stopped = false

        const stop = () => {
            if (stopped) {
                return
            }
            stopped = true
            clearInterval(timer)
            subscription.unsubscribe()
            this.backend.fs.remove(tempDir, { recursive: true }).catch(() => null)
        }

        // A change is uploaded once the file has stayed the same for one poll (debounce)
        const timer = setInterval(async () => {
            if (uploading || stopped) {
                return
            }
            const current = await this.fingerprint(tempPath)
            if (current === null) {
                // Deleted or renamed away, like the `rename` event that ended the Electron watcher
                stop()
                return
            }
            if (current !== last) {
                pending = current
                last = current
                return
            }
            if (pending === null || pending !== current) {
                return
            }
            pending = null
            uploading = true
            try {
                const upload = await this.platform.startUpload({ multiple: false }, [tempPath])
                if (upload.length) {
                    await sftp.upload(item.fullPath, upload[0])
                    await sftp.chmod(item.fullPath, item.mode)
                }
            } catch (error) {
                console.error('Could not upload the edited file', error)
            } finally {
                uploading = false
            }
        }, POLL_INTERVAL)

        const subscription = sftp.closed$.subscribe(stop)
    }

    private async fingerprint (path: string): Promise<string|null> {
        try {
            const stat = await this.backend.fs.stat(path)
            return `${stat.mtime}:${stat.size}`
        } catch {
            return null
        }
    }
}
