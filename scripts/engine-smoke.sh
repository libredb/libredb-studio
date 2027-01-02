#!/usr/bin/env bash
# ==============================================================================
# Engine-matrix smoke: boot the standalone payload through the npx launcher
# (bin/studio.js --archive) on the CURRENT `node` and assert the runtime tier
# behaves as documented. This is what makes the package.json engines floor
# (>=24.0.0, issue #326) a tested claim instead of a hope:
#
#   tier node24 (Node 24 LTS, the reference runtime the payload is built on)
#   tier node26 (the current upper release)
#
# Both tiers assert the SAME outcome - no launcher warning, everything works,
# including STORAGE_PROVIDER=sqlite. That is the point of the node26 leg: the
# payload is built on Node 24, so a green node26 run proves the payload's
# native modules - better-sqlite3 (N-API since v13), the DuckDB driver's addon
# inside the DuckDB provider package and db2-node's N-API addon - are genuinely
# ABI-independent. Under better-sqlite3 v12's per-ABI binding this leg could
# not have passed.
#
# All three are exercised, not just asserted in prose: STORAGE_PROVIDER=sqlite
# drives the first, a DuckDB query the second and a Db2 connection the third.
#
# Both tiers also assert that the boot admitted every provider package the
# payload's bundled providers directory locks, and that the lock lists every
# package distribution/bundled/package.json names.
#
# Both tiers then read the idle resident memory of the server that boot runs,
# before any request beyond health: scripts/lib/read-idle-memory.sh reads it
# every 5 s for 50 s and fails when the last reading is above BOOT_BUDGET_KIB,
# the owner's boot budget, which the engine-smoke job's step sets.
#
# Runtimes below the floor are not a tier here: `npx` never reaches this script
# on them. npm's version picker silently resolves the newest ENGINE-COMPATIBLE
# release instead, so a Node 22 user lands on the last <24 release rather than
# on a preflight error. npx-engine-smoke.yml asserts that pinning behaviour
# against the live registry; the launcher's own refusal path is unit-tested in
# tests/unit/launcher-utils.test.ts.
#
# Usage: scripts/engine-smoke.sh <payload-tarball> <node24|node26>
#   PORT (default 3105) and PORT+1 must be free.
#
# Used by the engine-smoke job in .github/workflows/ci.yml; runs locally too
# (e.g. inside `docker run node:26-trixie-slim` with the repo and tarball
# mounted). The idle reading needs `ps` and `ss` on PATH; a local run without
# BOOT_BUDGET_KIB prints the readings and gates nothing.
# ==============================================================================
set -euo pipefail

if [ $# -ne 2 ]; then
  echo "Usage: $0 <payload-tarball> <node24|node26>" >&2
  exit 1
fi

TARBALL=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
TIER=$2
case "$TIER" in node24 | node26) ;; *)
  echo "Unknown tier '$TIER' (expected node24|node26)" >&2
  exit 1
  ;;
esac

ROOT_DIR=$(cd "$(dirname "$0")/.." && pwd)
PORT=${PORT:-3105}
STORAGE_PORT=$((PORT + 1))
BASE="http://127.0.0.1:${PORT}"
STORAGE_BASE="http://127.0.0.1:${STORAGE_PORT}"

WORK=$(mktemp -d)
SERVER_PID=""
STORAGE_SERVER_PID=""
cleanup() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null || true
  [ -n "$STORAGE_SERVER_PID" ] && kill "$STORAGE_SERVER_PID" 2>/dev/null || true
  wait 2>/dev/null || true
  rm -rf "$WORK"
}
trap cleanup EXIT

echo "==> engine-smoke: node $(node --version), tier ${TIER}"

FAILURES=0
check() { # check <description> <haystack> <needle>
  if printf '%s' "$2" | grep -qF -- "$3"; then
    echo "PASS: $1"
  else
    echo "FAIL: $1 - expected to find '$3' in:" >&2
    printf '%s\n' "$2" | head -8 >&2
    FAILURES=$((FAILURES + 1))
  fi
}
check_absent() { # check_absent <description> <haystack> <needle>
  if printf '%s' "$2" | grep -qF -- "$3"; then
    echo "FAIL: $1 - did not expect '$3' in:" >&2
    printf '%s\n' "$2" | head -8 >&2
    FAILURES=$((FAILURES + 1))
  else
    echo "PASS: $1"
  fi
}

