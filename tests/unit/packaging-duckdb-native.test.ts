/**
 * Unit tests for the DuckDB native-driver packaging wiring.
 *
 * `@duckdb/node-api` is the DuckDB provider package's driver (packages/provider-duckdb). Its build bundles the driver
 * into `dist/duckdb/api.cjs` and copies, for each declared target the install holds, the addon `duckdb.node` and the
 * shared library it links from beside it (`libduckdb.so`, `libduckdb.dylib` or `duckdb.dll`) into
 * `dist/duckdb/<os>-<cpu>[-<libc>]/`; its manifest declares each pair under `runtime.native` (`file` and
 * `libraries`), and admission admits them in Studio's bundled providers directory alone. So Studio's own install,
 * both builds and file tracing no longer see the driver: no channel copies the `@duckdb` scope or `detect-libc`, and
 * every channel's job is to state the targets its bundled step keeps (`--native-target`, `--without-native` for the
 * -alpine-slim image, `--no-native-files` for the VSIX), to prove the kept addon and library are there, and to load
 * them where the channel's runtime can say so.
 *
 * Asserted as text where a real image, payload, AppImage or Windows build is out of reach in a unit test. The
 * runtime proofs are the image build asserts and load probes, the payload `--smoke` probe, the Windows zip probe and
 * the engine-smoke DuckDB query.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");

function readRepoFile(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), "utf8");
}

/** Where a bundled providers directory holds the DuckDB driver's bundle and its targets' files. */
const DRIVER_DIR = "@libredb/provider-duckdb/0.1.0/dist/duckdb";

describe("@duckdb/node-api dependency", () => {
  test("is the DuckDB provider package's, pinned exactly, and Studio's own install names it nowhere", () => {
    const pkg = JSON.parse(readRepoFile("package.json")) as {
      dependencies: Record<string, string>;
      trustedDependencies: string[];
    };
    const owner = JSON.parse(readRepoFile("packages/provider-duckdb/package.json")) as {
      dependencies: Record<string, string>;
    };

    expect(owner.dependencies["@duckdb/node-api"]).toBe("1.5.5-r.5");
    expect(pkg.dependencies).not.toHaveProperty("@duckdb/node-api");
    // Measured: no `scripts` block and no binding.gyp in any of the driver's packages, so bun synthesizes no
    // `node-gyp rebuild` and the allowlist stays exactly the packages that ran scripts before the field existed.
    expect(pkg.trustedDependencies).not.toContain("@duckdb/node-api");
  });

  test("neither build names the driver as an external: nothing of Studio imports it", () => {
    const externals = /serverExternalPackages:\s*\[([^\]]*)\]/.exec(readRepoFile("next.config.ts"))?.[1];
    expect(externals).not.toContain('"@duckdb/node-api"');
    expect(externals).not.toContain('"@duckdb/node-bindings"');
    expect(/external:\s*\[([\s\S]*?)\n {2}\]/.exec(readRepoFile("tsup.config.ts"))?.[1]).not.toContain("@duckdb");
  });
});

