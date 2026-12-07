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
 * Asserted as text where a real build is out of reach in a unit test. The runtime proof is the engine-smoke Db2
 * connection (tests/unit/scripts/engine-smoke.test.ts). The driver's dependency, the builds' externals, the payload,
 * the AppImage, the images and the Windows zip's load probe are held for every package that declares native files, by
 * tests/unit/packaging-native-addons.test.ts, tests/unit/packaging-bundled-providers.test.ts and
 * tests/integration/packaging-native-addons.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");

function readRepoFile(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), "utf8");
}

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
