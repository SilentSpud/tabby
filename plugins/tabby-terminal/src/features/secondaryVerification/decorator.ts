import { Injectable } from 'tabby-core'
import { TerminalDecorator } from '../../api/decorator'
import { BaseTerminalTabComponent } from '../../api/baseTerminalTab.component'
import { XTermFrontend } from '../../frontends/xtermFrontend'
import { SecondaryVerificationMiddleware } from './middleware'
import { targetForProfile } from './rules'
import { SecondaryVerificationService } from './service'

/** Answers prompts printed in terminal tabs with the rules that apply to them */
@Injectable()
export class SecondaryVerificationDecorator extends TerminalDecorator {
    constructor (private service: SecondaryVerificationService) { super() }

    attach (tab: BaseTerminalTabComponent<any>): void {
        setTimeout(() => {
            this.attachToSession(tab)
            this.subscribeUntilDetached(tab, tab.sessionChanged$.subscribe(() => this.attachToSession(tab)))
        })
    }

    private attachToSession (tab: BaseTerminalTabComponent<any>): void {
        if (!tab.session || !tab.profile) {
            return
        }
        // Checked per session, so a reconnect picks up a rule added since
        if (!this.service.rules.some(rule => rule.enabled && rule.channels?.includes('terminal'))) {
            return
        }
        const session = this.service.createSession()
        tab.session.middleware.unshift(new SecondaryVerificationMiddleware({
            session,
            rules: () => this.service.rules,
            // SSH tabs know the user the login went with, which can differ from the profile's
            target: () => targetForProfile(tab.profile, (tab as { sshSession?: { authUsername?: string|null } }).sshSession?.authUsername),
            answer: async (rule, target) => (await this.service.answer(rule, target))?.value ?? null,
            entered: rule => this.service.notifyEntered(rule),
            screenLine: () => {
                const xterm = tab.frontend instanceof XTermFrontend ? tab.frontend.xterm : null
                if (!xterm) {
                    return undefined
                }
                const buffer = xterm.buffer.active
                if (buffer.type !== 'normal') {
                    return null
                }
                return buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true) ?? null
            },
        }))
    }
}
