import { Inject, Injectable, Optional } from '@angular/core'
import { Backend, ConfigService, FileProvider, NotificationsService, hostInfo } from 'tabby-core'
import { SidebarPlusI18nService } from './i18n'

/**
 * What a downloaded copy is handed to: the configured editor, or the OS's own
 * "open with" dialog when there is none.
 */
export type Opener =
    { kind: 'editor', path: string }
    /**
     * `learn` is set only when this dialog stood in for a missing editor, never
     * when the user asked for it explicitly from the context menu: that entry
     * is a one-off escape hatch and must not redefine what double-click does.
     */
    |{ kind: 'openWith', learn?: boolean }

/**
 * Where a remote file opens once it has been copied locally.
 *
 * The whole point of this service is that a double-click never hands a file to
 * the OS by association: an executable, or a script whose extension is bound to
 * an interpreter, would *run* instead of being edited. Everything that opens a
 * downloaded copy goes through `launchEditor()`, and the only way to reach the
 * OS association at all is the explicit "Ouvrir avec..." entry of the context
 * menu, which is a deliberate escape hatch and never a default.
 */
@Injectable({ providedIn: 'root' })
export class SidebarPlusEditorService {
    constructor (
        private backend: Backend,
        private config: ConfigService,
        private notifications: NotificationsService,
        // `@Optional()`: a multi-token with no registered provider throws on
        // injection rather than handing back an empty array, and this service
        // is a dependency of the whole SFTP browser — a Tabby build without a
        // single FileProvider would take the panel down with it instead of
        // merely losing the picker, which `pickEditorPath()` already handles.
        @Optional() @Inject(FileProvider) private fileProviders: FileProvider[]|null,
        private i18n: SidebarPlusI18nService,
    ) { }

    get editorPath (): string {
        return this.config.store.sidebarPlus?.sftpEditorPath || ''
    }

    async setEditorPath (path: string): Promise<void> {
        this.config.store.sidebarPlus.sftpEditorPath = path
        await this.config.save()
    }

    /**
     * How a double-clicked file should be opened.
     *
     * With an editor configured, that editor — no question asked. Without one,
     * Windows' own "Ouvrir avec" dialog, which is what the user asked for: it
     * lists installed applications instead of making them find an .exe in
     * Program Files.
     *
     * That dialog cannot be remembered, and this is not an oversight:
     * `OpenAs_RunDLL` opens the file with whatever was picked and returns
     * nothing — no Windows API hands the chosen application back. So it comes
     * up on every double-click until an editor is set in the settings tab,
     * which is the one place that can record one.
     *
     * Elsewhere (no "Ouvrir avec" outside Windows) the file picker stands in,
     * and what it returns *is* recorded. Returns null when there is nothing to
     * open with — callers treat that as "open nothing", never as a licence to
     * fall back to the OS association.
     */
    async resolveOpener (): Promise<Opener|null> {
        const configured = this.editorPath
        if (configured) {
            return { kind: 'editor', path: configured }
        }
        if (this.canOpenWith) {
            return { kind: 'openWith', learn: true }
        }
        const picked = await this.pickEditorPath()
        if (!picked) {
            return null
        }
        await this.setEditorPath(picked)
        return { kind: 'editor', path: picked }
    }

    /**
     * The OS's own "choose an application" file dialog, through Tabby's
     * `Filesystem` FileProvider.
     *
     * TODO(migration): this used to open the dialog through `@electron/remote`
     * so it could start in the platform's applications directory and filter to
     * runnable files, and it resolved a picked Windows `.lnk` to its target.
     * Neither `defaultPath`/`filters` nor shortcut resolution is reachable
     * through the Backend yet, so the dialog now opens wherever the OS left it
     * and a picked `.lnk` is stored as is.
     *
     * Returns null on cancel and on a dialog that could not be opened at all.
     */
    async pickEditorPath (): Promise<string|null> {
        return this.pickEditorPathFallback()
    }

    /**
     * Tabby's `Filesystem` FileProvider, which opens a native dialog with no
     * control over where it starts.
     *
     * Not `FileProvidersService.selectAndStoreFile()`, which first asks *which*
     * storage to pick from as soon as more than one provider exists — Tabby
     * ships a second one, `VaultFileProvider`, whose result is a `vault://`
     * key, not a path this could spawn. The filesystem provider returns a
     * `file://`-prefixed path and throws on cancel.
     */
    private async pickEditorPathFallback (): Promise<string|null> {
        const provider = this.fileProviders?.find(p => p.name === 'Filesystem')
        if (!provider) {
            this.notifications.error(this.i18n.t('No file picker is available to choose an editor'))
            return null
        }
        let key: string
        try {
            key = await provider.selectAndStoreFile(this.i18n.t('editor'))
        } catch {
            // Cancelled — the provider throws rather than returning null.
            return null
        }
        return key.startsWith('file://') ? key.substring('file://'.length) : key
    }

    /**
     * Runs the configured editor on a local path.
     *
     * Detached through the Backend, so closing Tabby does not take the editor
     * down with it. Failures are reported and stop there — never a fallback to
     * the OS association, which is the behaviour this whole path exists to
     * avoid.
     */
    launchEditor (editorPath: string, localPath: string): void {
        // macOS: an .app is a bundle, not an executable — `open -a` is the
        // supported way to hand it a file. Everywhere else the picked path is
        // the program itself.
        const [command, args] = hostInfo.platform === 'darwin' && editorPath.endsWith('.app')
            ? ['open', ['-a', editorPath, localPath]]
            : [editorPath, [localPath]]
        this.backend.process.spawnDetached({ command: command as string, args: args as string[] }).catch(e => {
            this.notifications.error(this.i18n.t('Could not launch the editor {path}', { path: editorPath }), String(e))
        })
    }

    /** Windows only — the entry that offers this is gated on the platform. */
    get canOpenWith (): boolean {
        return hostInfo.platform === 'win32'
    }

    /**
     * Windows' own "Open with..." dialog on a local path.
     *
     * No shell is involved, so a path containing a space, an ampersand or a
     * quote is passed as one argument instead of being re-parsed by cmd.
     *
     * TODO(migration): the application picked in that dialog used to be
     * learned afterwards (a PowerShell scan of the process list once rundll32
     * exited) and stored as the editor. That needs to wait for the child and
     * read its stdout, which `spawnDetached` cannot do, so `learn` is ignored
     * for now and the dialog comes back on every double-click until an editor
     * is set in the settings tab.
     */
    openWith (localPath: string, _learn = false): void {
        this.backend.process.spawnDetached({ command: 'rundll32.exe', args: ['shell32.dll,OpenAs_RunDLL', localPath] }).catch(e => {
            this.notifications.error(this.i18n.t('Could not open the "Open with" dialog'), String(e))
        })
    }
}
