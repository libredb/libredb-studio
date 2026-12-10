/**
 * The package's built bundle under a real Node, as production runs it, beside the Bun this suite runs under: the
 * bundle loaded by `node` in a child, its record opened on the fake agent this process serves, and one object read
 * back. The child is bounded in memory and in time, and its stdout is read line by line whatever the line ending,
 * since a child's stdout ends lines with CRLF on Windows.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPackage } from "../../build-steps.mjs";
import { type FakeAgent, startFakeAgent, text, ticks } from "../helpers/fake-agent";
import { howItFailed } from "../helpers/spawn-outcome";

const BOUND_MS = 120_000;

let scratch = "";
let agent: FakeAgent | undefined;

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "snmp-node-runtime-"));
  await buildPackage({ outdir: path.join(scratch, "out"), metafile: undefined });
  agent = await startFakeAgent(
    new Map([
      ["1.3.6.1.2.1.1.1.0", text("a node runtime agent")],
      ["1.3.6.1.2.1.1.3.0", ticks(7)],
    ]),
  );
}, BOUND_MS);

afterAll(() => {
  agent?.close();
  rmSync(scratch, { recursive: true, force: true });
});

/**
 * The program the Node child runs: it calls the record's own implementation, as the host does after admission, with
 * an egress service answering Node's own lookup in the single-answer form, and prints the answer as one JSON line.
 */
const PROGRAM = `
import { lookup } from "node:dns";
import { pathToFileURL } from "node:url";
const [, , entry, port, community] = process.argv;
// A URL, not the path: on Windows an absolute path is not an import specifier.
const { default: record } = await import(pathToFileURL(entry).href);
const env = { get: () => undefined };
const socketEgress = { lookup: () => lookup };
const context = () => ({ deadline: Date.now() + 30000, signal: AbortSignal.timeout(30000), env, socketEgress });
const policy = { readOnly: false, sendsStatements: true, allowExternalFileAccess: false, refuseWrites: false, managed: false, literalSeedFile: false };
const { handle } = await record.impl.open({
  ...context(), engine: "snmp", connectionId: "node-runtime", connection: { host: "127.0.0.1", port: Number(port), password: community },
  egress: { blocksPrivateHosts: false, source: "default" }, trust: { certificates: [] }, policy,
});
const answer = await record.impl.console.execute(handle, { statement: "get sysDescr.0", page: { unlimited: true } }, context());
const [result] = answer.results;
const batch = await result.next({ maxRows: 1000, maxBytes: 1000000, measure: () => 1 });
await record.impl.close(handle, context());
process.stdout.write(JSON.stringify({ runtime: typeof process.versions.bun, columns: result.columns, rows: batch.rows }) + "\\n");
`;

describe("the built bundle under Node", () => {
  test(
    "the built bundle under Node reads an object from the fake agent",
    async () => {
      const node = Bun.which("node");
      if (node === null) throw new Error("node is not on PATH: production runs the package under Node.js");
      const program = path.join(scratch, "program.mjs");
      writeFileSync(program, PROGRAM);
      const community = randomUUID().slice(0, 12);
      const child = Bun.spawn(
        [
          node,
          "--max-old-space-size=256",
          program,
          path.join(scratch, "out", "dist", "index.mjs"),
          String(agent?.port),
          community,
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
      expect(answer.columns.map((column: { name: string }) => column.name)).toEqual(["object", "value", "type"]);
      expect(answer.rows).toEqual([["1.3.6.1.2.1.1.1.0", "a node runtime agent", "text"]]);
      // The open's probe and the read, each with the community the open was handed.
      expect(agent?.requests.map((request) => request.community)).toEqual([community, community]);
    },
    BOUND_MS,
  );
});
