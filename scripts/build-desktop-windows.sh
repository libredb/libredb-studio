#!/usr/bin/env bash
# ==============================================================================
# Build the LibreDB Studio desktop Windows installer (issue #1008 follow-up).
#
# The sibling of scripts/build-desktop-dmg.sh and
# scripts/build-desktop-appimage.sh. The desktop shell (desktop/src-tauri,
# Tauri v2) is a thin native window that runs the SAME standalone server
# payload every other channel ships as a sidecar process. This script
# assembles the pieces the bundler needs and renames the result to the repo's
# release-asset convention:
#
#   desktop/src-tauri/payload/            <- standalone payload (server.js + .next)
#   desktop/src-tauri/bin/libredb-studio-node-<triple>.exe
#                                         <- pinned, checksum-verified Node runtime
#   desktop/src-tauri/target/.../nsis/*-setup.exe
#     -> <out>/libredb-studio-desktop-<version>-windows-x64-setup.exe (+ .sha256)
#
# The window itself uses WebView2, which Windows 10 and 11 already carry; the
# installer's bootstrapper only runs where it is missing. Nothing else is
# downloaded at install time: the server payload and its Node runtime are in
# the installer.
#
# Signing is NOT done here. Windows code signing needs a certificate this
# project does not have yet, so the installer ships unsigned and SmartScreen
# warns on first run. --require-signed exists for the day a certificate does:
# it refuses to finish unless the installer carries a valid Authenticode
# signature, so a release whose certificate went missing fails loudly rather
# than shipping an unsigned .exe that users are told to distrust.
#
# Usage: scripts/build-desktop-windows.sh <output-dir> [options]
#
#   --payload <zip>   reuse an existing standalone zip
#                     (libredb-studio-standalone-<version>-win32-x64.zip)
#                     instead of building one. This is what release CI does:
#                     the zip is already built by the windows-package job.
#   --smoke           after bundling, install the built .exe silently into a
#                     temporary directory and boot the payload's server from
#                     inside the INSTALLED tree with the bundled node,
#                     requiring GET /api/db/health to return 200. Display-free.
#   --keep-stage      do not delete payload/ and bin/ afterwards (local dev).
#   --require-signed  refuse to finish unless the installer is validly signed.
#
# Runs in Git Bash on windows-latest. Requirements: bun, node, cargo
# (Rust >= 1.88) and the MSVC build tools the runner image carries.
# ==============================================================================

set -euo pipefail

# Prebuilt Tauri CLI (npm), pinned. Matches the tauri crate minor in
# desktop/src-tauri/Cargo.toml and the other two desktop scripts - bump all
# together.
TAURI_CLI_VERSION="2.11.4"

# Name the bundled Node sidecar ships under. Must match `externalBin` in
# desktop/src-tauri/tauri.conf.json and NODE_BIN in
# desktop/src-tauri/src/layout.rs.
NODE_BIN="libredb-studio-node"

if [ $# -lt 1 ]; then
  echo "Usage: $0 <output-dir> [--payload <zip>] [--smoke] [--keep-stage] [--require-signed]" >&2
  exit 1
fi

OUT_DIR="$1"
shift
PAYLOAD_ZIP=""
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
      PAYLOAD_ZIP="${2:-}"
      if [ -z "$PAYLOAD_ZIP" ]; then
        echo "--payload needs a zip path" >&2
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

case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*) ;;
  *)
    echo "This script builds the Windows installer and must run on Windows (found $(uname -s))" >&2
    exit 1
    ;;
esac

# Git Bash's own tar is GNU tar, which cannot read a zip. Address the System32
# bsdtar absolutely; env-var casing differs between shells.
WINTAR="${SYSTEMROOT:-${SystemRoot:-C:\\Windows}}/System32/tar.exe"
if [ ! -x "$WINTAR" ]; then
  echo "The System32 bsdtar was not found at $WINTAR - cannot read the payload zip" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
OUT_DIR=$(cd "$OUT_DIR" && pwd)
if [ -n "$PAYLOAD_ZIP" ]; then
  PAYLOAD_ZIP=$(cd "$(dirname "$PAYLOAD_ZIP")" && pwd)/$(basename "$PAYLOAD_ZIP")
