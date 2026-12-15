import assert from 'node:assert/strict'
import test from 'node:test'
import { formatOtpSecret, isOtpPrompt, parseOtpSecret, totp } from '../src/features/secondaryVerification/otp.ts'

// RFC 6238 appendix B: the ASCII seeds "1234567890" repeated, 8 digits
const SEED20 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
const SEED32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA'
const SEED64 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA'

test('matches the RFC 6238 vectors', async () => {
    const cases: [string, 'SHA1'|'SHA256'|'SHA512', number, string][] = [
        [SEED20, 'SHA1', 59, '94287082'],
        [SEED32, 'SHA256', 59, '46119246'],
        [SEED64, 'SHA512', 59, '90693936'],
        [SEED20, 'SHA1', 1111111109, '07081804'],
        [SEED20, 'SHA1', 20000000000, '65353130'],
    ]
    for (const [secret, algorithm, t, code] of cases) {
        assert.equal(await totp({ secret, algorithm, digits: 8, period: 30 }, t * 1000), code)
    }
})

test('parses bare secrets and otpauth URIs, and round-trips', () => {
    const bare = parseOtpSecret(' jbsw y3dp-ehpk3pxp ')
    assert.deepEqual(bare, { secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30 })
    const uri = parseOtpSecret('otpauth://totp/Example:alice?secret=JBSWY3DPEHPK3PXP&algorithm=sha256&digits=8&period=60&issuer=Example')
    assert.deepEqual(uri, { secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA256', digits: 8, period: 60 })
    assert.deepEqual(parseOtpSecret(formatOtpSecret(uri)), uri)
})

test('rejects what it cannot use', () => {
    assert.throws(() => parseOtpSecret('not base32!'))
    assert.throws(() => parseOtpSecret('otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP&counter=1'))
    assert.throws(() => parseOtpSecret('otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&digits=4'))
})

test('recognises one-time code prompts but not plain password prompts', () => {
    for (const p of ['Verification code: ', 'One-time password:', 'OTP: ', 'Enter your 2FA token', 'Passcode or option (1-3): ', 'Second factor:']) {
        assert.ok(isOtpPrompt(p), p)
    }
    for (const p of ['Password: ', 'alice@host\'s password: ', 'Enter passphrase for key']) {
        assert.ok(!isOtpPrompt(p), p)
    }
})
