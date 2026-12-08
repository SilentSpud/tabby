#!/usr/bin/env bash
# Boots the web flavour (frontend/dist-web) inside an iframe of host.html,
# which plays the tabby-web server page (connector handshake, config storage),
# and drives it in WebKitGTK under xvfb. Screenshots go to $OUT (default: a temp dir).
#
#   (cd frontend && bunx vite build --mode web)
#   tabby-web/test/e2e/run.sh
set -euo pipefail
# The AT-SPI bridge on a live session bus crashes python-gi WebKit at startup.
export NO_AT_BRIDGE=1
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
dist="$repo/frontend/dist-web"
[ -f "$dist/index.html" ] || { echo "Build the web flavour first: (cd frontend && bunx vite build --mode web)"; exit 1; }

site="$(mktemp -d)"
out="${OUT:-$(mktemp -d)}"
cp "$here/host.html" "$site/"
ln -s "$dist" "$site/app"
port="$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')"
python3 -m http.server "$port" --bind 127.0.0.1 -d "$site" > "$site/http.log" 2>&1 &
server=$!
trap 'kill $server 2>/dev/null; rm -rf "$site"' EXIT
sleep 1
xvfb-run -a -s "-screen 0 1280x800x24" python3 "$here/webprobe.py" "http://127.0.0.1:$port/host.html" "$out" "$here/steps.json"
echo "Screenshots: $out"