fi

ROOT_DIR=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT_DIR"

TAURI_DIR="$ROOT_DIR/desktop/src-tauri"
STAGE_PAYLOAD="$TAURI_DIR/payload"
STAGE_BIN="$TAURI_DIR/bin"

VERSION=$(node -p "require('./package.json').version")

# windows-latest is x64 and the payload carries x64 native addons, so there is
# one architecture here rather than the pair macOS builds.
ARCH=x64
TRIPLE=x86_64-pc-windows-msvc
ASSET="libredb-studio-desktop-${VERSION}-windows-${ARCH}-setup.exe"

# The registry the NSIS template writes for a current-user install. The first
# is what Add/Remove Programs reads and the uninstaller always deletes; the
# second is the saved install location, which a SILENT uninstall leaves behind
# (the template removes it only when the user ticks "delete app data").
UNINSTALL_KEY='HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\libredb-studio-desktop'
SAVED_LOCATION_KEY='HKCU\Software\LibreDB\libredb-studio-desktop'

WORK_DIR=$(mktemp -d)
SERVER_PID=""
INSTALLED_DIR=""
cleanup() {
  if [ -n "$SERVER_PID" ]; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  # The smoke really installs the app, so it really has to uninstall it.
  # A silent install writes the per-user uninstall key and the saved install
  # location, and deleting the directory without uninstalling would leave a
  # developer's machine pointing at a path this script is about to remove -
  # the next plain install would then restore it as its target.
  # `_?=` keeps the uninstaller in place so it runs synchronously rather than
  # relaunching itself from the temporary directory and returning at once.
  if [ -n "$INSTALLED_DIR" ] && [ -f "$INSTALLED_DIR/uninstall.exe" ]; then
    # The short (8.3) form for the same reason /D= uses it: NSIS needs `_?=`
    # unquoted and last, and the MSYS runtime quotes an argument with a space.
    MSYS2_ARG_CONV_EXCL='*' "$INSTALLED_DIR/uninstall.exe" /S "_?=$(cygpath -w -s "$INSTALLED_DIR")" || true
    # A silent uninstall leaves the saved install location behind - the
    # template removes it only when the user ticks "delete app data", and a
    # silent run ticks nothing. Left there, it points at a directory this
    # script is about to delete, and the next plain install would restore it
    # as its target.
    # MSYS2_ARG_CONV_EXCL for the same reason the install needs it: Git Bash
    # would rewrite /f into a path, reg.exe would reject the command line, and
    # the redirection below would hide it.
    MSYS2_ARG_CONV_EXCL='*' reg.exe delete "$SAVED_LOCATION_KEY" /f >/dev/null 2>&1 || true
  fi
  rm -rf "$WORK_DIR"
  if [ "$KEEP_STAGE" != "true" ]; then
    rm -rf "$STAGE_PAYLOAD" "$STAGE_BIN"
  fi
}
trap cleanup EXIT

# ------------------------------------------------------------------------------
# 1. Payload: reuse the release zip when given, otherwise build one.
# ------------------------------------------------------------------------------
if [ -z "$PAYLOAD_ZIP" ]; then
  echo "==> Building the standalone payload (no --payload given)"
  "$ROOT_DIR/scripts/build-standalone-payload.sh" "$WORK_DIR/dist"
  PAYLOAD_ZIP="$WORK_DIR/dist/libredb-studio-standalone-${VERSION}-win32-${ARCH}.zip"
fi
if [ ! -f "$PAYLOAD_ZIP" ]; then
  echo "Payload zip not found: $PAYLOAD_ZIP" >&2
  exit 1
fi

