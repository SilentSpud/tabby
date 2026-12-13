import * as russh from './russh'
import { SSHAlgorithmType } from './api'
import { defaultAlgorithms as defaults } from './algorithmPreferences'

export const supportedAlgorithms = {
    [SSHAlgorithmType.KEX]: russh.getSupportedKexAlgorithms().filter(x => x !== 'none'),
    [SSHAlgorithmType.HOSTKEY]: russh.getSupportedKeyTypes().filter(x => x !== 'none'),
    [SSHAlgorithmType.CIPHER]: russh.getSupportedCiphers().filter(x => x !== 'clear'),
    [SSHAlgorithmType.HMAC]: russh.getSupportedMACs().filter(x => x !== 'none'),
    [SSHAlgorithmType.COMPRESSION]: russh.getSupportedCompressionAlgorithms().reverse(),
}

/** The default preference order of every list (most preferred first) */
export const defaultAlgorithms: Record<SSHAlgorithmType, string[]> = defaults
