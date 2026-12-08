import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { howItFailed } from "../../helpers/spawn-outcome";

/**
 * Closes the gap named in the pull request: the threat suite
 * (tests/security/credential-at-rest.test.ts) proves the DECORATOR never hands plaintext to a
 * provider, using an in-memory CaptureProvider standing in for one. Nothing in `bun run test` or
 * `bun run test:e2e` (which runs with STORAGE_PROVIDER unset) exercises the decorator against a
 * REAL STORAGE_PROVIDER=sqlite file. This does: it bundles the harness for Node (Bun cannot load
 * better-sqlite3) and checks the actual bytes on disk after a write, and the actual read-back
 * after a key rotation.
 */

const nodeSqliteProbe = spawnSync("node", ["-e", "require('better-sqlite3'); process.exit(0)"], { timeout: 30_000 });
const nodeBetterSqliteTestable = nodeSqliteProbe.status === 0;
if (!nodeBetterSqliteTestable) {
  console.warn("Skipping the real-file credential-encryption test: `node` cannot load better-sqlite3 here");
}

describe.skipIf(!nodeBetterSqliteTestable)(
  "credential encryption at rest against a real STORAGE_PROVIDER=sqlite file (posture control 3.1)",
  () => {
    let tmpDir: string;
    let bundleDir: string;

    beforeAll(() => {
      tmpDir = mkdtempSync(join(tmpdir(), "libredb-storage-sqlite-enc-"));
      // The bundle is `--external better-sqlite3` (a native addon; a bundler cannot inline it),
      // so plain Node module resolution needs a node_modules it can find by walking up from the
      // bundle's own directory. This used to be a symlink from tmpDir to the project's
      // node_modules, which needs a privilege Windows does not grant a normal shell (EPERM in
      // beforeAll, failing the describe rather than skipping it). Put the bundle where resolution
      // already works instead: a directory under node_modules/.cache, from which node's upward
      // walk reaches the real node_modules with nothing to link. NODE_PATH is not an option here,
      // it does not apply to the ESM resolution this bundle uses. The database still lives in
      // tmpDir, outside the repository.
      const cache = resolve(import.meta.dir, "../../../node_modules/.cache");
      mkdirSync(cache, { recursive: true });
      bundleDir = mkdtempSync(join(cache, "libredb-storage-sqlite-enc-"));
    });

    afterAll(() => {
      rmSync(tmpDir, { recursive: true, force: true });
      rmSync(bundleDir, { recursive: true, force: true });
    });

    test("a canary password never reaches the file on disk, and a rotated key omits it on read instead of exposing it or crashing", () => {
      const harnessEntry = join(import.meta.dir, "sqlite-credential-encryption-node-harness.ts");
      const bundlePath = join(bundleDir, "sqlite-credential-encryption-node-harness.mjs");
      const dbPath = join(tmpDir, "storage.db");

      const build = spawnSync(
        process.execPath,
        [
          "build",
          harnessEntry,
          "--target=node",
          "--format=esm",
          "--external",
          "better-sqlite3",
          "--outfile",
          bundlePath,
        ],
        { timeout: 60_000 },
      );
      if (build.status !== 0) {
        throw new Error(`bun build ${howItFailed(build)}: ${build.stderr?.toString()}`);
      }

      const run = spawnSync("node", [bundlePath, dbPath, resolve(import.meta.dir, "../../..")], { timeout: 60_000 });
      if (run.status !== 0) {
        throw new Error(`node harness ${howItFailed(run)}: ${run.stderr?.toString() || run.stdout?.toString()}`);
      }

      const report = JSON.parse(run.stdout.toString()) as Record<string, unknown>;

      expect(report.runtime).toBe("node");
      expect(existsSync(dbPath)).toBe(true); // a real file-backed database, not an in-memory stand-in

      // The canary is never in the bytes a backup or volume snapshot would actually contain.
      expect(report.canaryInFile).toBe(false);
      expect(report.rowContainsCanary).toBe(false);
      expect(report.rowLooksSealed).toBe(true);

      // A rotated key omits the field on the SAME on-disk file - it does not expose the old
      // password, and it does not crash or drop the record.
      expect(report.survivesRotation).toBe(true);
      expect(report.passwordOmittedAfterRotation).toBe(true);
      expect(report.hostStillReadableAfterRotation).toBe("db.internal");

      // The eleven connection field names one engine states (#3309): the nine engines' connections, their packages
      // served, keep every password and both API key halves out of the file, both halves sealed in the row, and read
      // back as written.
      expect(report.singleEnginePlaintextInFile).toBe(false);
      expect(report.singleEngineKeyPairSealed).toBe(true);
      expect(report.singleEngineReadsBackAsWritten).toBe(true);
    });
  },
);