# Isolate the launcher cache and force the zero-config path: HOME points into
# the temp dir and no auth/storage env leaks in from the CI job environment.
LAUNCH_ENV=(env -u JWT_SECRET -u ADMIN_PASSWORD -u USER_PASSWORD -u AUTH_BOOTSTRAP -u STORAGE_PROVIDER -u STORAGE_SQLITE_PATH -u HOSTNAME -u LIBREDB_ENABLED_PROVIDERS -u SEED_CONFIG_PATH "HOME=$WORK")

start_server() { # start_server <log> <port> [extra env KEY=VALUE...]
  local log=$1 port=$2
  shift 2
  "${LAUNCH_ENV[@]}" "$@" node "$ROOT_DIR/bin/studio.js" --archive "$TARBALL" --port "$port" --host 127.0.0.1 >"$log" 2>&1 &
}

wait_health() { # wait_health <base-url> <log>
  for _ in $(seq 1 90); do
    if curl -sf -o /dev/null "$1/api/db/health"; then return 0; fi
    sleep 1
  done
  echo "FAIL: server on $1 never became healthy; log:" >&2
  cat "$2" >&2
  exit 1
}

login() { # login <base-url> <password> <cookie-jar> -> body
  curl -s -c "$3" -X POST "$1/api/auth/login" -H "Content-Type: application/json" \
    -d "{\"email\":\"admin@libredb.org\",\"password\":\"$2\"}"
}

# ------------------------------------------------------------------------------
# Server 1: every engine in use, zero-config login, embedded sample, sqlite connection tier.
# ------------------------------------------------------------------------------
# Every provider package the payload bundles is admitted at boot, on this tier.
# The payload's providers lock (providers/providers.lock.json, written by
# scripts/bundled-providers.ts) must list every package
# distribution/bundled/package.json names, counted as the list's entries by
# bundledList (scripts/bundled-set.mjs), which reads the list alone, so this job
# needs no bundled install and a refused list fails here by its sentence; the
# boot log must hold the
# provider host's admission line for each lock entry: `logger.info("A provider
# package was admitted", ...)` in src/lib/provider-host/boot.ts, its context
# printed by src/lib/logger.ts as `{route=..., package=<name> <version>,
# engines=<ids joined by ",">, directory=bundled, source=<the entry's source>}`
# before the message, the source read from the same lock entry. A
# payload without the lock fails here by name, before any count is compared.
LOCK_PATH=$(tar -tzf "$TARBALL" | grep '^[^/]*/providers/providers\.lock\.json$' || true)
if [ -z "$LOCK_PATH" ]; then
  echo "FAIL: the payload holds no providers/providers.lock.json" >&2
  exit 1
fi
LOCK_JSON=$(tar -xzOf "$TARBALL" "$LOCK_PATH")
# A new server begins with a short list of engines and loads those alone, so this
# one names every engine of the lock: the checks below are about every package.
ENGINES=$(printf '%s' "$LOCK_JSON" | node -e 'let s = ""; process.stdin.on("data", (c) => (s += c)).on("end", () => console.log(JSON.parse(s).entries.flatMap((e) => e.engines).join(",")));')
LOG="$WORK/studio.log"
start_server "$LOG" "$PORT" "LIBREDB_ENABLED_PROVIDERS=$ENGINES"
SERVER_PID=$!
wait_health "$BASE" "$LOG"
echo "PASS: health 200 on Node $(node --version)"

# The admission line of each lock entry.
LOCK_COUNT=$(printf '%s' "$LOCK_JSON" | node -e 'let s = ""; process.stdin.on("data", (c) => (s += c)).on("end", () => console.log(JSON.parse(s).entries.length));')
LIST_COUNT=$(node -e 'import(require("node:url").pathToFileURL(process.argv[1]).href).then(({ bundledList }) => { const read = bundledList(process.argv[2]); if (!read.ok) throw new Error(read.refusal); console.log(read.packages.length); })' "$ROOT_DIR/scripts/bundled-set.mjs" "$ROOT_DIR")
if [ "$LOCK_COUNT" = "$LIST_COUNT" ]; then
  echo "PASS: the providers lock lists the ${LIST_COUNT} package(s) distribution/bundled/package.json names"
