// The REST API's login calls, which want the CSRF header, and small browser helpers.

/** Set by the language picker, read by the server (crates/server/src/ui/locale.rs) */
const LANGUAGE_COOKIE = 'tabby-lang'

function cookie (name: string) {
    return document.cookie.split('; ').find(x => x.startsWith(`${name}=`))?.slice(name.length + 1)
}

/** Status 0 when it never got an answer */
async function post (path: string, body: object = {}): Promise<{ status: number, body: any }> {
    const token = cookie('XSRF-TOKEN')
    try {
        const response = await fetch(`/api/1/auth/${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...token ? { 'X-XSRF-TOKEN': token } : {} },
            body: JSON.stringify(body),
        })
        return { status: response.status, body: await response.json().catch(() => null) }
    } catch {
        return { status: 0, body: null }
    }
}

/** A full navigation, so the server sees the new session */
export const go = (path: string) => location.assign(path)

/** {@link go} once the terminal's pending saves are written */
export async function goAfterFlush (path: string) {
    await window.tabbyBridge?.flush()
    go(path)
}

export async function logout () {
    await post('logout')
    go('/')
}

/** Ends every session of the user, this one included */
export async function logoutEverywhere () {
    await post('logout-everywhere')
    go('/')
}

export const localLogin = async (username: string, password: string) => (await post('local/login', { username, password })).status
export const mfaVerify = (method: string, code: string) => post('mfa/verify', { method, code })
export const mfaEmail = async () => (await post('mfa/email')).status
export const mfaCancel = () => post('mfa/cancel')

/** Remembers the language for a year and reloads, so the server names it in `<html lang>` */
export function setLanguage (code: string) {
    document.cookie = `${LANGUAGE_COOKIE}=${code}; Path=/; Max-Age=31536000; SameSite=Lax`
    location.reload()
}

export const copyToClipboard = (text: string) => void navigator.clipboard?.writeText(text)