echo "==> Staging payload from $(basename "$PAYLOAD_ZIP")"
rm -rf "$STAGE_PAYLOAD"
mkdir -p "$STAGE_PAYLOAD"
# The zip holds the payload at its root (pack-standalone-zip.sh packs the
# staging directory's contents), unlike the POSIX tarballs' one wrapper level.
"$WINTAR" -xf "$PAYLOAD_ZIP" -C "$STAGE_PAYLOAD"
if [ ! -f "$STAGE_PAYLOAD/server.js" ] && [ -d "$STAGE_PAYLOAD/libredb-studio-standalone-${VERSION}-win32-${ARCH}" ]; then
  # A zip packed with a wrapper directory: flatten it rather than fail, so the
  # script keeps working if the packer's layout changes. `dotglob` for the
  # length of the move: `.next` is the payload's largest directory and a plain
  # glob would leave it behind, failing the very check this branch exists to
  # avoid.
  WRAPPER="$STAGE_PAYLOAD/libredb-studio-standalone-${VERSION}-win32-${ARCH}"
  (
    shopt -s dotglob
    mv "$WRAPPER"/* "$STAGE_PAYLOAD/"
  )
  rmdir "$WRAPPER"
fi
for required in server.js .next/BUILD_ID; do
  if [ ! -e "$STAGE_PAYLOAD/$required" ]; then
    echo "Staged payload is incomplete: $required is missing" >&2
    exit 1
  fi
done

# The release zip carries the Go launcher and its own node/ copy, neither of
# which the desktop bundle uses: the shell starts the payload itself with the
# sidecar Tauri installs. Dropping them keeps the installer from shipping a
# second Node runtime.
rm -f "$STAGE_PAYLOAD/libredb-studio.exe"
rm -rf "$STAGE_PAYLOAD/node"

# The bundled providers directory pins every file's digest in its lock, so the
# bundle writes its OWN directory for this target rather than shipping the
# zip's: the step requires every file each package's manifest declares for
# win32-x64, so a package missing its native file fails the build here rather
# than leaving its engine dead in the bundle.
WIN_PROVIDERS_DIR="$WORK_DIR/providers"
mkdir "$WIN_PROVIDERS_DIR"
bun scripts/bundled-providers.ts --out "$WIN_PROVIDERS_DIR" --native-target "win32-${ARCH}"
rm -rf "$STAGE_PAYLOAD/providers"
mv "$WIN_PROVIDERS_DIR" "$STAGE_PAYLOAD/providers"

# better-sqlite3 13 is N-API and ships a prebuild for EVERY platform in the one
# package. The others can never load here and are dead weight in a user's
# download; keep the one this bundle can load.
BETTER_SQLITE3_PREBUILDS="$STAGE_PAYLOAD/node_modules/better-sqlite3/prebuilds"
if [ -d "$BETTER_SQLITE3_PREBUILDS" ]; then
  find "$BETTER_SQLITE3_PREBUILDS" -maxdepth 1 -type f -name '*.node' \
    ! -name "win32-${ARCH}.node" -delete
  if [ ! -f "$BETTER_SQLITE3_PREBUILDS/win32-${ARCH}.node" ]; then
    echo "better-sqlite3 ships no win32-${ARCH} prebuild - the bundle would have no SQLite storage" >&2
    exit 1
  fi
fi

# Turbopack resolves the externalized database drivers (pg, ssh2,
# better-sqlite3) through hashed links under .next/node_modules, and Tauri's
# resource copy drops them. Copy them in as real directories before
# bundling. The second glob covers a SCOPED external, whose hashed entry lands
# one level down.
for link in "$STAGE_PAYLOAD"/.next/node_modules/* "$STAGE_PAYLOAD"/.next/node_modules/@*/*; do
  [ -L "$link" ] || continue
  target=$(cd "$(dirname "$link")" && cd "$(readlink "$link")" && pwd)
  if [ ! -d "$target" ]; then
    echo "Staged payload has a dangling link: $link -> $target" >&2
    exit 1
  fi
  rm "$link"
  cp -R "$target" "$link"
done

# ------------------------------------------------------------------------------
# 2. Sidecar runtime: the same pinned, checksum-verified Node the other desktop
#    bundles carry. Tauri's externalBin wants the target triple suffix before
#    the extension and strips it again when it installs the file.
# ------------------------------------------------------------------------------
echo "==> Bundling the pinned Node runtime as bin/${NODE_BIN}-${TRIPLE}.exe"
rm -rf "$STAGE_BIN"
mkdir -p "$STAGE_BIN"
"$ROOT_DIR/packaging/windows/fetch-node.sh" "$WORK_DIR"
install -m 0755 "$WORK_DIR/node/node.exe" "$STAGE_BIN/${NODE_BIN}-${TRIPLE}.exe"

# ------------------------------------------------------------------------------
# 3. Bundle. `--bundles nsis` rather than the config's `targets`, which stays
#    the Linux pair: one list cannot serve three hosts, and the flag is what
#    the other two scripts already use.
# ------------------------------------------------------------------------------
echo "==> Bundling (tauri-cli ${TAURI_CLI_VERSION}, ${TRIPLE})"
# Unconditional, because nothing here can sign: the bundler signs only when
# tauri.conf.json carries a certificateThumbprint or a signCommand, and it
# carries neither. Reading a WINDOWS_SIGNING_* variable would only let the log
# claim a signature the artifact does not have.
echo "    UNSIGNED: this project has no Windows code signing certificate."
echo "    SmartScreen warns the user on first run until it does."
# Resources are copied next to the built binary and that copy is never pruned,
# so a file removed from payload/ would survive into the next bundle.
rm -rf "$TAURI_DIR/target/release/bundle"
(cd "$TAURI_DIR" && bunx "@tauri-apps/cli@${TAURI_CLI_VERSION}" build --bundles nsis)

NSIS_DIR="$TAURI_DIR/target/release/bundle/nsis"
BUILT=$(find "$NSIS_DIR" -maxdepth 1 -name '*-setup.exe' -print -quit)
if [ -z "$BUILT" ]; then
  echo "No installer was produced in $NSIS_DIR" >&2
  ls -la "$NSIS_DIR" >&2 || true
  exit 1
fi

# ------------------------------------------------------------------------------
# 3a. Signing gate. The build above produces an installer whether or not a
#     certificate was available, which is what lets a fork's pull request build
#     at all. Once this project has a certificate, release CI passes
#     --require-signed so a run whose certificate went missing fails here
#     rather than attaching an unsigned installer to the release.
# ------------------------------------------------------------------------------
if [ "$REQUIRE_SIGNED" = "true" ]; then
  echo "==> Signing gate: --require-signed was passed, verifying the installer"
  POWERSHELL="${SYSTEMROOT:-${SystemRoot:-C:\\Windows}}/System32/WindowsPowerShell/v1.0/powershell.exe"
  if [ ! -x "$POWERSHELL" ]; then
    echo "Signing gate FAILED: powershell.exe not found at $POWERSHELL, cannot verify" >&2
    exit 1
  fi
  STATUS=$("$POWERSHELL" -NoProfile -NonInteractive -Command \
    "(Get-AuthenticodeSignature -LiteralPath '$(cygpath -w "$BUILT")').Status" | tr -d '\r')
  if [ "$STATUS" != "Valid" ]; then
    echo "Signing gate FAILED: Authenticode status is '$STATUS', expected 'Valid'." >&2
    echo "Set the signing certificate for the bundler before passing --require-signed." >&2
    exit 1
  fi
  SIGNER=$("$POWERSHELL" -NoProfile -NonInteractive -Command \
    "(Get-AuthenticodeSignature -LiteralPath '$(cygpath -w "$BUILT")').SignerCertificate.Subject" | tr -d '\r')
  echo "==> Signing gate: validly signed by $SIGNER"
fi

install -m 0644 "$BUILT" "$OUT_DIR/$ASSET"
(cd "$OUT_DIR" && sha256sum "$ASSET" > "${ASSET}.sha256")
echo "==> Wrote $OUT_DIR/$ASSET ($(du -h "$OUT_DIR/$ASSET" | cut -f1))"

# ------------------------------------------------------------------------------
# 4. Smoke: install the shipped .exe silently into a temporary directory and
#    boot the bundled payload with the bundled node from the INSTALLED tree.
#    The artifact is what ships, so the test reads the artifact - not the tree
#    the bundler built it from. Display-free.
# ------------------------------------------------------------------------------
if [ "$RUN_SMOKE" = "true" ]; then
  # Refuse when Studio is already installed for this user. The smoke really
  # installs, so it would overwrite that installation's registry entries and
  # its Add/Remove Programs entry, and the cleanup below would then delete
  # them - leaving the real install unreachable from the control panel.
  #
  # Both keys are checked. The uninstall key is the authoritative "it is
  # installed" - the uninstaller always removes it. The saved install location
  # survives a silent uninstall, so on its own it would refuse someone who has
  # already removed Studio; named here, the message can say which to clear.
  for key in "$UNINSTALL_KEY" "$SAVED_LOCATION_KEY"; do
    if reg.exe query "$key" >/dev/null 2>&1; then
      echo "Smoke test REFUSED: this user's registry still carries $key" >&2
      echo "The smoke installs and uninstalls for real, so it would overwrite that entry." >&2
      echo "Uninstall LibreDB Studio desktop (or delete that key), or build without --smoke." >&2
      exit 1
    fi
  done
  INSTALL_DIR="$WORK_DIR/installed"
  mkdir -p "$INSTALL_DIR"
  echo "==> Smoke: installing $ASSET silently"
  # NSIS: /S is silent, /D=<dir> is the destination and must come last and be
  # unquoted, with a native path.
  #
  # MSYS2_ARG_CONV_EXCL is not optional here. Git Bash rewrites an argument
  # that looks like a POSIX path before a native .exe sees it, so a bare /S
  # arrives as `S:/` and NSIS, not recognising it, opens its WIZARD - on a
  # headless runner that blocks until the job times out. The same hazard is
  # why this workflow writes `taskkill //F`.
  #
  # The short (8.3) form of the destination, because the MSYS runtime quotes
  # an argument containing a space and NSIS requires /D= unquoted: a user
  # whose temporary directory sits under "C:\Users\John Doe" would otherwise
  # have the installer silently use its default location.
  INSTALL_DIR_WIN=$(cygpath -w -s "$INSTALL_DIR")
  case "$INSTALL_DIR_WIN" in
    *" "*)
      echo "Smoke test FAILED: the install path still contains a space: $INSTALL_DIR_WIN" >&2
      echo "NSIS requires /D= unquoted, so it would install somewhere else." >&2
      exit 1
      ;;
  esac
  # /NS: no Start menu and no desktop shortcut. A silent install creates both
  # by default (the template skips its finish page), and a build check must not
  # put an entry on the builder's desktop pointing into a temporary directory.
  MSYS2_ARG_CONV_EXCL='*' "$OUT_DIR/$ASSET" /S /NS "/D=$INSTALL_DIR_WIN"
  # The installer returns before NSIS has finished writing, so wait for the
  # app rather than read an empty directory.
  APP_EXE=""
  for _ in $(seq 1 60); do
    APP_EXE=$(find "$INSTALL_DIR" -maxdepth 2 -name 'libredb-studio-desktop.exe' -print -quit)
    [ -n "$APP_EXE" ] && break
    sleep 1
  done
  if [ -z "$APP_EXE" ]; then
    echo "Smoke test FAILED: the installer wrote no libredb-studio-desktop.exe within 60s" >&2
    find "$INSTALL_DIR" -maxdepth 2 >&2 || true
    exit 1
  fi
  APP_DIR=$(dirname "$APP_EXE")
  INSTALLED_DIR="$APP_DIR"
  echo "==> Smoke: installed into $APP_DIR"

  APP_NODE="$APP_DIR/${NODE_BIN}.exe"
  APP_PAYLOAD="$APP_DIR/payload"
  if [ ! -f "$APP_NODE" ] || [ ! -d "$APP_PAYLOAD" ]; then
    echo "Smoke test FAILED: the install is missing the node sidecar or the payload" >&2
    ls -la "$APP_DIR" >&2 || true
    exit 1
  fi
  echo "==> Smoke: node at ${NODE_BIN}.exe, payload at payload/"

  # The same four the other two smokes require. `.next` is a dotfile, so a
  # resource copy that drops hidden entries leaves the server unable to boot;
  # `.next/node_modules` holds the externalized drivers and is absent when the
  # link materialization above regresses.
  for required in server.js .next/BUILD_ID .next/node_modules providers/providers.lock.json; do
    if [ ! -e "$APP_PAYLOAD/$required" ]; then
      echo "Smoke test FAILED: installed payload is missing $required" >&2
      exit 1
    fi
  done

  # Signed or not, say which - a reader of the log should never have to guess
  # whether the artifact they are looking at warns the user on first run.
  POWERSHELL="${SYSTEMROOT:-${SystemRoot:-C:\\Windows}}/System32/WindowsPowerShell/v1.0/powershell.exe"
  if [ -x "$POWERSHELL" ]; then
    # Assigned, not interpolated into `echo`: a command substitution inside an
    # argument hides its own failure from `set -e`, and the log would then say
    # "Authenticode status" with nothing after it.
    SMOKE_SIGNATURE=$("$POWERSHELL" -NoProfile -NonInteractive -Command \
      "(Get-AuthenticodeSignature -LiteralPath '$(cygpath -w "$OUT_DIR/$ASSET")').Status" | tr -d '\r')
    echo "==> Smoke: Authenticode status ${SMOKE_SIGNATURE:-(unreadable)}"
  fi

  STORAGE_DIR="$WORK_DIR/storage"
  mkdir -p "$STORAGE_DIR"
  PORT=$(((RANDOM % 20000) + 20001))
  echo "==> Smoke: booting the installed server on port $PORT"
  # The smoke server is the payload's own code - hundreds of npm packages - and
  # it runs in this job, where the job's GITHUB_TOKEN and any signing secret
  # are in the environment. Nothing in a server boot needs any of them.
  #
  # An ALLOW list, not a deny list: naming the secrets to remove only works
  # until someone adds the next one, and the job also carries ACTIONS_* and
  # whatever a future step exports. `env -i` starts from nothing, so a variable
  # reaches the server only because this line names it - and on Windows that
  # list has to include what the OS itself needs (SYSTEMROOT, PATH), or
  # node.exe cannot load the system DLLs it links against.
  SMOKE_HOME="$WORK_DIR/home"
  mkdir -p "$SMOKE_HOME"
  (
    cd "$APP_PAYLOAD" && exec env -i \
      SYSTEMROOT="${SYSTEMROOT:-${SystemRoot:-C:\\Windows}}" \
      SystemRoot="${SYSTEMROOT:-${SystemRoot:-C:\\Windows}}" \
      PATH="${SYSTEMROOT:-${SystemRoot:-C:\\Windows}}/System32" \
      TEMP="$(cygpath -w "$WORK_DIR")" \
      TMP="$(cygpath -w "$WORK_DIR")" \
      USERPROFILE="$(cygpath -w "$SMOKE_HOME")" \
      NODE_ENV=production \
      NEXT_TELEMETRY_DISABLED=1 \
      HOSTNAME=127.0.0.1 \
      PORT="$PORT" \
      STORAGE_PROVIDER=sqlite \
      STORAGE_SQLITE_PATH="$(cygpath -w "$STORAGE_DIR/libredb-storage.db")" \
      LIBREDB_BUNDLED_PROVIDERS_DIR="$(cygpath -w "$APP_PAYLOAD/providers")" \
      "$APP_NODE" server.js
  ) > "$WORK_DIR/server.log" 2>&1 &
  SERVER_PID=$!

  HEALTHY=false
  for _ in $(seq 1 60); do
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
    echo "Smoke test FAILED: /api/db/health did not return 200 within 60s" >&2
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

  # Both built-in samples are copied asynchronously after boot. Waiting for
  # them is what proves the bundled providers directory - which carries both
  # samples' assets - is where the shell points the server.
  SAMPLE_SEEDED=false
  for _ in $(seq 1 60); do
    if [ -f "$STORAGE_DIR/sample-employees.db" ] && [ -f "$STORAGE_DIR/sample.libredb" ]; then
      SAMPLE_SEEDED=true
      break
    fi
    sleep 1
  done
  if [ "$SAMPLE_SEEDED" != "true" ]; then
    echo "Smoke test FAILED: the built-in samples were not both copied within 60s" >&2
    echo "---- server.log ----" >&2
    cat "$WORK_DIR/server.log" >&2 || true
    exit 1
  fi
  echo "==> Smoke: both built-in samples copied"
fi

echo "==> Done: $OUT_DIR/$ASSET"
