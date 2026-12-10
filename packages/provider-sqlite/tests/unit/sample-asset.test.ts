/**
 * The package's built-in sample, the file the manifest's `sample` member names as its `asset`: the vendored Employees
 * template in WAL journal mode, with its CC BY-SA 3.0 attribution beside it.
 *
 * Studio copies the asset from the package's artifact only when its size and SHA-256 digest equal the manifest's, so
 * this file holds the committed bytes to the member before the build or the pack step reads them. The file is the one
 * Studio's own seed-assets/sqlite/employee.db held at the parent of the move, byte for byte; its legacy title's home is
 * named in the move's case table.
 *
 * WAL journal mode is bytes 18 and 19 of the file header (the file format write and read versions) set to 2: the SQLite
 * file format defines them, so the claim holds on every platform and every SQLite version. A copy is opened, never the
 * committed file, so an open never writes a sidecar into the tree.
 *
 * The asset is exactly what the package's generate-sample.mjs makes of the rollback template: this file holds the
 * script to be a fixed point on the committed bytes, and runs its command in a node child process that writes only into
 * a temporary directory.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { SQLITE_SAMPLE_FILE, walHeader } from "../../generate-sample.mjs";
import manifestJson from "../../libredb-provider.json" with { type: "json" };

const PACKAGE = path.resolve(import.meta.dir, "../..");
const [engine] = (manifestJson as unknown as ProviderManifest).engines;
const sample = engine?.sample;
if (sample === undefined) throw new Error("The manifest states no sample.");
const ASSET = path.join(PACKAGE, ...sample.asset.split("/"));
const ATTRIBUTION = path.join(path.dirname(ASSET), "ATTRIBUTION.md");
const SCRIPT = path.join(PACKAGE, "generate-sample.mjs");

/** The vendored template as Studio first committed it, in rollback journal mode. */
const ROLLBACK_TEMPLATE_SHA256 = "67c8c566f0a9f85801ec3f3b3b1eb0ec5bc48bc65cf7f7d0de2a3fe1e3750bb6";

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "sqlite-sample-asset-"));
  temporaryDirectories.push(directory);
  return directory;
}

/** A copy of the committed asset in a temporary directory. */
function committedCopy(): string {
  const file = path.join(temporaryDirectory(), "employee.db");
  copyFileSync(ASSET, file);
  return file;
}

describe("the package's sample asset", () => {
  test("the asset's SHA-256 digest and size are the ones the manifest's sample states", () => {
    const bytes = readFileSync(ASSET);
    expect({ sha256: sha256(bytes), bytes: bytes.length }).toEqual({ sha256: sample.sha256, bytes: sample.bytes });
  });

  test("the asset is in WAL mode (bytes 18 and 19 are 2), and with them set back to 1 it is the vendored rollback template", () => {
    const bytes = Buffer.from(readFileSync(ASSET));
    expect([...bytes.subarray(18, 20)]).toEqual([2, 2]);
    bytes[18] = 1;
    bytes[19] = 1;
    expect(sha256(bytes)).toBe(ROLLBACK_TEMPLATE_SHA256);
  });

  test("a copy opens in WAL mode with integrity ok and 1000 employees", () => {
    const db = new DatabaseSync(committedCopy());
    try {
      expect({ ...db.prepare("PRAGMA journal_mode").get() }).toEqual({ journal_mode: "wal" });
      expect({ ...db.prepare("PRAGMA integrity_check").get() }).toEqual({ integrity_check: "ok" });
      expect({ ...db.prepare("SELECT COUNT(*) AS n FROM employee").get() }).toEqual({ n: 1000 });
    } finally {
      db.close();
    }
  });

  test("a second open switches to WAL while another connection reads", () => {
    // The race a rollback template lost: with a reader in a read transaction, a second open's switch to WAL needs the
    // write lock and fails "database is locked". A file already in WAL mode has no switch to make.
    const file = committedCopy();
    const reader = new DatabaseSync(file);
    try {
      reader.exec("BEGIN");
      reader.prepare("SELECT COUNT(*) AS n FROM employee").get();
      const second = new DatabaseSync(file);
      try {
        expect({ ...second.prepare("PRAGMA journal_mode = WAL").get() }).toEqual({ journal_mode: "wal" });
      } finally {
        second.close();
      }
      reader.exec("COMMIT");
    } finally {
      reader.close();
    }
  });

  test("the attribution beside the asset names its sources and the CC BY-SA 3.0 license it is redistributed under", () => {
    const attribution = readFileSync(ATTRIBUTION, "utf8");
    expect(attribution).toContain(`# ${path.basename(ASSET)}: attribution`);
    expect(attribution).toContain("https://github.com/bytebase/employee-sample-database");
    expect(attribution).toContain("https://github.com/datacharmer/test_db");
    expect(attribution).toContain("https://creativecommons.org/licenses/by-sa/3.0/");
    expect(attribution).toContain("redistributed under the same CC BY-SA 3.0 license");
  });
});