else
  echo "FAIL: the providers lock lists ${LOCK_COUNT} package(s), distribution/bundled/package.json names ${LIST_COUNT}" >&2
  FAILURES=$((FAILURES + 1))
fi
BOOT_LOG=$(cat "$LOG")
while IFS=$'\t' read -r PACKAGE ADMITTED; do
  check "boot admits the bundled package ${PACKAGE}" "$BOOT_LOG" "$ADMITTED"
done < <(printf '%s' "$LOCK_JSON" | node -e 'let s = ""; process.stdin.on("data", (c) => (s += c)).on("end", () => { for (const e of JSON.parse(s).entries) console.log(`${e.name} ${e.version}\tpackage=${e.name} ${e.version}, engines=${e.engines.join(",")}, directory=bundled, source=${e.source}} A provider package was admitted`); });')

# The idle memory of the server this boot runs, read before any request beyond
# health, so it is the memory of an idle server with every package admitted.
if ! "$ROOT_DIR/scripts/lib/read-idle-memory.sh" "$PORT"; then
  FAILURES=$((FAILURES + 1))
fi

PASSWORD=$(sed -n 's/^ Password: //p' "$LOG" | head -1)
if [ -z "$PASSWORD" ]; then
  echo "FAIL: no zero-config password banner in the launcher log:" >&2
  cat "$LOG" >&2
  exit 1
fi
# The launcher hands a server that has no STORAGE_SQLITE_PATH the per-user data
# directory, outside every version's cache (storagePathEnv in
# bin/lib/launcher-utils.mjs), so the first-run banner names the credentials
# file there.
check "the launcher keeps the data outside the version's cache" "$(cat "$LOG")" \
  "Stored in $WORK/.libredb-studio/data/auth-bootstrap.json"
LOGIN_BODY=$(login "$BASE" "$PASSWORD" "$WORK/cookies.txt")
check "zero-config login succeeds" "$LOGIN_BODY" '"success":true'

# The LibreDB sample is copied asynchronously at boot, like the SQLite one: wait
# until the managed connections route lists no sample still pending, then
# require that none is unavailable. A copy that failed also leaves nothing
# pending, so it fails here at once with the body, which names its reason, and
# the server log, which names the path.
SAMPLES_READY=false
for _ in $(seq 1 30); do
  MANAGED_BODY=$(curl -s -b "$WORK/cookies.txt" "$BASE/api/connections/managed")
  case "$MANAGED_BODY" in
    *'"pendingSeeds":[]'*) ;;
    *)
      sleep 1
      continue
      ;;
  esac
  case "$MANAGED_BODY" in
    *'"unavailableSamples":[]'*)
      SAMPLES_READY=true
      break
      ;;
  esac
  echo "FAIL: an embedded sample is unavailable: $MANAGED_BODY" >&2
  cat "$LOG" >&2
  exit 1
done
if [ "$SAMPLES_READY" != "true" ]; then
  echo "FAIL: the embedded samples were still pending after 30s: $MANAGED_BODY" >&2
  cat "$LOG" >&2
  exit 1
fi

SAMPLE_BODY=$(curl -s -b "$WORK/cookies.txt" -X POST "$BASE/api/db/query" -H "Content-Type: application/json" \
  -d '{"connectionId":"seed:libredb-embedded-sample","sql":"prefix users:"}')
check "embedded sample query returns seeded rows" "$SAMPLE_BODY" "Ada"

SQLITE_BODY=$(curl -s -b "$WORK/cookies.txt" -X POST "$BASE/api/db/query" -H "Content-Type: application/json" \
  -d "{\"connection\":{\"id\":\"engine-smoke\",\"type\":\"sqlite\",\"name\":\"engine-smoke\",\"database\":\"$WORK/smoke.db\"},\"sql\":\"SELECT 41+1 AS a\"}")
