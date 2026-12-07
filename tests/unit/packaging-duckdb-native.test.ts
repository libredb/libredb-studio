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
 * Asserted as text where a real image or Windows build is out of reach in a unit test. The runtime proofs are the
 * image build asserts and load probes, the Windows zip probe and the engine-smoke DuckDB query
 * (tests/unit/scripts/engine-smoke.test.ts). The driver's dependency, the builds' externals, the payload and the
 * AppImage are held for every package that declares native files, by tests/unit/packaging-native-addons.test.ts,
 * tests/unit/packaging-bundled-providers.test.ts and tests/integration/packaging-native-addons.test.ts.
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

describe("the Windows zip", () => {
  test("load-probes the package's driver with the bundled node.exe", () => {
    const workflow = readRepoFile(".github/workflows/release-artifacts.yml");

    expect(workflow).toContain(
      `(cd "$SMOKE_DIR" && ./node/node.exe -e "require('./providers/${DRIVER_DIR}/api.cjs'); console.log('duckdb probe ok')")`,
    );
  });
});

describe("the VS Code extension", () => {
  test("its bundled step keeps no native addon, and DuckDB stays held back", () => {
    expect(readRepoFile("vscode-extension/scripts/bundled-providers.mjs")).toContain('"--no-native-files"');
    expect(readRepoFile("vscode-extension/src/backend/channel.ts")).toMatch(/\bduckdb:\s*"[^"]*native addon/);
  });
});
