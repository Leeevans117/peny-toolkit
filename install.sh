#!/bin/bash
# Installs the panel into CEP and soft-reloads the open panel (see loader.js).
# Prints one line: OK / DEFERRED (busy) / ERROR / NO PANEL. Exit 0 only on OK.
set -u
SRC="$(cd "$(dirname "$0")" && pwd)"
DEST="$HOME/Library/Application Support/Adobe/CEP/extensions/com.peny.toolkit/"
HOOK="${PENY_HOOK:-/tmp/peny-toolkit}"
WAIT=60

# Skill folders that are installed but not in this checkout (a branch being tested on this Mac,
# e.g. magic-nest or offline-scan) are kept, never deleted: a main install at 15:21 on 27 Nov 2026
# wiped two branch-only skills mid-QA. Skills that exist here are still mirrored exactly.
KEEP=()
if [ -d "$DEST/skills" ]; then
  for d in "$DEST"skills/*/; do
    n="$(basename "$d")"; [ -d "$SRC/skills/$n" ] || KEEP+=(--filter "P /skills/$n/")
  done
fi
rsync -a --delete "${KEEP[@]+"${KEEP[@]}"}" --exclude .git --exclude .gitignore --exclude __pycache__ --exclude /setup.sh --exclude /auto-update.sh --exclude /CLAUDE.md --exclude /docs --exclude /presets --exclude /installer --exclude /tools "$SRC/" "$DEST" || { echo "ERROR rsync failed"; exit 1; }

# Which build this is, shown at the top of the panel (core/version.js). A release
# (one-click installer / office-server update) brings its own VERSION.json; from a git
# checkout it records the V number, the commit and the git tree of the files as installed (uncommitted
# changes included, worked out in a scratch index so git's own index is not touched).
if [ -f "$SRC/VERSION.json" ]; then
  cp "$SRC/VERSION.json" "$DEST/VERSION.json"
elif commit="$(git -c safe.directory='*' -C "$SRC" rev-parse --short HEAD 2>/dev/null)"; then
  tree="$(cd "$SRC" && idx="$(mktemp)" && cp "$(git -c safe.directory='*' rev-parse --git-path index)" "$idx" 2>/dev/null
    GIT_INDEX_FILE="$idx" git -c safe.directory='*' add -A -- . ':(exclude,glob)**/._*' ':(exclude,glob)**/.DS_Store' 2>/dev/null \
      && GIT_INDEX_FILE="$idx" git -c safe.directory='*' write-tree; rm -f "$idx")"
  clean=false
  [ -n "$tree" ] && [ "$tree" = "$(git -c safe.directory='*' -C "$SRC" rev-parse 'HEAD^{tree}')" ] && clean=true
  # V number (VERSION_BASE): commits on main since base
  major="$(sed -n 's/^major=//p' "$SRC/VERSION_BASE" 2>/dev/null)"; base="$(sed -n 's/^base=//p' "$SRC/VERSION_BASE" 2>/dev/null)"
  n="$(git -c safe.directory='*' -C "$SRC" rev-list --count "$base..HEAD" 2>/dev/null)" && [ -n "$major" ] && v="V$major.$n" || v=""
  printf '{"v": "%s", "major": "%s", "base": "%s", "commit": "%s", "tree": "%s", "clean": %s, "repo": "%s", "installed": "%s"}\n' \
    "$v" "$major" "$base" "$commit" "$tree" "$clean" "$SRC" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$DEST/VERSION.json"
fi

# Premiere add-on for Find answers (Peny Transcripts): installed with Adobe's installer when
# it is new or changed; its one line goes to ~/Library/Logs/PenyToolkit-addon.log only, so
# this script still prints one line. install-toolkit.sh runs it itself (PENY_NO_ADDON=1).
[ -n "${PENY_NO_ADDON:-}" ] || [ ! -x "$SRC/uxp/install-addon.sh" ] || "$SRC/uxp/install-addon.sh" >/dev/null 2>&1

mkdir -p "$HOOK"
# loader.js touches loader-alive every second; nothing in the last 5 s means no panel
# is open (the new copy loads when it is opened).
alive=$(stat -f %m "$HOOK/loader-alive" 2>/dev/null || echo 0)
if [ $(( $(date +%s) - alive )) -gt 5 ]; then
  echo "NO PANEL (installed; open Window > Extensions > Peny Toolkit)"; exit 3
fi

STAMP="$(date +%Y%m%d-%H%M%S)-$$"
printf '%s\n' "$STAMP" > "$HOOK/reload-stamp.tmp" && mv "$HOOK/reload-stamp.tmp" "$HOOK/reload-stamp"

state=""
for _ in $(seq 1 $WAIT); do
  sleep 1
  [ -f "$HOOK/reloaded.json" ] || continue
  # plutil reads JSON and ships with macOS (/usr/bin/python3 can be a stub that asks to
  # install the developer tools on a new Mac).
  get() { plutil -extract "$1" raw -o - "$HOOK/reloaded.json" 2>/dev/null || plutil -extract "$1" json -o - "$HOOK/reloaded.json" 2>/dev/null; }
  out=""
  if [ "$(get stamp)" = "$STAMP" ]; then
    if [ "$(get ok)" = true ]; then out="OK soft reload $STAMP, $(get skills) skills"
    elif [ "$(get deferred)" = true ]; then out="DEFERRED (busy: $(get busy))"
    else out="ERROR $(get error)"; fi
  fi
  case "$out" in
    OK*) echo "$out"; exit 0 ;;
    ERROR*) echo "$out"; exit 1 ;;
    DEFERRED*) state="$out" ;;
  esac
done
if [ -n "$state" ]; then echo "$state - reloads by itself when the action finishes"; exit 2; fi
echo "NO PANEL (no reply in ${WAIT} s)"; exit 3
