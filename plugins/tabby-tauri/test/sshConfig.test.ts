import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { posixPath, win32Path } from 'tabby-core'
import { SSHConfigFS, convertToSSHProfiles, expandGlob, globSegmentToRegExp, parseSSHConfigFile, resolveSSHIncludePath } from '../src/sshConfig'
import { physicalToCss, quotePath, rectContains } from '../src/pathQuote'

/** In-memory file system: file paths map to contents; directories are implied */
function memoryFS (files: Record<string, string>): SSHConfigFS {
    const isDir = (p: string) => Object.keys(files).some(f => f.startsWith(p.replace(/\/$/, '') + '/'))
    return {
        async readTextFile (p) {
            if (!(p in files)) {
                throw new Error(`ENOENT ${p}`)
            }
            return files[p]
        },
        async stat (p) {
            if (p in files) {
                return { isDirectory: false, mtime: files[p].length }
            }
            if (isDir(p)) {
                return { isDirectory: true, mtime: 0 }
            }
            throw new Error(`ENOENT ${p}`)
        },
        async readDir (p) {
            const prefix = p.replace(/\/$/, '') + '/'
            const names = new Set<string>()
            for (const f of Object.keys(files)) {
                if (f.startsWith(prefix)) {
                    names.add(f.slice(prefix.length).split('/')[0])
                }
            }
            if (!names.size) {
                throw new Error(`ENOENT ${p}`)
            }
            return [...names].map(name => ({ name }))
        },
    }
}

describe('glob', () => {
    it('matches segments like fnmatch', () => {
        assert.ok(globSegmentToRegExp('*.conf').test('a.conf'))
        assert.ok(!globSegmentToRegExp('*.conf').test('a.confx'))
        assert.ok(globSegmentToRegExp('host?').test('host1'))
        assert.ok(globSegmentToRegExp('[ab]x').test('bx'))
        assert.ok(!globSegmentToRegExp('[!ab]x').test('ax'))
        assert.ok(globSegmentToRegExp('a.b+c').test('a.b+c'))
        assert.ok(!globSegmentToRegExp('a.b').test('axb'))
        assert.ok(globSegmentToRegExp('*.CONF', true).test('x.conf'))
    })

    it('expands over directories, skipping dotfiles', async () => {
        const fs = memoryFS({
            '/h/.ssh/conf.d/a.conf': '',
            '/h/.ssh/conf.d/b.conf': '',
            '/h/.ssh/conf.d/.hidden.conf': '',
            '/h/.ssh/conf.d/c.txt': '',
            '/h/.ssh/other/x/y.conf': '',
        })
        assert.deepEqual(await expandGlob('/h/.ssh/conf.d/*.conf', fs, posixPath), ['/h/.ssh/conf.d/a.conf', '/h/.ssh/conf.d/b.conf'])
        assert.deepEqual(await expandGlob('/h/.ssh/*/x/*.conf', fs, posixPath), ['/h/.ssh/other/x/y.conf'])
        assert.deepEqual(await expandGlob('/h/.ssh/conf.d/a.conf', fs, posixPath), ['/h/.ssh/conf.d/a.conf'])
        assert.deepEqual(await expandGlob('/h/.ssh/missing', fs, posixPath), [])
    })

    it('resolves Include paths like ssh_config(5)', () => {
        assert.equal(resolveSSHIncludePath('/etc/x', '/h', posixPath), '/etc/x')
        assert.equal(resolveSSHIncludePath('~/cfg/*', '/h', posixPath), '/h/cfg/*')
        assert.equal(resolveSSHIncludePath('conf.d/*', '/h', posixPath), '/h/.ssh/conf.d/*')
        assert.equal(resolveSSHIncludePath('conf.d\\*', 'C:\\Users\\me', win32Path), 'C:\\Users\\me\\.ssh\\conf.d\\*')
    })
})

