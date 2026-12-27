// The server's `/_sf/` calls (crates/server/src/ui/calls.rs). They answer to the session cookie only.
import type {
    AdminUser, AdminUserDetail, AdminUserPatch, AuditEntry, Config, DuplicatePair, Gateway, GatewayInput, LoginState, MergeResult, MfaState,
    OwnLink, Page, ProbeResult, Role, RoleInput, SessionState, SharedProfile, SharedProfileInput, TotpSetup, User, UserUpdate,
} from './types'

async function call<T> (path: string, args: object = {}): Promise<T> {
    const response = await fetch(`/_sf/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
    })
    const body = await response.json().catch(() => undefined)
    if (!response.ok) {
        throw new Error(typeof body?.detail === 'string' ? body.detail : `HTTP ${response.status}`)
    }
    return body as T
}

/** The message a failed call shows */
export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)

export const sessionState = () => call<SessionState>('session_state')
export const loginState = () => call<LoginState>('login_state')
export const selectConfig = (id: number, version: string) => call<Config>('select_config', { id, version })
export const createConfig = (version: string | null) => call<Config>('create_config', { version })
export const duplicateConfig = (id: number) => call<Config>('duplicate_config', { id })
export const deleteConfig = (id: number) => call<null>('delete_config', { id })
export const updateUser = (update: UserUpdate) => call<User>('update_user', { update })
export const regenerateToken = () => call<string>('regenerate_token')
/** Returns the logins left; the last one is refused */
export const disconnectSocial = (id: number) => call<OwnLink[]>('disconnect_social', { id })

export type MfaMethod = 'totp' | 'email' | 'recovery'
export const mfa = {
    settings: () => call<MfaState>('mfa_settings'),
    beginTotp: () => call<TotpSetup>('mfa_begin_totp'),
    /** Recovery codes when this turned two-step login on */
    confirmTotp: (code: string) => call<string[] | null>('mfa_confirm_totp', { code }),
    beginEmail: () => call<null>('mfa_begin_email'),
    confirmEmail: (code: string) => call<string[] | null>('mfa_confirm_email', { code }),
    sendCode: () => call<null>('mfa_send_code'),
    /** `method` and `code` prove the user still holds a second step */
    disable: (step: 'totp' | 'email', method: MfaMethod, code: string) => call<MfaState>('mfa_disable', { step, method, code }),
    regenerateRecovery: (method: MfaMethod, code: string) => call<string[]>('mfa_regenerate_recovery', { method, code }),
}

export const admin = {
    me: () => call<AdminUser>('admin/me'),
    users: (q: string, page: number) => call<Page<AdminUser>>('admin/users', { q, page }),
    user: (id: number) => call<AdminUserDetail>('admin/user', { id }),
    updateUser: (id: number, patch: AdminUserPatch) => call<AdminUser>('admin/update_user', { id, patch }),
    regenerateToken: (id: number) => call<string>('admin/regenerate_token', { id }),
    localLogin: () => call<boolean>('admin/local_login'),
    createUser: (username: string, email: string) => call<AdminUser>('admin/create_user', { username, email }),
    setPassword: (id: number, password: string) => call<null>('admin/set_password', { id, password }),
    clearPassword: (id: number) => call<null>('admin/clear_password', { id }),
    /** `confirm` must be the username */
    deleteUser: (id: number, confirm: string) => call<null>('admin/delete_user', { id, confirm }),
    resetMfa: (id: number) => call<null>('admin/reset_mfa', { id }),
    deleteSocial: (user_id: number, social_id: number) => call<null>('admin/delete_social', { user_id, social_id }),
    deleteConfig: (id: number) => call<null>('admin/delete_config', { id }),
    roles: () => call<Role[]>('admin/roles'),
    saveRole: (input: RoleInput) => call<Role>('admin/save_role', { input }),
    deleteRole: (id: number) => call<null>('admin/delete_role', { id }),
    addRule: (role_id: number, kind: string, params: string) => call<unknown>('admin/add_rule', { role_id, kind, params }),
    removeRule: (rule_id: number) => call<null>('admin/remove_rule', { rule_id }),
    previewRule: (kind: string, params: string) => call<string[]>('admin/preview_rule', { kind, params }),
    grant: (role_id: number, username: string) => call<unknown>('admin/grant', { role_id, username }),
    revoke: (role_id: number, user_id: number) => call<null>('admin/revoke', { role_id, user_id }),
    profiles: () => call<SharedProfile[]>('admin/profiles'),
    saveProfile: (input: SharedProfileInput) => call<SharedProfile>('admin/save_profile', { input }),
    deleteProfile: (id: number) => call<null>('admin/delete_profile', { id }),
    duplicates: () => call<DuplicatePair[]>('admin/duplicates'),
    merge: (loser: number, survivor: number) => call<MergeResult>('admin/merge', { loser, survivor }),
    gateways: () => call<Gateway[]>('admin/gateways'),
    saveGateway: (input: GatewayInput) => call<Gateway>('admin/save_gateway', { input }),
    deleteGateway: (id: number) => call<null>('admin/delete_gateway', { id }),
    probeGateway: (id: number) => call<ProbeResult>('admin/probe_gateway', { id }),
    audit: (actor: string, action: string, page: number) => call<Page<AuditEntry>>('admin/audit', { actor, action, page }),
}
