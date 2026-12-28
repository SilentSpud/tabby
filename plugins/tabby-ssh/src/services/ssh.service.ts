import { Injectable, Backend, ConfigService, FileProvidersService, HostAppService, Platform, PlatformService, bytesToHex, bytesToString, hostPath, randomBytes, stringToBytes } from 'tabby-core'
import { SSHSession } from '../session/ssh'
import { SSHProfile } from '../api'
import { PasswordStorageService } from './passwordStorage.service'

/** A temporary file (replaces tmp-promise's `FileResult`) */
export interface TempFile {
    path: string
    cleanup (): Promise<void>
}

/** Hands SSH connections over to WinSCP on Windows. */
@Injectable({ providedIn: 'root' })
export class SSHService {
    private detectedWinSCPPath: string | null

    private constructor (
        private passwordStorage: PasswordStorageService,
        private config: ConfigService,
        hostApp: HostAppService,
        private platform: PlatformService,
        private fileProviders: FileProvidersService,
        private backend: Backend,
    ) {
        if (hostApp.platform === Platform.Windows) {
            this.detectedWinSCPPath = platform.getWinSCPPath()
        }
    }

    /** The detected WinSCP executable, else the one set in `ssh.winSCPPath`. */
    getWinSCPPath (): string|undefined {
        return this.detectedWinSCPPath ?? this.config.store.ssh.winSCPPath
    }

    /** The session parameters that make WinSCP tunnel through a jump host. The URI may hold passwords, and the caller must clean up the key file. */
    async generateWinSCPXTunnelURI (jumpHostProfile: SSHProfile|null): Promise<{ uri: string|null, privateKeyFile?: TempFile|null }> {
        let uri = ''
        let tmpFile: TempFile|null = null
        if (jumpHostProfile) {
            uri += ';x-tunnel=1'
            const jumpHostname = jumpHostProfile.options.host
            uri += `;x-tunnelhostname=${jumpHostname}`
            const jumpPort = jumpHostProfile.options.port ?? 22
            uri += `;x-tunnelportnumber=${jumpPort}`
            const jumpUsername = jumpHostProfile.options.user
            uri += `;x-tunnelusername=${jumpUsername}`
            if (jumpHostProfile.options.auth === 'password') {
                const jumpPassword = await this.passwordStorage.loadPassword(jumpHostProfile, jumpUsername)
                if (jumpPassword != null) {
                    uri += `;x-tunnelpasswordplain=${encodeURIComponent(jumpPassword)}`
                }
            }
            if (jumpHostProfile.options.auth === 'publicKey' && jumpHostProfile.options.privateKeys.length > 0) {
                const privateKeyPairs = await this.convertPrivateKeyFileToPuTTYFormat(jumpHostProfile)
                tmpFile = privateKeyPairs.privateKeyFile
                if (tmpFile) {
                    uri += `;x-tunnelpublickeyfile=${encodeURIComponent(tmpFile.path)}`
                }
                if (privateKeyPairs.passphrase != null) {
                    uri += `;x-tunnelpassphraseplain=${encodeURIComponent(privateKeyPairs.passphrase)}`
                }
            }
        }
        return { uri: uri, privateKeyFile: tmpFile?? null }
    }

    /** An `scp://` URI for the profile, with any saved password in it; the caller must clean up the key file. */
    async getWinSCPURI (profile: SSHProfile, cwd?: string, username?: string): Promise<{ uri: string, privateKeyFile?: TempFile|null }> {
        let uri = `scp://${username ?? profile.options.user}`
        const password = await this.passwordStorage.loadPassword(profile, username)
        if (password != null) {
            uri += ':' + encodeURIComponent(password)
        }
        let tmpFile: TempFile|null = null
        if (profile.options.jumpHost) {
            const jumpHostProfile = this.config.store.profiles.find(x => x.id === profile.options.jumpHost) ?? null
            const xTunnelParams = await this.generateWinSCPXTunnelURI(jumpHostProfile)
            uri += xTunnelParams.uri ?? ''
            tmpFile = xTunnelParams.privateKeyFile ?? null
        }
        if (profile.options.host.includes(':')) {
            uri += `@[${profile.options.host}]:${profile.options.port}${cwd ?? '/'}`
        }else {
            uri += `@${profile.options.host}:${profile.options.port}${cwd ?? '/'}`
        }
        return { uri, privateKeyFile: tmpFile?? null }
    }