describe('OpenSSH config import', () => {
    const files = {
        '/h/.ssh/config': [
            'Include conf.d/*',
            'Host web web2',
            '  HostName example.com',
            '  User alice',
            '  Port 2222',
            '  ServerAliveInterval 30',
            '  ForwardAgent yes',
            '  IdentityFile ~/.ssh/id_web',
            '  LocalForward 8080 localhost:80',
            '  DynamicForward 1080',
            'Host *.internal',
            '  User bob',
            'Host loop',
            '  Include config',
        ].join('\n'),
        '/h/.ssh/conf.d/extra.conf': 'Host db\n  ProxyJump web\n  ProxyCommand ssh -W %h:%p web\n',
    }

    it('parses includes and converts hosts to profiles', async () => {
        const { config, mtime } = await parseSSHConfigFile('/h/.ssh/config', memoryFS(files), '/h', posixPath)
        assert.equal(mtime, Math.max(files['/h/.ssh/config'].length, files['/h/.ssh/conf.d/extra.conf'].length))
        const profiles = await convertToSSHProfiles(config, '/h', posixPath)
        assert.deepEqual(profiles.map(p => p.name), ['db (.ssh/config)', 'loop (.ssh/config)', 'web (.ssh/config)', 'web2 (.ssh/config)'])

        const web = profiles.find(p => p.name === 'web (.ssh/config)')!
        assert.match(web.id!, /^openssh-config:[0-9a-f]{64}$/)
        assert.equal(web.type, 'ssh')
        const o = web.options as any
        assert.equal(o.host, 'example.com')
        assert.equal(o.user, 'alice')
        assert.equal(o.port, 2222)
        assert.equal(o.keepaliveInterval, 30000)
        assert.equal(o.agentForward, true)
        assert.deepEqual(o.privateKeys, ['/h/.ssh/id_web'])
        assert.deepEqual(o.forwardedPorts.map((f: any) => [f.type, f.host, f.port, f.targetAddress, f.targetPort]), [
            ['Local', '127.0.0.1', 8080, 'localhost', 80],
            ['Dynamic', '127.0.0.1', 1080, '', 22],
        ])

        const db = profiles.find(p => p.name === 'db (.ssh/config)')!
        assert.equal((db.options as any).host, 'db')
        assert.equal((db.options as any).jumpHost, web.id)
        assert.equal((db.options as any).proxyCommand, 'ssh -W %h:%p web')
    })

    it('imports RemoteCommand, with `none` cancelling a wildcard default', async () => {
        const config = [
            'Host tmux',
            '  RemoteCommand tmux new -A -s main',
            'Host quoted',
            '  RemoteCommand "echo hi"',
            'Host plain',
            '  RemoteCommand none',
            'Host *',
            '  RemoteCommand htop',
        ].join('\n')
        const { config: parsed } = await parseSSHConfigFile('/h/.ssh/config', memoryFS({ '/h/.ssh/config': config }), '/h', posixPath)
        const profiles = await convertToSSHProfiles(parsed, '/h', posixPath)
        const command = (name: string) => (profiles.find(p => p.name === `${name} (.ssh/config)`)!.options as any).remoteCommand
        assert.equal(command('tmux'), 'tmux new -A -s main')
        assert.equal(command('quoted'), 'echo hi')
        assert.equal(command('plain'), undefined)
    })

    it('returns an empty config for unreadable files', async () => {
        const { config, mtime } = await parseSSHConfigFile('/nope', memoryFS({}), '/h', posixPath)
        assert.equal(mtime, 0)
        assert.equal(config.length, 0)
    })
})

describe('path drop', () => {
    it('quotes paths per shell', () => {
        assert.equal(quotePath("/a b/it's", 'unix'), `'/a b/it'\\''s'`)
        assert.equal(quotePath("C:\\it's", 'powershell'), `'C:\\it''s'`)
        assert.equal(quotePath('C:\\100% "x"!^', 'cmd'), '"C:\\100%% ""x""^!^^"')
        assert.equal(quotePath('', 'cmd'), '""')
        assert.equal(quotePath('/a\nb', 'unix'), `'/ab'`)
    })

    it('converts physical positions and hit-tests', () => {
        assert.deepEqual(physicalToCss({ x: 200, y: 100 }, 2), { x: 100, y: 50 })
        assert.deepEqual(physicalToCss({ x: 200, y: 100 }, 0), { x: 200, y: 100 })
        const rect = { left: 10, top: 10, right: 110, bottom: 60 }
        assert.ok(rectContains(rect, { x: 10, y: 10 }))
        assert.ok(!rectContains(rect, { x: 110, y: 20 }))
        assert.ok(!rectContains({ left: 0, top: 0, right: 0, bottom: 0 }, { x: 0, y: 0 }))
    })
})
