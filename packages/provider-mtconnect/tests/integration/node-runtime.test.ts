/**
 * The package's built bundle under a real Node, as production runs it, beside the Bun this suite runs under: the
 * bundle loaded by `node` in a child, its record opened on a local node:http agent that answers from the compose
 * fixture's captures (tests/fixtures/mtconnect), and the current values read back. The child is bounded in memory and in
 * time, and its stdout is read line by line whatever the line ending, since a child's stdout ends lines with CRLF on
 * Windows.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPackage } from "../../build-steps.mjs";
import { type AgentServer, startAgentServer } from "../helpers/agent-server";
import { capture } from "../helpers/captures";
import { howItFailed } from "../helpers/spawn-outcome";

const BOUND_MS = 120_000;
const ANSWERS: ReadonlyMap<string, string> = new Map([
  ["/probe", capture("probe")],
  ["/current", capture("current")],
]);

let scratch = "";
let agent: AgentServer;

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "mtconnect-node-runtime-"));
  await buildPackage({ outdir: path.join(scratch, "out"), metafile: undefined });
  agent = await startAgentServer((line) => ANSWERS.get(line));
}, BOUND_MS);

afterAll(async () => {
  await agent.stop();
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
const { handle } = await record.impl.open({
  ...context(), engine: "mtconnect", connectionId: "node-runtime", connection: { host: "127.0.0.1", port: Number(port) },
  egress: { blocksPrivateHosts: false, source: "default" }, trust: { certificates: [] }, policy,
});
const answer = await record.impl.console.execute(handle, { statement: "GET /current", page: { unlimited: true } }, context());
const [result] = answer.results;
const batch = await result.next({ maxRows: 1000, maxBytes: 1000000, measure: () => 1 });
await record.impl.close(handle, context());
const value = result.columns.findIndex((column) => column.name === "value");
process.stdout.write(JSON.stringify({ runtime: typeof process.versions.bun, rows: batch.rows.length, values: batch.rows.map((row) => row[value]) }) + "\\n");
`;

describe("the built bundle under Node", () => {
  test(
    "the built bundle under Node opens an agent and reads its current values from the captures",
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
          String(agent.port()),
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
      expect(answer.rows).toBeGreaterThan(0);
      expect(answer.values).toContain("LIBREDB-TEST.NC");
      // The open read the window, the console's read the model, then the request.
      expect(agent.seen).toEqual(["/current", "/probe", "/current"]);
    },
    BOUND_MS,
  );
});
