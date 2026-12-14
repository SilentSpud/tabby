/**
 * In-memory filesystem behind the demo's local `fs_*` commands and each fake SSH host's SFTP.
 * Large files keep only a size and generate their bytes, so multi-gigabyte transfers cost nothing.
 */

export type NodeType = 'file'|'dir'|'symlink'

/** Files above this keep a size and generated content rather than their bytes */
const MAX_STORED = 4 * 1024 * 1024

export interface VNode {
    type: NodeType
    mode: number
    mtime: number
    user: string
    group: string
    uid: number
    gid: number
    children?: Map<string, VNode>
    data?: Uint8Array
    size?: number
    target?: string
}

export class VFSError extends Error {
    constructor (public kind: string, message: string) {
        super(message)
    }
}

export interface Owner { user: string, uid: number, group?: string, gid?: number }

const encoder = new TextEncoder()

/** Deterministic filler bytes for files that only have a size */
function generated (offset: number, length: number): Uint8Array {
    const out = new Uint8Array(length)
    for (let i = 0; i < length; i++) {
        const x = offset + i
        out[i] = (x * 2654435761 >>> 24) ^ (x & 0xff)
    }
    return out
}

export class VFS {
    readonly root: VNode
    owner: Owner

    /** `win32`: paths look like `C:\Users\demo` and the root holds drive letters */
    constructor (readonly style: 'posix'|'win32', owner: Owner) {
        this.owner = owner
        this.root = this.node('dir', 0o755, { user: 'root', uid: 0 })
    }

    private node (type: NodeType, mode: number, owner: Owner = this.owner): VNode {
        return {
            type,
            mode,
            mtime: Date.now() - Math.floor(Math.random() * 90 * 86400_000),
            user: owner.user,
            group: owner.group ?? owner.user,
            uid: owner.uid,
            gid: owner.gid ?? owner.uid,
            ...type === 'dir' ? { children: new Map() } : {},
        }
    }

    split (path: string): string[] {
        return path.replace(/\\/g, '/').split('/').filter(x => x && x !== '.').reduce<string[]>((acc, part) => {
            if (part === '..') {
                acc.pop()
            } else {
                acc.push(this.style === 'win32' && /^[a-z]:$/i.test(part) ? part.toUpperCase() : part)
            }
            return acc
        }, [])
    }

    format (parts: string[]): string {
        if (this.style === 'win32') {
            return parts.length ? parts[0] + '\\' + parts.slice(1).join('\\') : 'C:\\'
        }
        return '/' + parts.join('/')
    }

    normalize (path: string): string {
        return this.format(this.split(path))
    }

    join (...paths: string[]): string {
        return this.normalize(paths.join('/'))
    }

    private lookup (path: string, followLast: boolean, depth = 0): VNode|null {
        const parts = this.split(path)
        let current = this.root
        for (let i = 0; i < parts.length; i++) {
            const next = current.children?.get(parts[i])
            if (!next) {
                return null
            }
            if (next.type === 'symlink' && (followLast || i < parts.length - 1) && depth < 8) {
                const target = next.target!.startsWith('/') || /^[a-z]:/i.test(next.target!)
                    ? next.target!
                    : this.format([...parts.slice(0, i), next.target!])
                const resolved = this.lookup(target, true, depth + 1)
                if (!resolved) {
                    return null
                }
                current = resolved
                continue
            }
            current = next
        }
        return current
    }

    get (path: string, follow = true): VNode {
        const node = this.lookup(path, follow)
        if (!node) {
            throw new VFSError('notFound', `No such file or directory: ${path}`)
        }
        return node
    }

    exists (path: string): boolean {
        return !!this.lookup(path, true)
    }

    private parentOf (path: string): [VNode, string] {
        const parts = this.split(path)
        const name = parts.pop()
        if (!name) {
            throw new VFSError('invalidArgument', 'Cannot replace the root')
        }
        const parent = this.lookup(this.format(parts), true)
        if (!parent || parent.type !== 'dir') {
            throw new VFSError('notFound', `No such directory: ${this.format(parts)}`)
        }
        return [parent, name]
    }

    sizeOf (node: VNode): number {
        if (node.type === 'dir') {
            return 4096
        }
        if (node.type === 'symlink') {
            return node.target!.length
        }
        return node.data?.length ?? node.size ?? 0
    }

    list (path: string): [string, VNode][] {
        const node = this.get(path)
        if (node.type !== 'dir') {
            throw new VFSError('notADirectory', `Not a directory: ${path}`)
        }
        return [...node.children!.entries()].sort(([a], [b]) => a.localeCompare(b))
    }

