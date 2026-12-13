#!/usr/bin/env bash
# Real-app stream test: builds the app with the bundled frontend, starts it under xvfb with a
# page that round-trips a PTY and a TCP echo (socat) through the real IPC, and checks its report.
#
#   plugins/tabby-tauri/e2e/run.sh            # from the repository root
#
# Overwrites frontend/dist (git-ignored). Needs xvfb-run, dbus-run-session and socat.
set -euo pipefail
cd "$(dirname "$0")/../../.."
root=$PWD
work=$(mktemp -d)
pids=()
cleanup () {
    for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
    rm -rf "$work"
}
trap cleanup EXIT

rm -rf frontend/dist
mkdir -p frontend/dist
node_modules/.bin/vite build --config plugins/tabby-tauri/e2e/vite.config.mjs
cat > frontend/dist/index.html <<'EOF'
<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>stream e2e</title></head>
<body>
<script>
// Script errors would otherwise be invisible: report them like a failed run
window.addEventListener('error', e => {
    const ipc = window.__TAURI_INTERNALS__
    ipc.invoke('env_vars').then(env => ipc.invoke('fs_write_file', new TextEncoder().encode(JSON.stringify({ ok: false, error: String(e.message) })), {
        headers: { 'x-path': encodeURIComponent(env.TABBY_E2E_OUT) },
    }))
})
</script>
<script src="e2e-streams.js"></script>
</body></html>
EOF

# custom-protocol embeds frontend/dist into the binary, so build after writing the page
CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-6} cargo build -p tabby-app --features custom-protocol

port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
socat "TCP-LISTEN:$port,bind=127.0.0.1,reuseaddr,fork" EXEC:cat &
pids+=($!)

export TABBY_E2E_PORT=$port TABBY_E2E_OUT=$work/report.json XDG_CONFIG_HOME=$work/config XDG_DATA_HOME=$work/data
xvfb-run -a dbus-run-session -- "$root/target/debug/tabby" >"$work/app.log" 2>&1 &
pids+=($!)

for _ in $(seq 1 120); do
    [ -s "$work/report.json" ] && break
    sleep 0.5
done
if [ ! -s "$work/report.json" ]; then
    echo "no report; app log:" >&2
    tail -50 "$work/app.log" >&2
    exit 1
fi
cat "$work/report.json"
grep -q '"ok": true' <(head -2 "$work/report.json")
