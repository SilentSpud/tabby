import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isNewerVersion } from '../src/version'

describe('isNewerVersion', () => {
    it('compares release tags with the running version', () => {
        assert.equal(isNewerVersion('v1.0.238', '1.0.0-alpha.1'), true)
        assert.equal(isNewerVersion('v1.0.238', '1.0.239-nightly.7'), false)
        assert.equal(isNewerVersion('v1.0.239', '1.0.239-nightly.7'), true)
        assert.equal(isNewerVersion('v1.0.239', '1.0.239'), false)
        assert.equal(isNewerVersion('1.1.0', 'v1.0.239'), true)
    })

    it('treats any difference as newer for versions that are not semver', () => {
        assert.equal(isNewerVersion('vnext', '1.0.0'), true)
        assert.equal(isNewerVersion('dev', 'dev'), false)
    })
})
