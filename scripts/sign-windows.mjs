#!/usr/bin/env node
// Signs one file with DigiCert KeyLocker (`smctl`), as scripts/build-windows.mjs did for
// electron-builder. Used as Tauri's `bundle.windows.signCommand` (see tauri-ci-config.mjs) and
// for extras/UAC.exe in CI. smctl exits 0 even when signing fails, so its output is checked.
//
//   node scripts/sign-windows.mjs <file>     needs SM_KEYPAIR_ALIAS (and smctl's own SM_* env)
import { execFileSync } from 'node:child_process'

const file = process.argv[2]
const alias = process.env.SM_KEYPAIR_ALIAS
if (!file || !alias) {
    console.error('usage: SM_KEYPAIR_ALIAS=... node scripts/sign-windows.mjs <file>')
    process.exit(2)
}

let out = ''
try {
    console.log(`Signing ${file}`)
    out = execFileSync('smctl', ['sign', `--keypair-alias=${alias}`, '--input', file], { encoding: 'utf8' })
} catch (error) {
    console.error(`Failed to sign ${file}`)
    console.error(error.stdout?.toString() ?? '', error.stderr?.toString() ?? '')
    process.exit(1)
}
console.log(out)
if (out.includes('FAILED')) {
    console.error(`Failed to sign ${file}`)
    process.exit(1)
}
