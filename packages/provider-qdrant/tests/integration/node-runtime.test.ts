/**
 * The package's built bundle under a real Node, as production runs it, beside the Bun this suite runs under: the
 * bundle loaded by `node` in a child, its record opened on a local node:http server that answers from what the seeded
 * 1.19.1 server answered the same requests (the package's tests/fixtures/vector/ and tests/fixtures/surface/ captures,
 * through `recordedLineAnswer`), and one collection read back. The child is bounded in memory and in time, and its
 * stdout is read line by line whatever the line ending, since a child's stdout ends lines with CRLF on Windows.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPackage } from "../../build-steps.mjs";
import { howItFailed } from "../helpers/spawn-outcome";
import { recordedLineAnswer } from "../helpers/surface-fixtures";

const BOUND_MS = 120_000;

let scratch = "";
let server: Server | undefined;
let port = 0;
const received: string[] = [];

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "qdrant-node-runtime-"));
  await buildPackage({ outdir: path.join(scratch, "out"), metafile: undefined });
  server = createServer((request, response) => {
    const line = `${request.method} ${request.url}`;
    received.push(line);
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = chunks.length === 0 ? null : Buffer.concat(chunks).toString("utf8");
      let answer: ReturnType<typeof recordedLineAnswer>;
      try {
        answer = recordedLineAnswer(line, body);
      } catch {
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ status: { error: `No capture answers ${line}` }, time: 0 }));
        return;
      }
      response.writeHead(answer.status, { "content-type": answer.contentType ?? "application/json" });
      response.end(answer.text);
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
}, BOUND_MS);

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server?.closeAllConnections();
    server?.close(() => resolve());
  });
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
const { handle, cautions } = await record.impl.open({
  ...context(), engine: "qdrant", connectionId: "node-runtime", connection: { host: "127.0.0.1", port: Number(port) },
  egress: { blocksPrivateHosts: false, source: "default" }, trust: { certificates: [] }, policy,
});
const statement = "GET /collections/docs";
const answer = await record.impl.console.execute(handle, { statement, page: { unlimited: true } }, context());
const [result] = answer.results;
const batch = await result.next({ maxRows: 1000, maxBytes: 1000000, measure: () => 1 });
await record.impl.close(handle, context());
const columns = result.columns.map((column) => column.name);
process.stdout.write(JSON.stringify({ runtime: typeof process.versions.bun, cautions, columns, rows: batch.rows.length }) + "\\n");
`;

describe("the built bundle under Node", () => {
  test(
    "the built bundle under Node opens a server and runs a read from the recorded answers",
    async () => {
      const node = Bun.which("node");
      if (node === null) throw new Error("node is not on PATH: production runs the package under Node.js");
      const program = path.join(scratch, "program.mjs");
      writeFileSync(program, PROGRAM);
      const child = Bun.spawn(
        [node, "--max-old-space-size=256", program, path.join(scratch, "out", "dist", "index.mjs"), String(port)],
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
      expect(answer.rows).toBeGreaterThan(0);
      expect(received).toEqual(["GET /", "GET /collections", "GET /collections/docs"]);
    },
    BOUND_MS,
  );
});
