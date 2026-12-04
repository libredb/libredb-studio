/**
 * The package's built bundle under a real Node, as production runs it, beside the Bun this suite runs under: the
 * bundle loaded by `node` in a child, its record opened on a local node:http server that answers from what the compose
 * Prometheus 3.13.3 answered the same requests (the package's tests/fixtures/prometheus/v3.13.3/ captures, read through
 * tests/helpers/fixtures.ts), and one instant query read back over the SDK's own text transport. The child is bounded
 * in memory and in time, and its stdout is read line by line whatever the line ending, since a child's stdout ends
 * lines with CRLF on Windows.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPackage } from "../../build-steps.mjs";
import { capture, captureBody } from "../helpers/fixtures";
import { howItFailed } from "../helpers/spawn-outcome";

const BOUND_MS = 120_000;

/** The capture each request this run sends is answered with, by its method and path. */
const ANSWERS: Readonly<Record<string, string>> = {
  "GET /api/v1/status/buildinfo": "buildinfo",
  "POST /api/v1/query": "query-vector",
};

interface Received {
  readonly line: string;
  readonly contentType: string | undefined;
  readonly form: string;
}

let scratch = "";
let server: Server | undefined;
let port = 0;
const received: Received[] = [];

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "prometheus-node-runtime-"));
  await buildPackage({ outdir: path.join(scratch, "out"), metafile: undefined });
  server = createServer((request, response) => {
    const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push({
        line: `${request.method} ${pathname}`,
        contentType: request.headers["content-type"],
        form: Buffer.concat(chunks).toString("utf8"),
      });
      const name = ANSWERS[`${request.method} ${pathname}`];
      if (name === undefined) {
        response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        response.end("404 page not found\n");
        return;
      }
      const answer = capture(name);
      response.writeHead(answer.status, { "content-type": answer.headers["content-type"] ?? "application/json" });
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
  ...context(), engine: "prometheus", connectionId: "node-runtime", connection: { host: "127.0.0.1", port: Number(port) },
  egress: { blocksPrivateHosts: false, source: "default" }, trust: { certificates: [] }, policy,
});
const answer = await record.impl.console.execute(handle, { statement: "up", page: { unlimited: true } }, context());
const [result] = answer.results;
const batch = await result.next({ maxRows: 1000, maxBytes: 1000000, measure: () => 1 });
await record.impl.close(handle, context());
const columns = result.columns.map((column) => column.name);
process.stdout.write(JSON.stringify({ runtime: typeof process.versions.bun, cautions, columns, rows: batch.rows.length }) + "\\n");
`;

describe("the built bundle under Node", () => {
  test(
    "the built bundle under Node opens a server and runs a query from the recorded answers",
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
      // Run by Node, not Bun: the runtime production loads a package bundle under.
      expect(answer.runtime).toBe("undefined");
      expect(answer.cautions).toBeUndefined();
      // One row per series of the captured `up`, under the columns the result shaper writes, which the timestamp and
      // value close.
      const vector = captureBody<{ readonly data: { readonly result: readonly unknown[] } }>("query-vector");
      expect(answer.rows).toBe(vector.data.result.length);
      expect(answer.columns.slice(-2)).toEqual(["timestamp", "value"]);
      // The open's build read, then the query as a form body over POST, and nothing else.
      expect(received.map((request) => request.line)).toEqual(["GET /api/v1/status/buildinfo", "POST /api/v1/query"]);
      expect(received[1]?.contentType).toContain("application/x-www-form-urlencoded");
      expect(new URLSearchParams(received[1]?.form).get("query")).toBe("up");
    },
    BOUND_MS,
  );
});
