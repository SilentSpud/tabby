#!/usr/bin/env bun
/**
 * Checks that the frontend only calls what the Tauri app provides:
 *
 * 1. Every app command the TS code invokes (`invoke('x')`, `call(ipc, 'x')`, `this.call('x')`,
 *    ... in `plugins/tabby-*\/src` and `frontend/src`) is registered in the app's `CommandRouter`
 *    (names from `cargo test -p tabby-app --lib print_registered_commands`).
 * 2. Every Tauri plugin the TS code uses (`@tauri-apps/plugin-*` imports, `'plugin:x|y'`
 *    strings) is registered in `src-tauri/src/lib.rs`.
 * 3. Every plugin command those JS APIs invoke is allowed by `src-tauri/capabilities/*.json`,
 *    resolved with the ACL manifest Tauri generates at build time
 *    (`src-tauri/gen/schemas/acl-manifests.json`). Which plugin commands a TS file reaches is
 *    estimated from the `@tauri-apps/*` dist files: every function or method of an imported
 *    module that the file calls by name, plus the helpers that function calls.
 *
 * Usage: `bun scripts/check-commands.ts [--verbose] [--commands <file with one name per line>]`
 * Exits 1 on any problem.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)
const verbose = args.includes('--verbose')
const commandsFileArg = args.includes('--commands') ? args[args.indexOf('--commands') + 1] : null

/** Packages whose sources are not checked */
const EXCLUDED_PACKAGES = new Set<string>()

/** Where something is used: name to `file:line` places */
type Uses = Map<string, string[]>

/** A function or method of a dist file, with the commands it invokes and the functions it calls */
interface Unit {
    name: string
    indent: string
    file: string
    invokes: Set<string>
    calls: Set<string>
}

interface Analysis {
    modules: Map<string, Unit[]>
    byName: Map<string, Unit[]>
}

/** The parts of a plugin's entry in acl-manifests.json used here */
interface Manifest {
    default_permission?: { permissions: string[] }
    permission_sets?: Record<string, { permissions: string[] } | undefined>
}
type ACL = Record<string, Manifest | undefined>

function walk (dir: string, out: string[] = []): string[] {
    if (!fs.existsSync(dir)) {
        return out
    }
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === 'dist') {
            continue
        }
        const p = path.join(dir, entry.name)
        if (entry.isDirectory()) {
            walk(p, out)
        } else if (/\.(ts|tsx|mts|js|mjs)$/.test(entry.name) && !/\.(test|spec)\.[a-z]+$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
            out.push(p)
        }
    }
    return out
}

function sourceFiles (): string[] {
    const dirs = fs.readdirSync(path.join(root, 'plugins'))
        .filter(d => d.startsWith('tabby-') && !EXCLUDED_PACKAGES.has(d))
        .map(d => path.join(root, 'plugins', d, 'src'))
    dirs.push(path.join(root, 'frontend', 'src'))
    return dirs.flatMap(d => walk(d))
}

function stripComments (text: string): string {
    return text
        .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
        .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
}

const rel = (p: string) => path.relative(root, p)

// --- 1. App commands used by the TS code ------------------------------------------------------