    /** Writes the first usable key of the profile to a temporary PuTTY key file, which the caller must clean up. */
    async convertPrivateKeyFileToPuTTYFormat (profile: SSHProfile): Promise<{ passphrase: string|null, privateKeyFile: TempFile|null }> {
        if (profile.options.privateKeys.length === 0) {
            throw new Error('No private keys in profile')
        }
        const path = this.getWinSCPPath()
        if (!path) {
            throw new Error('WinSCP not found')
        }
        let tmpPrivateKeyFile: TempFile|null = null
        let passphrase: string|null = null
        const tmpFile: TempFile = await this.createTempFile()
        for (const pk of profile.options.privateKeys) {
            let privateKeyContent: string|null = null
            const buffer = await this.fileProviders.retrieveFile(pk)
            privateKeyContent = bytesToString(buffer)
            await this.backend.fs.writeFile(tmpFile.path, privateKeyContent, { mode: 0o600 })
            const keyHash = bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-512', stringToBytes(privateKeyContent) as BufferSource)))
            const savedPassphrase = await this.passwordStorage.loadPrivateKeyPassword(keyHash)
            // WinSCP's /keygen refuses PPK input with nothing to change ("No action specified"), so use PuTTY keys as-is
            if (privateKeyContent.trimStart().startsWith('PuTTY-User-Key-File-')) {
                tmpPrivateKeyFile = tmpFile
                passphrase = savedPassphrase
                break
            }
            // need to pass an default passphrase, otherwise it might get stuck at the passphrase input
            const curPassphrase = savedPassphrase ?? 'tabby'
            const winSCPcom = path.slice(0, -3) + 'com'
            try {
                await this.platform.exec(winSCPcom, ['/keygen', tmpFile.path, '-o', tmpFile.path, '--old-passphrase', curPassphrase])
            } catch (error) {
                console.warn('Could not convert private key ', error)
                continue
            }
            tmpPrivateKeyFile = tmpFile
            passphrase = curPassphrase
            break
        }
        return { passphrase, privateKeyFile: tmpPrivateKeyFile }
    }

    /** Opens WinSCP on the host of `session`; does nothing if WinSCP is not found. */
    async launchWinSCP (session: SSHSession): Promise<void> {
        const path = this.getWinSCPPath()
        if (!path) {
            return
        }
        const winscpParms = await this.getWinSCPURI(session.profile, undefined, session.authUsername ?? undefined)
        const args = [winscpParms.uri]

        let tmpFile: TempFile|null = null
        try {
            if (session.activePrivateKey && session.profile.options.privateKeys.length > 0) {
                const profile = session.profile
                const privateKeyPairs = await this.convertPrivateKeyFileToPuTTYFormat(profile)
                tmpFile = privateKeyPairs.privateKeyFile
                if (tmpFile) {
                    args.push(`/privatekey=${tmpFile.path}`)
                }
                if (privateKeyPairs.passphrase != null) {
                    args.push(`/passphrase=${privateKeyPairs.passphrase}`)
                }
            }
            await this.platform.exec(path, args)
        } finally {
            tmpFile?.cleanup()
            winscpParms.privateKeyFile?.cleanup()
        }
    }

    private async createTempFile (): Promise<TempFile> {
        const path = hostPath.join(await this.backend.fs.tempDir(), `tabby-${bytesToHex(randomBytes(8))}`)
        await this.backend.fs.writeFile(path, new Uint8Array(0), { mode: 0o600 })
        return {
            path,
            cleanup: async () => {
                await this.backend.fs.remove(path).catch(() => null)
            },
        }
    }
}
