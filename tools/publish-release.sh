#!/bin/bash
# Builds the installer and puts it on the office server for other Macs (run on the
# build machine, see docs/build-machine.md):
#
#   tools/publish-release.sh             build + publish
#   tools/publish-release.sh --full      always build the full installer (programs too)
#   tools/publish-release.sh --models    also copy the Whisper and Ollama models
#                                        (about 20 GB, only needed once) so new Macs
#                                        copy them over the network instead of the internet
#
# PENY_SHARE (default /Volumes/ampdata/Peny/Claude/PenyToolkit) gets:
#   Peny Toolkit Installer/     unzipped installer: people double-click
#                               "Install Peny Toolkit.command" in it
#   Peny Toolkit Installer.zip  the same as one file (to copy elsewhere)
#   releases/version.json + releases/Peny-Toolkit-<version>.zip   read by update.sh on
#                               every installed Mac (the 3 newest zips are kept)
#   models/                     with --models
# Nothing is uploaded anywhere else.
#
# Panel-only releases (2 Dec 2026, Lee wants changes on every Mac straight away): when the
# programs the installer packs are the same as in the last full build (tools fingerprint
# in releases/tools.fp, see build-installer.sh), only the panel and installer scripts are
# packed (~1 MB instead of ~85 MB) and every Mac keeps its installed programs. The
# unpacked "Peny Toolkit Installer" folder gets the new panel too, so a new Mac installs
# today's panel; the single-file "Peny Toolkit Installer.zip" is only rebuilt with a full
# release (a Mac installed from it updates itself within a minute of opening the panel).
#
# A folder to carry to a Mac by hand (drive, AirDrop) instead of the server:
#   PENY_SHARE="$HOME/Desktop/Peny Toolkit for Mac Studio" \
#   PENY_RELEASES=/Volumes/ampdata/Peny/Claude/PenyToolkit/releases tools/publish-release.sh --models
# (PENY_RELEASES keeps that Mac's updates pointed at the office server). The installer
# takes the models from the "models" folder next to "Peny Toolkit Installer".
set -eu
REPO="$(cd "$(dirname "$0")/.." && pwd)"
SHARE="${PENY_SHARE:-/Volumes/ampdata/Peny/Claude/PenyToolkit}"
BUILD_DIR="${PENY_BUILD_DIR:-$HOME/PenyToolkit-scratch/installer-build}"
MODELS=0; FULL=0
for a in "$@"; do case "$a" in --models) MODELS=1 ;; --full) FULL=1 ;; *) echo "Unknown option $a"; exit 1 ;; esac; done

[ -d "$(dirname "$SHARE")" ] || { echo "$(dirname "$SHARE") is not there - connect the office server (Finder > Go > Connect to Server) and try again."; exit 1; }
FP="$(PENY_PRINT_TOOLS_FP=1 "$REPO/tools/build-installer.sh")" || { echo "Could not work out the tools fingerprint."; exit 1; }
PANEL_ONLY=0
[ $FULL = 0 ] && [ -n "$FP" ] && [ "$(cat "$SHARE/releases/tools.fp" 2>/dev/null)" = "$FP" ] \
  && [ -f "$SHARE/Peny Toolkit Installer/payload/install-toolkit.sh" ] && PANEL_ONLY=1
echo "Tools fingerprint $FP: $([ $PANEL_ONLY = 1 ] && echo "same as the last full release - panel-only release" || echo "full release")"
FULLJ="$SHARE/releases/full.json"   # the last full release (never pruned): a Mac whose programs are older takes it first
PENY_FULL_ZIP="$([ $PANEL_ONLY = 1 ] && plutil -extract zip raw -o - "$FULLJ" 2>/dev/null || true)" \
PENY_FULL_SHA="$([ $PANEL_ONLY = 1 ] && plutil -extract sha256 raw -o - "$FULLJ" 2>/dev/null || true)" \
PENY_PANEL_ONLY=$PANEL_ONLY PENY_RELEASES="${PENY_RELEASES:-$SHARE/releases}" "$REPO/tools/build-installer.sh" "$BUILD_DIR"

