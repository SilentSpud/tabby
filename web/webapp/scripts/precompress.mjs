#!/usr/bin/env node
// Writes the .br and .gz siblings that the server sends to browsers that accept them: precompress.mjs <site root>
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { brotliCompressSync, gzipSync } from 'node:zlib'

const site = process.argv[2]
if (!site) {
    console.error('usage: precompress.mjs <site root>')
    process.exit(2)
}
// Fonts and images are compressed already
const TEXT = /\.(js|css|html|json|map|svg|wasm|txt)$/
for (const entry of readdirSync(site, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !TEXT.test(entry.name)) {
        continue
    }
    const file = join(entry.parentPath, entry.name)
    const content = readFileSync(file)
    writeFileSync(`${file}.br`, brotliCompressSync(content))
    writeFileSync(`${file}.gz`, gzipSync(content, { level: 9 }))
}
