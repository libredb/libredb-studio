/**
 * The package's built bundle under a real Node, as production runs it, beside the Bun this suite runs under: the
 * bundle loaded by `node` in a child, which records every module it loads through a load hook (`module.registerHooks`,
 * Node's documented synchronous hooks) and reads whether a chunk that holds the Parquet driver was loaded after the
 * entry's import, after the record's open and a console read, and after the first Parquet preview. The record, built
 * by the entry with no seam, opens on a local node:http server this file starts, which answers as an S3 server: the
 * bucket list, and one Parquet object of the package's preview fixtures by byte range. The driver chunks are named by
 * the build's own metafile. The child is bounded in memory and in time, and its stdout is read line by line whatever
 * the line ending, since a child's stdout ends lines with CRLF on Windows.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPackage } from "../../build-steps.mjs";
import { bucketsXml } from "../helpers/fake-transport";
import { howItFailed } from "../helpers/spawn-outcome";

const BOUND_MS = 120_000;
const PARQUET = readFileSync(path.join(import.meta.dir, "../fixtures/s3/preview/fx-snappy.parquet"));
const ETAG = '"node-runtime"';

let scratch = "";
let server: Server | undefined;
let port = 0;
/** The outputs that hold the Parquet driver, as paths relative to the build's dist/ directory. */
let driverChunks: string[] = [];
const received: string[] = [];

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "s3-node-runtime-"));
  const metafile = path.join(scratch, "meta.json");
  await buildPackage({ outdir: path.join(scratch, "out"), metafile });
  const meta = JSON.parse(readFileSync(metafile, "utf8")) as { outputs: Record<string, { inputs: object }> };
  driverChunks = Object.entries(meta.outputs)
    .filter(([, output]) => Object.keys(output.inputs).some((input) => /node_modules\/hyparquet/.test(input)))
    // The metafile names an output relative to the build's working directory; the part after dist/ is its own.
    .map(([output]) => output.slice(output.lastIndexOf("/dist/") + "/dist/".length));
  server = createServer((request, response) => {
    received.push(`${request.method} ${request.url}`);
    const url = new URL(request.url ?? "/", "http://listener");
    if (url.pathname === "/") {
      const body = bucketsXml(["sales"]);
      response.writeHead(200, { "content-type": "application/xml", "content-length": Buffer.byteLength(body) });
      response.end(body);
      return;
    }
    if (url.pathname !== "/sales/fx-snappy.parquet") {
      response.writeHead(404, { "content-type": "application/xml" });
      response.end("<Error><Code>NoSuchKey</Code></Error>");
      return;
    }
    const headers = { "content-type": "application/octet-stream", etag: ETAG };
    if (request.method === "HEAD") {
      response.writeHead(200, { ...headers, "content-length": PARQUET.length });
      response.end();
      return;
    }
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? "");
    if (range === null) {
      response.writeHead(200, { ...headers, "content-length": PARQUET.length });
      response.end(PARQUET);
      return;
    }
    const size = PARQUET.length;
    const start = range[1] === "" ? size - Number(range[2]) : Number(range[1]);
    const end = range[1] === "" || range[2] === "" ? size - 1 : Math.min(Number(range[2]), size - 1);
    response.writeHead(206, {
      ...headers,
      "content-range": `bytes ${start}-${end}/${size}`,
      "content-length": end - start + 1,
    });
    response.end(PARQUET.subarray(start, end + 1));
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
 * The program the Node child runs: it imports the bundle, then calls the record's own implementation, as the host
 * does after admission, with a pass-through egress service over Node's own lookup, and prints what it saw as one JSON
 * line: whether a driver chunk was loaded at each step, the console read's rows and the Source document's part ids.
 */
const PROGRAM = `
import { lookup } from "node:dns";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
const [, , entry, port, chunks] = process.argv;
const driver = JSON.parse(chunks);
const loaded = [];
registerHooks({ load: (url, context, nextLoad) => { loaded.push(url); return nextLoad(url, context); } });
const driverLoaded = () => loaded.some((url) => driver.some((chunk) => url.endsWith("/dist/" + chunk)));
// A URL, not the path: on Windows an absolute path is not an import specifier.
const { default: record } = await import(pathToFileURL(entry).href);
const afterImport = driverLoaded();
const env = { get: () => undefined };
const socketEgress = { lookup: () => lookup };
const context = () => ({ deadline: Date.now() + 30000, signal: AbortSignal.timeout(30000), env, socketEgress });
const policy = { readOnly: false, sendsStatements: true, allowExternalFileAccess: false, refuseWrites: false, managed: false, literalSeedFile: false };
const { handle } = await record.impl.open({
  ...context(), engine: "s3", connectionId: "node-runtime",
  connection: { host: "127.0.0.1", port: Number(port), user: "", password: "" },
  egress: { blocksPrivateHosts: false, source: "default" }, trust: { certificates: [] }, policy,
});
const answer = await record.impl.console.execute(handle, { statement: "aws s3api list-buckets", page: { unlimited: true } }, context());
const [result] = answer.results;
const batch = await result.next({ maxRows: 1000, maxBytes: 1000000, measure: () => 1 });
await result.close();
const afterRead = driverLoaded();
const document = await record.impl.objects.source(handle, { path: ["sales/fx-snappy.parquet"], kind: "object" }, context());
const afterPreview = driverLoaded();
await record.impl.close(handle, context());
process.stdout.write(JSON.stringify({
  runtime: typeof process.versions.bun, afterImport, afterRead, afterPreview,
  rows: batch.rows, parts: document.parts.map((part) => part.id),
}) + "\\n");
`;

describe("the built bundle under Node", () => {
  test(
    "the entry's import and a console read load no driver chunk, and the first Parquet preview loads it and reads the object",
    async () => {
      const node = Bun.which("node");
      if (node === null) throw new Error("node is not on PATH: production runs the package under Node.js");
      expect(driverChunks.length).toBeGreaterThan(0);
      const program = path.join(scratch, "program.mjs");
      writeFileSync(program, PROGRAM);
      const child = Bun.spawn(
        [
          node,
          "--max-old-space-size=256",
          program,
          path.join(scratch, "out", "dist", "index.mjs"),
          String(port),
          JSON.stringify(driverChunks),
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
      expect(answer.afterImport).toBe(false);
      expect(answer.afterRead).toBe(false);
      expect(answer.afterPreview).toBe(true);
      expect(answer.rows).toEqual([["sales", "2026-10-09T13:13:17.442Z"]]);
      expect(answer.parts[0]).toBe("metadata");
      expect(answer.parts).toContain("rows");
      // The open's probe and the console's list, then the object's HEAD and its ranged reads: GET and HEAD only.
      expect(received.slice(0, 3)).toEqual([
        "GET /?max-buckets=10000",
        "GET /?max-buckets=10000",
        "HEAD /sales/fx-snappy.parquet",
      ]);
      expect(received.every((line) => line.startsWith("GET ") || line.startsWith("HEAD "))).toBe(true);
    },
    BOUND_MS,
  );
});
