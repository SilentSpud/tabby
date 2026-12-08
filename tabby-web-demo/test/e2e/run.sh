#!/usr/bin/env bash
# Boots the tabby.sh website demo (frontend/dist-demo, with tabby-web-demo/data served next to it)
# in WebKitGTK under xvfb: the app starts, the demo terminal tab opens and v86 loads.
# Screenshots go to $OUT (default: a temp dir).
#
#   npm run build:demo
#   tabby-web-demo/test/e2e/run.sh
#
# Needs xvfb-run, python3-gi, gir1.2-webkit2-4.1 and python3-gi-cairo (see tabby-web/test/e2e).
set -euo pipefail
# The AT-SPI bridge on a live session bus crashes python-gi WebKit at startup.
export NO_AT_BRIDGE=1
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
dist="$repo/frontend/dist-demo"
[ -f "$dist/index.html" ] || { echo "Build the demo first: npm run build:demo"; exit 1; }

site="$(mktemp -d)"
out="${OUT:-$(mktemp -d)}"
mkdir -p "$out"
cp -r "$dist/." "$site/"
# Seed the DOM terminal renderer: xterm's WebGL renderer segfaults python-gi WebKit under xvfb.
sed -i 's#<head>#<head><script>localStorage.setItem("tabby.config.yaml", "terminal:\\n  frontend: xterm\\n")</script>#' "$site/index.html"
ln -s "$repo/tabby-web-demo/data" "$site/data"
port="$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')"
python3 -m http.server "$port" --bind 127.0.0.1 -d "$site" > "$site/http.log" 2>&1 &
server=$!
trap 'kill $server 2>/dev/null; rm -rf "$site"' EXIT
sleep 1
xvfb-run -a -s "-screen 0 1280x800x24" python3 -u "$repo/tabby-web/test/e2e/webprobe.py" "http://127.0.0.1:$port/index.html" "$out" "$here/steps.json" 2>&1 | tee "$out/probe.log"
echo "Screenshots: $out"
