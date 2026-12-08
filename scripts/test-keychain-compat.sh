#!/usr/bin/env bash
# Checks that tabby-system's keychain_* reads and writes the same entries as keytar (which the
# Electron app used), on the current OS. On Linux it runs inside a throwaway D-Bus session with
# gnome-keyring, so it needs `gnome-keyring` and `dbus-run-session` (and libsecret for keytar).
#
#   scripts/test-keychain-compat.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
SERVICE="tabby-compat-$$"

(cd "$WORK" && npm init -y >/dev/null && npm install --silent keytar@7 >/dev/null)

inner() {
    if [ "$(uname)" = Linux ]; then
        # Unlock a fresh login keyring with an empty password.
        export XDG_DATA_HOME="$WORK/data"
        mkdir -p "$XDG_DATA_HOME"
        eval "$(printf '\n' | gnome-keyring-daemon --unlock --components=secrets)"
        export GNOME_KEYRING_CONTROL
    fi
    node -e "require('$WORK/node_modules/keytar').setPassword('$SERVICE', 'from-keytar', 'written by keytar ✓')"
    (cd "$ROOT" && TABBY_TEST_KEYCHAIN=1 TABBY_TEST_KEYCHAIN_SERVICE="$SERVICE" \
        cargo test -q -p tabby-system keychain -- --test-threads=1)
    got="$(node -e "require('$WORK/node_modules/keytar').getPassword('$SERVICE', 'from-rust').then(p => process.stdout.write(String(p)))")"
    node -e "const k = require('$WORK/node_modules/keytar'); Promise.all([k.deletePassword('$SERVICE', 'from-keytar'), k.deletePassword('$SERVICE', 'from-rust')])"
    if [ "$got" != "written by rust ✓" ]; then
        echo "keytar read '$got' instead of the entry written by Rust" >&2
        exit 1
    fi
    echo "keychain compatibility: OK"
}

if [ "$(uname)" = Linux ]; then
    export -f inner
    export WORK SERVICE ROOT
    dbus-run-session -- bash -c inner
else
    inner
fi
