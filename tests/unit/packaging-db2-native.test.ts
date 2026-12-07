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
 * The addons statically link Rust crates whose notices the npm tarball does not carry, so the package's own
 * THIRD_PARTY_NOTICES.txt carries them (packages/provider-db2/tests/unit/build.test.ts).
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
