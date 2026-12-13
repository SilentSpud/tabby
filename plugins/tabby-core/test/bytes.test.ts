import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as nodePath from 'node:path'
import {
    stringToBytes, bytesToString, concatBytes, indexOfBytes, replaceBytes, bytesToHex, hexToBytes,
    bytesToBase64, base64ToBytes, bytesToBinaryString, binaryStringToBytes, randomBytes, toBytes, asPlainBytes, bytesEqual,
} from '../src/bytes'
import { posixPath, win32Path, resolveInsideBase } from '../src/paths'

const samples = [
    new Uint8Array([]),
    new Uint8Array([0]),
    new Uint8Array([0xff, 0xfe]),
    new Uint8Array([1, 2, 3]),
    stringToBytes('héllo wörld ✓ 🎉'),
    Uint8Array.from({ length: 1000 }, (_, i) => i * 7 & 0xff),
]

describe('bytes', () => {
    it('round-trips UTF-8 like Buffer', () => {
        for (const text of ['', 'abc', 'héllo', '🎉✓', '\x00\x1b[0m']) {
            assert.deepEqual([...stringToBytes(text)], [...Buffer.from(text)])
            assert.equal(bytesToString(Buffer.from(text)), text)
        }
        const invalid = new Uint8Array([0x61, 0xc3, 0x28, 0xff])
        assert.equal(bytesToString(invalid), Buffer.from(invalid).toString())
    })

    it('encodes hex and base64 like Buffer', () => {
        for (const sample of samples) {
            const buf = Buffer.from(sample)
            assert.equal(bytesToHex(sample), buf.toString('hex'))
            assert.equal(bytesToBase64(sample), buf.toString('base64'))
            assert.deepEqual([...hexToBytes(buf.toString('hex'))], [...sample])
            assert.deepEqual([...base64ToBytes(buf.toString('base64'))], [...sample])
            assert.deepEqual([...base64ToBytes(buf.toString('base64url'))], [...sample])
            assert.equal(bytesToBinaryString(sample), buf.toString('latin1'))
            assert.deepEqual([...binaryStringToBytes(buf.toString('latin1'))], [...sample])
        }
        assert.deepEqual([...base64ToBytes('aGVs\nbG8=')], [...Buffer.from('hello')])
        assert.deepEqual([...hexToBytes('00ffzz11')], [...Buffer.from('00ffzz11', 'hex')])
    })

    it('searches and replaces', () => {
        const data = stringToBytes('a\r\nb\r\nc\n')
        assert.equal(indexOfBytes(data, '\r\n'), Buffer.from(data).indexOf('\r\n'))
        assert.equal(indexOfBytes(data, '\r\n', 2), Buffer.from(data).indexOf('\r\n', 2))
        assert.equal(indexOfBytes(data, 0x0a), 2)
        assert.equal(indexOfBytes(data, 'zz'), -1)
        assert.equal(bytesToString(replaceBytes(data, '\r\n', '\n')), 'a\nb\nc\n')
        assert.equal(bytesToString(replaceBytes(data, '\n', '\r\n')), 'a\r\r\nb\r\r\nc\r\n')
        assert.equal(replaceBytes(data, 'x', 'y'), data)
        assert.equal(bytesToString(replaceBytes(stringToBytes('aaa'), 'aa', 'b')), 'ba')
    })

    it('concatenates', () => {
        assert.deepEqual([...concatBytes(samples)], [...Buffer.concat(samples)])
        assert.deepEqual([...concatBytes([new Uint8Array([1, 2, 3]), new Uint8Array([4])], 2)], [1, 2])
    })

    it('converts byte-likes', () => {
        const buf = Buffer.from('xyz')
        const plain = asPlainBytes(buf)
        assert.equal(Object.getPrototypeOf(plain), Uint8Array.prototype)
        assert.ok(bytesEqual(plain, buf))
        assert.ok(bytesEqual(toBytes('xyz'), buf))
        assert.ok(bytesEqual(toBytes([120, 121, 122]), buf))
        assert.ok(bytesEqual(toBytes(buf.buffer.slice(buf.byteOffset, buf.byteOffset + 3)), buf))
        assert.ok(bytesEqual(toBytes(new DataView(buf.buffer, buf.byteOffset, 3)), buf))
    })

    it('makes random bytes', () => {
        assert.equal(randomBytes(100000).length, 100000)
        assert.notDeepEqual([...randomBytes(16)], [...randomBytes(16)])
    })
})

