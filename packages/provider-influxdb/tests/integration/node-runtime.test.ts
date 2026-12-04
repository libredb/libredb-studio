/**
 * The package's built bundle under a real Node, as production runs it, beside the Bun this suite runs under: the
 * bundle loaded by `node` in a child, its record opened on each engine against one local node:http server that answers
 * from what the seeded servers answered the same requests (InfluxDB 1.13.1 for `influxdb`, 3.12.0 Core for
 * `influxdb3`, the package's tests/fixtures/influxdb/ captures), and one statement run on each. The child is bounded in
 * memory and in time, and its stdout is read line by line whatever the line ending, since a child's stdout ends lines
 * with CRLF on Windows.
 *
 * The listener tells the two engines apart by the credential: the `influxdb` open carries none, and the `influxdb3`
 * open carries a token made at run time, which the record sends as the `Bearer` header.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPackage } from "../../build-steps.mjs";
import { type InfluxCapture, loadInfluxCapture } from "../helpers/fixtures";

const BOUND_MS = 120_000;

/** A stand-in made at run time: a credential in a test is never a literal. */
const token = crypto.randomUUID();

const v1 = (name: string) => loadInfluxCapture("1.13.1", name);
const v3 = (name: string) => loadInfluxCapture("3.12.0-core", name);

/** The InfluxQL statement each run sends: the text the 1.13.1 preview capture was taken with. */
const INFLUXQL_STATEMENT = v1("preview-home").request.form?.q as string;
/** The SQL statement: the text the 3.12.0 Core keyword capture was taken with. */
const SQL_STATEMENT = (v3("sql-keyword-select").request.body as { q: string }).q;

let scratch = "";
let server: Server | undefined;
let port = 0;
const received: string[] = [];

/** The capture that answers one request, chosen by its path, its credential and the statement it carries. */
function answerFor(method: string, url: string, bearer: boolean, body: string): InfluxCapture {
  const pathname = new URL(url, "http://listener").pathname;
  if (method === "GET" && pathname === "/ping") return bearer ? v3("ping-auth") : v1("ping-anon");
  if (method === "GET" && pathname === "/health") return v1("health-anon");
  if (method === "GET" && pathname === "/api/v3/configure/database") return v3("sql-databases");
  if (method === "POST" && pathname === "/query") {
    const q = new URLSearchParams(body).get("q");
    if (q === "SHOW DATABASES") return v1("show-databases-admin");
    if (q === INFLUXQL_STATEMENT) return v1("preview-home");
  }
  if (method === "POST" && pathname === "/api/v3/query_sql" && JSON.parse(body).q === SQL_STATEMENT) {
    return v3("sql-keyword-select");
  }
  throw new Error(`No capture answers ${method} ${url}`);
}

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "influxdb-node-runtime-"));
  await buildPackage({ outdir: path.join(scratch, "out"), metafile: undefined });
  server = createServer((request, response) => {
    const bearer = request.headers.authorization === `Bearer ${token}`;
    received.push(
      `${bearer ? "bearer" : "none"} ${request.method} ${new URL(request.url ?? "/", "http://listener").pathname}`,
    );
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      let answer: InfluxCapture;
      try {
        answer = answerFor(request.method ?? "", request.url ?? "/", bearer, Buffer.concat(chunks).toString("utf8"));
      } catch (error) {
        response.writeHead(500, { "content-type": "text/plain" });
        response.end((error as Error).message);
        return;
      }
      response.writeHead(answer.status, answer.contentType === null ? {} : { "content-type": answer.contentType });
      response.end(answer.body);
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
 * pass-through egress service over Node's own lookup, opens each engine, runs its statement and prints each answer as
 * one JSON line. The statements and the token come in as arguments, so the program holds no fixture.
 */
const PROGRAM = `
import { lookup } from "node:dns";
import { pathToFileURL } from "node:url";
const [, , entry, port, token, influxql, sql] = process.argv;
// A URL, not the path: on Windows an absolute path is not an import specifier.
const { default: record } = await import(pathToFileURL(entry).href);
const env = { get: () => undefined };
const socketEgress = { lookup: () => lookup };
const context = () => ({ deadline: Date.now() + 30000, signal: AbortSignal.timeout(30000), env, socketEgress });
const policy = { readOnly: false, sendsStatements: true, allowExternalFileAccess: false, refuseWrites: false, managed: false, literalSeedFile: false };
for (const [engine, connection, statement] of [
  ["influxdb", { host: "127.0.0.1", port: Number(port), database: "home" }, influxql],
  ["influxdb3", { host: "127.0.0.1", port: Number(port), database: "home", password: token }, sql],
]) {
  const { handle } = await record.impl.open({
    ...context(), engine, connectionId: "node-runtime-" + engine, connection,
    egress: { blocksPrivateHosts: false, source: "default" }, trust: { certificates: [] }, policy,
  });
  const answer = await record.impl.console.execute(handle, { statement, page: { unlimited: true } }, context());
  const [result] = answer.results;
  const batch = await result.next({ maxRows: 1000, maxBytes: 1000000, measure: () => 1 });
  await result.close();
  await record.impl.close(handle, context());
  const columns = result.columns.map((column) => column.name);
  process.stdout.write(JSON.stringify({ engine, runtime: typeof process.versions.bun, columns, rows: batch.rows.length }) + "\\n");
}
`;

describe("the built bundle under Node", () => {
  test(
    "the built bundle under Node opens each engine on a local server and runs one statement from the recorded answers",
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
          String(port),
          token,
          INFLUXQL_STATEMENT,
          SQL_STATEMENT,
        ],
        { stdout: "pipe", stderr: "pipe", timeout: 60_000 },
      );
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      if (exitCode !== 0) {
        throw new Error(
          `the Node child failed with exit ${exitCode} (signal ${child.signalCode ?? "none"}): ${stderr}`,
        );
      }
      const lines = stdout.split(/\r?\n/).filter((line) => line !== "");
      expect(lines.map((line) => JSON.parse(line))).toEqual([
        { engine: "influxdb", runtime: "undefined", columns: ["time", "co", "hum", "room", "temp"], rows: 1 },
        { engine: "influxdb3", runtime: "undefined", columns: ["Int64(1)"], rows: 1 },
      ]);
      expect(received).toEqual([
        "none GET /ping",
        "none GET /health",
        "none POST /query",
        "none POST /query",
        "bearer GET /ping",
        "bearer GET /api/v3/configure/database",
        "bearer POST /api/v3/query_sql",
      ]);
    },
    BOUND_MS,
  );
});
