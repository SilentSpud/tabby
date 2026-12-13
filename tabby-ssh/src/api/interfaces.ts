import { ConnectableTerminalProfile, InputProcessingOptions, LoginScriptsOptions } from 'tabby-terminal'

export enum SSHAlgorithmType {
    HMAC = 'hmac',
    KEX = 'kex',
    CIPHER = 'cipher',
    HOSTKEY = 'serverHostKey',
    COMPRESSION = 'compression',

}

export interface SSHProfile extends ConnectableTerminalProfile {
    options: SSHProfileOptions
}

export interface SSHProfileOptions extends LoginScriptsOptions {
    host: string
    port?: number
    user: string
    auth: null|'password'|'publicKey'|'agent'|'keyboardInteractive'
    password: string
    privateKeys: string[]
    /** OpenSSH public key line of the agent key to offer first */
    agentPublicKey?: string|null
    /** Offer only `agentPublicKey`, for servers that cap authentication attempts */
    agentIdentitiesOnly?: boolean
    keepaliveInterval: number
    keepaliveCountMax: number
    readyTimeout: number | null
    x11: boolean
    skipBanner: boolean
    jumpHost: string | null
    agentForward: boolean
    warnOnClose: boolean | null
    algorithms: Record<SSHAlgorithmType, string[]>
    proxyCommand: string | null
    forwardedPorts: ForwardedPortConfig[]
    socksProxyHost: string | null
    socksProxyPort: number | null
    /** SOCKS5 username (RFC 1929); the password is kept in the vault or keychain */
    socksProxyUser?: string | null
    httpProxyHost: string | null
    httpProxyPort: number | null
    reuseSession: boolean
    input: InputProcessingOptions,
    cwd: string | null
    /** ssh_config RemoteCommand: run instead of the login shell */
    remoteCommand?: string | null
    /** Run as a remote command to start SFTP instead of the `sftp` subsystem; only ever set by the user */
    sftpServerCommand?: string | null
    rememberCwd: boolean
    term?: string
}

export enum PortForwardType {
    Local = 'Local',
    Remote = 'Remote',
    Dynamic = 'Dynamic',
}

export interface ForwardedPortConfig {
    type: PortForwardType
    host: string
    port: number
    targetAddress: string
    targetPort: number
    description: string
}