describe('paths', () => {
    const posixCases = ['', '/', '/a/b/', 'a/../..', '/a/./b/../c', '/a/b.txt', '.hidden', 'a.b.c', '../x/']
    it('matches node:path posix', () => {
        for (const p of posixCases) {
            assert.equal(posixPath.normalize(p), nodePath.posix.normalize(p), `normalize ${p}`)
            assert.equal(posixPath.dirname(p), nodePath.posix.dirname(p), `dirname ${p}`)
            assert.equal(posixPath.basename(p), nodePath.posix.basename(p), `basename ${p}`)
            assert.equal(posixPath.extname(p), nodePath.posix.extname(p), `extname ${p}`)
            assert.equal(posixPath.isAbsolute(p), nodePath.posix.isAbsolute(p), `isAbsolute ${p}`)
        }
        assert.equal(posixPath.join('/a', 'b', '../c', 'd/'), nodePath.posix.join('/a', 'b', '../c', 'd/'))
        assert.equal(posixPath.resolve('/a/b', '../c', 'd'), '/a/c/d')
        assert.equal(posixPath.resolve('/a/b', '/x'), '/x')
        assert.equal(posixPath.relative('/a/b/c', '/a/d'), nodePath.posix.relative('/a/b/c', '/a/d'))
        assert.equal(posixPath.basename('/a/b.txt', '.txt'), 'b')
    })

    const winCases = ['C:\\', 'C:\\a\\b\\', 'C:/a/b', 'C:\\a\\..\\..\\b', '\\\\server\\share\\x\\y', 'a\\b', 'C:\\a\\b.txt']
    it('matches node:path win32', () => {
        for (const p of winCases) {
            assert.equal(win32Path.normalize(p), nodePath.win32.normalize(p), `normalize ${p}`)
            assert.equal(win32Path.dirname(p), nodePath.win32.dirname(p), `dirname ${p}`)
            assert.equal(win32Path.basename(p), nodePath.win32.basename(p), `basename ${p}`)
            assert.equal(win32Path.isAbsolute(p), nodePath.win32.isAbsolute(p), `isAbsolute ${p}`)
        }
        assert.equal(win32Path.join('C:\\a', 'b', '..', 'c'), nodePath.win32.join('C:\\a', 'b', '..', 'c'))
        assert.equal(win32Path.resolve('C:\\a\\b', '..\\c'), 'C:\\a\\c')
        assert.equal(win32Path.relative('C:\\a\\b', 'C:\\a\\c\\d'), nodePath.win32.relative('C:\\a\\b', 'C:\\a\\c\\d'))
    })

    it('keeps paths inside a base', () => {
        assert.equal(resolveInsideBase('/tmp/x', 'a/b', posixPath), '/tmp/x/a/b')
        assert.equal(resolveInsideBase('/tmp/x', '', posixPath), '/tmp/x')
        assert.throws(() => resolveInsideBase('/tmp/x', '../y', posixPath))
        assert.throws(() => resolveInsideBase('/tmp/x', '/etc/passwd', posixPath))
        assert.equal(resolveInsideBase('C:\\dl', 'a\\b', win32Path), 'C:\\dl\\a\\b')
        assert.throws(() => resolveInsideBase('C:\\dl', '..\\..\\Windows', win32Path))
        assert.throws(() => resolveInsideBase('C:\\dl', 'D:\\x', win32Path))
    })
})
