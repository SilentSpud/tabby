/**
 * TOTP (RFC 6238) for one-time code prompts. Secrets are stored in the vault as a canonical
 * `otpauth://totp/?secret=...` URI.
 */

export type OtpAlgorithm = 'SHA1'|'SHA256'|'SHA512'

/** Parameters of a TOTP authenticator; `period` is in seconds. */
export interface OtpSecret {
    /** Base32, upper case, no padding */
    secret: string
    algorithm: OtpAlgorithm
    digits: number
    period: number
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const HASH: Record<OtpAlgorithm, string> = { SHA1: 'SHA-1', SHA256: 'SHA-256', SHA512: 'SHA-512' }

// "One-time password:" also says "password", so this is checked first
const OTP_PROMPT = /verification|one[- ]?time|\botp\b|totp|\b2fa\b|\bmfa\b|two[- ]factor|second factor|authenticator|token|passcode|security code|auth(entication)? code/i

/** The default rule's prompt (case-insensitive) */
export const OTP_PROMPT_PATTERN = OTP_PROMPT.source

/** Whether `prompt` looks like it asks for a one-time code rather than a password. */
export function isOtpPrompt (prompt: string): boolean {
    return OTP_PROMPT.test(prompt)
}

/** Drops spacing and padding; trims `=` by hand since `/=+$/` backtracks on long runs */
function normalizeBase32 (input: string): string {
    const s = input.replace(/[\s-]/g, '')
    let end = s.length
    while (end > 0 && s[end - 1] === '=') {
        end--
    }
    return s.slice(0, end).toUpperCase()
}

function base32Decode (input: string): Uint8Array {
    const clean = normalizeBase32(input)
    if (!clean || !/^[A-Z2-7]+$/.test(clean)) {
        throw new Error('The secret is not valid base32')
    }
    const out: number[] = []
    let bits = 0
    let value = 0
    for (const c of clean) {
        value = (value << 5) | BASE32.indexOf(c)
        bits += 5
        if (bits >= 8) {
            out.push((value >>> (bits - 8)) & 0xff)
            bits -= 8
        }
    }
    return new Uint8Array(out)
}

/** Accepts a bare base32 secret (as authenticator apps show it) or an `otpauth://totp/` URI */
export function parseOtpSecret (input: string): OtpSecret {
    const text = input.trim()
    let secret = text
    let algorithm: OtpAlgorithm = 'SHA1'
    let digits = 6
    let period = 30
    if (/^otpauth:/i.test(text)) {
        const url = new URL(text)
        if (url.host.toLowerCase() !== 'totp') {
            throw new Error('Only time-based (TOTP) secrets are supported')
        }
        secret = url.searchParams.get('secret') ?? ''
        const alg = (url.searchParams.get('algorithm') ?? 'SHA1').toUpperCase()
        if (!(alg in HASH)) {
            throw new Error(`Unsupported algorithm ${alg}`)
        }
        algorithm = alg as OtpAlgorithm
        digits = Number(url.searchParams.get('digits') ?? 6)
        period = Number(url.searchParams.get('period') ?? 30)
    }
    if (!Number.isInteger(digits) || digits < 6 || digits > 10) {
        throw new Error('Digits must be between 6 and 10')
    }
    if (!Number.isInteger(period) || period < 1 || period > 3600) {
        throw new Error('The period must be between 1 and 3600 seconds')
    }
    base32Decode(secret)
    return { secret: normalizeBase32(secret), algorithm, digits, period }
}

/** The canonical `otpauth://totp/` URI, the form secrets are stored in. */
export function formatOtpSecret (s: OtpSecret): string {
    return `otpauth://totp/?secret=${s.secret}&algorithm=${s.algorithm}&digits=${s.digits}&period=${s.period}`
}

/** The code for `s` at `now` (milliseconds since the epoch). */
export async function totp (s: OtpSecret, now = Date.now()): Promise<string> {
    const counter = Math.floor(now / 1000 / s.period)
    const message = new Uint8Array(8)
    new DataView(message.buffer).setUint32(0, Math.floor(counter / 2 ** 32))
    new DataView(message.buffer).setUint32(4, counter >>> 0)
    const key = await crypto.subtle.importKey('raw', base32Decode(s.secret) as BufferSource, { name: 'HMAC', hash: HASH[s.algorithm] }, false, ['sign'])
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, message))
    const offset = mac[mac.length - 1] & 0xf
    const code = (new DataView(mac.buffer).getUint32(offset) & 0x7fffffff) % 10 ** s.digits
    return code.toString().padStart(s.digits, '0')
}
