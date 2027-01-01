#!/usr/bin/env bash
# ==============================================================================
# Build the LibreDB Studio desktop macOS artifacts (issue #1008).
#
# The sibling of scripts/build-desktop-appimage.sh. The desktop shell
# (desktop/src-tauri, Tauri v2) is a thin native window that runs the SAME
# standalone server payload every other channel ships as a sidecar process. This
# script assembles the pieces the bundler needs and renames the result to the
# repo's release-asset convention:
#
#   desktop/src-tauri/payload/            <- standalone payload (server.js + .next)
#   desktop/src-tauri/bin/libredb-studio-node-<triple>
#                                         <- pinned, checksum-verified Node runtime
#   desktop/src-tauri/target/.../dmg/*.dmg
#     -> <out>/libredb-studio-desktop-<version>-macos-<arch>.dmg (+ .sha256)
#
# Signing and notarization are NOT done here. Tauri reads APPLE_* from the
# environment during `tauri build`; with none set it produces an unsigned bundle
# and says so. That is deliberate: a fork's pull request has no secrets and must
# still build something rather than fail (the pattern release CI already uses).
#
# Usage: scripts/build-desktop-dmg.sh <output-dir> [options]
#
#   --payload <tarball>  reuse an existing standalone tarball
#                        (libredb-studio-standalone-<version>-darwin-<arch>.tar.gz)
#                        instead of building one. This is what release CI does:
#                        the tarball is already built by the `build` job.
#   --smoke              after bundling, mount the .dmg and boot the payload's
#                        server from inside the mounted .app with the bundled
#                        node, requiring GET /api/db/health to return 200.
#                        Display-free, so it runs on any macOS runner.
#   --keep-stage         do not delete payload/ and bin/ afterwards (local dev:
#                        makes `bunx tauri dev` runnable straight after).
#   --require-signed     refuse to finish unless the bundle is signed, notarized
#                        and stapled, and its team identifier is the one
#                        APPLE_TEAM_ID names. Release CI passes this: without it
#                        a run whose secrets went missing would build an unsigned
#                        .dmg, attest it and upload it to the release, and the
#                        user who downloaded it would be told the app is damaged.
#                        A missing certificate must fail loudly, not ship.
#
# Requirements: bun, node, cargo (Rust >= 1.88) and Xcode command line tools.
# ==============================================================================

set -euo pipefail

# Prebuilt Tauri CLI (npm), pinned. Matches the tauri crate minor in
# desktop/src-tauri/Cargo.toml and the Linux script - bump all three together.
TAURI_CLI_VERSION="2.11.4"

# Name the bundled Node sidecar ships under. Must match `externalBin` in
# desktop/src-tauri/tauri.conf.json and NODE_BIN in
# desktop/src-tauri/src/layout.rs. The name is namespaced for a Linux dpkg
# reason (issue #241); it costs nothing here and one name across platforms is
# one thing to remember.
NODE_BIN="libredb-studio-node"

if [ $# -lt 1 ]; then
  echo "Usage: $0 <output-dir> [--payload <tarball>] [--smoke] [--keep-stage] [--require-signed]" >&2
  exit 1
fi

OUT_DIR="$1"
shift
PAYLOAD_TARBALL=""
RUN_SMOKE=false
KEEP_STAGE=false
REQUIRE_SIGNED=false
while [ $# -gt 0 ]; do
  case "$1" in
    --require-signed)
      REQUIRE_SIGNED=true
      shift
      ;;
    --payload)
      PAYLOAD_TARBALL="${2:-}"
      if [ -z "$PAYLOAD_TARBALL" ]; then
        echo "--payload needs a tarball path" >&2
        exit 1
      fi
      shift 2
      ;;
    --smoke)
      RUN_SMOKE=true
      shift
      ;;
    --keep-stage)
      KEEP_STAGE=true
      shift
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

if [ "$(uname -s)" != "Darwin" ]; then
  echo "This script builds the macOS bundle and must run on macOS (found $(uname -s))" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
OUT_DIR=$(cd "$OUT_DIR" && pwd)
if [ -n "$PAYLOAD_TARBALL" ]; then
  PAYLOAD_TARBALL=$(cd "$(dirname "$PAYLOAD_TARBALL")" && pwd)/$(basename "$PAYLOAD_TARBALL")
fi

ROOT_DIR=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT_DIR"

TAURI_DIR="$ROOT_DIR/desktop/src-tauri"
STAGE_PAYLOAD="$TAURI_DIR/payload"
STAGE_BIN="$TAURI_DIR/bin"