ZIP="$(plutil -extract zip raw -o - "$BUILD_DIR/version.json")"
VERSION="$(plutil -extract version raw -o - "$BUILD_DIR/version.json")"
mkdir -p "$SHARE/releases"
echo "Copying to $SHARE"
cp "$BUILD_DIR/$ZIP" "$SHARE/releases/$ZIP.part" && mv "$SHARE/releases/$ZIP.part" "$SHARE/releases/$ZIP"
# version.json last, so a Mac never sees a version whose zip is not complete yet.
cp "$BUILD_DIR/version.json" "$SHARE/releases/version.json.part" && mv "$SHARE/releases/version.json.part" "$SHARE/releases/version.json"
[ $PANEL_ONLY = 1 ] || cp "$BUILD_DIR/version.json" "$FULLJ"
# Premiere add-on that hands Premiere's own transcripts to Find answers (uxp/peny-transcripts,
# 11 Dec 2026). A .ccx is a zip with manifest.json at the top; each Mac double-clicks it once.
if [ -f "$REPO/uxp/peny-transcripts/manifest.json" ]; then
  ditto -c -k --norsrc --noextattr "$REPO/uxp/peny-transcripts" "$BUILD_DIR/peny-transcripts.ccx" \
    && cp "$BUILD_DIR/peny-transcripts.ccx" "$SHARE/Peny Transcripts.ccx.part" && mv "$SHARE/Peny Transcripts.ccx.part" "$SHARE/Peny Transcripts.ccx" \
    && echo "Premiere add-on: $SHARE/Peny Transcripts.ccx"
fi
KEEP="$(plutil -extract zip raw -o - "$FULLJ" 2>/dev/null || true)"
ls -t "$SHARE/releases/"Peny-Toolkit-*.zip | tail -n +4 | while read -r old; do [ "$(basename "$old")" = "$KEEP" ] || rm -f "$old"; done

if [ $PANEL_ONLY = 1 ]; then
  # Today's panel and installer scripts into the unpacked installer (its programs stay).
  NEWR="$BUILD_DIR/stage/Peny Toolkit Installer"
  INST="$SHARE/Peny Toolkit Installer"
  rsync -a --delete "$NEWR/payload/panel/" "$INST/payload/panel/"
  for f in install-toolkit.sh update.sh VERSION.json update.conf.default; do cp "$NEWR/payload/$f" "$INST/payload/$f"; done
  cp "$NEWR/Read Me.txt" "$NEWR/Install Peny Toolkit.command" "$INST/"
else
cp "$BUILD_DIR/$ZIP" "$SHARE/Peny Toolkit Installer.zip.part" && mv "$SHARE/Peny Toolkit Installer.zip.part" "$SHARE/Peny Toolkit Installer.zip"
rm -rf "$SHARE/Peny Toolkit Installer.new"
mkdir "$SHARE/Peny Toolkit Installer.new"
ditto -x -k "$BUILD_DIR/$ZIP" "$SHARE/Peny Toolkit Installer.new"
rm -rf "$SHARE/Peny Toolkit Installer.old"
[ -d "$SHARE/Peny Toolkit Installer" ] && mv "$SHARE/Peny Toolkit Installer" "$SHARE/Peny Toolkit Installer.old"
mv "$SHARE/Peny Toolkit Installer.new/Peny Toolkit Installer" "$SHARE/Peny Toolkit Installer"
rm -rf "$SHARE/Peny Toolkit Installer.new" "$SHARE/Peny Toolkit Installer.old"
printf '%s\n' "$FP" > "$SHARE/releases/tools.fp"   # panel-only releases from now on, until the programs change
fi

if [ $MODELS = 1 ]; then
  echo "Copying models (only what is missing or different)"
  # same size = already there; clone on the same disk (instant), plain copy otherwise
  put() { [ "$(stat -f %z "$1")" = "$(stat -f %z "$2/$(basename "$1")" 2>/dev/null)" ] && return 0
          echo "  $(basename "$1") ($(( $(stat -f %z "$1") / 1048576 )) MB)"
          cp -c "$1" "$2/" 2>/dev/null || cp "$1" "$2/"; }
  mkdir -p "$SHARE/models/whisper"
  for f in ggml-large-v3-turbo.bin ggml-silero-v5.1.2.bin; do
    put "$HOME/PenyToolkit-scratch/whisper-models/$f" "$SHARE/models/whisper"
  done
  M="$(sed -n 's/^var MODEL = "\([^"]*\)".*/\1/p' "$REPO/skills/interview-selects/pipeline.js")"
  REL="manifests/registry.ollama.ai/library/${M%%:*}/${M#*:}"
  OM="$HOME/.ollama/models"
  mkdir -p "$SHARE/models/ollama/blobs" "$(dirname "$SHARE/models/ollama/$REL")"
  for blob in $(grep -o 'sha256:[0-9a-f]*' "$OM/$REL" | sort -u | tr : -); do
    put "$OM/blobs/$blob" "$SHARE/models/ollama/blobs"
  done
  cp "$OM/$REL" "$SHARE/models/ollama/$REL"
fi
echo "Published $VERSION$([ $PANEL_ONLY = 1 ] && echo " (panel only)"):"
echo "  $SHARE/Peny Toolkit Installer/Install Peny Toolkit.command"
echo "  $SHARE/releases/version.json -> $ZIP"
