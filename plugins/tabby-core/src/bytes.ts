/**
 * Byte helpers that replace Node's `Buffer` in frontend code. Binary data is `Uint8Array`
 * everywhere; these functions cover what the code base used `Buffer` for.
 * No Node APIs: everything here runs in any browser/webview.
 */

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** UTF-8 encode a string */
export function stringToBytes (text: string): Uint8Array {
    return encoder.encode(text)
}

/** UTF-8 decode bytes (invalid sequences become U+FFFD, like `Buffer#toString()`) */
export function bytesToString (data: Uint8Array|ArrayBuffer): string {
    return decoder.decode(data)
}

/**
 * Converts anything byte-like to a `Uint8Array`: strings are UTF-8 encoded, `ArrayBuffer`s and
 * views are wrapped (no copy), arrays of numbers are copied.
 */
export function toBytes (data: string|Uint8Array|ArrayBuffer|ArrayBufferView|ArrayLike<number>): Uint8Array {
    if (typeof data === 'string') {
        return stringToBytes(data)
    }
    if (data instanceof Uint8Array) {
        return data
    }
    if (data instanceof ArrayBuffer) {
        return new Uint8Array(data)
    }
    if (ArrayBuffer.isView(data)) {
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    }
    return Uint8Array.from(data as ArrayLike<number>)
}

/**
 * Returns a plain `Uint8Array` with the same contents, never a `Buffer` or other subclass.
 * Shares memory with the input.
 */
export function asPlainBytes (data: Uint8Array): Uint8Array {
    if (Object.getPrototypeOf(data) === Uint8Array.prototype) {
        return data
    }
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
}

/** Joins chunks; `totalLength` truncates or zero-pads the result. A single chunk is returned as is without it. */
export function concatBytes (chunks: readonly Uint8Array[], totalLength?: number): Uint8Array {
    if (chunks.length === 1 && totalLength === undefined) {
        return chunks[0]
    }
    totalLength ??= chunks.reduce((a, b) => a + b.length, 0)
    const result = new Uint8Array(totalLength)
    let pos = 0
    for (const chunk of chunks) {
        if (pos + chunk.length > totalLength) {
            result.set(chunk.subarray(0, totalLength - pos), pos)
            break
        }
        result.set(chunk, pos)
        pos += chunk.length
    }
    return result
}

/** Whether both hold the same bytes. */
export function bytesEqual (a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) {
        return false
    }
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) {
            return false
        }
    }
    return true
}

/** Like `Buffer#indexOf`: `needle` may be a byte value, a byte sequence or a string (UTF-8) */
export function indexOfBytes (haystack: Uint8Array, needle: number|Uint8Array|string, fromIndex = 0): number {
    if (typeof needle === 'number') {
        return haystack.indexOf(needle, fromIndex)
    }
    const n = typeof needle === 'string' ? stringToBytes(needle) : needle
    if (n.length === 0) {
        return Math.min(fromIndex, haystack.length)
    }
    const first = n[0]
    const last = haystack.length - n.length
    outer:
    for (let i = haystack.indexOf(first, fromIndex); i !== -1 && i <= last; i = haystack.indexOf(first, i + 1)) {
        for (let j = 1; j < n.length; j++) {
            if (haystack[i + j] !== n[j]) {
                continue outer
            }
        }
        return i
    }
    return -1
}

/** Whether `needle` occurs in `haystack`. */
export function includesBytes (haystack: Uint8Array, needle: number|Uint8Array|string): boolean {
    return indexOfBytes(haystack, needle) !== -1
}

/** Replaces every occurrence of `search` (non-overlapping, left to right) */
export function replaceBytes (data: Uint8Array, search: Uint8Array|string, replacement: Uint8Array|string): Uint8Array {
    const s = typeof search === 'string' ? stringToBytes(search) : search
    const r = typeof replacement === 'string' ? stringToBytes(replacement) : replacement
    if (!s.length) {
        return data
    }
    let pos = indexOfBytes(data, s)
    if (pos === -1) {
        return data
    }
    const chunks: Uint8Array[] = []
    let start = 0
    while (pos !== -1) {
        chunks.push(data.subarray(start, pos), r)
        start = pos + s.length
        pos = indexOfBytes(data, s, start)
    }
    chunks.push(data.subarray(start))
    return concatBytes(chunks)
}

