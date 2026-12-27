// What the `/_sf/` calls take and return: crates/server/src/ui/types.rs in TypeScript.

export interface User {
    id: number
    username: string
    active_config: number | null
    custom_connection_gateway: string | null
    custom_connection_gateway_token: string | null
    is_pro: boolean
    is_sponsor: boolean
    github_username: string | null
    is_staff: boolean
    roles: string[]
    /** null: unlimited */
    connection_limit: number | null
}

/** Without its content. Temporary (anonymous) configs have negative ids and never reach the server. */
export interface Config {
    id: number
    name: string
    last_used_with_version: string | null
    created_at: string
    modified_at: string
}

export interface Version {
    version: string
    plugins: string[]
}

export interface Provider {
    id: string
    name: string
    icon: string
    cls: string
}

export interface MfaChallenge {
    totp: boolean
    email: boolean
}

export interface LoginState {
    providers: Provider[]
    local_login: boolean
    /** A first step passed and a code is owed */
    mfa: MfaChallenge | null
}

export interface MfaState {
    totp: boolean
    email: boolean
    recovery_left: number
    email_available: boolean
}

export interface TotpSetup {
    secret: string
    otpauth_url: string
    qr_svg: string
}

export interface RoleOffer {
    name: string
    max_connections: number | null
    upgrade_text: string
    upgrade_url: string | null
}

export interface OwnLink {
    id: number
    provider: string
    label: string
}

export interface SessionState {
    user: User | null
    configs: Config[]
    /** The one bundled app version, or none when the app wasn't built */
    versions: Version[]
    connection_limit: number | null
    upgrade_offers: RoleOffer[]
    github_login: boolean
    links: OwnLink[]
    /** The user has a local password, so may drop their last provider link */
    password_login: boolean
}

/** null clears the field */
export interface UserUpdate {
    custom_connection_gateway: string | null
    custom_connection_gateway_token: string | null
}

export interface Page<T> {
    items: T[]
    page: number
    pages: number
    total: number
}

export interface AdminUser {
    id: number
    username: string
    email: string
    is_active: boolean
    is_staff: boolean
    is_superuser: boolean
    force_pro: boolean
    date_joined: string
    last_login: string | null
    config_count: number
}

export interface AdminUserDetail {
    user: AdminUser
    custom_connection_gateway: string | null
    has_gateway_token: boolean
    social: { id: number, provider: string, uid: string, groups_refreshed_at: string | null }[]
    configs: { id: number, name: string, size: number, last_used_with_version: string | null, created_at: string, modified_at: string }[]
    roles: { role_id: number, name: string, max_connections: number | null, source: string }[]
    connection_limit: number | null
    has_password: boolean
    local_login: boolean
    mfa_totp: boolean
    mfa_email: boolean
}

/** Only the fields present change; null clears */
export interface AdminUserPatch {
    is_active?: boolean
    is_staff?: boolean
    is_superuser?: boolean
    force_pro?: boolean
    custom_connection_gateway?: string | null
    custom_connection_gateway_token?: string | null
}

export interface RoleInput {
    /** null makes a new role */
    id: number | null
    name: string
    description: string
    max_connections: number | null
    upgrade_text: string
    upgrade_url: string | null
    is_default: boolean
}

export interface Role extends RoleInput {
    id: number
    rules: { id: number, kind: string, params: unknown }[]
    grants: { user_id: number, username: string, granted_by: string | null, granted_at: string }[]
}

export interface SharedProfileInput {
    /** null makes a new profile */
    id: number | null
    name: string
    /** `ssh`, `telnet`, `websocket` */
    kind: string
    options: Record<string, unknown>
    /** Role ids */
    roles: number[]
}

export interface SharedProfile extends SharedProfileInput {
    id: number
    /** What another profile's `jumpHost` names it by */
    app_id: string
}

export interface DuplicatePair {
    a: AdminUser
    b: AdminUser
    reason: string
}

export interface MergeResult {
    survivor_id: number
    moved_configs: number
    moved_social: number
}

export interface GatewayInput {
    /** null adds a gateway */
    id: number | null
    host: string
    port: number
    admin_port: number
    enabled: boolean
    secure: boolean
}

export interface Gateway extends GatewayInput {
    id: number
}

export interface ProbeResult {
    ok: boolean
    message: string
    millis: number
}

export interface AuditEntry {
    id: number
    at: string
    actor: string | null
    actor_kind: string
    action: string
    target_type: string
    target_id: string
    detail: unknown
}
