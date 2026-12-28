import {
    ConfigService, Injectable, NotificationsService, TranslateService, VaultService, VAULT_SECRET_TYPE_SSH_OTP, VAULT_SECRET_TYPE_TOTP,
    describeVaultSecret,
} from 'tabby-core'
import { parseOtpSecret, totp } from './otp'
import { BUILTIN_OTP_RULE_ID, SecondaryVerificationRule, VerificationSession, VerificationTarget, ruleMatchesTarget } from './rules'

/** A rule's answer. Never logged or shown */
export interface VerificationAnswer {
    value: string
    /** For a one-time code: the code as of now, for a prompt that sat open past its period */
    refresh?: () => Promise<string>
}

const TOTP_TYPES = [VAULT_SECRET_TYPE_TOTP, VAULT_SECRET_TYPE_SSH_OTP]

/** The rules (`secondaryVerification.rules` in the config) and the vault lookups that answer them */
@Injectable({ providedIn: 'root' })
export class SecondaryVerificationService {
    constructor (
        private config: ConfigService,
        private vault: VaultService,
        private notifications: NotificationsService,
        private translate: TranslateService,
    ) { }

    /** The configured rules, in the order they are tried. */
    get rules (): SecondaryVerificationRule[] {
        return this.config.store.secondaryVerification?.rules ?? []
    }

    /** Stores the rules in the config and saves it. */
    async setRules (rules: SecondaryVerificationRule[]): Promise<void> {
        this.config.store.secondaryVerification.rules = rules
        await this.config.save()
    }

    /** Rule state for one session or login, which starts now */
    createSession (startedAt = Date.now()): VerificationSession {
        return new VerificationSession(() => this.rules, startedAt)
    }

    /** Enabled rules that would answer prompts for `target` */
    rulesForTarget (target: VerificationTarget): SecondaryVerificationRule[] {
        return this.rules.filter(r => r.enabled && ruleMatchesTarget(r, target))
    }

    /**
     * Looks up the answer, unlocking the vault first if it's locked. Null when the vault is off,
     * the unlock is cancelled or the secret is gone.
     */
    async answer (rule: SecondaryVerificationRule, target: VerificationTarget): Promise<VerificationAnswer|null> {
        if (!this.vault.isEnabled()) {
            return null
        }
        let type: string
        let value: string|undefined
        try {
            if (rule.answer.kind === 'connection-otp') {
                if (!target.connectionKey) {
                    return null
                }
                type = VAULT_SECRET_TYPE_SSH_OTP
                // like the per-connection lookup before rules: a secret saved without a host is the fallback
                value = (await this.vault.getSecret(type, target.connectionKey as any))?.value
            } else {
                type = rule.answer.type
                value = (await this.vault.getSecret(type, rule.answer.key as any, { exact: true }))?.value
            }
        } catch {
            return null
        }
        if (value == null) {
            return null
        }
        if (!TOTP_TYPES.includes(type)) {
            return { value }
        }
        let secret: ReturnType<typeof parseOtpSecret>
        try {
            secret = parseOtpSecret(value)
        } catch {
            return null
        }
        return { value: await totp(secret), refresh: () => totp(secret) }
    }

    /** The rule's name, or a translated fallback for an unnamed one. */
    displayName (rule: SecondaryVerificationRule): string {
        if (rule.name) {
            return rule.name
        }
        return rule.id === BUILTIN_OTP_RULE_ID
            ? this.translate.instant('Authenticator codes at SSH login')
            : this.translate.instant('Unnamed rule')
    }

    /** A translated description of where the answer comes from, without revealing it. */
    describeAnswer (rule: SecondaryVerificationRule): string {
        if (rule.answer.kind === 'connection-otp') {
            return this.translate.instant('The authenticator secret saved for the connection')
        }
        if (!rule.answer.type) {
            return this.translate.instant('No vault entry chosen')
        }
        return describeVaultSecret(this.translate, rule.answer)
    }

    /** A notice naming the rule, never the answer */
    notifyEntered (rule: SecondaryVerificationRule): void {
        this.notifications.notice(this.translate.instant('Answered a prompt automatically: {rule}', { rule: this.displayName(rule) }))
    }
}
