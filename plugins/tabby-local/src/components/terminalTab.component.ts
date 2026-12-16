import { _, Injectable, Injector, Inject, Optional, BaseTabProcess, WIN_BUILD_CONPTY_SUPPORTED, isWindowsBuild, GetRecoveryTokenOptions, TabCloseResult, TabTransfer } from 'tabby-core'
import { BaseTerminalTabComponent, XTermFrontend } from 'tabby-terminal'
import { LocalProfile, SessionOptions, UACService } from '../api'
import { Session } from '../session'

/** @hidden */
@Injectable()
export class TerminalTabComponent extends BaseTerminalTabComponent<LocalProfile> {
    /** Was the Angular selector `terminalTab` */
    static hostTag = 'terminaltab'

    sessionOptions: SessionOptions // Deprecated
    session: Session|null = null

    constructor (
        injector: Injector,
        @Optional() @Inject(UACService) private uac: UACService|null,
    ) {
        super(injector)
    }

    onInit (): void {
        this.sessionOptions = this.profile.options

        this.logger = this.log.create('terminalTab')

        // Every local terminal runs on a ConPTY (there is no winpty); `useConPTY` only picks which
        const isConPTY = isWindowsBuild(WIN_BUILD_CONPTY_SUPPORTED)

        this.subscribeUntilDestroyed(this.hotkeys.hotkey$, hotkey => {
            if (!this.hasFocus) {
                return
            }
            switch (hotkey) {
                case 'home':
                    this.sendUserInput(isConPTY ? '\x1b[H' : '\x1bOH')
                    break
                case 'end':
                    this.sendUserInput(isConPTY ? '\x1b[F' : '\x1bOF')
                    break
            }
        })

        super.onInit()
    }

    protected onFrontendReady (): void {
        this.initializeSession(this.size.columns, this.size.rows)
        this.savedStateIsLive ||= this.profile.options.restoreFromPTYID === this.session?.getID()
        super.onFrontendReady()
    }

    initializeSession (columns: number, rows: number): void {

        const session = new Session(this.injector)

        // Elevation applies to this session only; the profile itself stays as it is.
        const options = this.profile.options.runAsAdministrator && this.uac?.isAvailable
            ? this.uac.patchSessionOptionsForUAC(this.profile.options)
            : this.profile.options

        session.start({
            ...options,
            width: columns,
            height: rows,
        }).then(() => {
            // xterm only reflows wrapped lines the way the ConPTY that actually started does
            if (this.frontend instanceof XTermFrontend) {
                this.frontend.setConpty(session.conpty)
            }
        })

        this.setSession(session)
        this.recoveryStateChangedHint.next()
    }

    async getRecoveryToken (options?: GetRecoveryTokenOptions): Promise<any> {
        const cwd = this.session ? await this.session.getWorkingDirectory() : null
        return {
            type: 'app:local-tab',
            profile: {
                ...this.profile,
                options: {
                    ...this.profile.options,
                    cwd: cwd ?? this.profile.options.cwd,
                    restoreFromPTYID: options?.includeState && this.session?.getID(),
                },
            },
            savedState: options?.includeState && options.includeHistory !== false && this.frontend?.saveState(),
        }
    }

    async prepareTransfer (): Promise<TabTransfer|null> {
        return this.prepareLiveTransfer()
    }

    async getCurrentProcess (): Promise<BaseTabProcess|null> {
        const children = await this.session?.getChildProcesses()
        if (!children?.length) {
            return null
        }
        return {
            name: children[0].command,
        }
    }

    async canClose (): Promise<TabCloseResult> {
        // On Windows the shell nearly always has children, so this asked on every close
        if (!this.config.store.appearance.confirmTabClose) {
            return true
        }
        const children = await this.session?.getChildProcesses()
        if (!children?.length) {
            return true
        }
        return (await this.platform.showMessageBox(
            {
                type: 'warning',
                message: this.translate.instant(
                    _('"{command}" is still running. Close?'),
                    { command: children[0].command },
                ),
                buttons: [
                    this.translate.instant(_('Kill')),
                    this.translate.instant(_('Cancel')),
                ],
                defaultId: 0,
                cancelId: 1,
            },
        )).response === 0 && 'confirmed'
    }

    onDestroy (): void {
        super.onDestroy()
        this.session?.destroy()
    }

    /**
     * Return true if the user explicitly exit the session.
     * Always return true for terminalTab as the session can only be ended by the user
     */
    protected isSessionExplicitlyTerminated (): boolean {
        return true
    }
}