const HEX = '0123456789abcdef'

/** Lower-case hex. */
export function bytesToHex (data: Uint8Array): string {
    let result = ''
    for (const byte of data) {
        result += HEX[byte >> 4] + HEX[byte & 15]
    }
    return result
}

/** Parses hex digits; like `Buffer.from(x, 'hex')` it stops at the first invalid pair */
export function hexToBytes (hex: string): Uint8Array {
    const result = new Uint8Array(Math.floor(hex.length / 2))
    for (let i = 0; i < result.length; i++) {
        const pair = hex.substring(i * 2, i * 2 + 2)
        if (!/^[0-9a-fA-F]{2}$/.test(pair)) {
            return result.slice(0, i)
        }
        result[i] = parseInt(pair, 16)
    }
    return result
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64_LOOKUP = (() => {
    const table = new Int16Array(256).fill(-1)
    for (let i = 0; i < B64.length; i++) {
        table[B64.charCodeAt(i)] = i
    }
    // URL-safe alphabet, accepted when decoding like Buffer does
    table['-'.charCodeAt(0)] = 62
    table['_'.charCodeAt(0)] = 63
    return table
})()

/** Standard base64 with padding. */
export function bytesToBase64 (data: Uint8Array): string {
    let result = ''
    let i = 0
    for (; i + 2 < data.length; i += 3) {
        const n = data[i] << 16 | data[i + 1] << 8 | data[i + 2]
        result += B64[n >> 18 & 63] + B64[n >> 12 & 63] + B64[n >> 6 & 63] + B64[n & 63]
    }
    if (i < data.length) {
        const n = data[i] << 16 | (i + 1 < data.length ? data[i + 1] << 8 : 0)
        result += B64[n >> 18 & 63] + B64[n >> 12 & 63]
        result += i + 1 < data.length ? B64[n >> 6 & 63] + '=' : '=='
    }
    return result
}

/** Decodes standard or URL-safe base64, ignoring whitespace and padding (like `Buffer.from(x, 'base64')`) */
export function base64ToBytes (text: string): Uint8Array {
    const result = new Uint8Array(Math.floor(text.length * 3 / 4) + 3)
    let length = 0
    let acc = 0
    let bits = 0
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i)
        if (code === 61) { // '='
            break
        }
        const value = code < 256 ? B64_LOOKUP[code] : -1
        if (value === -1) {
            continue
        }
        acc = acc << 6 | value
        bits += 6
        if (bits >= 8) {
            bits -= 8
            result[length++] = acc >> bits & 0xff
        }
    }
    return result.slice(0, length)
}

/** Each byte becomes one UTF-16 code unit (Node's `latin1`/`binary` encoding) */
export function bytesToBinaryString (data: Uint8Array): string {
    let result = ''
    for (let i = 0; i < data.length; i += 0x8000) {
        result += String.fromCharCode.apply(null, data.subarray(i, i + 0x8000) as unknown as number[])
    }
    return result
}

/** Inverse of {@link bytesToBinaryString}; code units above 0xFF are truncated like Node does */
export function binaryStringToBytes (text: string): Uint8Array {
    const result = new Uint8Array(text.length)
    for (let i = 0; i < text.length; i++) {
        result[i] = text.charCodeAt(i) & 0xff
    }
    return result
}

/** Cryptographically secure random bytes (WebCrypto) */
export function randomBytes (length: number): Uint8Array {
    const result = new Uint8Array(length)
    // getRandomValues is limited to 65536 bytes per call
    for (let i = 0; i < length; i += 65536) {
        crypto.getRandomValues(result.subarray(i, Math.min(length, i + 65536)))
    }
    return result
}