describe("the sample's generator", () => {
  test("the script names the committed file", () => {
    expect(SQLITE_SAMPLE_FILE).toBe(ASSET);
  });

  test("the script is a fixed point on the committed file, so a change is a rerun", () => {
    const bytes = readFileSync(ASSET);
    expect(Buffer.from(walHeader(bytes)).equals(bytes)).toBe(true);
  });

  test("the script turns the rollback template into the committed bytes", () => {
    const rollback = Buffer.from(readFileSync(ASSET));
    rollback[18] = 1;
    rollback[19] = 1;
    expect(sha256(rollback)).toBe(ROLLBACK_TEMPLATE_SHA256);
    expect(Buffer.from(walHeader(rollback)).equals(readFileSync(ASSET))).toBe(true);
  });

  test("the script refuses a file that is not SQLite 3 and a header version it does not know", () => {
    expect(() => walHeader(Buffer.from("not a database at all, just some text"))).toThrow("is not a SQLite 3 database");
    const unknown = Buffer.from(readFileSync(ASSET));
    unknown[18] = 1;
    unknown[19] = 2;
    expect(() => walHeader(unknown)).toThrow("header bytes 18 and 19 are 1 and 2");
    unknown[18] = 3;
    unknown[19] = 3;
    expect(() => walHeader(unknown)).toThrow("header bytes 18 and 19 are 3 and 3");
  });

  test("the script returns a copy and leaves its input alone", () => {
    const rollback = Buffer.from(readFileSync(ASSET));
    rollback[18] = 1;
    rollback[19] = 1;
    const out = walHeader(rollback);
    expect(out).not.toBe(rollback);
    expect([...rollback.subarray(18, 20)]).toEqual([1, 1]);
  });

  test("the CLI with --out writes the same bytes into a temp dir only", () => {
    // Read before any stat, so nothing reads the committed file after checking it.
    const committed = readFileSync(ASSET);
    const committedModified = statSync(ASSET).mtimeMs;
    const directory = temporaryDirectory();
    const child = Bun.spawnSync(["node", SCRIPT, "--out", "out.db"], {
      cwd: directory,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(child.stderr.toString()).toBe("");
    expect(child.exitCode).toBe(0);
    // The script prints a path relative to the working directory with "/" between segments, so the line is the same
    // on every platform; console.log ends it with "\n" on Windows too.
    expect(child.stdout.toString()).toBe("Wrote out.db\n");
    expect(readdirSync(directory)).toEqual(["out.db"]);
    expect(readFileSync(path.join(directory, "out.db")).equals(committed)).toBe(true);
    expect(statSync(ASSET).mtimeMs).toBe(committedModified);
  });

  test("the CLI refuses any other argument list with its usage line and writes nothing", () => {
    const directory = temporaryDirectory();
    for (const args of [["--out"], ["--out", "-x"], ["--output", "a.db"], ["a.db"], ["--out", "a.db", "b.db"]]) {
      const child = Bun.spawnSync(["node", SCRIPT, ...args], { cwd: directory, stdout: "pipe", stderr: "pipe" });
      expect({ args, exitCode: child.exitCode, stderr: child.stderr.toString() }).toEqual({
        args,
        exitCode: 2,
        stderr: "Usage: node generate-sample.mjs [--out <file>]\n",
      });
    }
    expect(readdirSync(directory)).toEqual([]);
  });
});
