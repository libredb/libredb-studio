/**
 * The package's built bundle under a real Node, as production runs it, beside the Bun this suite runs under: the
 * bundle loaded by `node` in a child, its record opened on a management API and an AMQP peer this process serves, and
 * one stream read back. The child is bounded in memory and in time, and its stdout is read line by line whatever the
 * line ending, since a child's stdout ends lines with CRLF on Windows.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPackage } from "../../build-steps.mjs";
import { closeSteps, type FakePeer, handshakeSteps, message, startFakePeer } from "../helpers/fake-peer";
import { closeAll, httpListener, type Listener } from "../helpers/listeners";
import { howItFailed } from "../helpers/spawn-outcome";

const BOUND_MS = 120_000;

let scratch = "";
let peer: FakePeer | undefined;
let management: Listener | undefined;

/** The management API's three answers the open and the read ask for: who, which version, and the stream's type. */
const ANSWERS: Readonly<Record<string, string>> = {
  "/api/whoami": '{"name":"studio-reader","tags":["management"]}',
  "/api/overview": '{"rabbitmq_version":"4.3.6","product_name":"RabbitMQ"}',
  "/api/queues/%2F/orders": '{"type":"stream","online":["rabbit@a"],"members":["rabbit@a"]}',
};

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "rabbitmq-node-runtime-"));
  await buildPackage({ outdir: path.join(scratch, "out"), metafile: undefined });
  management = await httpListener((request, response) => {
    const answer = ANSWERS[new URL(request.url ?? "/", "http://localhost").pathname];
    response.writeHead(answer === undefined ? 404 : 200, { "content-type": "application/json" });
    response.end(answer ?? '{"error":"not_found","reason":"Object Not Found"}');
  });
  peer = await startFakePeer([
    ...handshakeSteps(),
    { send: message({ deliveryTag: BigInt(1), offset: BigInt(7), body: new TextEncoder().encode('{"n":7}') }) },
    { expect: { classId: 60, methodId: 80 } },
    ...closeSteps,
  ]);
}, BOUND_MS);

afterAll(async () => {
  await peer?.stop();
  await closeAll();
  rmSync(scratch, { recursive: true, force: true });
});

/**
 * The program the Node child runs: it calls the record's own implementation, as the host does after admission, with a
 * pass-through egress service over Node's own lookup, and prints the answer as one JSON line.
 */
const PROGRAM = `
import { lookup } from "node:dns";
import { pathToFileURL } from "node:url";
const [, , entry, managementPort, amqpPort, password] = process.argv;
// A URL, not the path: on Windows an absolute path is not an import specifier.
const { default: record } = await import(pathToFileURL(entry).href);
const env = { get: () => undefined };
const socketEgress = { lookup: () => lookup };
const context = () => ({ deadline: Date.now() + 30000, signal: AbortSignal.timeout(30000), env, socketEgress });
const policy = { readOnly: false, sendsStatements: true, allowExternalFileAccess: false, refuseWrites: false, managed: false, literalSeedFile: false };
const connection = { host: "127.0.0.1", port: Number(managementPort), amqpPort, user: "studio-reader", password };
const { handle, cautions } = await record.impl.open({
  ...context(), engine: "rabbitmq", connectionId: "node-runtime", connection, tls: { mode: "disable" },
  egress: { blocksPrivateHosts: false, source: "default" }, trust: { certificates: [] }, policy,
});
const statement = '{"vhost": "/", "stream": "orders", "from": "first", "limit": 1}';
const answer = await record.impl.console.execute(handle, { statement, page: { unlimited: true } }, context());
const [result] = answer.results;
const batch = await result.next({ maxRows: 1000, maxBytes: 1000000, measure: () => 1 });
await record.impl.close(handle, context());
const columns = result.columns.map((column) => column.name);
const rows = batch.rows.map((row) => ({ offset: row[columns.indexOf("offset")], payload: row[columns.indexOf("payload")] }));
process.stdout.write(JSON.stringify({ runtime: typeof process.versions.bun, cautions, columns, rows }) + "\\n");
`;

describe("the built bundle under Node", () => {
  test(
    "the built bundle under Node opens a broker and reads a stream from the fake peer",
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
          String(management?.port),
          String(peer?.port),
          crypto.randomUUID(),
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
      expect(answer.columns).toEqual([
        "offset",
        "timestamp",
        "exchange",
        "routing_key",
        "headers",
        "properties",
        "payload",
        "payload_encoding",
        "payload_bytes",
      ]);
      expect(answer.rows).toEqual([{ offset: "7", payload: { n: 7 } }]);
      expect(peer?.dials).toBe(1);
    },
    BOUND_MS,
  );
});
