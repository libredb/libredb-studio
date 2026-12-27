#!/bin/sh
# ==============================================================================
# Launcher for the libredb-studio snap daemon (issue #113).
#
# snap.yaml command lines do not expand environment variables in arguments,
# so this script execs the bundled private Node runtime against the payload
# server.js. server.js chdirs to the payload directory itself; the zero-config
# first run generates missing auth secrets next to the storage database and
# logs the admin password once (snap logs libredb-studio).
#
# The defaults live here, not in the app's environment block in snapcraft.yaml
# (issue #807): snap-exec applies that block over the caller's environment, so
# a key set there can never be overridden by the systemd drop-in the docs
# recommend. A default here applies only when the operator set nothing.
# NEXT_MANUAL_SIG_HANDLE=true gives Studio's shutdown handler the exit, since
# the runtime is the bundled Node.js (docs/DISTRIBUTION.md, "Stopping the
# server").
# GLIBC_TUNABLES=glibc.malloc.mmap_threshold=131072 fixes glibc's mmap
# threshold at its own initial 128 KiB (mallopt(3), M_MMAP_THRESHOLD), which
# switches off the dynamic raise under which large blocks freed during
# start-up stay resident, so the server's idle memory is lower and steadier.
# NODE_OPTIONS starts with --max-semi-space-size=8, which caps V8's young
# generation that V8 otherwise grows to 64 MB or more at start-up and after
# bursts of requests and keeps resident (#3532); an operator's own value from
# the drop-in follows it, so theirs still decides (the last value wins).
# LIBREDB_BUNDLED_PROVIDERS_DIR is not a default: it is always set to the
# payload's providers directory (docs/DISTRIBUTION.md, "Bundled providers
# directory"), and a value from the systemd drop-in or the caller, the empty
# one included, is refused by one sentence, exit 1, before a server starts.
# ==============================================================================
set -eu

if [ -n "${LIBREDB_BUNDLED_PROVIDERS_DIR+set}" ]; then
  echo 'libredb-studio: LIBREDB_BUNDLED_PROVIDERS_DIR is set in the environment this launcher runs in, and only Studio sets it: this launcher sets it to the providers directory of its payload, so unset it (docs/DISTRIBUTION.md#bundled-providers-directory).' >&2
  exit 1
fi
LIBREDB_BUNDLED_PROVIDERS_DIR="$SNAP/providers"

: "${NODE_ENV:=production}"
: "${NEXT_TELEMETRY_DISABLED:=1}"
: "${STORAGE_PROVIDER:=sqlite}"
: "${STORAGE_SQLITE_PATH:=$SNAP_DATA/libredb-storage.db}"
# The agent's run history lies beside the storage database: the server's own
# default, .workflow-data, would resolve inside the read-only snap, and the agent
# would stay off (docs/AGENT.md, LEDGER_UNAVAILABLE).
: "${WORKFLOW_LOCAL_DATA_DIR:=$(dirname -- "$STORAGE_SQLITE_PATH")/workflow-data}"
: "${PORT:=3000}"
# No colon, on purpose: an empty value from the drop-in is the operator's choice
# of Next.js's handler and is kept; only an absent one becomes true.
: "${NEXT_MANUAL_SIG_HANDLE=true}"
# No colon here either: an empty GLIBC_TUNABLES from the drop-in is kept as the
# operator gave it; only an absent one gets glibc's own initial threshold.
: "${GLIBC_TUNABLES=glibc.malloc.mmap_threshold=131072}"
NODE_OPTIONS="--max-semi-space-size=8${NODE_OPTIONS:+ $NODE_OPTIONS}"

# Local-first bind, as in the .deb/.rpm wrapper (issue #134): under systemd
# HOSTNAME is the operator's drop-in value or loopback. A direct `snap run` must
# not bind to an inherited HOSTNAME such as a Docker container ID, so it takes
# LIBREDB_BIND or loopback instead. INVOCATION_ID alone names no unit, since a
# terminal can hand on the one of its desktop session; SYSTEMD_EXEC_PID is the
# process the unit started (packaging/linux/libredb-studio says more).
started_by_unit=
if [ -n "${INVOCATION_ID:-}" ]; then
  case "${SYSTEMD_EXEC_PID:-$$}" in "$$" | "$PPID") started_by_unit=1 ;; esac
fi
if [ -n "$started_by_unit" ]; then
  : "${HOSTNAME:=127.0.0.1}"
else
  HOSTNAME="${LIBREDB_BIND:-127.0.0.1}"
fi

export NODE_ENV NEXT_TELEMETRY_DISABLED STORAGE_PROVIDER STORAGE_SQLITE_PATH WORKFLOW_LOCAL_DATA_DIR PORT HOSTNAME NEXT_MANUAL_SIG_HANDLE GLIBC_TUNABLES NODE_OPTIONS LIBREDB_BUNDLED_PROVIDERS_DIR

exec "$SNAP/node/bin/node" "$SNAP/server.js"
