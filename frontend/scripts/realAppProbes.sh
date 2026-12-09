#!/usr/bin/env bash
# Every real-app probe and harness against a release build (docs/migration/notes/final.md).
#
#   bun run build && bun run tauri build --bundles deb,appimage && bun run build:web && bun run build:demo
#   frontend/scripts/realAppProbes.sh "$PWD" /tmp/probe-logs
#
# Prints one PASS/FAIL line per probe (also in <log-dir>/probes.txt); logs and reports go to the
# log dir. About 25 minutes. Needs what the polish harness needs (frontend/scripts/polish/run.py).
# The last step (tabby-tauri/e2e/run.sh) overwrites frontend/dist and the debug binary.
set -uo pipefail
C="$1"; L="$2"
mkdir -p "$L"
cd "$C"
export TABBY_BIN="$C/target/release/tabby" CARGO_BUILD_JOBS=6
res () { echo "$1 $2" | tee -a "$L/probes.txt"; }
ok_json () { python3 -c "import json,sys; sys.exit(0 if json.load(open('$1')).get('ok') else 1)" 2>/dev/null; }
app () { # dir log env...
    local d="$1" log="$2"; shift 2
    env XDG_CONFIG_HOME="$d/cfg" XDG_DATA_HOME="$d/data" HOME="$d" "$@" \
        timeout 180 xvfb-run -a dbus-run-session -- "$TABBY_BIN" > "$L/$log" 2>&1
}

for b in target/release/bundle/deb/*.deb target/release/bundle/appimage/*.AppImage; do
    if scripts/probe-bundle.sh "$b" > "$L/bundle-$(basename "$b").log" 2>&1; then res "probe-bundle $(basename "$b")" PASS; else res "probe-bundle $(basename "$b")" FAIL; fi
done

P=$(mktemp -d); mkdir -p "$P/cfg/tabby"; printf 'enableWelcomeTab: false\n' > "$P/cfg/tabby/config.yaml"
app "$P" boot.log TABBY_BOOT_PROBE="$P/report.json" TABBY_BOOT_PROBE_UI=1 TABBY_BOOT_PROBE_QUIT=1
cp "$P/report.json" "$L/boot.json" 2>/dev/null; ok_json "$P/report.json" && res boot-probe PASS || res boot-probe FAIL

P=$(mktemp -d); mkdir -p "$P/cfg/tabby"; printf 'enableWelcomeTab: false\nterminal:\n  frontend: xterm-webgl\n' > "$P/cfg/tabby/config.yaml"
app "$P" terminal.log TABBY_TERMINAL_PROBE="$P/report.json" TABBY_TERMINAL_PROBE_QUIT=1
cp "$P/report.json" "$L/terminal.json" 2>/dev/null; ok_json "$P/report.json" && res terminal-probe PASS || res terminal-probe FAIL

P=$(mktemp -d); mkdir -p "$P/cfg/tabby"
cat > "$P/cfg/tabby/config.yaml" <<'EOF'
version: 8
enableWelcomeTab: false
groups:
  - id: g-prod
    name: Prod
  - id: g-nested
    name: Nested
    parentGroupId: g-prod
  - id: g-stage
    name: Staging
profiles:
  - id: p-web
    type: local
    name: web-1
    group: g-prod
    options:
      command: /bin/sh
  - id: p-db
    type: local
    name: db-1
    group: g-nested
    options:
      command: /bin/sh
  - id: p-stage
    type: local
    name: stage-1
    group: g-stage
    options:
      command: /bin/sh
EOF
for step in 1 2; do
    rm -f "$P/report.json"
    app "$P" sidebar-$step.log TABBY_SIDEBAR_PROBE="$P/report.json" TABBY_SIDEBAR_PROBE_STEP=$step TABBY_SIDEBAR_PROBE_QUIT=1
    cp "$P/report.json" "$L/sidebar-$step.json" 2>/dev/null; ok_json "$P/report.json" && res sidebar-probe-step-$step PASS || res sidebar-probe-step-$step FAIL
done

frontend/scripts/connectionsProbe.sh > "$L/connections.log" 2>&1 && res connectionsProbe PASS || res connectionsProbe FAIL
tabby-tauri/e2e/app-shell.sh > "$L/app-shell.log" 2>&1 && res app-shell.sh PASS || res app-shell.sh FAIL
POLISH_WORK=$(mktemp -d) python3 frontend/scripts/polish/run.py > "$L/polish.log" 2>&1 && res polish PASS || res polish FAIL
tabby-web/test/e2e/run.sh > "$L/web-e2e.log" 2>&1 && res tabby-web-e2e PASS || res tabby-web-e2e FAIL
tabby-web-demo/test/e2e/run.sh > "$L/demo-e2e.log" 2>&1 && res tabby-web-demo-e2e PASS || res tabby-web-demo-e2e FAIL
# Last: rebuilds frontend/dist with its test page into a debug binary
tabby-tauri/e2e/run.sh > "$L/e2e-run.log" 2>&1 && res e2e-run.sh PASS || res e2e-run.sh FAIL
