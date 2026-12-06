/**
 * The Oracle provider package's Thick mode addon in each channel (#3146): its build copies node-oracledb's addon of
 * each target its manifest declares under `runtime.native` (darwin arm64, linux arm64 and x64 on glibc, win32 x64)
 * beside its bundle, and every channel's bundled step keeps its own platform's (`--native-target`), or none for the
 * VS Code extension (`--no-native-files`). Thin mode loads no addon, so a channel without one still serves Oracle and
 * refuses only ORACLE_CLIENT_LIB_DIR, as the missing addon (packages/provider-oracle/tests/integration/thick-mode.test.ts).
 *
 * Asserted as text where a real image or payload is out of reach in a unit test; the image build's test lines and the
 * payload's checks fail the build on a missing addon.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");

function readRepoFile(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), "utf8");
}

/** The Oracle package's manifest, read as a file of the repository: core imports no provider package. */
const manifest = JSON.parse(readRepoFile("packages/provider-oracle/libredb-provider.json")) as {
  readonly runtime: { readonly native: readonly { readonly targets: readonly { os: string; libc?: string }[] }[] };
};

/** Where a bundled providers directory holds the Oracle driver's addons. */
const ADDON_DIR = "@libredb/provider-oracle/0.1.0/dist/oracledb";

describe("the Oracle Thick mode addon in each channel", () => {
  test("the manifest declares glibc alone on Linux, so a musl channel keeps no Oracle addon", () => {
    const targets = manifest.runtime.native.flatMap((entry) => entry.targets);
    expect(targets.filter((target) => target.os === "linux").map((target) => target.libc)).toEqual(["glibc", "glibc"]);
    for (const file of ["Dockerfile.alpine", "Dockerfile.alpine-slim"]) {
      expect(readRepoFile(file)).not.toContain(ADDON_DIR);
    }
  });

  test("the glibc image requires the build arch's addon in its bundled providers directory", () => {
    expect(readRepoFile("Dockerfile")).toContain(
      `test -f "/usr/src/bundled-providers/${ADDON_DIR}/oracledb-26.0.0-linux-\${ARCH}.node"`,
    );
  });

  test("the standalone payload requires the target's addon where the manifest declares one, and counts it", () => {
    const script = readRepoFile("scripts/build-standalone-payload.sh");
    expect(script).toContain(`ORACLE_DRIVER_DIR="$BUNDLED_PROVIDERS_DIR/${ADDON_DIR}"`);
    expect(script).toContain('linux-*|darwin-arm64|win32-x64) ORACLE_ADDONS=("oracledb-26.0.0-${OS}-${ARCH}.node") ;;');
    expect(script).toContain('if [ ! -f "$ORACLE_DRIVER_DIR/$addon" ]; then');
    expect(script).toContain('"$(( ${#DB2_ADDONS[@]} + ${#ORACLE_ADDONS[@]} + ${#DUCKDB_TARGETS[@]} ))"');
  });

  test("the VS Code extension keeps no native addon, and serves Oracle in Thin mode", () => {
    expect(readRepoFile("vscode-extension/scripts/bundled-providers.mjs")).toContain('"--no-native-files"');
    expect(readRepoFile("vscode-extension/src/backend/channel.ts")).not.toMatch(/\boracle:/);
  });
});
