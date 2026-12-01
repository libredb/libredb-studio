/**
 * The package's built bundle under a real Node, as production runs it, beside the Bun this suite runs under: the
 * bundle loaded by `node` in a child, its record opened on the fake device this process serves, and one named point
 * read back. The child is bounded in memory and in time, and its stdout is read line by line whatever the line ending,
 * since a child's stdout ends lines with CRLF on Windows.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPackage } from "../../build-steps.mjs";
import { type FakeModbusDevice, fakeModbusDevice } from "../helpers/fake-device";
import { howItFailed } from "../helpers/spawn-outcome";

const BOUND_MS = 120_000;

let scratch = "";
let device: FakeModbusDevice | undefined;

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "modbus-node-runtime-"));
  await buildPackage({ outdir: path.join(scratch, "out"), metafile: undefined });
  device = await fakeModbusDevice({ holding: [230, 12] });
}, BOUND_MS);

afterAll(async () => {
  await device?.close();
  rmSync(scratch, { recursive: true, force: true });
});

/**
 * The program the Node child runs: it calls the record's own implementation, as the host does after admission, with a
 * pass-through egress service over Node's own lookup, and prints the answer as one JSON line.
 */
const PROGRAM = `
import { lookup } from "node:dns";
import { pathToFileURL } from "node:url";
const [, , entry, port] = process.argv;
// A URL, not the path: on Windows an absolute path is not an import specifier.
const { default: record } = await import(pathToFileURL(entry).href);
const env = { get: () => undefined };
const socketEgress = { lookup: () => lookup };
const context = () => ({ deadline: Date.now() + 30000, signal: AbortSignal.timeout(30000), env, socketEgress });
const policy = { readOnly: false, sendsStatements: true, allowExternalFileAccess: false, refuseWrites: false, managed: false, literalSeedFile: false };
const registerMap = JSON.stringify([{ name: "volts", unitId: 1, table: "holding_register", address: 1, type: "uint16", unit: "V" }]);
const { handle, cautions } = await record.impl.open({
  ...context(), engine: "modbus", connectionId: "node-runtime", connection: { host: "localhost", port: Number(port), registerMap },
  egress: { blocksPrivateHosts: false, source: "default" }, trust: { certificates: [] }, policy,
});
const answer = await record.impl.console.execute(handle, { statement: '{"read":["volts"]}', page: { unlimited: true } }, context());
const [result] = answer.results;
const batch = await result.next({ maxRows: 1000, maxBytes: 1000000, measure: () => 1 });
await record.impl.close(handle, context());
process.stdout.write(JSON.stringify({ runtime: typeof process.versions.bun, cautions, columns: result.columns, rows: batch.rows }) + "\\n");
`;

describe("the built bundle under Node", () => {
  test(
    "the built bundle under Node reads a point the map names from the fake device",
    async () => {
      const node = Bun.which("node");
      if (node === null) throw new Error("node is not on PATH: production runs the package under Node.js");
      const program = path.join(scratch, "program.mjs");
      writeFileSync(program, PROGRAM);
      const child = Bun.spawn(
        [
          node,
          "--max-old-space-size=256",
          program,
          path.join(scratch, "out", "dist", "index.mjs"),
          String(device?.port),
        ],
        { stdout: "pipe", stderr: "pipe", timeout: 60_000 },
      );
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      if (exitCode !== 0) throw new Error(`${howItFailed(child)}: ${stderr}`);
      const lines = stdout.split(/\r?\n/).filter((line) => line !== "");
      expect(lines).toHaveLength(1);
      const answer = JSON.parse(lines[0] as string);
      expect(answer.runtime).toBe("undefined");
      expect(answer.cautions).toBeUndefined();
      expect(answer.columns.map((column: { name: string }) => column.name)).toEqual([
        "point",
        "unit",
        "table",
        "address",
        "type",
        "raw",
        "value",
        "unit_of_measure",
      ]);
      expect(answer.rows).toEqual([["volts", 1, "holding_register", 1, "uint16", [12], 12, "V"]]);
    },
    BOUND_MS,
  );
});
