#!/usr/bin/env bash
# ==============================================================================
# Read the idle resident memory of the server listening on a port, and fail
# when it is above the boot budget.
#
# The owner's boot budget (OQ-3, 2026-12-01): the standalone server's idle
# resident memory stays under 90% of the chart's resources.requests.memory
# (charts/libredb-studio/values.yaml) with every bundled provider package
# admitted. BOOT_BUDGET_KIB carries that figure in KiB; the engine-smoke job in
# .github/workflows/ci.yml sets it on its "Run engine smoke" step, and
# tests/unit/scripts/engine-smoke.test.ts ties the two together.
#
# Method: the process that listens on the port is the one read. Under the npx
# launcher that is the launcher's child (bin/studio.js spawns server.js), and in
# the image it is `node server.js` alone, so the launcher's own memory is never
# counted. The helper waits 5 s, reads `ps -o rss=`, ten times, and prints every
# reading. The LAST reading is the one compared: right after health the server
# still holds start-up garbage, measured above the later plateau (220852,
# 220852, 228964, then 174436 KiB from 20 s on, 2026-12-02), so the maximum
# would measure the start-up and not the idle server.
#
# After the last reading it reads /proc/<pid>/status of the same pid once and
# prints the composition of that resident set: RssAnon (heap and other
# anonymous memory), RssFile (mapped files) and RssShmem (shared memory), in
# KiB. It is a report only: the budget compares the `ps` reading alone.
#
# Needs `ss` (iproute2) to find the listening process, `ps` to read it and
# /proc/<pid>/status for its composition, so it runs on Linux only.
# No listener, more than one listener, or a reading that is not a number is a
# failure naming the port, never a skipped reading; a status file that cannot
# be read or lacks one of the three fields is a failure naming the file and the
# pid, never a skipped line; a missing ss or ps fails the run through the
# shell's own error.
#
# Usage: read-idle-memory.sh <port>
#   BOOT_BUDGET_KIB  positive whole number of KiB; unset or empty prints the
#                    readings and checks nothing.
# Exit codes: 0 read (and within the budget when one is set), 1 otherwise.
# ==============================================================================

set -euo pipefail

if [ $# -ne 1 ] || ! [[ $1 =~ ^[1-9][0-9]*$ ]]; then
  echo "Usage: $0 <port>" >&2
  exit 1
fi
PORT=$1

BUDGET=${BOOT_BUDGET_KIB:-}
if [ -n "$BUDGET" ] && ! [[ $BUDGET =~ ^[1-9][0-9]*$ ]]; then
  echo "FAIL: BOOT_BUDGET_KIB is '$BUDGET', not a positive whole number of KiB" >&2
  exit 1
fi

# Every pid on every line `ss` prints for a listener on the port: two
# listeners, or two processes sharing one socket, are both counted.
PIDS=$(ss -Hltnp "sport = :$PORT" | { grep -o 'pid=[0-9][0-9]*' || true; } | sed 's/^pid=//' | sort -u)
PID_COUNT=$(printf '%s' "$PIDS" | grep -c . || true)
if [ "$PID_COUNT" -eq 0 ]; then
  echo "FAIL: no process listens on port $PORT, so its idle memory cannot be read" >&2
  exit 1
fi
if [ "$PID_COUNT" -ne 1 ]; then
  echo "FAIL: more than one process listens on port $PORT (pids $(printf '%s' "$PIDS" | tr '\n' ' ')), so the server to read is ambiguous" >&2
  exit 1
fi
PID=$PIDS

echo "==> idle memory of the server on port $PORT (pid $PID), every 5 s for 50 s"
LAST=""
for STEP in 1 2 3 4 5 6 7 8 9 10; do
  sleep 5
  ELAPSED=$((STEP * 5))
  RSS=$(ps -o rss= -p "$PID" | tr -d ' \t' || true)
  if ! [[ $RSS =~ ^[0-9]+$ ]]; then
    echo "FAIL: the server on port $PORT (pid $PID) could not be read at $ELAPSED s: ps printed '$RSS'" >&2
    exit 1
  fi
  echo "  at $ELAPSED s: $RSS KiB"
  LAST=$RSS
done
echo "  last reading: $LAST KiB"

STATUS_FILE="/proc/$PID/status"
if ! STATUS=$(cat "$STATUS_FILE"); then
  echo "FAIL: the composition of the last reading of the server on port $PORT (pid $PID) could not be read: cat $STATUS_FILE failed" >&2
  exit 1
fi
COMPOSITION=""
MISSING=""
for FIELD in RssAnon RssFile RssShmem; do
  VALUE=$(printf '%s\n' "$STATUS" | sed -n "s/^$FIELD:[[:space:]]*\([0-9][0-9]*\) kB\$/\1/p")
  if [ -z "$VALUE" ]; then
    MISSING="$MISSING $FIELD"
  else
    COMPOSITION="$COMPOSITION${COMPOSITION:+, }$FIELD $VALUE KiB"
  fi
done
if [ -n "$MISSING" ]; then
  echo "FAIL: $STATUS_FILE of the server on port $PORT (pid $PID) holds no kB figure for$MISSING, so the composition of the last reading cannot be printed" >&2
  exit 1
fi
echo "  composition of the last reading ($STATUS_FILE): $COMPOSITION"

if [ -z "$BUDGET" ]; then
  echo "the boot budget is not checked: BOOT_BUDGET_KIB is not set"
  exit 0
fi
if [ "$LAST" -gt "$BUDGET" ]; then
  echo "FAIL: the server on port $PORT (pid $PID) holds $LAST KiB of resident memory after 50 s idle, above the boot budget of $BUDGET KiB set by BOOT_BUDGET_KIB" >&2
  exit 1
fi
echo "PASS: the server on port $PORT (pid $PID) holds $LAST KiB of resident memory after 50 s idle, within the boot budget of $BUDGET KiB set by BOOT_BUDGET_KIB"
