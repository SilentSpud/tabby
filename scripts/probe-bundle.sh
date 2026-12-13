#!/usr/bin/env bash
# Boot-probes a Linux bundle the way a user would run it: a .deb unpacked into a temp root
# (`dpkg-deb -x`, no install needed), an AppImage (extract-and-run, no FUSE needed) or a Flatpak
# bundle (installed for the user; its pty goes through flatpak-spawn --host), with an empty home
# directory. Checks the boot probe report (frontend/src/bootProbe.ts) and that the
# config lands in the Electron location (~/.config/tabby), then lists what the run created in
# the home directory. Needs xvfb-run and dbus-run-session.
#
#   scripts/probe-bundle.sh target/release/bundle/deb/Tabby_*.deb
#   scripts/probe-bundle.sh target/release/bundle/appimage/Tabby_*.AppImage
#   scripts/probe-bundle.sh tabby.flatpak
set -euo pipefail
BUNDLE="$(realpath "$1")"
WORK="$(mktemp -d)"
# WebKit's helper processes can outlive the app for a moment and keep writing here, so stop what's
# left from the bundle and retry; a leftover temp directory never fails the probe
cleanup() {
    pkill -f -- "$WORK" 2>/dev/null || true
    for _ in 1 2 3 4 5; do
        rm -rf "$WORK" 2>/dev/null && return 0
        sleep 1
    done
    echo "warning: could not remove $WORK" >&2
}
trap cleanup EXIT
mkdir -p "$WORK/home" "$WORK/root"
CONFIG=.config/tabby/config.yaml
KEEP_ENV=()

case "$BUNDLE" in
    *.deb)
        dpkg-deb -x "$BUNDLE" "$WORK/root"
        RUN=("$WORK/root/usr/bin/tabby")
        ;;
    *.AppImage)
        RUN=("$BUNDLE")
        ;;
    *.flatpak)
        flatpak install --user -y --noninteractive --bundle "$BUNDLE" >/dev/null
        APP_ID="${FLATPAK_APP_ID:-io.github.silentspud.Tabby}"
        # The sandbox's /tmp is its own, so the report folder is shared explicitly
        RUN=(flatpak run --user "--filesystem=$WORK" "$APP_ID")
        # Config follows XDG_CONFIG_HOME, which Flatpak points into ~/.var/app
        CONFIG=".var/app/$APP_ID/config/tabby/config.yaml"
        # The user installation and runtime dir stay the real ones while HOME is the empty one
        KEEP_ENV=("FLATPAK_USER_DIR=${FLATPAK_USER_DIR:-$HOME/.local/share/flatpak}"
            "XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}")
        ;;
    *)
        echo "Unsupported bundle: $BUNDLE" >&2
        exit 2
        ;;
esac

cd "$WORK"
env -i PATH=/usr/bin:/bin HOME="$WORK/home" LANG=C.UTF-8 TMPDIR="$WORK" \
    APPIMAGE_EXTRACT_AND_RUN=1 "${KEEP_ENV[@]}" \
    TABBY_BOOT_PROBE="$WORK/report.json" TABBY_BOOT_PROBE_QUIT=1 \
    timeout 180 xvfb-run -a dbus-run-session -- "${RUN[@]}" > "$WORK/run.log" 2>&1 || {
        echo "tabby exited with $?" >&2
        tail -50 "$WORK/run.log" >&2
        exit 1
    }

node - "$WORK/report.json" "$WORK/home" "$CONFIG" <<'EOF'
const [report, home, config] = process.argv.slice(2)
const assert = require('node:assert/strict')
const r = require(report)
assert.equal(r.ok, true, `boot probe failed: ${JSON.stringify(r.errors)}`)
assert.equal(r.configPath, `${home}/${config}`, 'config is not in the expected location')
assert.match(r.pty?.output ?? '', /pty says 42/, 'no pty output')
assert.ok(r.rendered?.tabBar, 'tab bar not rendered')
console.log(`boot probe ok: ${r.plugins.length} plugins, ${r.colorSchemes} color schemes, config ${r.configPath}`)
EOF
echo "Created in the home directory (without caches):"
(cd "$WORK/home" && find . -mindepth 1 -maxdepth 3 -not -path './.cache/*' | sort)
