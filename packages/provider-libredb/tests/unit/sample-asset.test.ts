/**
 * The package's built-in sample, the file the manifest's `sample` member names as its `asset` (sample/sample.libredb),
 * is exactly what the package's generate-sample.mjs builds with the engine the package depends on.
 *
 * The engine writes no time, host or process into the data file (those reach only its `.lock` sidecar), so a rebuild
 * gives the same bytes. An engine bump that changes them fails the rebuild's test here, and the fix is a rerun of the
 * script and a new pin in the manifest's `sample` member. Studio copies the asset from the package's artifact only
 * when its size and SHA-256 digest equal the member's, so this file holds the committed bytes to the member before the
 * build or the pack step reads them. The CLI runs in a node child process that writes only into a temporary directory.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { catalog, kv, open } from "@libredb/libredb";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { buildLibreDbSample, LIBREDB_SAMPLE_FILE } from "../../generate-sample.mjs";
import manifestJson from "../../libredb-provider.json" with { type: "json" };

const PACKAGE = path.resolve(import.meta.dir, "../..");
const SCRIPT = path.join(PACKAGE, "generate-sample.mjs");
const sample = (manifestJson as unknown as ProviderManifest).engines[0]?.sample;
if (sample === undefined) throw new Error("The manifest states no sample.");
const COMMITTED = path.join(PACKAGE, ...sample.asset.split("/"));

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "libredb-sample-asset-"));
  temporaryDirectories.push(directory);
  return directory;
}

describe("the committed LibreDB sample", () => {
  test("the script names the committed file", () => {
    expect(LIBREDB_SAMPLE_FILE).toBe(COMMITTED);
  });

  test("rebuilding with the installed engine gives the committed bytes and the manifest's sample pin", () => {
    const file = path.join(temporaryDirectory(), "sample.libredb");
    buildLibreDbSample(file);
    const rebuilt = readFileSync(file);
    expect(rebuilt.equals(readFileSync(COMMITTED))).toBe(true);
    expect(sample.asset).toBe("sample/sample.libredb");
    expect({ sha256: sha256(rebuilt), bytes: rebuilt.length }).toEqual({ sha256: sample.sha256, bytes: sample.bytes });
    expect(readdirSync(path.dirname(file))).toEqual(["sample.libredb"]);
  });

  test("a rebuild replaces an existing output and a stale build temp with its lock", () => {
    const directory = temporaryDirectory();
    const file = path.join(directory, "sample.libredb");
    buildLibreDbSample(file);
    // A crashed earlier build of this pid (the build runs in this process): a half-built temp, and the lock the engine
    // writes beside it, naming this pid and host.
    const building = `${file}.${process.pid}.building`;
    writeFileSync(building, readFileSync(COMMITTED).subarray(0, 300));
    const token = randomUUID().replaceAll("-", "").slice(0, 16);
    writeFileSync(`${building}.lock`, `libredb-lock\n${process.pid}\n${hostname()}\n${token}\n`);
    buildLibreDbSample(file);
    expect(readFileSync(file).equals(readFileSync(COMMITTED))).toBe(true);
    expect(readdirSync(directory)).toEqual(["sample.libredb"]);
  });

  test("the committed file opens with users relational, articles document and two config keys", () => {
    const file = path.join(temporaryDirectory(), "sample.libredb");
    copyFileSync(COMMITTED, file);
    const db = open({ path: file });
    try {
      const registry = catalog(db);
      expect(registry.get("users")?.kind).toBe("relational");
      expect(registry.get("articles")?.kind).toBe("document");
      expect(
        kv(db)
          .prefix("config:")
          .toArray()
          .map((entry) => entry.key),
      ).toEqual(["config:locale", "config:theme"]);
    } finally {
      db.close();
    }
  });

  test("the CLI with --out writes the same bytes into a temp dir only, and leaves no .lock", () => {
    // Read before any stat, so nothing reads the committed file after checking it.
    const committed = readFileSync(COMMITTED);
    const committedModified = statSync(COMMITTED).mtimeMs;
    const directory = temporaryDirectory();
    const child = Bun.spawnSync(["node", SCRIPT, "--out", "out.libredb"], {
      cwd: directory,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(child.stderr.toString()).toBe("");
    expect(child.exitCode).toBe(0);
    expect(child.stdout.toString()).toBe("Wrote out.libredb\n");
    expect(readdirSync(directory)).toEqual(["out.libredb"]);
    expect(readFileSync(path.join(directory, "out.libredb")).equals(committed)).toBe(true);
    expect(statSync(COMMITTED).mtimeMs).toBe(committedModified);
  });

  test("the CLI refuses any other argument list with its usage line and writes nothing", () => {
    const directory = temporaryDirectory();
    for (const args of [["--out"], ["--out", "-x"], ["--output", "a"], ["a"], ["--out", "a", "b"]]) {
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