    mkdir (path: string, recursive = false, owner?: Owner): void {
        const parts = this.split(path)
        let current = this.root
        for (let i = 0; i < parts.length; i++) {
            let next = current.children!.get(parts[i])
            if (!next) {
                if (!recursive && i < parts.length - 1) {
                    throw new VFSError('notFound', `No such directory: ${this.format(parts.slice(0, i + 1))}`)
                }
                next = this.node('dir', 0o755, owner)
                current.children!.set(parts[i], next)
            } else if (i === parts.length - 1 && !recursive) {
                throw new VFSError('alreadyExists', `File exists: ${path}`)
            }
            if (next.type !== 'dir') {
                throw new VFSError('notADirectory', `Not a directory: ${this.format(parts.slice(0, i + 1))}`)
            }
            current = next
        }
    }

    /** Creates parents as needed; `size` without content makes a generated file */
    file (path: string, content: string|Uint8Array|{ size: number }, mode = 0o644, owner?: Owner): VNode {
        const parts = this.split(path)
        this.mkdir(this.format(parts.slice(0, -1)), true, owner)
        const [parent, name] = this.parentOf(path)
        const node = this.node('file', mode, owner)
        if (typeof content === 'string') {
            node.data = encoder.encode(content)
        } else if (content instanceof Uint8Array) {
            node.data = content
        } else {
            node.size = Math.round(content.size)
        }
        parent.children!.set(name, node)
        return node
    }

    symlink (target: string, path: string): void {
        const [parent, name] = this.parentOf(path)
        if (parent.children!.has(name)) {
            throw new VFSError('alreadyExists', `File exists: ${path}`)
        }
        const node = this.node('symlink', 0o777)
        node.target = target
        parent.children!.set(name, node)
    }

    read (path: string, offset = 0, length?: number): Uint8Array {
        const node = this.get(path)
        if (node.type === 'dir') {
            throw new VFSError('isADirectory', `Is a directory: ${path}`)
        }
        const size = this.sizeOf(node)
        const end = Math.min(size, length === undefined ? size : offset + length)
        if (offset >= end) {
            return new Uint8Array(0)
        }
        return node.data ? node.data.slice(offset, end) : generated(offset, end - offset)
    }

    write (path: string, data: Uint8Array, options: { append?: boolean, offset?: number, mode?: number } = {}): void {
        let node = this.lookup(path, true)
        if (!node) {
            node = this.file(path, new Uint8Array(0), options.mode ?? 0o644)
        }
        if (node.type === 'dir') {
            throw new VFSError('isADirectory', `Is a directory: ${path}`)
        }
        const current = this.sizeOf(node)
        const at = options.append ? current : options.offset ?? 0
        const end = Math.max(at + data.length, options.append || options.offset !== undefined ? current : 0)
        node.mtime = Date.now()
        if (end > MAX_STORED) {
            node.data = undefined
            node.size = end
            return
        }
        const next = new Uint8Array(end)
        if (node.data && (options.append || options.offset !== undefined)) {
            next.set(node.data.subarray(0, Math.min(node.data.length, end)))
        }
        next.set(data, at)
        node.data = next
        node.size = undefined
    }

    truncate (path: string): void {
        const node = this.get(path)
        node.data = new Uint8Array(0)
        node.size = undefined
        node.mtime = Date.now()
    }

    remove (path: string, recursive = false): void {
        const [parent, name] = this.parentOf(path)
        const node = parent.children!.get(name)
        if (!node) {
            throw new VFSError('notFound', `No such file or directory: ${path}`)
        }
        if (node.type === 'dir' && node.children!.size && !recursive) {
            throw new VFSError('directoryNotEmpty', `Directory not empty: ${path}`)
        }
        parent.children!.delete(name)
    }

    rename (from: string, to: string): void {
        const [srcParent, srcName] = this.parentOf(from)
        const node = srcParent.children!.get(srcName)
        if (!node) {
            throw new VFSError('notFound', `No such file or directory: ${from}`)
        }
        const [dstParent, dstName] = this.parentOf(to)
        srcParent.children!.delete(srcName)
        dstParent.children!.set(dstName, node)
        node.mtime = Date.now()
    }

    realpath (path: string): string {
        const parts = this.split(path)
        const out: string[] = []
        for (const part of parts) {
            out.push(part)
            const node = this.lookup(this.format(out), false)
            if (!node) {
                throw new VFSError('notFound', `No such file or directory: ${path}`)
            }
            if (node.type === 'symlink') {
                const resolved = this.realpath(node.target!.startsWith('/') ? node.target! : this.format([...out.slice(0, -1), node.target!]))
                out.splice(0, out.length, ...this.split(resolved))
            }
        }
        return this.format(out)
    }
}
