import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NestingTracker, ScreenLine, altScreenSwitch, analyzeCommandLine, isPlainSudoInvocation } from '../src/commandLine'
import { describeTarget, localHostId, sshHostId } from '../src/target'

test('ScreenLine follows line editor redraws', () => {
    const line = new ScreenLine()
    assert.deepEqual(line.feed('old output\r\n$ '), ['old output'])
    line.feed('sudo apt')
    // backspace erase as readline does it, then a history entry replacing the line
    line.feed('\b \b\b \b\x1b[K')
    assert.equal(line.text(), '$ sudo a')
    line.feed('\r$ \x1b[Kssh web2')
    assert.equal(line.text(), '$ ssh web2')
    // insert in the middle: cursor left, insert blanks, write
    line.feed('\x1b[4D\x1b[2@-4')
    assert.equal(line.text(), '$ ssh -4web2')
    // OSC title and colors don't show
    line.feed('\x1b]0;title\x07\x1b[1;31m!\x1b[0m')
    assert.equal(line.text(), '$ ssh -4!eb2')
    // leaving the line (a multi-line redraw) starts over
    line.feed('\x1b[Anew')
    assert.equal(line.text(), 'new')
})

test('analyzeCommandLine', () => {
    const cases: [string, boolean, boolean, boolean][] = [
        // line, runsSudo, remote, entersSession
        ['alice@web1:~$ sudo apt update', true, false, false],
        ['alice@web1:~$ /usr/bin/sudo -u bob id', true, false, false],
        ['[alice@ssh-gw ~]$ ls', false, false, false],
        ['$ ssh web2', false, true, true],
        ['$ ssh -p 2222 -i ~/.ssh/id web2', false, true, true],
        ['$ ssh web2 uptime', false, true, false],
        ['$ ssh -t web2 htop', false, true, true],
        ['$ ssh -o ProxyJump=x web2 -- ls -l', false, true, false],
        ['$ sudo ssh web2', true, true, true],
        ['$ rsync -av -e "ssh -p 2222" src web2:dst', false, true, false],
        ['$ git commit -m "fix screen and docker run in ssh docs"', false, false, false],
        ['$ docker ps', false, false, false],
        ['$ docker exec -it c bash', false, true, true],
        ['$ tmux ls', false, false, false],
        ['$ tmux attach', false, true, true],
        ['$ mosh web2', false, true, true],
        ['$ cd /tmp && sudo make install', true, false, false],
    ]
    for (const [line, runsSudo, remote, entersSession] of cases) {
        assert.deepEqual(analyzeCommandLine(line), { runsSudo, remote, entersSession }, line)
    }
})

test('isPlainSudoInvocation', () => {
    assert.equal(isPlainSudoInvocation(['apt', 'install', '-s', 'x']), true)
    assert.equal(isPlainSudoInvocation(['-u', 'bob', '-E', 'make', 'install']), true)
    assert.equal(isPlainSudoInvocation(['-v']), true)
    for (const args of [[], ['-i'], ['-iu', 'bob'], ['-s'], ['--login'], ['-u', 'bob', 'bash'], ['su', '-'], ['ssh', 'web2'], ['tmux'], ['--', 'zsh']]) {
        assert.equal(isPlainSudoInvocation(args), false, args.join(' '))
    }
})

test('altScreenSwitch', () => {
    assert.equal(altScreenSwitch(Buffer.from('plain')), null)
    assert.equal(altScreenSwitch(Buffer.from('\x1b[?1049h\x1b[H')), true)
    assert.equal(altScreenSwitch(Buffer.from('\x1b[?1049h...\x1b[?1049l')), false)
    assert.equal(altScreenSwitch(Buffer.from('\x1b[?25l\x1b[?2004h')), null)
})

test('NestingTracker counts sessions in and out', () => {
    const tracker = new NestingTracker()
    tracker.submit('$ sudo ls')
    assert.equal(tracker.sudoRunsHere(), true)
    tracker.submit('$ ssh web2')
    tracker.submit('$ sudo ls')
    assert.equal(tracker.sudoRunsHere(), false)
    // the message is only believed as a whole line
    tracker.outputLine('grep: Connection to web2 closed.')
    assert.equal(tracker.nested, true)
    tracker.outputLine('Connection to web2 closed.')
    assert.equal(tracker.nested, false)
    tracker.submit('$ ls')
    assert.equal(tracker.sudoRunsHere(), false)
})

test('host identifiers', () => {
    assert.equal(sshHostId(' Web1.Example.com ', 22), 'ssh://web1.example.com:22')
    assert.equal(sshHostId('web1', undefined), 'ssh://web1:22')
    assert.equal(sshHostId('::1', 2222), 'ssh://[::1]:2222')
    assert.equal(localHostId('MyLaptop'), 'local://mylaptop')
    assert.equal(describeTarget({ user: 'a', host: 'ssh://web1:22' }), 'a@web1')
    assert.equal(describeTarget({ user: 'a', host: 'ssh://web1:2222' }), 'a@web1:2222')
    assert.equal(describeTarget({ user: 'a', host: 'local://mylaptop' }), 'a@mylaptop')
})