VERSION=$(node -p "require('./package.json').version")

case "$(uname -m)" in
  x86_64)
    ARCH=x64
    TRIPLE=x86_64-apple-darwin
    ;;
  arm64)
    ARCH=arm64
    TRIPLE=aarch64-apple-darwin
    ;;
  *)
    echo "Unsupported architecture '$(uname -m)' (expected x86_64 or arm64)" >&2
    exit 1
    ;;
esac

# Built natively per architecture, never cross-compiled: the payload carries
# native addons for one arch and the bundled node is that arch's binary, so a
# cross build would produce a .dmg that cannot run its own sidecar.
ASSET="libredb-studio-desktop-${VERSION}-macos-${ARCH}.dmg"

WORK_DIR=$(mktemp -d)
SERVER_PID=""
MOUNT_POINT=""
cleanup() {
  if [ -n "$SERVER_PID" ]; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  if [ -n "$MOUNT_POINT" ] && [ -d "$MOUNT_POINT" ]; then
    hdiutil detach "$MOUNT_POINT" -quiet 2>/dev/null || true
  fi
  rm -rf "$WORK_DIR"
  if [ "$KEEP_STAGE" != "true" ]; then
    rm -rf "$STAGE_PAYLOAD" "$STAGE_BIN"
  fi
}
trap cleanup EXIT

# ------------------------------------------------------------------------------
# 1. Payload: reuse the release tarball when given, otherwise build one.
# ------------------------------------------------------------------------------
if [ -z "$PAYLOAD_TARBALL" ]; then
  echo "==> Building the standalone payload (no --payload given)"
  "$ROOT_DIR/scripts/build-standalone-payload.sh" "$WORK_DIR/dist"
  PAYLOAD_TARBALL="$WORK_DIR/dist/libredb-studio-standalone-${VERSION}-darwin-${ARCH}.tar.gz"
fi
if [ ! -f "$PAYLOAD_TARBALL" ]; then
  echo "Payload tarball not found: $PAYLOAD_TARBALL" >&2
  exit 1
fi

echo "==> Staging payload from $(basename "$PAYLOAD_TARBALL")"
rm -rf "$STAGE_PAYLOAD"
mkdir -p "$STAGE_PAYLOAD"
tar -xzf "$PAYLOAD_TARBALL" -C "$STAGE_PAYLOAD" --strip-components=1
for required in server.js .next/BUILD_ID; do
  if [ ! -e "$STAGE_PAYLOAD/$required" ]; then
    echo "Staged payload is incomplete: $required is missing" >&2
    exit 1
  fi
done

# The bundled providers directory pins every file's digest in its lock, so the
# bundle writes its OWN directory for this target rather than shipping the
# tarball's: the step requires every file each package's manifest declares for
# darwin-<arch>, so a package missing its native file fails the build here
# rather than leaving its engine dead in the bundle. Needs the repository's
# dependencies installed. The Linux script does the same for glibc.
DARWIN_PROVIDERS_DIR="$WORK_DIR/providers"
mkdir "$DARWIN_PROVIDERS_DIR"
bun scripts/bundled-providers.ts --out "$DARWIN_PROVIDERS_DIR" --native-target "darwin-${ARCH}"
rm -rf "$STAGE_PAYLOAD/providers"
mv "$DARWIN_PROVIDERS_DIR" "$STAGE_PAYLOAD/providers"

# better-sqlite3 13 is N-API and ships a prebuild for EVERY platform in the one
# package. Codesign walks every Mach-O in the bundle and notarization rejects an
# unsigned one, so a linux/win32 prebuild that can never load here would have to
# be signed anyway - and each is dead weight in a user's download. Keep the one
# this bundle can load.
BETTER_SQLITE3_PREBUILDS="$STAGE_PAYLOAD/node_modules/better-sqlite3/prebuilds"
if [ -d "$BETTER_SQLITE3_PREBUILDS" ]; then
  find "$BETTER_SQLITE3_PREBUILDS" -maxdepth 1 -type f -name '*.node' \
    ! -name "darwin-${ARCH}.node" -delete
  if [ ! -f "$BETTER_SQLITE3_PREBUILDS/darwin-${ARCH}.node" ]; then
    echo "better-sqlite3 ships no darwin-${ARCH} prebuild - the bundle would have no SQLite storage" >&2
    exit 1
  fi
fi