describe("the images", () => {
  test.each([
    ["Dockerfile", "glibc"],
    ["Dockerfile.alpine", "musl"],
  ])(
    "%s keeps the build arch's %s addon and library in the bundled providers directory and load-probes them in the runner",
    (file, libc) => {
      const dockerfile = readRepoFile(file);
      expect(dockerfile).toContain(
        `bun scripts/bundled-providers.ts --out /usr/src/bundled-providers --native-target "linux-\${ARCH}-${libc}"`,
      );
      expect(dockerfile).toContain(
        `test -f "/usr/src/bundled-providers/${DRIVER_DIR}/linux-\${ARCH}-${libc}/duckdb.node"`,
      );
      expect(dockerfile).toContain(
        `test -f "/usr/src/bundled-providers/${DRIVER_DIR}/linux-\${ARCH}-${libc}/libduckdb.so"`,
      );
      const runner = dockerfile.slice(dockerfile.lastIndexOf("AS runner"));
      expect(runner).toContain(`RUN node -e "require('/app/providers/${DRIVER_DIR}/api.cjs')"`);
    },
  );

  test("Dockerfile.alpine-slim leaves the DuckDB package's native files out, and keeps its engine", () => {
    const dockerfile = readRepoFile("Dockerfile.alpine-slim");
    expect(dockerfile).toContain(
      'bun scripts/bundled-providers.ts --out /usr/src/bundled-providers --native-target "linux-${ARCH}-musl" --without-native @libredb/provider-duckdb',
    );
    expect(dockerfile).toContain(
      `test -z "$(find /usr/src/bundled-providers/@libredb/provider-duckdb -type f -name 'libduckdb.so')"`,
    );
    expect(dockerfile).not.toContain(`/app/providers/${DRIVER_DIR}/api.cjs`);
    // The package stays listed, so the image still answers a DuckDB connection with the package's sentence naming
    // the tags that ship the driver.
    expect(readRepoFile("distribution/bundled-providers.json")).toContain('"packages/provider-duckdb"');
  });

  test.each(["Dockerfile", "Dockerfile.alpine", "Dockerfile.alpine-slim"])(
    "%s copies, prunes and tests no @duckdb scope and no detect-libc of its own",
    (file) => {
      const dockerfile = readRepoFile(file);
      expect(dockerfile).not.toContain("node_modules/@duckdb");
      expect(dockerfile).not.toContain('"$root/@duckdb"');
      expect(dockerfile).not.toContain("./node_modules/detect-libc");
    },
  );
});

describe("the standalone payload", () => {
  const script = readRepoFile("scripts/build-standalone-payload.sh");
  const smoke = script.slice(script.indexOf('if [ "$RUN_SMOKE" = "true" ]'));
  const build = script.slice(0, script.indexOf('if [ "$RUN_SMOKE" = "true" ]'));

  test("keeps the target's addons and libraries in the bundled providers directory, both libcs on Linux, and fails on any other set", () => {
    expect(build).toContain(
      'linux) NATIVE_TARGETS=(--native-target "linux-${ARCH}-glibc" --native-target "linux-${ARCH}-musl") ;;',
    );
    expect(build).toContain('*) NATIVE_TARGETS=(--native-target "${OS}-${ARCH}") ;;');
    expect(build).toContain(
      'bun scripts/bundled-providers.ts --out "$BUN_BUNDLED_PROVIDERS_DIR" "${NATIVE_TARGETS[@]}"',
    );
    expect(build).toContain(`DUCKDB_DRIVER_DIR="$BUNDLED_PROVIDERS_DIR/${DRIVER_DIR}"`);
    expect(build).toContain(
      'linux) DUCKDB_TARGETS=("linux-${ARCH}-glibc" "linux-${ARCH}-musl"); DUCKDB_LIBRARY=libduckdb.so ;;',
    );
    expect(build).toContain('darwin) DUCKDB_TARGETS=("darwin-${ARCH}"); DUCKDB_LIBRARY=libduckdb.dylib ;;');
    expect(build).toContain('win32) DUCKDB_TARGETS=("win32-${ARCH}"); DUCKDB_LIBRARY=duckdb.dll ;;');
    expect(build).toContain('for file in duckdb.node "$DUCKDB_LIBRARY"; do');
    expect(build).toContain('if [ ! -f "$DUCKDB_DRIVER_DIR/$target/$file" ]; then');
    expect(build).toContain(`if [ "$(find "$BUNDLED_PROVIDERS_DIR" -name '*.node' | wc -l | tr -d ' ')" -ne`);
  });

  test("ships no @duckdb scope and no detect-libc of its own", () => {
    expect(script).not.toContain("node_modules/@duckdb");
    expect(script).not.toContain("node_modules/detect-libc");
    expect(script).not.toContain("require('@duckdb/node-api')");
  });

  test("smoke-tests the extracted archive's driver inside its provider package with a query", () => {
    expect(smoke).toContain('cd "$SMOKE_DIR"');
    expect(smoke).toContain(
      `(cd "$SMOKE_DIR/providers/${DRIVER_DIR}" && node -e "const { DuckDBInstance } = require('./api.cjs');`,
    );
    expect(smoke).toContain("SELECT 42 AS a");
  });
});

