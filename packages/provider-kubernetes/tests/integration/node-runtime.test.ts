/**
 * The package's built bundle under a real Node, as production runs it, beside the Bun this suite runs under: the build
 * writes the manifest's entry and the notices and nothing else, and the bundle, loaded by `node` in a child, answers
 * the record. The record, built by the entry with no seam, opens on a local node:http server this file starts, which
 * answers as an API server from the fake cluster's answers (tests/helpers/cluster.ts), over plain HTTP to the loopback
 * address with the loopback switch on in the child's declared environment, as an operator's loopback run sets it.
 *
 * The child is bounded in memory and in time, and its stdout is read line by line whatever the line ending, since a
 * child's stdout ends lines with CRLF on Windows.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPackage } from "../../build-steps.mjs";
import { fakeCluster } from "../helpers/cluster";

const BOUND_MS = 120_000;

let scratch = "";
let server: Server | undefined;
let port = 0;
const received: string[] = [];

/** The fake cluster's answers, as one API server answers them over HTTP. */
const answer = fakeCluster({
  lists: { "/api/v1/namespaces": [{ name: "default" }, { name: "shop" }] },
  allows: (attributes) => attributes.resource === "secrets",
});

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "kubernetes-node-runtime-"));
  await buildPackage({ outdir: path.join(scratch, "out"), metafile: path.join(scratch, "meta.json") });
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", async () => {
      const body = chunks.length === 0 ? undefined : Buffer.concat(chunks).toString("utf8");
      const line = `${request.method} ${request.url}`;
      received.push(line);
      const sent = await answer(
        {
          method: request.method as "GET" | "POST",
          url: `http://127.0.0.1:${port}${request.url}`,
          signal: new AbortController().signal,
          maxResponseBytes: 16 * 1024 * 1024,
          ...(body === undefined ? {} : { body }),
        },
        line,
      );
      response.writeHead(sent.status, { "content-type": sent.contentType ?? "application/json" });
      response.end(sent.text);
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
}, BOUND_MS);

afterAll(async () => {
  await new Promise<void>((resolve) => {
    if (server === undefined) resolve();
    else server.close(() => resolve());
  });
  rmSync(scratch, { recursive: true, force: true });
});

/**
 * The program the Node child runs: it imports the bundle, then calls the record's own implementation, as the host does
 * after admission, with an egress service over Node's own lookup and the loopback switch on, and prints what it saw as
 * one JSON line: the console read's rows, the check's caution ids and the health answer's size.
 */
const PROGRAM = `
import { lookup } from "node:dns";
import { pathToFileURL } from "node:url";
const [, , entry, port] = process.argv;
// A URL, not the path: on Windows an absolute path is not an import specifier.
const { default: record } = await import(pathToFileURL(entry).href);
const env = { get: (name) => (name === "KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT" ? "true" : undefined) };
const socketEgress = { lookup: () => lookup };
const context = () => ({ deadline: Date.now() + 30000, signal: AbortSignal.timeout(30000), env, socketEgress });
const policy = { readOnly: false, sendsStatements: true, allowExternalFileAccess: false, refuseWrites: false, managed: false, literalSeedFile: false };
const opened = await record.impl.open({
  ...context(), engine: "kubernetes", connectionId: "node-runtime",
  connection: { host: "127.0.0.1", port: Number(port), database: "shop" }, tls: { mode: "disable" },
  statementTimeoutMs: 30000, egress: { blocksPrivateHosts: false, source: "default" }, trust: { certificates: [] }, policy,
});
const answer = await record.impl.console.execute(opened.handle, { statement: "kubectl version", page: { unlimited: true } }, context());
const [result] = answer.results;
const batch = await result.next({ maxRows: 1000, maxBytes: 1000000, measure: () => 1 });
await result.close();
const checked = await record.impl.testConnection.check(opened.handle, context());
const health = await record.impl.health(opened.handle, context());
await record.impl.close(opened.handle, context());
process.stdout.write(JSON.stringify({
  runtime: typeof process.versions.bun, rows: batch.rows,
  cautions: checked.cautions.map((caution) => caution.id), size: health.databaseSize,
}) + "\\n");
`;

describe("the built bundle under Node", () => {
  test("the build writes the entry and the notices alone", () => {
    const out = path.join(scratch, "out");
    expect(readdirSync(out).sort()).toEqual(["THIRD_PARTY_NOTICES.txt", "dist"]);
    expect(readdirSync(path.join(out, "dist"))).toEqual(["index.mjs"]);
  });

  test(
    "the entry's record opens, runs a console read, Test Connection's check and health, and closes",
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
      if (exitCode !== 0)
        throw new Error(`the child failed with exit ${exitCode}, signal ${child.signalCode ?? "none"}: ${stderr}`);
      const lines = stdout.split(/\r?\n/).filter((line) => line !== "");
      expect(lines).toHaveLength(1);
      const seen = JSON.parse(lines[0] as string);
      expect(seen.runtime).toBe("undefined");
      expect(JSON.stringify(seen.rows)).toContain("v1.35.5+k3s1");
      expect(seen.cautions).toEqual(["held-rights"]);
      // The open's discovery and namespace list, the console's version read, the check's reviews, then health.
      expect(received.slice(0, 3)).toEqual([
        "GET /api",
        "GET /apis",
        "GET /api/v1/namespaces?limit=500&includeObject=None",
      ]);
      expect(received.filter((line) => line.startsWith("POST "))).toHaveLength(6);
      expect(received.slice(-2)).toEqual(["GET /readyz", "GET /version"]);
    },
    BOUND_MS,
  );
});