/** Wrappers whose first string argument (or second, after an ipc object) is a command name */
const INVOKE_CALL = /\b(?:invoke|call|registry)(?:<[^<>()]*(?:<[^<>()]*>[^<>()]*)*>)?\s*\(\s*(?:[\w.]+\s*,\s*)?(['"`])([^'"`]+)\1/g
const PLUGIN_STRING = /(['"`])plugin:([\w-]+)\|([\w-]+)\1/g

function usedAppCommands (files: string[]): { used: Uses, plugins: Uses } {
    const used: Uses = new Map()
    const plugins: Uses = new Map()
    for (const file of files) {
        const text = stripComments(fs.readFileSync(file, 'utf8'))
        for (const m of text.matchAll(INVOKE_CALL)) {
            const name = m[2]
            if (name.startsWith('plugin:')) {
                continue
            }
            if (!/^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(name)) {
                continue
            }
            const line = text.slice(0, m.index).split('\n').length
            if (!used.has(name)) {
                used.set(name, [])
            }
            used.get(name)!.push(`${rel(file)}:${line}`)
        }
        for (const m of text.matchAll(PLUGIN_STRING)) {
            const key = `plugin:${m[2]}|${m[3]}`
            const line = text.slice(0, m.index).split('\n').length
            if (!plugins.has(key)) {
                plugins.set(key, [])
            }
            plugins.get(key)!.push(`${rel(file)}:${line}`)
        }
    }
    return { used, plugins }
}

function registeredAppCommands (): Set<string> {
    let output: string
    if (commandsFileArg) {
        output = fs.readFileSync(commandsFileArg, 'utf8').split('\n').map(x => `COMMAND ${x.trim()}`).join('\n')
    } else {
        output = execFileSync('cargo', [
            'test', '-p', 'tabby-app', '--lib', '--quiet', '--',
            '--ignored', '--exact', 'tests::print_registered_commands', '--nocapture',
        ], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], env: { CARGO_BUILD_JOBS: '6', ...process.env } })
    }
    return new Set(output.split('\n').filter(l => l.startsWith('COMMAND ')).map(l => l.slice(8).trim()).filter(Boolean))
}

// --- 2. Plugins registered in src-tauri ---------------------------------------------------------

function registeredPlugins (): Set<string> {
    const lib = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'lib.rs'), 'utf8')
    const names = new Set([...lib.matchAll(/\btauri_plugin_(\w+)::/g)].map(m => m[1].replace(/_/g, '-')))
    // Built into Tauri itself (`plugin:window|...` etc. are the `core:*` permissions)
    for (const core of ['app', 'event', 'image', 'menu', 'path', 'resources', 'tray', 'webview', 'window']) {
        names.add(core)
    }
    return names
}

// --- 3. Capabilities ----------------------------------------------------------------------------

const CORE_PLUGINS = new Set(['app', 'event', 'image', 'menu', 'path', 'resources', 'tray', 'webview', 'window'])
const aclKey = (plugin: string) => CORE_PLUGINS.has(plugin) ? `core:${plugin}` : plugin

function loadACL (): ACL | null {
    const file = path.join(root, 'src-tauri', 'gen', 'schemas', 'acl-manifests.json')
    if (!fs.existsSync(file)) {
        return null
    }
    return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/** Expands the capability files into the set of `<acl key>:<permission>` identifiers granted */
function grantedPermissions (acl: ACL): Set<string> {
    const capDir = path.join(root, 'src-tauri', 'capabilities')
    const granted = new Set<string>()
    const expand = (id: string, seen = new Set<string>()) => {
        if (seen.has(id)) {
            return
        }
        seen.add(id)
        granted.add(id)
        const idx = id.lastIndexOf(':')
        const key = idx === -1 ? id : id.slice(0, idx)
        const name = idx === -1 ? 'default' : id.slice(idx + 1)
        const manifest = acl[key]
        if (!manifest) {
            return
        }
        const set = name === 'default' ? manifest.default_permission : manifest.permission_sets?.[name]
        for (const p of set?.permissions ?? []) {
            expand(p.includes(':') ? p : `${key}:${p}`, seen)
        }
    }
    for (const file of fs.readdirSync(capDir).filter(f => f.endsWith('.json'))) {
        const cap = JSON.parse(fs.readFileSync(path.join(capDir, file), 'utf8'))
        for (const p of cap.permissions ?? []) {
            expand(typeof p === 'string' ? p : p.identifier)
        }
    }
    return granted
}

function isAllowed (granted: Set<string>, plugin: string, command: string): boolean {
    return granted.has(`${aclKey(plugin)}:allow-${command.replace(/_/g, '-')}`)
}

// --- JS API analysis ----------------------------------------------------------------------------

const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'typeof', 'await', 'super'])

/** Units (functions and methods) of every `@tauri-apps/*` dist file, by module and by name */
function analyzeTauriPackages (): Analysis {
    const pkgRoots = [path.join(root, 'plugins', 'tabby-tauri', 'node_modules', '@tauri-apps'), path.join(root, 'node_modules', '@tauri-apps')]
    const modules = new Map<string, Unit[]>()
    for (const base of pkgRoots) {
        if (!fs.existsSync(base)) {
            continue
        }
        for (const pkg of fs.readdirSync(base)) {
            const dir = path.join(base, pkg)
            const files = pkg === 'api'
                ? walk(dir).filter(f => f.endsWith('.js'))
                : walk(path.join(dir, 'dist-js')).filter(f => f.endsWith('.js'))
            for (const file of files) {
                const spec = pkg === 'api'
                    ? `@tauri-apps/api/${path.relative(dir, file).replace(/\.js$/, '').replace(/\/(index|base)$/, '').split('/')[0]}`
                    : `@tauri-apps/${pkg}`
                if (!modules.has(spec)) {
                    modules.set(spec, [])
                }
                modules.get(spec)!.push(...parseUnits(fs.readFileSync(file, 'utf8'), file))
            }
        }
    }
    const byName = new Map<string, Unit[]>()
    for (const units of modules.values()) {
        for (const unit of units) {
            if (!byName.has(unit.name)) {
                byName.set(unit.name, [])
            }
            byName.get(unit.name)!.push(unit)
        }
    }
    return { modules, byName }
}

