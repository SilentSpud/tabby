#!/usr/bin/env bun
// rustdoc of the Rust crates into docs/api/rust, one site for all three Cargo workspaces. Runs after
// build-docs.ts, which empties docs/api. `--check` reports undocumented items without writing the site.
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import log from 'npmlog'

const check = process.argv.includes('--check')
const root = path.resolve(import.meta.dirname, '..')
// Its own target directory: rustdoc merges the search index of everything documented into the same one
const target = path.join(root, 'target', 'rustdoc')
const out = path.join(root, 'docs', 'api', 'rust')

const sections = [
    ['Desktop app', 'Cargo.toml'],
    ['Browser SSH client', 'crates/tabby-ssh-web/Cargo.toml'],
    ['Tabby Web', 'web/Cargo.toml'],
]
// A comment there is for what the name doesn't say, as in typedoc.json
const optional = /for a (struct field|variant)$/

const escape = (text: string) => text.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`)

function cargo (args: string[], env: Record<string, string> = {}): string {
    const result = spawnSync('cargo', args, {
        cwd: root,
        env: { ...process.env, ...env },
        encoding: 'utf-8',
        maxBuffer: 1 << 30,
        stdio: ['ignore', 'pipe', 'inherit'],
    })
    if (result.status !== 0) {
        log.error('rustdoc', `cargo ${args[0]} failed`, result.error ?? '')
        process.exit(result.status || 1)
    }
    return result.stdout
}

// tauri::generate_context! wants the directory, not its contents
fs.mkdirSync(path.join(root, 'frontend', 'dist'), { recursive: true })

// Pages of items that are gone would stay in it
if (!check) {
    fs.rmSync(path.join(target, 'doc'), { recursive: true, force: true })
}

const missing = new Set<string>()
let body = ''
for (const [title, manifest] of sections) {
    log.info('rustdoc', manifest)
    const messages = cargo(
        ['doc', '--locked', '--manifest-path', manifest, '--workspace', '--lib', '--no-deps', '--target-dir', target, '--message-format', 'json'],
        { RUSTDOCFLAGS: `${process.env.RUSTDOCFLAGS ?? ''} -W missing_docs`.trim() },
    )
    for (const line of messages.split('\n').filter(x => x.startsWith('{'))) {
        const { message } = JSON.parse(line)
        if (message?.code?.code === 'missing_docs') {
            if (!optional.test(message.message)) {
                const span = message.spans[0]
                const file = path.relative(root, path.resolve(root, path.dirname(manifest), span.file_name))
                missing.add(`${file}:${span.line_start}: ${message.message}`)
            }
        } else if (message?.code?.code.startsWith('rustdoc::')) {
            process.stderr.write(message.rendered)
        }
    }

    const { packages } = JSON.parse(cargo(['metadata', '--locked', '--no-deps', '--format-version', '1', '--manifest-path', manifest]))
    body += `<h2>${title}</h2>\n<dl>\n`
    for (const pkg of packages.sort((a, b) => a.name.localeCompare(b.name))) {
        const lib = pkg.targets.find(x => x.kind.some(kind => kind.endsWith('lib')))
        if (lib) {
            body += `<dt><a href="${lib.name}/index.html">${pkg.name}</a></dt><dd>${escape(pkg.description ?? '')}</dd>\n`
        }
    }
    body += '</dl>\n'
}

if (missing.size) {
    log.error('rustdoc', `${missing.size} undocumented items`)
    console.error([...missing].join('\n'))
    process.exit(1)
}

if (!check) {
    fs.rmSync(out, { recursive: true, force: true })
    fs.cpSync(path.join(target, 'doc'), out, { recursive: true, filter: x => path.basename(x) !== '.lock' })
    // rustdoc has no page that lists the crates
    fs.writeFileSync(path.join(out, 'index.html'), `<!DOCTYPE html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tabby Rust crates</title>
<style>
:root { color-scheme: light dark }
body { font: 16px/1.5 system-ui, sans-serif; max-width: 48rem; margin: 2rem auto; padding: 0 1rem }
dt { font-family: ui-monospace, monospace; margin-top: .75rem }
dd { margin: 0 }
</style>
<h1>Tabby Rust crates</h1>
<p>See also the <a href="../index.html">plugin API</a> (TypeScript).</p>
${body}</html>
`)
}
