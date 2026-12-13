#!/usr/bin/env bash
# Runs the perf probe (frontend/src/perfProbe.ts) against a release build, headless, with an
# empty config, and prints its JSON report with `launchEpochMs` (when this script started the
# process) added, so the startup marks can be read as "ms since process start":
#
#   frontend/scripts/perfProbe.sh [report.json]
#
# TABBY_BIN selects the binary (default target/release/tabby). TABBY_PERF_PROBE_* variables
# (BYTES, TABS, ECHO) pass through. TABBY_PERF_HIGHLIGHT_RULES=N (up to 20) turns on N keyword
# highlighting rules, some matching the probe's output. See docs/migration/sweeps/perf.md.
set -euo pipefail
C="$(cd "$(dirname "$0")/../.." && pwd)"
BIN="${TABBY_BIN:-$C/target/release/tabby}"
OUT="${1:-$(mktemp -d)/perf.json}"
P=$(mktemp -d)
mkdir -p "$P/cfg/tabby"
printf 'enableWelcomeTab: false\nterminal:\n  frontend: %s\n' "${TABBY_PERF_RENDERER:-xterm-webgl}" > "$P/cfg/tabby/config.yaml"
RULES=(ERROR WARN INFO DEBUG FATAL '\b(?:fail|failed|failure)\b' '\d{4}-\d{2}-\d{2}' '(?:\d{1,3}\.){3}\d{1,3}'
    '[a-z]+@[a-z]+\.[a-z]+' 'https?://\S+' '\b0x[0-9a-f]+\b' timeout denied '\b\d*77\d*\b' y AAAA 'perf\$'
    '\bnull\b' exception '\[[A-Z]+\]')
if [ "${TABBY_PERF_HIGHLIGHT_RULES:-0}" -gt 0 ]; then
    printf '  highlight:\n    rules:\n' >> "$P/cfg/tabby/config.yaml"
    for rule in "${RULES[@]:0:$TABBY_PERF_HIGHLIGHT_RULES}"; do
        printf "      - pattern: '%s'\n        regex: true\n        caseSensitive: true\n        background: '#c62828'\n" "$rule" >> "$P/cfg/tabby/config.yaml"
    done
fi
LAUNCH=$(date +%s%3N)
env XDG_CONFIG_HOME="$P/cfg" XDG_DATA_HOME="$P/data" HOME="$P" \
    TABBY_PERF_PROBE="$P/report.json" TABBY_PERF_PROBE_QUIT=1 \
    timeout 600 xvfb-run -a -s '-screen 0 1280x800x24' dbus-run-session -- "$BIN" > "$P/app.log" 2>&1 || true
if [ ! -f "$P/report.json" ]; then
    echo "no report; app log: $P/app.log" >&2
    exit 1
fi
python3 - "$P/report.json" "$LAUNCH" "$OUT" <<'EOF'
import json, sys
report = json.load(open(sys.argv[1]))
launch = int(sys.argv[2])
s = report.get('startup', {})
if 'timeOrigin' in s:
    origin = s['timeOrigin'] - launch
    s['launchEpochMs'] = launch
    s['webviewOriginSinceLaunchMs'] = round(origin)
    s['sinceLaunchMs'] = {k: round(origin + v) for k, v in {**s.get('marks', {}), **s.get('paint', {}), 'first-shell-prompt': s.get('firstShellPromptMs', 0)}.items()}
json.dump(report, open(sys.argv[3], 'w'), indent=2)
print(json.dumps(report, indent=2))
EOF