# The payload's second native module, inside the DuckDB provider package under
# providers/. sqlite above runs on node:sqlite, a builtin, so without this the
# DuckDB binding would only be asserted in prose - and the node26 tier is
# precisely where an ABI-bound addon would fail. A package whose build holds no
# addon for this platform answers its own sentence instead of a row.
DUCKDB_BODY=$(curl -s -b "$WORK/cookies.txt" -X POST "$BASE/api/db/query" -H "Content-Type: application/json" \
  -d "{\"connection\":{\"id\":\"engine-smoke-duckdb\",\"type\":\"duckdb\",\"name\":\"engine-smoke-duckdb\",\"database\":\"$WORK/smoke.duckdb\"},\"sql\":\"SELECT 41+1 AS a\"}")
# The third native module, db2-node (#786), inside the Db2 provider package
# under providers/, against a closed port: there is no Db2 server here, so the
# assertion is the failure class. A loaded driver gets as far as the socket and
# reports the refusal; a missing or unloadable addon never reaches it and
# surfaces as a module or binding error, or as the package's sentence for an
# addon its build does not hold, instead. The
# connection opts in to sending its password without TLS: without that the
# provider refuses it before any socket opens, and the refusal says nothing
# about whether the addon loaded.
DB2_BODY=$(curl -s -b "$WORK/cookies.txt" -X POST "$BASE/api/db/query" -H "Content-Type: application/json" \
  -d '{"connection":{"id":"engine-smoke-db2","type":"db2","name":"engine-smoke-db2","host":"127.0.0.1","port":1,"database":"TESTDB","user":"smoke","password":"smoke","allowInsecureAuth":true},"sql":"VALUES 1"}')
LAUNCHER_LOG=$(cat "$LOG")

check_absent "launcher prints no runtime warning" "$LAUNCHER_LOG" "STORAGE_PROVIDER=sqlite"
check "sqlite connection works via node:sqlite" "$SQLITE_BODY" '"a":42'
check "duckdb connection works via its provider package's addon" "$DUCKDB_BODY" '"a":42'
check_absent "the DuckDB provider package holds this platform's addon" "$DUCKDB_BODY" "is not in this build"
check "db2 connection reaches the network via db2-node" "$DB2_BODY" "Connection refused"
check_absent "db2-node resolves inside its provider package" "$DB2_BODY" "Cannot find module"
check_absent "db2-node loads its native addon" "$DB2_BODY" "Failed to load native binding"
check_absent "the Db2 provider package holds this platform's addon" "$DB2_BODY" "is not in this build"

kill "$SERVER_PID" 2>/dev/null || true
wait "$SERVER_PID" 2>/dev/null || true
SERVER_PID=""

# ------------------------------------------------------------------------------
# Server 2: STORAGE_PROVIDER=sqlite exercises the bundled better-sqlite3
# binding. On the node26 tier this is the assertion that carries the weight -
# the binding shipped inside a payload built on Node 24 has to load and serve
# writes on a different Node major.
# ------------------------------------------------------------------------------
LOG2="$WORK/studio-storage.log"
start_server "$LOG2" "$STORAGE_PORT" env "STORAGE_PROVIDER=sqlite" "STORAGE_SQLITE_PATH=$WORK/storage.db"
STORAGE_SERVER_PID=$!
wait_health "$STORAGE_BASE" "$LOG2"

# STORAGE_SQLITE_PATH=$WORK/storage.db makes $WORK this server's data
# directory, which holds no credentials file yet, so this boot generates
# FRESH credentials and prints its own banner. Without that variable it would
# share the first server's data directory and print no banner.
PASSWORD2=$(sed -n 's/^ Password: //p' "$LOG2" | head -1)
login "$STORAGE_BASE" "$PASSWORD2" "$WORK/cookies2.txt" >/dev/null
STORAGE_BODY=$(curl -s -b "$WORK/cookies2.txt" -X PUT "$STORAGE_BASE/api/storage/connections" \
  -H "Content-Type: application/json" -d '{"data":[]}')

check "server-side SQLite storage works" "$STORAGE_BODY" '"ok":true'

# This server names no engine, so it began with the list of distribution/first-engines.json.
check "a new server begins with its first list of engines" \
  "$(curl -s -b "$WORK/cookies2.txt" "$STORAGE_BASE/api/admin/engines")" '"running":{"source":"stored","version":1}'

if [ "$FAILURES" -gt 0 ]; then
  echo "==> engine-smoke FAILED (${FAILURES} assertion(s)) for tier ${TIER}" >&2
  exit 1
fi
echo "==> engine-smoke OK for tier ${TIER} on node $(node --version)"