# Turbopack resolves the externalized database drivers (pg, ssh2,
# better-sqlite3) through hashed SYMLINKS under .next/node_modules, and Tauri's
# resource copy silently drops symlinks: the directory is simply absent from the
# bundle and every request dies with "Failed to load external module
# ssh2-<hash>". Copy them in as real directories before bundling. This is a
# payload property, not a Linux one - the second glob covers a SCOPED external,
# whose hashed entry lands one level down.
for link in "$STAGE_PAYLOAD"/.next/node_modules/* "$STAGE_PAYLOAD"/.next/node_modules/@*/*; do
  [ -L "$link" ] || continue
  target=$(cd "$(dirname "$link")" && cd "$(readlink "$link")" && pwd)
  if [ ! -d "$target" ]; then
    echo "Staged payload has a dangling symlink: $link -> $target" >&2
    exit 1
  fi
  rm "$link"
  cp -R "$target" "$link"
done

# ------------------------------------------------------------------------------
# 2. Sidecar runtime: the same pinned, checksum-verified Node the other desktop
#    bundles carry. Tauri's externalBin wants the target triple suffix and
#    strips it again when it installs the file into Contents/MacOS.
# ------------------------------------------------------------------------------
echo "==> Bundling the pinned Node runtime as bin/${NODE_BIN}-${TRIPLE}"
rm -rf "$STAGE_BIN"
mkdir -p "$STAGE_BIN"
"$ROOT_DIR/packaging/macos/fetch-node.sh" "$WORK_DIR" "$ARCH"
install -m 0755 "$WORK_DIR/node/bin/node" "$STAGE_BIN/${NODE_BIN}-${TRIPLE}"

# ------------------------------------------------------------------------------
# 3. Bundle. `--bundles app,dmg` rather than the config's `targets`, which stays
#    the Linux pair: one list cannot serve both hosts, and the flag is what the
#    Linux script already uses.
# ------------------------------------------------------------------------------
if [ -n "${APPLE_SIGNING_IDENTITY:-}" ]; then
  echo "==> Bundling signed as '${APPLE_SIGNING_IDENTITY}' (tauri-cli ${TAURI_CLI_VERSION}, ${TRIPLE})"
else
  echo "==> Bundling UNSIGNED - no APPLE_SIGNING_IDENTITY in the environment (tauri-cli ${TAURI_CLI_VERSION}, ${TRIPLE})"
  echo "    An unsigned bundle is for a build check only: Gatekeeper refuses it on any other machine."
fi
# Resources are copied next to the built binary and that copy is never pruned,
# so a file removed from payload/ would survive into the next bundle. Start clean.
rm -rf "$TAURI_DIR/target/release/bundle"
(cd "$TAURI_DIR" && bunx "@tauri-apps/cli@${TAURI_CLI_VERSION}" build --bundles app,dmg)

DMG_DIR="$TAURI_DIR/target/release/bundle/dmg"
BUILT=$(find "$DMG_DIR" -maxdepth 1 -name '*.dmg' -print -quit)
if [ -z "$BUILT" ]; then
  echo "No .dmg was produced in $DMG_DIR" >&2
  exit 1
fi

# ------------------------------------------------------------------------------
# 3a. Signing gate. The build above produces a bundle whether or not a
#     certificate was available, which is what lets a fork's pull request build
#     at all. A RELEASE must not inherit that leniency: an unsigned .dmg is not a
#     lesser artifact, it is one macOS refuses to open, and attaching it to a
#     release would hand the user a download that says the app is damaged. So
#     release CI passes --require-signed and this refuses to go on.
#
#     Signed is not enough on its own: an app signed but never notarized still
#     trips Gatekeeper on a downloaded file, and a notarized one whose ticket was
#     not stapled needs the user to be online. Each of the three is checked, and
#     so is the team - a bundle signed by some other certificate on the machine
#     would otherwise pass.
# ------------------------------------------------------------------------------
APP_BUILT="$TAURI_DIR/target/release/bundle/macos/libredb-studio-desktop.app"
if [ "$REQUIRE_SIGNED" = "true" ]; then
  echo "==> Signing gate: --require-signed was passed, verifying the bundle"
  if [ ! -d "$APP_BUILT" ]; then
    echo "Signing gate FAILED: no .app at $APP_BUILT to verify" >&2
    exit 1
  fi
  if ! codesign --verify --deep --strict --verbose=2 "$APP_BUILT" 2>&1; then
    echo "Signing gate FAILED: the bundle is not validly signed." >&2
    echo "Set APPLE_CERTIFICATE, APPLE_CERTIFICATE_PASSWORD and APPLE_SIGNING_IDENTITY." >&2
    exit 1
  fi
  SIGNED_TEAM=$(codesign -dvv "$APP_BUILT" 2>&1 | sed -n 's/^TeamIdentifier=//p' | head -1)
  if [ -n "${APPLE_TEAM_ID:-}" ] && [ "$SIGNED_TEAM" != "$APPLE_TEAM_ID" ]; then
    echo "Signing gate FAILED: signed by team '$SIGNED_TEAM', expected '$APPLE_TEAM_ID'." >&2
    exit 1
  fi
  # Gatekeeper's own verdict, which is what the user's machine will reach.
  if ! spctl --assess --type execute --verbose=2 "$APP_BUILT" 2>&1; then
    echo "Signing gate FAILED: Gatekeeper rejects the bundle (not notarized, or rejected)." >&2
    exit 1
  fi
  if ! xcrun stapler validate "$BUILT" 2>&1; then
    echo "Signing gate FAILED: the .dmg carries no stapled notarization ticket." >&2
    echo "Without it the first launch needs the user to be online and Apple to answer." >&2
    exit 1
  fi
  echo "==> Signing gate: signed by team $SIGNED_TEAM, notarized, stapled"
