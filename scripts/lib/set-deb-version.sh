#!/usr/bin/env bash
# ==============================================================================
# Set the Version field of a built .deb (issue #3345).
#
# The Tauri bundler writes the desktop GUI .deb's control Version from the
# configured version as given, and that is package.json's semver, so a release
# candidate's package says 2.0.0-rc.1. dpkg sorts that ABOVE 2.0.0, which makes
# the release a downgrade for everyone who installed the candidate. The bundler
# offers no setting for it (its deb configuration has no version member, and
# the configured version must be semver, so 2.0.0~rc.1 cannot be passed in), so
# scripts/build-desktop-appimage.sh calls this on the bundler's output with the
# Debian form scripts/release-track.mjs answers (2.0.0~rc.1, which sorts below
# 2.0.0).
#
# A package that already says the wanted version is left byte for byte, which
# is every release (x.y.z). Otherwise the package is unpacked with dpkg-deb -R,
# the one Version line of DEBIAN/control is replaced, and the tree is rebuilt
# with root ownership and gzip, the compression the Tauri bundler writes, so
# every member keeps its path, mode, size and date. The rebuilt package's
# Version is read back before it replaces the original.
#
# Usage: set-deb-version.sh <deb> <debian-version>
# Requires dpkg-deb (dpkg 1.19 or later, for --root-owner-group).
# Unit tested in tests/unit/desktop-deb-version.test.ts.
# ==============================================================================

set -euo pipefail

if [ $# -ne 2 ]; then
  echo "Usage: $0 <deb> <debian-version>" >&2
  exit 1
fi

DEB=$1
WANTED=$2

if [ ! -f "$DEB" ]; then
  echo "No such package: $DEB" >&2
  exit 1
fi

CURRENT=$(dpkg-deb -f "$DEB" Version)
if [ "$CURRENT" = "$WANTED" ]; then
  echo "==> $(basename "$DEB") already says Version: $WANTED"
  exit 0
fi

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

dpkg-deb -R "$DEB" "$WORK/root"
CONTROL="$WORK/root/DEBIAN/control"
VERSION_LINES=$(grep -c '^Version: ' "$CONTROL" || true)
if [ "$VERSION_LINES" != "1" ]; then
  echo "$DEB: expected one Version line in its control file, found $VERSION_LINES" >&2
  exit 1
fi
# Replaced by line, not by sed with the version in the pattern, so no character
# of either version is read as a regular expression.
awk -v wanted="$WANTED" '/^Version: / { print "Version: " wanted; next } { print }' "$CONTROL" > "$WORK/control"
cat "$WORK/control" > "$CONTROL"

dpkg-deb --root-owner-group -Zgzip -b "$WORK/root" "$WORK/rebuilt.deb" > /dev/null
REBUILT_VERSION=$(dpkg-deb -f "$WORK/rebuilt.deb" Version)
if [ "$REBUILT_VERSION" != "$WANTED" ]; then
  echo "$DEB: the rebuilt package says Version: $REBUILT_VERSION, not $WANTED" >&2
  exit 1
fi
cat "$WORK/rebuilt.deb" > "$DEB"
echo "==> $(basename "$DEB"): Version $CURRENT -> $WANTED"