function parseUnits (text: string, file: string): Unit[] {
    const units: Unit[] = []
    let current: Unit | null = null
    // rollup output: `async function x(a) {` at the top level, `    async x(a) {` in classes;
    // a unit ends at the closing brace on its own indentation
    const head = /^(\s*)(?:export\s+)?(?:static\s+)?(?:async\s+)?(?:function\s*\*?\s*)?(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)\s*\(.*\)\s*\{\s*$/
    let className: string | null = null
    // Join signatures that span lines (`async function openUrl(url, \n openWith) {`)
    const lines: string[] = []
    let pending: string | null = null
    for (const raw of stripComments(text).split('\n')) {
        if (pending !== null) {
            pending = `${pending} ${raw.trim()}`
        } else if (/^\s*(?:export\s+)?(?:static\s+)?(?:async\s+)?(?:function\s*\*?\s*)?[A-Za-z_$][\w$]*\s*\([^)]*$/.test(raw)) {
            pending = raw.trimEnd()
        } else {
            lines.push(raw)
            continue
        }
        const open = (pending.match(/\(/g) ?? []).length
        const close = (pending.match(/\)/g) ?? []).length
        if (open <= close || pending.length > 2000) {
            lines.push(pending)
            pending = null
        }
    }
    for (const line of lines) {
        const cls = /^\s*(?:export\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(line)
        if (cls) {
            className = cls[1]
        }
        const m = head.exec(line)
        if (m && !KEYWORDS.has(m[2]) && (!current || m[1].length <= current.indent.length)) {
            // A constructor is reached from TS code as `new Class(` (library-internal `new`
            // calls are not followed: `getCurrentWindow()` builds a Window without `create`)
            const name = m[2] === 'constructor' ? `new ${className}` : m[2]
            current = { name, indent: m[1], file, invokes: new Set(), calls: new Set() }
            units.push(current)
            continue
        }
        if (!current) {
            continue
        }
        if (line === `${current.indent}}`) {
            current = null
            continue
        }
        for (const inv of line.matchAll(/invoke\(\s*['"]plugin:([\w-]+)\|([\w-]+)['"]/g)) {
            current.invokes.add(`${inv[1]}|${inv[2]}`)
        }
        for (const c of line.matchAll(/(?<!\bnew\s+)\b([A-Za-z_$][\w$]*)\s*\(/g)) {
            if (!KEYWORDS.has(c[1]) && c[1] !== 'new' && c[1] !== current.name) {
                current.calls.add(c[1])
            }
        }
    }
    return units
}

function closure (unit: Unit, analysis: Analysis, sameModule: Unit[], depth = 0, seen = new Set<Unit>()): Set<string> {
    const out = new Set(unit.invokes)
    if (depth > 3 || seen.has(unit)) {
        return out
    }
    seen.add(unit)
    for (const callee of unit.calls) {
        const local = sameModule.filter(u => u.name === callee)
        const candidates = local.length ? local : (analysis.byName.get(callee) ?? []).filter(u => u.invokes.size || u.calls.size)
        // Generic names reached through another module would over-approximate wildly
        if (!local.length && candidates.length > 1) {
            continue
        }
        for (const c of candidates) {
            for (const cmd of closure(c, analysis, sameModule, depth + 1, seen)) {
                out.add(cmd)
            }
        }
    }
    return out
}

const IMPORT = /\bimport\s+(type\s+)?((?:(?!\bimport\b)[^;])*?)\s+from\s+['"](@tauri-apps\/[^'"]+)['"]/g

/** `{ a, b as c, type D }` → local names of the value imports (a, c); `* as ns` → ns */
function importedNames (clause: string): Map<string, string> {
    const names = new Map<string, string>()
    const braces = /\{([\s\S]*)\}/.exec(clause)
    for (const part of braces?.[1].split(',') ?? []) {
        const m = /^\s*(type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(part)
        if (m && !m[1]) {
            names.set(m[3] ?? m[2], m[2])
        }
    }
    return names
}

function usedPluginCommands (files: string[], analysis: Analysis): { used: Map<string, Set<string>>, importedPlugins: Uses } {
    const used = new Map<string, Set<string>>()
    const importedPlugins: Uses = new Map()
    for (const file of files) {
        const text = stripComments(fs.readFileSync(file, 'utf8'))
        const imports = new Map<string, Map<string, string>>()
        for (const m of text.matchAll(IMPORT)) {
            if (m[1]) {
                continue
            }
            if (!imports.has(m[3])) {
                imports.set(m[3], new Map())
            }
            for (const [local, exported] of importedNames(m[2])) {
                imports.get(m[3])!.set(local, exported)
            }
        }
        for (const [spec, names] of imports) {
            const pkg = spec.split('/')[1]
            if (pkg.startsWith('plugin-')) {
                const name = pkg.slice('plugin-'.length)
                if (!importedPlugins.has(name)) {
                    importedPlugins.set(name, [])
                }
                importedPlugins.get(name)!.push(rel(file))
            }
            const units = analysis.modules.get(spec)
            if (!units) {
                continue
            }
            // Calls, not the file's own method definitions (`openPath (p: string): void {`)
            const callText = text.replace(/^\s*(?:(?:public|private|protected|static|async|get|set|override)\s+)*[A-Za-z_$][\w$]*\s*(?:<[^>]*>)?\s*\([^)]*\)\s*(?::[^{=]*)?\{\s*$/gm, '')
            const calledNames = new Set([...callText.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)].map(m => m[1]))
            for (const m of callText.matchAll(/\bnew\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
                calledNames.add(`new ${m[1]}`)
            }
            // Top-level functions count when imported and called (`readText()`, or under an alias);
            // class methods when called on anything (`this.window.setTitle()`, `Menu.new()`)
            const importedFunctions = new Set([...names].filter(([local]) => calledNames.has(local)).map(([, exported]) => exported))
            for (const unit of units) {
                const reached = unit.indent === '' ? importedFunctions.has(unit.name) : calledNames.has(unit.name)
                if (!reached) {
                    continue
                }
                for (const cmd of closure(unit, analysis, units)) {
                    if (!used.has(cmd)) {
                        used.set(cmd, new Set())
                    }
                    used.get(cmd)!.add(`${rel(file)} (${spec} ${unit.name})`)
                }
            }
        }
    }
    return { used, importedPlugins }
}

// --- main ---------------------------------------------------------------------------------------

const problems: string[] = []
const files = sourceFiles()

const { used: appUsed, plugins: pluginStrings } = usedAppCommands(files)
const registered = registeredAppCommands()
if (!registered.size) {
    problems.push('could not read the registered commands (cargo test print_registered_commands printed none)')
}
for (const [name, where] of [...appUsed].sort()) {
    if (!registered.has(name)) {
        problems.push(`app command \`${name}\` is not registered (used at ${where.join(', ')})`)
    }
}

const plugins = registeredPlugins()
const analysis = analyzeTauriPackages()
const { used: pluginUsed, importedPlugins } = usedPluginCommands(files, analysis)
for (const [name, where] of importedPlugins) {
    if (!plugins.has(name)) {
        problems.push(`plugin \`${name}\` is imported (${[...new Set(where)].join(', ')}) but not registered in src-tauri/src/lib.rs`)
    }
}
for (const [key, where] of pluginStrings) {
    const plugin = key.slice('plugin:'.length).split('|')[0]
    if (!plugins.has(plugin)) {
        problems.push(`\`${key}\` is invoked (${where.join(', ')}) but plugin \`${plugin}\` is not registered`)
    }
    const cmd = key.split('|')[1]
    if (!pluginUsed.has(`${plugin}|${cmd}`)) {
        pluginUsed.set(`${plugin}|${cmd}`, new Set(where))
    }
}

const acl = loadACL()
if (!acl) {
    problems.push('src-tauri/gen/schemas/acl-manifests.json is missing: run `cargo build -p tabby-app` first')
} else {
    const granted = grantedPermissions(acl)
    for (const [cmd, where] of [...pluginUsed].sort()) {
        const [plugin, command] = cmd.split('|')
        if (!plugins.has(plugin)) {
            problems.push(`plugin \`${plugin}\` (command ${command}) is used by ${[...where].join(', ')} but not registered`)
            continue
        }
        if (!isAllowed(granted, plugin, command)) {
            problems.push(`\`plugin:${cmd}\` is not allowed by the capabilities (permission \`${aclKey(plugin)}:allow-${command.replace(/_/g, '-')}\`), used by ${[...where].join(', ')}`)
        }
    }
}

if (verbose) {
    console.log(`App commands used (${appUsed.size}):`)
    for (const [name, where] of [...appUsed].sort()) {
        console.log(`  ${name}  ${where[0]}${where.length > 1 ? ` (+${where.length - 1})` : ''}`)
    }
    console.log(`Plugin commands reached (${pluginUsed.size}):`)
    for (const [cmd, where] of [...pluginUsed].sort()) {
        console.log(`  plugin:${cmd}  ${[...where][0]}`)
    }
}

if (problems.length) {
    console.error(`check-commands: ${problems.length} problem(s)`)
    for (const p of problems) {
        console.error(`  - ${p}`)
    }
    process.exit(1)
}
console.log(`check-commands: ${appUsed.size} app commands registered (${registered.size} in the app), ${pluginUsed.size} plugin commands allowed`)
