/**
 * Unit tests for the Db2 native-driver packaging wiring (issue #786).
 *
 * `db2-node` is the Db2 provider package's driver (packages/provider-db2), and its eight prebuilt N-API addons are files
 * of that package: its build copies them beside its bundle, its manifest declares each under `runtime.native`, and
 * admission admits them in Studio's bundled providers directory alone. So Studio's own install, both builds and file
 * tracing no longer see the driver, and every channel's job is to state the targets its bundled step keeps
 * (`--native-target`, or `--no-native-files` for the VSIX) and to prove the kept addon is there, and loads where the
 * channel's runtime can say so.
 *
 * The addons statically link Rust crates whose notices the npm tarball does not carry, so THIRD_PARTY_NOTICES.txt
 * still travels with every artifact.
 *
 * Asserted as text where a real image or Windows build is out of reach in a unit test. The runtime proofs are the
 * image build asserts and load probes, the Windows zip probe and the engine-smoke Db2 connection
 * (tests/unit/scripts/engine-smoke.test.ts). The driver's dependency, the builds' externals, the payload and the
 * AppImage are held for every package that declares native files, by tests/unit/packaging-native-addons.test.ts,
 * tests/unit/packaging-bundled-providers.test.ts and tests/integration/packaging-native-addons.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");

function readRepoFile(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), "utf8");
}

/** Where a bundled providers directory holds the Db2 driver's copy. */
const DRIVER_DIR = "@libredb/provider-db2/0.1.0/dist/db2-node";

describe("the images", () => {
  test.each([
    // The addon count holds DuckDB's too, and on glibc Oracle's Thick mode addon: the slim image keeps none of DuckDB's
    // native files, and no musl image holds an Oracle addon, since the package declares glibc alone on Linux.
    ["Dockerfile", "glibc", "gnu", 3],
    ["Dockerfile.alpine", "musl", "musl", 2],
    ["Dockerfile.alpine-slim", "musl", "musl", 1],
  ])(
    "%s keeps the build arch's %s addon in the bundled providers directory and load-probes it in the runner",
    (file, libc, triple, addons) => {
      const dockerfile = readRepoFile(file);
      expect(dockerfile).toContain(
        `bun scripts/bundled-providers.ts --out /usr/src/bundled-providers --native-target "linux-\${ARCH}-${libc}"`,
      );
      expect(dockerfile).toContain(
        `test -f "/usr/src/bundled-providers/${DRIVER_DIR}/db2-node.linux-\${ARCH}-${triple}.node"`,
      );
      expect(dockerfile).toContain(`test "$(find /usr/src/bundled-providers -name '*.node' | wc -l)" -eq ${addons}`);
      const runner = dockerfile.slice(dockerfile.lastIndexOf("AS runner"));
      expect(runner).toContain(`RUN node -e "require('/app/providers/${DRIVER_DIR}/index.cjs')"`);
      expect(dockerfile).not.toContain("node_modules/db2-node");
    },
  );
});

describe("the standalone payload", () => {
  const script = readRepoFile("scripts/build-standalone-payload.sh");
  const smoke = script.slice(script.indexOf('if [ "$RUN_SMOKE" = "true" ]'));
  const build = script.slice(0, script.indexOf('if [ "$RUN_SMOKE" = "true" ]'));

  test("carries the third-party notices to the payload root and checks they arrived", () => {
    expect(build).toContain('cp THIRD_PARTY_NOTICES.txt "$PAYLOAD_DIR/THIRD_PARTY_NOTICES.txt"');
    expect(build.indexOf("cp THIRD_PARTY_NOTICES.txt")).toBeGreaterThan(build.indexOf("prune-standalone-payload.sh"));
    expect(smoke).toContain('test -f "$SMOKE_DIR/THIRD_PARTY_NOTICES.txt"');
  });
});

describe("the Windows zip", () => {
  test("load-probes the package's driver with the bundled node.exe", () => {
    const workflow = readRepoFile(".github/workflows/release-artifacts.yml");

    expect(workflow).toContain(
      `(cd "$SMOKE_DIR" && ./node/node.exe -e "const m = require('./providers/${DRIVER_DIR}/index.cjs'); if (typeof m.Client !== 'function') { throw new Error('db2-node loaded without Client'); } console.log('db2-node probe ok')")`,
    );
  });
});

describe("the VS Code extension", () => {
  test("its bundled step keeps no native addon, and Db2 stays held back", () => {
    expect(readRepoFile("vscode-extension/scripts/bundled-providers.mjs")).toContain('"--no-native-files"');
    expect(readRepoFile("vscode-extension/src/backend/channel.ts")).toMatch(/\bdb2:\s*"[^"]*native addon/);
  });
});

describe("third-party notices", () => {
  const notices = readRepoFile("THIRD_PARTY_NOTICES.txt");

  test("carry db2-node's MIT text and the notices of the crates its addons link", () => {
    expect(notices).toContain("db2-node 1.0.25 (https://github.com/gurungabit/db2-node, gitHead ae5730e1)");
    expect(notices).toContain("Copyright (c) 2026 Abit Gurung");
    for (const crate of ["rustls 0.23.45", "rustls-webpki 0.103.15", "ring 0.17.14", "decnumber-sys 0.1.6"]) {
      expect(notices).toContain(`\n${crate}\nLicense: `);
    }
    // decnumber-sys vendors IBM's decNumber under the ICU license.
    expect(notices).toContain("International Business Machines Corporation");
  });

  test("name the generator, which is the only way the file changes", () => {
    expect(notices).toContain(
      "Generated by scripts/generate-db2-node-notices.sh and\nscripts/generate-elkjs-notice.mjs; do not edit by hand.",
    );
    expect(existsSync(join(ROOT, "scripts/generate-db2-node-notices.sh"))).toBe(true);
  });

  test("are summarised in docs/THIRD_PARTY_LICENSES.md", () => {
    const doc = readRepoFile("docs/THIRD_PARTY_LICENSES.md");

    expect(doc).toContain("`db2-node`");
    expect(doc).toContain("THIRD_PARTY_NOTICES.txt");
    expect(doc).toContain("`decnumber-sys`");
  });

  test("survive the Docker build context", () => {
    // .dockerignore drops *.md, so the notices are a .txt file and the
    // context must not exclude it.
    expect(readRepoFile(".dockerignore")).not.toMatch(/^\*\.txt$|^THIRD_PARTY_NOTICES/m);
  });
});
