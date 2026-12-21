#!/usr/bin/env bash
# ==============================================================================
# Hold the root of an assembled standalone payload to the payload's entries:
# fail naming every name directly under it that is not a payload entry, and
# every payload entry that is missing. scripts/build-standalone-payload.sh runs
# it before it packs, so the release tarballs, the win32 zip and the payload of
# the required engine smoke check all stop on a stray instead of shipping it.
#
# A stray comes in with .next/standalone, where Next.js output file tracing
# copies the project files whose path matches a file read of the server: a
# payload built on 2026-12-09 from main carried .git, .github, .claude,
# operator/ and every translated README that way. The check reads the root
# only, dot entries included, and deletes and writes nothing.
#
# Usage: check-standalone-payload-root.sh <payload-dir>
# ==============================================================================

set -euo pipefail

if [ $# -ne 1 ]; then
  echo "Usage: $0 <payload-dir>" >&2
  exit 1
fi

PAYLOAD_DIR=$1

if [ ! -d "$PAYLOAD_DIR" ]; then
  echo "Payload dir not found: $PAYLOAD_DIR" >&2
  exit 1
fi

# The payload's root entries, the list the header of
# scripts/build-standalone-payload.sh describes.
PAYLOAD_ENTRIES=(
  .next
  data
  LICENSE
  node_modules
  package.json
  providers
  public
  README.md
  server.js
  THIRD_PARTY_NOTICES.txt
)

is_payload_entry() {
  local entry
  for entry in "${PAYLOAD_ENTRIES[@]}"; do
    if [ "$entry" = "$1" ]; then
      return 0
    fi
  done
  return 1
}

FAILED=false

# Bash globs rather than find or ls, so the names come whole on bash 3.2
# (macOS) and Git Bash (Windows) alike: every name, the names that start with
# one dot but not . and .., and the names that start with two dots. A glob
# that matches nothing stays literal, which the -e test drops.
for path in "$PAYLOAD_DIR"/* "$PAYLOAD_DIR"/.[!.]* "$PAYLOAD_DIR"/..?*; do
  if [ ! -e "$path" ] && [ ! -L "$path" ]; then
    continue
  fi
  name=${path##*/}
  if ! is_payload_entry "$name"; then
    echo "Not a payload entry: $name" >&2
    FAILED=true
  fi
done

for entry in "${PAYLOAD_ENTRIES[@]}"; do
  if [ ! -e "$PAYLOAD_DIR/$entry" ]; then
    echo "Missing payload entry: $entry" >&2
    FAILED=true
  fi
done

if [ "$FAILED" = "true" ]; then
  cat >&2 <<'EOF'

The payload root holds only the entries listed in scripts/lib/check-standalone-payload-root.sh.
A stray came in with .next/standalone, where Next.js output file tracing copies project files:
- If the build printed "Dynamic filesystem access causes tracing of the whole project", mark the
  call it names as the comment in storageLocation (src/lib/data-dir.ts) describes.
- A repository entry that tracing matches without that warning is named in
  scripts/lib/prune-standalone-payload.sh.
- A local leftover (a directory of your own beside the checkout's files) is removed before building.
- A new payload entry is added to the list in this script and to the header of
  scripts/build-standalone-payload.sh.
EOF
  exit 1
fi

echo "Payload root holds the payload's entries and nothing else: $PAYLOAD_DIR"
