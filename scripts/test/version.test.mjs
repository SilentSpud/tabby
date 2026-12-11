import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { cargoVersion, nightlyOf, versionFromDescribe, validate } from '../version.mjs'

test('reads the workspace version, not a dependency version', () => {
    const toml = '[workspace]\nmembers = []\n\n[workspace.package]\nedition = "2021"\nversion = "1.2.3"\n\n[workspace.dependencies]\ntauri = { version = "2.13" }\n'
    assert.equal(cargoVersion(toml), '1.2.3')
    assert.throws(() => cargoVersion('[package]\nversion = "1.0.0"\n'))
})

test('tag description → version, like scripts/vars.mjs in the Electron build', () => {
    assert.equal(versionFromDescribe('v1.0.238\n'), '1.0.238')
    assert.equal(versionFromDescribe('v1.0.238-183-g7d5c264e'), '1.0.239-nightly.0')
    assert.equal(versionFromDescribe('v1.0.238-1-gabc', '42'), '1.0.239-nightly.42')
    assert.throws(() => versionFromDescribe('nightly'))
    assert.equal(nightlyOf('1.0.0-alpha.1', '7'), '1.0.0-alpha.1.nightly.7')
    assert.equal(nightlyOf('1.2.3'), '1.2.3-nightly.0')
    assert.equal(validate(nightlyOf('1.0.0-alpha.1', '12')), '1.0.0-alpha.1.nightly.12')
})

test('validates semver and Windows version limits', () => {
    assert.equal(validate('1.0.0-alpha.1'), '1.0.0-alpha.1')
    assert.throws(() => validate('1.0'))
    assert.throws(() => validate('256.0.0'))
    assert.throws(() => validate('1.0.65536'))
})

test('the repository version is consistent', () => {
    const script = fileURLToPath(new URL('../version.mjs', import.meta.url))
    const out = execFileSync(process.execPath, [script, '--check'], { encoding: 'utf8' })
    assert.match(out, /: ok/)
})
