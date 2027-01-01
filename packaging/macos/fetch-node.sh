#!/usr/bin/env bash
# ==============================================================================
# Bundle the pinned Node.js runtime for macOS (issue #1008).
#
# The sibling of packaging/linux/fetch-node.sh and packaging/windows/fetch-node.sh:
# downloads the official nodejs.org dist tarball for NODE_VERSION and the target
# arch, verifies it against the sha256 digests pinned in this script, and
# installs ONLY bin/node into <payload-dir>/node/bin/node. Nothing else from the
# Node distribution (npm, corepack, headers, docs) is shipped.
#
# Usage: packaging/macos/fetch-node.sh <payload-dir> [x64|arm64]
#   arch defaults to the host arch (uname -m).
# ==============================================================================

set -euo pipefail

# Keep in step with packaging/linux/fetch-node.sh: one Node version across the
# desktop bundles means one floor to reason about, and the same binary behaviour
# whichever platform a bug is reported from.
NODE_VERSION="24.18.0"

# sha256 of the official node-v${NODE_VERSION}-darwin-<arch>.tar.xz tarballs,
# from https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt. Pinned in-repo
# so a compromised download origin cannot serve a tampered tarball together with
# a matching checksum file. Update BOTH digests whenever NODE_VERSION is bumped.
NODE_SHA256_X64="4a3b6bc81542154430825128d9a279e8b364e8d90581544e506ef7579fd1ab6f"
NODE_SHA256_ARM64="4477b9f78efb77744cf5eb57a0e9594dba66466b38b4e93fa9f35cb907a095a6"

if [ $# -lt 1 ] || [ $# -gt 2 ]; then
  echo "Usage: $0 <payload-dir> [x64|arm64]" >&2
  exit 1
fi

PAYLOAD_DIR="$1"
if [ ! -d "$PAYLOAD_DIR" ]; then
  echo "Payload directory not found: $PAYLOAD_DIR" >&2
  exit 1
fi
PAYLOAD_DIR=$(cd "$PAYLOAD_DIR" && pwd)

if [ $# -eq 2 ]; then
  ARCH="$2"
else
  case "$(uname -m)" in
    x86_64) ARCH=x64 ;;
    arm64) ARCH=arm64 ;;
    *)
      echo "Unsupported host architecture '$(uname -m)' - pass x64 or arm64 explicitly" >&2
      exit 1
      ;;
  esac
fi
case "$ARCH" in
  x64) NODE_SHA256="$NODE_SHA256_X64" ;;
  arm64) NODE_SHA256="$NODE_SHA256_ARM64" ;;
  *)
    echo "Unsupported architecture '$ARCH' (expected x64 or arm64)" >&2
    exit 1
    ;;
esac

DIST="node-v${NODE_VERSION}-darwin-${ARCH}"
BASE_URL="https://nodejs.org/dist/v${NODE_VERSION}"

WORK_DIR=$(mktemp -d)
trap 'rm -rf "$WORK_DIR"' EXIT

echo "==> Downloading ${DIST}.tar.xz"
curl -fsSL --retry 3 -o "$WORK_DIR/${DIST}.tar.xz" "${BASE_URL}/${DIST}.tar.xz"

# macOS ships shasum, not sha256sum. The Linux sibling's `sha256sum -c -` is not
# available here on a bare runner, and Homebrew's coreutils is not a build
# requirement, so verify with the tool every macOS has.
echo "==> Verifying against the pinned sha256"
(
  cd "$WORK_DIR"
  echo "${NODE_SHA256}  ${DIST}.tar.xz" | shasum -a 256 -c -
)

echo "==> Extracting bin/node into ${PAYLOAD_DIR}/node/bin/node"
tar -xJf "$WORK_DIR/${DIST}.tar.xz" -C "$WORK_DIR" "${DIST}/bin/node"
# BSD install has no -D; make the directory first.
mkdir -p "$PAYLOAD_DIR/node/bin"
install -m 0755 "$WORK_DIR/${DIST}/bin/node" "$PAYLOAD_DIR/node/bin/node"

echo "==> Done: $("$PAYLOAD_DIR/node/bin/node" --version 2>/dev/null || echo "(cross-arch: not runnable on this host)")"
