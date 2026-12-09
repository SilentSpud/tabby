import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { opensAsProgram } from '../src/openRisk'

describe('opensAsProgram', () => {
    it('flags programs and interpreted scripts on Windows', () => {
        for (const name of ['setup.exe', 'run.BAT', 'x.cmd', 'deploy.js', 'a.vbs', 'page.hta', 'tool.py', 'link.lnk', 'x.ps1']) {
            assert.equal(opensAsProgram(name, 'Windows'), true, name)
        }
    })

    it('sees through the trailing dots and spaces Windows ignores', () => {
        assert.equal(opensAsProgram('evil.exe.', 'Windows'), true)
        assert.equal(opensAsProgram('evil.exe . ', 'Windows'), true)
    })

    it('leaves documents alone', () => {
        for (const name of ['notes.txt', 'config.yaml', 'index.html', 'exe', 'archive.tar.gz', 'README', '.bashrc']) {
            assert.equal(opensAsProgram(name, 'Windows'), false, name)
        }
    })

    it('uses the list of the platform', () => {
        assert.equal(opensAsProgram('build.command', 'macOS'), true)
        assert.equal(opensAsProgram('Thing.app', 'macOS'), true)
        assert.equal(opensAsProgram('launcher.desktop', 'Linux'), true)
        assert.equal(opensAsProgram('deploy.js', 'Linux'), false)
        assert.equal(opensAsProgram('setup.exe', 'macOS'), false)
        assert.equal(opensAsProgram('setup.exe', 'Web'), false)
    })
})
