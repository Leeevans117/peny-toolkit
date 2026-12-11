#!/bin/bash
# Installs the Peny Transcripts add-on (uxp/peny-transcripts) into Premiere with Adobe's own
# command-line installer (UPIA, part of the Creative Cloud app), so nobody has to double-click
# a .ccx (Lee, 11 Dec 2026: "I'd rather it be attached within the main install or an update").
# Run by installer/install-toolkit.sh (fresh install and every update) and by install.sh
# (developer Macs). Does nothing when this version is already installed, so it is cheap to run
# every time. Prints one line; never fails the install that called it (exit 0, except 2 when
# run with --strict and the install failed).
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$HERE/peny-transcripts"
MARK="$HOME/.peny-toolkit/uxp-addon.version"
LOG="$HOME/Library/Logs/PenyToolkit-addon.log"
UPIA="/Library/Application Support/Adobe/Adobe Desktop Common/RemoteComponents/UPI/UnifiedPluginInstallerAgent/UnifiedPluginInstallerAgent.app/Contents/MacOS/UnifiedPluginInstallerAgent"
STRICT=0; [ "${1:-}" = "--strict" ] && STRICT=1
mkdir -p "$(dirname "$MARK")" "$(dirname "$LOG")"
log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >> "$LOG"; }
fail() { log "$1"; echo "Peny Transcripts add-on: NOT installed ($1)"; [ $STRICT = 1 ] && exit 2; exit 0; }

[ -f "$SRC/manifest.json" ] || fail "no add-on in $SRC"
VER="$(plutil -extract version raw -o - "$SRC/manifest.json" 2>/dev/null)"
[ -n "$VER" ] || fail "could not read the add-on version"
# Same version and same files as last time: nothing to do.
SUM="$(cd "$SRC" && find . -type f ! -name '.*' | LC_ALL=C sort | xargs shasum -a 256 | shasum -a 256 | cut -c1-16)"
if [ "$(cat "$MARK" 2>/dev/null)" = "$VER $SUM" ]; then echo "Peny Transcripts add-on: v$VER already installed"; exit 0; fi
[ -x "$UPIA" ] || fail "Adobe's plugin installer is missing (open the Creative Cloud app once, then update again)"

TMP="$(mktemp -d "${TMPDIR:-/tmp}/peny-addon.XXXXXX")"; trap 'rm -rf "$TMP"' EXIT
CCX="$TMP/PenyTranscripts.ccx"
# A .ccx is a zip with manifest.json at the top (no parent folder, no macOS extras).
ditto -c -k --norsrc --noextattr "$SRC" "$CCX" || fail "could not package the add-on"
out="$("$UPIA" --install "$CCX" 2>&1)"; code=$?
log "UPIA --install v$VER exit $code: $(printf '%s' "$out" | tr '\n' ' ' | cut -c1-500)"
# UPIA's exit code is the only success signal we rely on; its wording is logged for checks.
[ $code = 0 ] || fail "Adobe's installer said: $(printf '%s' "$out" | tail -1 | cut -c1-200)"
printf '%s %s\n' "$VER" "$SUM" > "$MARK"
echo "Peny Transcripts add-on: v$VER installed (restart Premiere to load it)"
exit 0