describe("the desktop AppImage", () => {
  const script = readRepoFile("scripts/build-desktop-appimage.sh");

  test("replaces the payload's providers directory with one of the glibc targets alone, and fails without the glibc addon or library", () => {
    // The payload keeps both Linux libcs, and linuxdeploy fails on the musl library's libc.musl dependency, so the
    // bundle writes its own directory with the bundled step, which locks what it keeps.
    expect(script).toContain(
      'bun scripts/bundled-providers.ts --out "$GLIBC_PROVIDERS_DIR" --native-target "linux-${ARCH}-glibc"',
    );
    expect(script).toContain('rm -rf "$STAGE_PAYLOAD/providers"');
    expect(script).toContain('mv "$GLIBC_PROVIDERS_DIR" "$STAGE_PAYLOAD/providers"');
    expect(script).toContain(`DUCKDB_DRIVER_DIR="$STAGE_PAYLOAD/providers/${DRIVER_DIR}/linux-\${ARCH}-glibc"`);
    expect(script).toContain("for file in duckdb.node libduckdb.so; do");
    expect(script.indexOf('mv "$GLIBC_PROVIDERS_DIR"')).toBeLessThan(script.indexOf("DUCKDB_DRIVER_DIR="));
    // Pruning has to happen while the payload is staged, before the bundler (which drives linuxdeploy) walks the
    // AppDir.
    expect(script.indexOf('mv "$GLIBC_PROVIDERS_DIR"')).toBeLessThan(script.indexOf('bunx "@tauri-apps/cli'));
    expect(script).not.toContain("node_modules/@duckdb");
  });

  test("the release job installs the dependencies the bundled step needs before it builds the AppImage", () => {
    const workflow = readRepoFile(".github/workflows/release-artifacts.yml");
    const job = workflow.slice(
      workflow.indexOf("\n  desktop-appimage:\n"),
      workflow.indexOf("bash scripts/build-desktop-appimage.sh dist-desktop"),
    );

    expect(job).toContain("\n  desktop-appimage:\n");
    expect(job).toContain("uses: ./.github/actions/bun-install");
  });
});

describe("the Windows zip", () => {
  test("load-probes the package's driver with the bundled node.exe", () => {
    const workflow = readRepoFile(".github/workflows/release-artifacts.yml");

    expect(workflow).toContain(
      `(cd "$SMOKE_DIR" && ./node/node.exe -e "require('./providers/${DRIVER_DIR}/api.cjs'); console.log('duckdb probe ok')")`,
    );
  });
});

describe("the engine smoke", () => {
  test("runs a DuckDB query through the server and fails on the package's absence sentence", () => {
    const script = readRepoFile("scripts/engine-smoke.sh");

    expect(script).toContain('\\"type\\":\\"duckdb\\"');
    expect(script).toMatch(/check "duckdb[^"]*" "\$DUCKDB_BODY" '"a":42'/);
    expect(script).toMatch(/check_absent "[^"]*" "\$DUCKDB_BODY" "is not in this build"/);
  });
});

describe("the VS Code extension", () => {
  test("its bundled step keeps no native addon, and DuckDB stays held back", () => {
    expect(readRepoFile("vscode-extension/scripts/bundled-providers.mjs")).toContain('"--no-native-files"');
    expect(readRepoFile("vscode-extension/src/backend/channel.ts")).toMatch(/\bduckdb:\s*"[^"]*native addon/);
  });
});
