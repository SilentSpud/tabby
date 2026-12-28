import { ConnectableTerminalProfile, InputProcessingOptions, LoginScriptsOptions } from 'tabby-terminal'

/** The kinds of algorithm a profile can restrict and order; the values key {@link SSHProfileOptions.algorithms}. */
export enum SSHAlgorithmType {
    HMAC = 'hmac',
    KEX = 'kex',
    CIPHER = 'cipher',
    HOSTKEY = 'serverHostKey',
    COMPRESSION = 'compression',

}

/** A saved or quick-connect SSH connection. */
export interface SSHProfile extends ConnectableTerminalProfile {
    options: SSHProfileOptions
}

/** Connection settings of an {@link SSHProfile}. Times are in milliseconds. */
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
    /** Connect without a shell or tab, for the port forwards and as a jump host; shown in the sidebar */
    proxyOnly?: boolean
    input: InputProcessingOptions,
    cwd: string | null
    /** ssh_config RemoteCommand: run instead of the login shell */
    remoteCommand?: string | null
    /** Run as a remote command to start SFTP instead of the `sftp` subsystem; only ever set by the user */
    sftpServerCommand?: string | null
    rememberCwd: boolean
    term?: string
    /** Desktop only: start mosh-server over SSH, then run the local mosh-client */
    mosh?: boolean
    /** Remote command that starts mosh-server; `mosh-server` when empty */
    moshServer?: string | null
    /** Local mosh-client executable; looked up in PATH when empty */
    moshClient?: string | null
}

/** `Local` listens here and connects from the server, `Remote` listens on the server and connects from here, `Dynamic` is a local SOCKS proxy. */
export enum PortForwardType {
    Local = 'Local',
    Remote = 'Remote',
    Dynamic = 'Dynamic',
}

/** One port forward: `host:port` is where it listens, `targetAddress:targetPort` where it connects (unused for dynamic ones). */
export interface ForwardedPortConfig {
    type: PortForwardType
    host: string
    port: number
    targetAddress: string
    targetPort: number
    description: string
}
