/**
 * The in-process handle under a real Node, as production runs it, beside the Bun this suite runs under: the package's
 * built bundle loaded by `node` in a child, an in-memory database and a file with the worker turned off each opened,
 * written and read back, a 64-bit id and a BLOB among the values. Under Bun the same handle is Bun's own `node:sqlite`,
 * which the rest of the suite drives; this file is the Node half (the legacy suite's tests/integration/db/
 * sqlite-node-harness.ts, which ran Studio's provider under Node for the same reason).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPackage } from "../../build-steps.mjs";

const BOUND_MS = 120_000;

let scratch = "";

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "sqlite-node-runtime-"));
  await buildPackage({ outdir: path.join(scratch, "out"), metafile: undefined });
}, BOUND_MS);

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/**
 * The program the Node child runs: it calls the record's own implementation, as the host does after admission, on the
 * file it is handed, and prints each answer as one JSON line.
 */
const PROGRAM = `
import { pathToFileURL } from "node:url";
const [, , entry, file] = process.argv;
// A URL, not the path: on Windows an absolute path is not an import specifier.
const { default: record } = await import(pathToFileURL(entry).href);
const env = { get: (name) => (name === "LIBREDB_SQLITE_WORKER" ? "0" : undefined) };
const context = () => ({ deadline: Date.now() + 30000, signal: AbortSignal.timeout(30000), env });
const policy = { readOnly: false, sendsStatements: true, allowExternalFileAccess: true, refuseWrites: false, managed: false, literalSeedFile: false };
const { handle, refine } = await record.impl.open({
  ...context(), engine: "sqlite", connectionId: "node-runtime", connection: { database: file }, admittedFile: file,
  egress: { blocksPrivateHosts: false, source: "default" }, trust: { certificates: [] }, policy,
});
const run = async (statement, params) => {
  const answer = await record.impl.console.execute(handle, { statement, page: { unlimited: true }, ...(params ? { params } : {}) }, context());
  const [result] = answer.results;
  const batch = await result.next({ maxRows: 1000, maxBytes: 1000000, measure: () => 1 });
  return { columns: result.columns, rows: batch.rows.map((row) => row.map((cell) => cell instanceof Uint8Array ? [...cell] : cell)), rowCount: result.rowCount };
};
await run("CREATE TABLE t (id, label TEXT, b BLOB)");
const inserted = await run("INSERT INTO t VALUES (9007199254740993, 'far', x'00FF'), (1, 'one', NULL)");
const read = await run("SELECT id, label, b FROM t ORDER BY label");
const update = await run("UPDATE t SET label = 'edited' WHERE id = ?", ["9007199254740993"]);
await record.impl.close(handle, context());
process.stdout.write(JSON.stringify({ runtime: typeof process.versions.bun, refine, inserted, read, update }) + "\\n");
`;

describe("the in-process handle under Node", () => {
  test.each([
    ["an in-memory database", () => ":memory:"],
    ["a file with the worker turned off", () => path.join(scratch, "worker-off.db")],
  ])(
    "%s opens, writes and reads back a 64-bit id and a BLOB through node:sqlite under Node",
    (_label, fileOf) => {
      const node = Bun.which("node");
      if (node === null) throw new Error("node is not on PATH: production runs the package under Node.js");
      const program = path.join(scratch, "program.mjs");
      writeFileSync(program, PROGRAM);
      const run = Bun.spawnSync([node, program, path.join(scratch, "out", "dist", "index.mjs"), fileOf()], {
        stdout: "pipe",
        stderr: "pipe",
        timeout: 60_000,
      });
      expect(run.stderr.toString()).not.toContain("Error");
      expect(run.exitCode).toBe(0);
      const answer = JSON.parse(run.stdout.toString().trim());
      expect(answer.runtime).toBe("undefined");
      expect(answer.refine).toEqual({
        calls: { console: { cancel: "not-offered" } },
        runsStatements: "on-host-thread",
      });
      expect(answer.inserted.rowCount).toBe(2);
      expect(answer.read.rows).toEqual([
        ["9007199254740993", "far", [0, 255]],
        [1, "one", null],
      ]);
      expect(answer.read.columns).toEqual([
        { name: "id" },
        { name: "label", type: "TEXT" },
        { name: "b", type: "BLOB" },
      ]);
      expect(answer.update.rowCount).toBe(1);
    },
    BOUND_MS,
  );
});
