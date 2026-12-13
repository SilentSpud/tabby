#!/usr/bin/env bash
# Real-app checks for the app shell (docs/migration/notes/app-shell.md), on Linux under xvfb:
#
#  1. startup argv (`tabby open /tmp`) reaches the frontend through `app_ready`,
#  2. a second instance (`tabby run -- htop -d`) and a `tabby://` URL (`tabby tabby://profile?...`) are
#     forwarded to the running window as `cli` events, and raise the (hidden) window through
#     `window_bring_to_front`,
#  3. the app-shell commands (opacity, traffic lights, dock menu, jump list) succeed, and a PTY
#     running `sleep` names it as a child process (`pty_get_children`, the close prompt),
#  4. `app_relaunch` restarts the app (the boot probe runs in the relaunched process).
#
# Builds the real frontend into frontend/dist (git-ignored; e2e/run.sh overwrites it with its
# own page) and the app with `custom-protocol`, unless TABBY_BIN is set. Needs xvfb-run and
# dbus-run-session. Exits non-zero on failure.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
if [ -z "${TABBY_BIN:-}" ]; then
    (cd "$ROOT/frontend" && bunx vite build > /dev/null)
    (cd "$ROOT" && CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-6}" cargo build -p tabby-app --features custom-protocol)
fi
BIN="${TABBY_BIN:-$ROOT/target/debug/tabby}"
WORK="$(mktemp -d)"
# Absolute XDG paths (a relative XDG_CONFIG_HOME is ignored and the real ~/.config is used)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/cfg/tabby"
printf 'enableWelcomeTab: true\n' > "$WORK/cfg/tabby/config.yaml"
export XDG_CONFIG_HOME="$WORK/cfg" XDG_DATA_HOME="$WORK/data"

run_session () {
    # One X server and D-Bus session, so the second instance finds the first one.
    xvfb-run -a dbus-run-session -- bash -c "$1"
}

echo "== startup argv, second instance, tabby:// URL, shell commands"
REPORT="$WORK/cli.json"
run_session "
    TABBY_BOOT_PROBE='$REPORT' TABBY_BOOT_PROBE_SHELL=1 TABBY_BOOT_PROBE_CLI_WAIT=12000 TABBY_BOOT_PROBE_CLI_HIDE=1 TABBY_BOOT_PROBE_QUIT=1 \
        '$BIN' open /tmp > '$WORK/first.log' 2>&1 &
    FIRST=\$!
    sleep 6
    (cd /var && '$BIN' run -- htop -d); echo \"second instance exit \$?\"
    '$BIN' 'tabby://profile?profileName=Probe%20Profile'; echo \"url instance exit \$?\"
    wait \$FIRST; echo \"first instance exit \$?\"
"
cat "$REPORT"
node - "$REPORT" <<'EOF'
const report = require(process.argv[2])
const assert = require('node:assert/strict')
assert.equal(report.ok, true, 'boot probe failed')
const cli = report.cli.map(e => ({ cmd: e.argv._[0], secondInstance: e.secondInstance, e }))
const open = cli.find(e => e.cmd === 'open')
assert.ok(open, 'no startup `open` event')
assert.equal(open.e.argv.directory, '/tmp')
assert.equal(open.secondInstance, false)
const run = cli.find(e => e.cmd === 'run')
assert.ok(run, 'no second-instance `run` event')
assert.deepEqual(run.e.argv.command, ['htop', '-d'])
assert.equal(run.e.cwd, '/var')
assert.equal(run.secondInstance, true)
const profile = cli.find(e => e.cmd === 'profile')
assert.ok(profile, 'no tabby:// `profile` event')
assert.equal(profile.e.argv.profileName, 'Probe Profile')
assert.equal(profile.secondInstance, true)
for (const [command, result] of Object.entries(report.shell)) {
    assert.equal(result, 'ok', `${command}: ${JSON.stringify(result)}`)
}
assert.equal(report.raise.hiddenBefore, true, 'the window was not hidden before the second instance')
assert.equal(report.raise.visibleAfter, true, 'the second instance did not show the window')
assert.equal(report.raise.minimizedAfter, false)
assert.ok(report.raise.commands.includes('window_bring_to_front'), `no window_bring_to_front: ${report.raise.commands}`)
assert.equal(report.children.hasChildren, true, JSON.stringify(report.children))
assert.equal(report.children.processes.length, 1, JSON.stringify(report.children))
assert.match(report.children.processes[0].command, /(^|\/)sleep$/)
assert.ok(report.children.processes[0].pid > 0)
console.log('cli + raise + children + shell: ok')
EOF

echo "== relaunch"
REPORT="$WORK/relaunch.json"
run_session "
    TABBY_BOOT_PROBE='$REPORT' TABBY_BOOT_PROBE_RELAUNCH=1 TABBY_BOOT_PROBE_QUIT=1 '$BIN' > '$WORK/relaunch.log' 2>&1
    # The relaunched process is detached from the first; wait for its report
    for i in \$(seq 1 60); do [ -s '$REPORT' ] && break; sleep 0.5; done
    sleep 1
"
cat "$REPORT"
node - "$REPORT" <<'EOF'
const report = require(process.argv[2])
const assert = require('node:assert/strict')
assert.equal(report.relaunched, true, 'the report is not from a relaunched process')
assert.equal(report.ok, true, 'boot probe failed after relaunch')
console.log('relaunch: ok')
EOF
