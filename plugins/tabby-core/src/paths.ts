/**
 * Pure-JS replacements for the parts of Node's `path` module that frontend code uses.
 * `posixPath` always uses `/`; `win32Path` accepts both separators and joins with `\`;
 * `hostPath` picks one based on the host OS (see {@link hostInfo}).
 */
import { hostInfo } from './hostInfo'

/** The subset of Node's `path` API for one path syntax. */
export interface PathFlavor {
    sep: string
    /** Whether the path starts at a root; on Windows a drive without a separator (`C:x`) does not. */
    isAbsolute (p: string): boolean
    /** Collapses `.`, `..` and repeated separators. */
    normalize (p: string): string
    /** Joins the non-empty parts and normalizes the result. */
    join (...parts: string[]): string
    /** Resolves `parts` right to left until an absolute path is formed; relative results stay relative */
    resolve (...parts: string[]): string
    /** The path without its last component. */
    dirname (p: string): string
    /** The last component, with `ext` removed if it ends with it. */
    basename (p: string, ext?: string): string
    /** The extension including its dot; empty for none and for dotfiles. */
    extname (p: string): string
    /** The path leading from `from` to `to`; `to` itself when they have different roots. */
    relative (from: string, to: string): string
}

function makeFlavor (windows: boolean): PathFlavor {
    const sep = windows ? '\\' : '/'
    const isSep = (c: string) => c === '/' || windows && c === '\\'
    const splitRe = windows ? /[\\/]+/ : /\/+/

    /** Splits off the root: `/`, `C:\`, `C:`, `\\server\share\` or '' */
    function splitRoot (p: string): [string, string, string] {
        if (!windows) {
            return p.startsWith('/') ? ['/', p.substring(1), '/'] : ['', p, '']
        }
        const unc = /^[\\/]{2}([^\\/]+)[\\/]+([^\\/]+)[\\/]*/.exec(p)
        if (unc) {
            return [`\\\\${unc[1]}\\${unc[2]}\\`, p.substring(unc[0].length), unc[0]]
        }
        const drive = /^([a-zA-Z]:)([\\/]?)/.exec(p)
        if (drive) {
            return [drive[1] + (drive[2] ? '\\' : ''), p.substring(drive[0].length), drive[0]]
        }
        if (p.length && isSep(p[0])) {
            return ['\\', p.substring(1), p[0]]
        }
        return ['', p, '']
    }

    function isAbsolute (p: string): boolean {
        const root = splitRoot(p)[0]
        return windows ? root.endsWith('\\') : root === '/'
    }

    function normalize (p: string): string {
        if (!p) {
            return '.'
        }
        const [root, rest] = splitRoot(p)
        const trailing = rest.length > 0 && isSep(rest[rest.length - 1])
        const out: string[] = []
        for (const part of rest.split(splitRe)) {
            if (!part || part === '.') {
                continue
            }
            if (part === '..') {
                if (out.length && out[out.length - 1] !== '..') {
                    out.pop()
                } else if (!root) {
                    out.push('..')
                }
                continue
            }
            out.push(part)
        }
        let result = root + out.join(sep)
        if (!result) {
            return '.'
        }
        if (trailing && out.length) {
            result += sep
        }
        return result
    }

    function join (...parts: string[]): string {
        const filtered = parts.filter(x => x)
        if (!filtered.length) {
            return '.'
        }
        return normalize(filtered.join(sep))
    }

    function resolve (...parts: string[]): string {
        let result = ''
        for (let i = parts.length - 1; i >= 0; i--) {
            if (!parts[i]) {
                continue
            }
            result = result ? parts[i] + sep + result : parts[i]
            if (isAbsolute(parts[i])) {
                break
            }
        }
        result = normalize(result)
        if (result.length > 1 && isSep(result[result.length - 1]) && !(windows && /^[a-zA-Z]:\\$/.test(result))) {
            result = result.substring(0, result.length - 1)
        }
        return result
    }

    function trimTrailing (p: string): string {
        const [root] = splitRoot(p)
        while (p.length > root.length && isSep(p[p.length - 1])) {
            p = p.substring(0, p.length - 1)
        }
        return p
    }

    function dirname (p: string): string {
        if (!p) {
            return '.'
        }
        p = trimTrailing(p)
        const [, rest, root] = splitRoot(p)
        let i = rest.length - 1
        while (i >= 0 && !isSep(rest[i])) {
            i--
        }
        if (i < 0) {
            return root || '.'
        }
        let end = i
        while (end > 0 && isSep(rest[end - 1])) {
            end--
        }
        return root + rest.substring(0, end) || root || '.'
    }

    function basename (p: string, ext?: string): string {
        p = trimTrailing(p)
        const [root, rest] = splitRoot(p)
        if (!rest && root) {
            return ''
        }
        let i = rest.length - 1
        while (i >= 0 && !isSep(rest[i])) {
            i--
        }
        let base = rest.substring(i + 1)
        if (ext && base.endsWith(ext) && base !== ext) {
            base = base.substring(0, base.length - ext.length)
        }
        return base
    }

    function extname (p: string): string {
        const base = basename(p)
        const dot = base.lastIndexOf('.')
        if (dot <= 0 || base === '..') {
            return ''
        }
        return base.substring(dot)
    }

    function relative (from: string, to: string): string {
        const a = resolve(from)
        const b = resolve(to)
        const [rootA, restA] = splitRoot(a)
        const [rootB, restB] = splitRoot(b)
        const same = windows ? (x: string, y: string) => x.toLowerCase() === y.toLowerCase() : (x: string, y: string) => x === y
        if (!same(rootA, rootB)) {
            return b
        }
        const pa = restA.split(splitRe).filter(x => x)
        const pb = restB.split(splitRe).filter(x => x)
        let common = 0
        while (common < pa.length && common < pb.length && same(pa[common], pb[common])) {
            common++
        }
        return [...pa.slice(common).map(() => '..'), ...pb.slice(common)].join(sep)
    }

    return { sep, isAbsolute, normalize, join, resolve, dirname, basename, extname, relative }
}

/** {@link PathFlavor} for `/` paths. */
export const posixPath = makeFlavor(false)
/** {@link PathFlavor} for Windows paths. */
export const win32Path = makeFlavor(true)

/** `path` for the host OS, like Node's default `path` export */
export const hostPath: PathFlavor = new Proxy({} as PathFlavor, {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- the flavours' functions do not use `this`
    get: (_, key) => (hostInfo.platform === 'win32' ? win32Path : posixPath)[key as keyof PathFlavor],
})

/**
 * Resolve `relativePath` against `basePath` and ensure the result stays inside `basePath`.
 * Both paths use the host OS conventions.
 */
export function resolveInsideBase (basePath: string, relativePath: string, flavor: PathFlavor = hostPath): string {
    const base = flavor.resolve(basePath)
    const target = flavor.resolve(base, relativePath)
    const rel = flavor.relative(base, target)
    if (rel !== '' && (rel === '..' || rel.startsWith('..' + flavor.sep) || flavor.isAbsolute(rel))) {
        throw new Error(`Refusing access outside the target directory: ${relativePath}`)
    }
    return target
}
