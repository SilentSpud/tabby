#!/usr/bin/env bash
# Real-app proof for ui-connections (see docs/migration/notes/ui-connections.md):
# a non-root sshd on a random port, a tiny telnet-ish TCP server, a socat pty
# pair, then the Tauri app under xvfb with TABBY_CONNECTIONS_PROBE.
#
#   frontend/scripts/connectionsProbe.sh [screenshot-dir]
#
# Needs: target/debug/tabby (or $TABBY_BIN, e.g. target/release/tabby) built with custom-protocol (and
# frontend/dist), /usr/sbin/sshd, ssh-keygen, socat, python3, xvfb-run,
# ImageMagick `import` for screenshots.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
SHOTS=${1:-}
T=$(mktemp -d)
trap 'kill $(jobs -p) 2>/dev/null || true; rm -rf "$T"' EXIT
free_port () { python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])'; }

mkdir -p "$T/remote" "$T/local" "$T/cfg/tabby" "$T/data"
ssh-keygen -q -t ed25519 -N '' -f "$T/host"
ssh-keygen -q -t ed25519 -N '' -f "$T/id"
cp "$T/id.pub" "$T/authorized_keys"
echo "remote file contents" > "$T/remote/remote.txt"
echo "uploaded by tabby" > "$T/local/up.txt"
SSH_PORT=$(free_port)
cat > "$T/sshd_config" <<EOF
Port $SSH_PORT
ListenAddress 127.0.0.1
HostKey $T/host
PidFile $T/sshd.pid
AuthorizedKeysFile $T/authorized_keys
StrictModes no
UsePAM no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
Subsystem sftp internal-sftp
EOF
/usr/sbin/sshd -D -e -f "$T/sshd_config" 2> "$T/sshd.log" &

TELNET_PORT=$(free_port)
python3 - "$TELNET_PORT" > "$T/telnet.log" 2>&1 <<'EOF' &
import socket, sys, threading
srv = socket.socket(); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(('127.0.0.1', int(sys.argv[1]))); srv.listen()
def serve(c):
    c.sendall(b'hello from telnet\r\n')
    buf = b''
    while True:
        d = c.recv(1024)
        if not d: break
        buf += d
        while b'\r' in buf or b'\n' in buf:
            i = min(x for x in (buf.find(b'\r'), buf.find(b'\n')) if x >= 0)
            line, buf = buf[:i], buf[i+1:]
            if line: c.sendall(b'echo: ' + line + b'\r\n')
while True:
    c, _ = srv.accept(); threading.Thread(target=serve, args=(c,), daemon=True).start()
EOF

# a pty whose other side echoes back what it gets
socat -d pty,raw,echo=0,link="$T/ttyS0" exec:cat,pty,raw,echo=0 2> "$T/socat.log" &

for _ in $(seq 100); do [ -e "$T/ttyS0" ] && python3 -c "import socket;socket.create_connection(('127.0.0.1',$SSH_PORT))" 2>/dev/null && break; sleep 0.1; done

cat > "$T/spec.json" <<EOF
{ "report": "$T/report.json",
  "ssh": { "host": "127.0.0.1", "port": $SSH_PORT, "user": "$(id -un)", "key": "$T/id", "dir": "$T/remote",
           "upload": "$T/local/up.txt", "downloadTo": "$T/local/down.txt" },
  "telnet": { "host": "127.0.0.1", "port": $TELNET_PORT },
  "serial": { "path": "$T/ttyS0", "baudRate": 9600 },
  "screenshotPause": $([ -n "$SHOTS" ] && echo 1500 || echo 0), "quit": true }
EOF

cat > "$T/run.sh" <<EOF
#!/bin/bash
cd "$ROOT"
XDG_CONFIG_HOME=$T/cfg XDG_DATA_HOME=$T/data TABBY_CONNECTIONS_PROBE=$T/spec.json ${TABBY_BIN:-./target/debug/tabby} > $T/app.log 2>&1 &
APP=\$!
SEEN=""
while kill -0 \$APP 2>/dev/null; do
    for name in \$(grep -o 'PROBE_SCREENSHOT [a-z-]*' $T/app.log | awk '{print \$2}'); do
        case " \$SEEN " in *" \$name "*) ;; *)
            SEEN="\$SEEN \$name"
            if [ -n "$SHOTS" ]; then sleep 0.7; import -window root "$SHOTS/\$name.png"; fi ;;
        esac
    done
    sleep 0.2
done
EOF
chmod +x "$T/run.sh"
[ -n "$SHOTS" ] && mkdir -p "$SHOTS"
timeout 180 xvfb-run -a -s '-screen 0 1280x800x24' dbus-run-session -- "$T/run.sh" || true

echo "--- app log (probe lines)"; grep -iE "probe|error|panicked" "$T/app.log" | tail -20 || true
grep -A12 panicked "$T/app.log" | head -30 || true
[ -n "${PROBE_LOG:-}" ] && cp "$T/app.log" "$PROBE_LOG"
echo "--- report"; cat "$T/report.json"
echo "--- downloaded"; cat "$T/local/down.txt" 2>/dev/null || true
python3 -c "import json,sys; sys.exit(0 if json.load(open('$T/report.json'))['ok'] else 1)"