fi

install -m 0644 "$BUILT" "$OUT_DIR/$ASSET"
(cd "$OUT_DIR" && shasum -a 256 "$ASSET" > "${ASSET}.sha256")
echo "==> Wrote $OUT_DIR/$ASSET ($(du -h "$OUT_DIR/$ASSET" | cut -f1))"

# ------------------------------------------------------------------------------
# 4. Smoke: mount the shipped .dmg and boot the bundled payload with the bundled
#    node from inside the mounted .app. The artifact is what ships, so the test
#    reads the artifact - not the tree the bundler built it from. Display-free.
# ------------------------------------------------------------------------------
if [ "$RUN_SMOKE" = "true" ]; then
  echo "==> Smoke: mounting $ASSET"
  MOUNT_POINT="$WORK_DIR/mnt"
  mkdir -p "$MOUNT_POINT"
  # -nobrowse keeps it out of Finder, -noautoopen stops a window opening on a
  # developer's machine, -readonly is what the image already is.
  hdiutil attach "$OUT_DIR/$ASSET" -mountpoint "$MOUNT_POINT" -nobrowse -noautoopen -readonly -quiet

  APP_DIR=$(find "$MOUNT_POINT" -maxdepth 1 -name '*.app' -print -quit)
  if [ -z "$APP_DIR" ]; then
    echo "Smoke test FAILED: the .dmg holds no .app" >&2
    ls -la "$MOUNT_POINT" >&2
    exit 1
  fi
  echo "==> Smoke: app at $(basename "$APP_DIR")"

  # A .dmg that does not offer /Applications leaves the user dragging the app
  # wherever they happen to be, which is the one thing the window exists for.
  if [ ! -e "$MOUNT_POINT/Applications" ]; then
    echo "Smoke test FAILED: the .dmg has no /Applications link to drag onto" >&2
    exit 1
  fi
  echo "==> Smoke: the /Applications drop target is present"

  APP_NODE="$APP_DIR/Contents/MacOS/$NODE_BIN"
  APP_PAYLOAD="$APP_DIR/Contents/Resources/payload"
  if [ ! -x "$APP_NODE" ] || [ ! -d "$APP_PAYLOAD" ]; then
    echo "Smoke test FAILED: the bundle is missing the node sidecar or the payload" >&2
    ls -la "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources" >&2 || true
    exit 1
  fi
  echo "==> Smoke: node at Contents/MacOS/$NODE_BIN, payload at Contents/Resources/payload"

  # The same four the Linux smoke requires. `.next` is a dotfile, so a resource
  # copy that drops hidden entries leaves the server unable to boot;
  # `.next/node_modules` holds the externalized drivers and is absent when the
  # symlink materialization above regresses.
  for required in server.js .next/BUILD_ID .next/node_modules providers/providers.lock.json; do
    if [ ! -e "$APP_PAYLOAD/$required" ]; then
      echo "Smoke test FAILED: bundled payload is missing $required" >&2
      exit 1
    fi
  done

  # The bundled node must be THIS machine's architecture, or the sidecar cannot
  # start for the user even though every file is present.
  if ! file -b "$APP_NODE" | grep -q "$(uname -m)"; then
    echo "Smoke test FAILED: the bundled node is not $(uname -m):" >&2
    file -b "$APP_NODE" >&2
    exit 1
  fi
  echo "==> Smoke: the bundled node is $(uname -m)"

  # Signed or not, say which - a reader of the log should never have to guess
  # whether the artifact they are looking at would open on a user's Mac.
  if codesign -dv "$APP_DIR" 2>&1 | grep -q '^Authority='; then
    echo "==> Smoke: signed by $(codesign -dv "$APP_DIR" 2>&1 | sed -n 's/^Authority=//p' | head -1)"
  else
    echo "==> Smoke: UNSIGNED bundle (Gatekeeper would refuse it on another Mac)"
  fi

  STORAGE_DIR="$WORK_DIR/storage"
  mkdir -p "$STORAGE_DIR"
  PORT=$(((RANDOM % 20000) + 20001))
  echo "==> Smoke: booting the bundled server on port $PORT"
  # The smoke server is the payload's own code - hundreds of npm packages - and
  # it runs in this job, where the Apple secrets and the job's GITHUB_TOKEN are
  # in the environment. Nothing in a server boot needs any of them.
  #
  # `env -i` and an ALLOW list, not a deny list: naming the secrets to remove
  # only works until someone adds the next one, and the job also carries ACTIONS_*
  # and whatever a future step exports. Starting from nothing means a variable
  # reaches the server only because this line says so.
  #
  # HOME points into the work directory rather than the real one: a boot that
  # writes into a dotfile should touch something this run deletes, not the
  # builder's home.
  SMOKE_HOME="$WORK_DIR/home"
  mkdir -p "$SMOKE_HOME"
  (
    cd "$APP_PAYLOAD" && exec env -i \
      PATH="/usr/bin:/bin:/usr/sbin:/sbin" \
      HOME="$SMOKE_HOME" \
      TMPDIR="$WORK_DIR" \
      LANG="${LANG:-en_US.UTF-8}" \
      NODE_ENV=production \
      NEXT_TELEMETRY_DISABLED=1 \
      HOSTNAME=127.0.0.1 \
      PORT="$PORT" \
      STORAGE_PROVIDER=sqlite \
      STORAGE_SQLITE_PATH="$STORAGE_DIR/libredb-storage.db" \
      LIBREDB_BUNDLED_PROVIDERS_DIR="$APP_PAYLOAD/providers" \
      "$APP_NODE" server.js
  ) > "$WORK_DIR/server.log" 2>&1 &
  SERVER_PID=$!

  HEALTHY=false
  for _ in $(seq 1 30); do
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
      break
    fi
    CODE=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${PORT}/api/db/health" || true)
    if [ "$CODE" = "200" ]; then
      HEALTHY=true
      break
    fi
    sleep 1
  done
  if [ "$HEALTHY" != "true" ]; then
    echo "Smoke test FAILED: /api/db/health did not return 200 within 30s" >&2
    echo "---- server.log ----" >&2
    cat "$WORK_DIR/server.log" >&2 || true
    exit 1
  fi
  echo "==> Smoke: /api/db/health returned 200"

  # The desktop shell relies on this file for the auth handoff (no password
  # prompt for a local instance), so the bundle must be able to produce it.
  if [ ! -f "$STORAGE_DIR/auth-bootstrap.json" ]; then
    echo "Smoke test FAILED: zero-config bootstrap did not write auth-bootstrap.json" >&2
    cat "$WORK_DIR/server.log" >&2 || true
    exit 1
  fi
  echo "==> Smoke: auth-bootstrap.json written (desktop auth handoff can read it)"

  # Both built-in samples are copied asynchronously after boot. Waiting for them
  # is what proves the bundled providers directory - which carries both samples'
  # assets - is where the shell points the server.
  SAMPLE_SEEDED=false
  for _ in $(seq 1 30); do
    if [ -f "$STORAGE_DIR/sample-employees.db" ] && [ -f "$STORAGE_DIR/sample.libredb" ]; then
      SAMPLE_SEEDED=true
      break
    fi
    sleep 1
  done
  if [ "$SAMPLE_SEEDED" != "true" ]; then
    echo "Smoke test FAILED: the built-in samples were not both copied within 30s" >&2
    echo "---- server.log ----" >&2
    cat "$WORK_DIR/server.log" >&2 || true
    exit 1
  fi
  echo "==> Smoke: both built-in samples copied"
fi

echo "==> Done: $OUT_DIR/$ASSET"
