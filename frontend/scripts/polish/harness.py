"""
Real-app test harness for docs/migration/notes/w3-polish.md.

Starts its own Xvfb display and D-Bus session, launches target/debug/tabby with
TABBY_POLISH_PROBE (frontend/src/polishProbe.ts), and offers:

* ``app.js(code)``: run JS inside the app (async function body, ``injector`` and ``h`` in scope)
* ``x.key/type/click/move``: real X11 input through xdotool (XTEST, like a user)
* ``x.shot(name)``: screenshot of the display
* ``Fixtures``: non-root sshd, an asyncssh password/keyboard-interactive server, a TCP echo
  server, ssh-agent

Used by the test scripts next to this file (``python3 frontend/scripts/polish/run.py``).
"""
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
BIN = os.environ.get('TABBY_BIN', os.path.join(ROOT, 'target', 'debug', 'tabby'))


def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    port = s.getsockname()[1]
    s.close()
    return port


def wait_port(port, timeout=10):
    end = time.time() + timeout
    while time.time() < end:
        try:
            socket.create_connection(('127.0.0.1', port), 0.5).close()
            return True
        except OSError:
            time.sleep(0.1)
    raise RuntimeError(f'port {port} did not open')


class Display:
    """An Xvfb server plus a D-Bus session bus"""

    def __init__(self, work, size='1280x800'):
        self.work = work
        for n in range(140, 400):
            if not os.path.exists(f'/tmp/.X11-unix/X{n}') and not os.path.exists(f'/tmp/.X{n}-lock'):
                break
        self.num = n
        self.display = f':{n}'
        self.xvfb = subprocess.Popen(['Xvfb', self.display, '-screen', '0', f'{size}x24', '-nolisten', 'tcp'],
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(100):
            if os.path.exists(f'/tmp/.X11-unix/X{n}'):
                break
            time.sleep(0.05)
        out = subprocess.check_output(['dbus-daemon', '--session', '--fork', '--print-address=1', '--print-pid=1'],
                                      text=True).split()
        self.dbus_address, self.dbus_pid = out[0], int(out[1])
        self.env = dict(os.environ, DISPLAY=self.display, DBUS_SESSION_BUS_ADDRESS=self.dbus_address)
        self.env.pop('WAYLAND_DISPLAY', None)
        # Xvfb's default keymap makes xdotool send F-keys with Alt held
        subprocess.run(['setxkbmap', 'us'], env=self.env, check=False)
        # A window manager, so focus, fullscreen and maximize behave like on a desktop
        self.wm = None
        if shutil.which('openbox') and not os.environ.get('POLISH_NO_WM'):
            self.wm = subprocess.Popen(['openbox', '--sm-disable'], env=self.env,
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            time.sleep(0.5)

    def xdo(self, *args, check=True):
        return subprocess.run(['xdotool', *map(str, args)], env=self.env, check=check,
                              capture_output=True, text=True).stdout.strip()

    def key(self, *keys, delay=60):
        self.xdo('key', '--delay', delay, *keys)
        time.sleep(0.3)

    def type(self, text, delay=20):
        self.xdo('type', '--delay', delay, text)
        time.sleep(0.2)

    def window(self, pid):
        ids = self.xdo('search', '--onlyvisible', '--pid', pid, check=False).split()
        return ids[-1] if ids else None

    def origin(self, wid):
        geo = dict(line.split('=') for line in self.xdo('getwindowgeometry', '--shell', wid).splitlines())
        return int(geo['X']), int(geo['Y'])

    def click(self, x, y, button=1, mods=()):
        self.xdo('mousemove', x, y)
        time.sleep(0.15)
        for m in mods:
            self.xdo('keydown', m)
        self.xdo('click', button)
        for m in mods:
            self.xdo('keyup', m)
        time.sleep(0.3)

    def shot(self, path, window='root'):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        subprocess.run(['import', '-window', str(window), path], env=self.env, check=True)

    def close(self):
        for p in (self.wm, self.xvfb):
            if p:
                p.terminate()
        try:
            os.kill(self.dbus_pid, signal.SIGTERM)
        except OSError:
            pass


class App:
    """One Tabby process with the polish probe"""

    def __init__(self, display, work, extra_env=None, args=(), log_name='app.log'):
        self.display = display
        self.work = work
        self.cmd_dir = tempfile.mkdtemp(dir=work, prefix='cmd-')
        self.n = 0
        env = dict(display.env, XDG_CONFIG_HOME=f'{work}/cfg', XDG_DATA_HOME=f'{work}/data',
                   TABBY_POLISH_PROBE=self.cmd_dir, **(extra_env or {}))
        self.env = env
        self.log_path = os.path.join(work, log_name)
        self.log = open(self.log_path, 'w')
        self.proc = subprocess.Popen([BIN, *args], env=env, stdout=self.log, stderr=subprocess.STDOUT, cwd=work)
        end = time.time() + 60
        while not os.path.exists(f'{self.cmd_dir}/ready'):
            if self.proc.poll() is not None or time.time() > end:
                raise RuntimeError(f'app did not start, see {self.log_path}')
            time.sleep(0.2)
        time.sleep(0.5)
        self.wid = None
        for _ in range(50):
            self.wid = display.window(self.proc.pid)
            if self.wid:
                break
            time.sleep(0.1)

    def js(self, code, timeout=60):
        n = self.n
        self.n += 1
        out = f'{self.cmd_dir}/cmd-{n}.json'
        tmp = f'{self.cmd_dir}/.cmd-{n}.js'
        with open(tmp, 'w') as f:
            f.write(code)
        os.rename(tmp, f'{self.cmd_dir}/cmd-{n}.js')
        end = time.time() + timeout
        while time.time() < end:
            if os.path.exists(out):
                try:
                    with open(out) as f:
                        result = json.load(f)
                    break
                except ValueError:
                    pass
            if self.proc.poll() is not None:
                raise RuntimeError(f'app exited ({self.proc.returncode}) during: {code[:200]}')
            time.sleep(0.05)
        else:
            raise TimeoutError(f'no answer to: {code[:200]}')
        if not result['ok']:
            raise RuntimeError(f"JS error: {result['error']}\n{result.get('stack', '')}\nin: {code[:400]}")
        return result['value']

    def second_instance(self, args, cwd=None, timeout=20):
        """Runs `tabby <args>` as a second instance (same display, D-Bus and config)"""
        env = {k: v for k, v in self.env.items() if k != 'TABBY_POLISH_PROBE'}
        return subprocess.run([BIN, *args], env=env, cwd=cwd or self.work, timeout=timeout,
                              capture_output=True, text=True)

    def focus(self):
        if self.wid:
            self.display.xdo('windowfocus', '--sync', self.wid, check=False)
            time.sleep(0.2)

    def calibrate(self):
        """Screen position of the webview's (0, 0), measured with a real pointer move"""
        self.js("h.state.lastMove = null; if (!h.state.moveListener) { h.state.moveListener = true;"
                " window.addEventListener('mousemove', e => { h.state.lastMove = [e.clientX, e.clientY] }, true) } return 1")
        wx, wy = self.display.origin(self.wid)
        for dx in (0, 7):
            self.display.xdo('mousemove', wx + 200 + dx, wy + 200 + dx)
            time.sleep(0.2)
        move = self.js('return h.state.lastMove')
        if not move:
            raise RuntimeError('no mousemove reached the webview')
        self.origin = (wx + 207 - move[0], wy + 207 - move[1])
        return self.origin

    def client_to_screen(self, x, y):
        if not getattr(self, 'origin', None):
            self.calibrate()
        ox, oy = self.origin
        return ox + x, oy + y

    def quit(self, timeout=15):
        if self.proc.poll() is None:
            try:
                self.js('h.get(h.core.HostAppService).quit(); return 1', timeout=5)
            except Exception:
                pass
            try:
                self.proc.wait(timeout)
            except subprocess.TimeoutExpired:
                self.proc.kill()
        self.log.close()

    def log_text(self):
        with open(self.log_path, errors='replace') as f:
            return f.read()


class Fixtures:
    def __init__(self, work):
        self.work = work
        self.procs = []

    def bg(self, args, **kw):
        p = subprocess.Popen(args, stdout=kw.pop('stdout', subprocess.DEVNULL), stderr=kw.pop('stderr', subprocess.DEVNULL), **kw)
        self.procs.append(p)
        return p

    def keys(self):
        k = f'{self.work}/id'
        if not os.path.exists(k):
            subprocess.check_call(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', f'{self.work}/host'])
            subprocess.check_call(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', k])
            shutil.copy(f'{k}.pub', f'{self.work}/authorized_keys')
        return k

    def sshd(self, display_env=None):
        """Non-root OpenSSH with key auth, TCP/agent/X11 forwarding and SFTP"""
        self.keys()
        port = free_port()
        cfg = f'{self.work}/sshd_config'
        with open(cfg, 'w') as f:
            f.write(f"""Port {port}
ListenAddress 127.0.0.1
HostKey {self.work}/host
PidFile {self.work}/sshd.pid
AuthorizedKeysFile {self.work}/authorized_keys
StrictModes no
UsePAM no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
AllowTcpForwarding yes
GatewayPorts no
AllowAgentForwarding yes
X11Forwarding yes
X11UseLocalhost yes
X11DisplayOffset 50
XAuthLocation /usr/bin/xauth
PermitUserEnvironment no
Subsystem sftp internal-sftp
""")
        self.bg(['/usr/sbin/sshd', '-D', '-e', '-f', cfg], stderr=open(f'{self.work}/sshd.log', 'w'))
        wait_port(port)
        return port

    def asyncssh_server(self, password='s3cret', answers=('blue', '42')):
        """Password and keyboard-interactive auth (sshd can't check passwords without root/PAM)"""
        self.keys()
        port = free_port()
        script = os.path.join(os.path.dirname(__file__), 'authserver.py')
        self.bg([sys.executable, script, str(port), f'{self.work}/host', password, *answers],
                stderr=open(f'{self.work}/authserver.log', 'w'))
        wait_port(port)
        return port

    def echo_server(self):
        port = free_port()
        srv = socket.socket()
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        srv.bind(('127.0.0.1', port))
        srv.listen()

        def serve(c):
            with c:
                while True:
                    d = c.recv(65536)
                    if not d:
                        break
                    c.sendall(b'echo:' + d)

        def loop():
            while True:
                c, _ = srv.accept()
                threading.Thread(target=serve, args=(c,), daemon=True).start()
        threading.Thread(target=loop, daemon=True).start()
        return port

    def agent(self):
        # unix socket paths are limited to ~107 bytes, the work dir can be longer
        sock = os.path.join(tempfile.mkdtemp(prefix='tabby-agent-'), 'agent.sock')
        self.bg(['ssh-agent', '-D', '-a', sock])
        for _ in range(50):
            if os.path.exists(sock):
                break
            time.sleep(0.1)
        subprocess.check_call(['ssh-add', '-q', self.keys()], env=dict(os.environ, SSH_AUTH_SOCK=sock))
        return sock

    def close(self):
        for p in self.procs:
            p.terminate()


def echo_roundtrip(port, payload=b'ping', socks_target=None):
    """Connects (through SOCKS5 if `socks_target` is (host, port)) and returns the echo"""
    c = socket.create_connection(('127.0.0.1', port), 5)
    c.settimeout(5)
    if socks_target:
        c.sendall(b'\x05\x01\x00')
        assert c.recv(2) == b'\x05\x00', 'socks greeting'
        host, tport = socks_target
        c.sendall(b'\x05\x01\x00\x03' + bytes([len(host)]) + host.encode() + tport.to_bytes(2, 'big'))
        reply = c.recv(10)
        assert reply[:2] == b'\x05\x00', f'socks connect reply {reply!r}'
    c.sendall(payload)
    c.shutdown(socket.SHUT_WR)
    data = b''
    while True:
        d = c.recv(65536)
        if not d:
            break
        data += d
    c.close()
    return data
