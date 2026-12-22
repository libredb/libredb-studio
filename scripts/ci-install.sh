#!/usr/bin/env bash
#
# `bun install --frozen-lockfile` with a retry, for every CI job, followed in
# the same attempt by the bundled provider set's install
# (`bun run bundled:install`, distribution/bundled/), which Studio's tests,
# guards and builds read the bundled packages from. An attempt fails when
# either install fails, and the next attempt runs both again.
#
# bun has no retry of its own, so a single failed package download fails the
# whole step: "error: Fail extracting tarball for <package>". On 2026-07-29 that
# took out three runs in one day - two CI runs and, worse, the npm publish of
# release 0.9.61, which left the release published while npm sat on the previous
# version. Nothing about it was reproducible or code-related; the same commit
# passed on a re-run.
#
# Every attempt is logged, so a registry that is degrading rather than broken
# shows up as warnings instead of hiding behind a green step. Tuning knobs exist
# for the unit tests (tests/unit/ci-install.test.ts), not for callers.
set -uo pipefail

attempts=${CI_INSTALL_ATTEMPTS:-3}
backoff=${CI_INSTALL_BACKOFF_SECONDS:-10}

# The Bun on PATH must be the one package.json's `packageManager` pins.
# oven-sh/setup-bun reads that pin through `bun-version-file`, but a file it
# cannot read is only a warning there, after which it installs the latest Bun;
# this check turns that drift into a failed step, before any install and with
# no retry, since no retry can change which Bun is on PATH.
# tests/unit/bun-version-pin.test.ts holds the workflows' side statically.
manifest="${GITHUB_WORKSPACE:-$PWD}/package.json"
if [ ! -f "$manifest" ]; then
  echo "::error::no package.json at ${manifest}"
  exit 1
fi
pinned=$(sed -n 's/^[[:space:]]*"packageManager":[[:space:]]*"bun@\([^"]*\)".*/\1/p' "$manifest")
if [ -z "$pinned" ]; then
  echo "::error::${manifest} has no \"packageManager\": \"bun@<version>\" pin"
  exit 1
fi
# tr: on windows-latest bun.exe is a Windows program run from Git Bash, and a
# carriage return at the end of its line would fail the comparison below.
if ! found=$(bun --version | tr -d '\r'); then
  echo "::error::bun --version failed; no runnable bun is on PATH"
  exit 1
fi
if [ "$found" != "$pinned" ]; then
  echo "::error::bun ${found} is on PATH but package.json pins ${pinned}"
  exit 1
fi

# Each message names the install that failed, the root's or the bundled set's.
attempt=1
failed=""
while [ "$attempt" -le "$attempts" ]; do
  if ! bun install --frozen-lockfile; then
    failed="bun install --frozen-lockfile"
  elif ! bun run bundled:install; then
    failed="bun run bundled:install"
  else
    exit 0
  fi
  if [ "$attempt" -lt "$attempts" ]; then
    delay=$((backoff * attempt))
    echo "::warning::${failed} failed (attempt ${attempt}/${attempts}); retrying in ${delay}s"
    sleep "$delay"
  fi
  attempt=$((attempt + 1))
done

echo "::error::${failed} failed after ${attempts} attempts - see the attempt logs above"
exit 1
