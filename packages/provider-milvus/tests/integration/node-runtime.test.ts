/**
 * The package's built bundle under a real Node, as production runs it, beside the Bun this suite runs under: the
 * bundle loaded by `node` in a child, which records every module it loads through a load hook (`module.registerHooks`,
 * Node's documented synchronous hooks) and reads whether the driver's chunk, `chunks/wire-<hash>.mjs`, was loaded
 * before and after the record's first open, its record opened on a local gRPC server this file starts from the allowlisted service, answering from
 * what Milvus 3.0.2 answered root (the package's tests/fixtures/milvus/milvus/ captures), and one console request read
 * back. The child is bounded in memory and in time, and its stdout is read line by line whatever the line ending, since
 * a child's stdout ends lines with CRLF on Windows.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Server, ServerCredentials, type ServerUnaryCall, type sendUnaryData } from "@grpc/grpc-js";
import { buildPackage } from "../../build-steps.mjs";
import { allowlistedService } from "../../src/grpc-client";
import { capturedAnswer, milvusCapture } from "../helpers/fixtures";
import { howItFailed } from "../helpers/spawn-outcome";

const BOUND_MS = 120_000;

let scratch = "";
let server: Server | undefined;
let port = 0;
const received: string[] = [];

type Unary = (call: ServerUnaryCall<Record<string, unknown>, object>, callback: sendUnaryData<object>) => void;

/** One RPC answered from the capture of root's call, every call it receives recorded by name. */
const answering =
  (rpc: string, capture: string): Unary =>
  (_call, callback) => {
    received.push(rpc);
    callback(null, capturedAnswer(milvusCapture(capture)));
  };

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "milvus-node-runtime-"));
  await buildPackage({ outdir: path.join(scratch, "out"), metafile: undefined });
  server = new Server();
  server.addService(allowlistedService(), {
    GetVersion: answering("GetVersion", "milvus/get-version-root"),
    ListDatabases: answering("ListDatabases", "milvus/list-databases-root"),
  });
  port = await new Promise<number>((resolve, reject) =>
    server?.bindAsync("127.0.0.1:0", ServerCredentials.createInsecure(), (error, bound) =>
      error ? reject(error) : resolve(bound),
    ),
  );
}, BOUND_MS);

afterAll(async () => {
  await new Promise<void>((resolve) => {
    if (server === undefined) resolve();
    else server.tryShutdown(() => resolve());
  });
  rmSync(scratch, { recursive: true, force: true });
});

/**
 * The program the Node child runs: it imports the bundle, reads whether `http2` was loaded, then calls the record's
 * own implementation, as the host does after admission, with a pass-through egress service over Node's own lookup,
 * and prints what it saw as one JSON line.
 */
const PROGRAM = `
import { lookup } from "node:dns";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
const [, , entry, port] = process.argv;
const loaded = [];
registerHooks({ load: (url, context, nextLoad) => { loaded.push(url); return nextLoad(url, context); } });
const wireLoaded = () => loaded.some((url) => /\\/chunks\\/wire-[^/]+\\.mjs$/.test(url));
// A URL, not the path: on Windows an absolute path is not an import specifier.
const { default: record } = await import(pathToFileURL(entry).href);
const afterImport = wireLoaded();
const env = { get: () => undefined };
const socketEgress = { lookup: () => lookup };
const context = () => ({ deadline: Date.now() + 30000, signal: AbortSignal.timeout(30000), env, socketEgress });
const policy = { readOnly: false, sendsStatements: true, allowExternalFileAccess: false, refuseWrites: false, managed: false, literalSeedFile: false };
const { handle, serverVersion } = await record.impl.open({
  ...context(), engine: "milvus", connectionId: "node-runtime", connection: { host: "127.0.0.1", port: Number(port) },
  egress: { blocksPrivateHosts: false, source: "default" }, trust: { certificates: [] }, policy,
});
const afterOpen = wireLoaded();
const statement = "POST /v2/vectordb/databases/list";
const answer = await record.impl.console.execute(handle, { statement, page: { unlimited: true } }, context());
const [result] = answer.results;
const batch = await result.next({ maxRows: 1000, maxBytes: 1000000, measure: () => 1 });
await record.impl.close(handle, context());
process.stdout.write(JSON.stringify({ runtime: typeof process.versions.bun, afterImport, afterOpen, serverVersion, rows: batch.rows }) + "\\n");
`;

describe("the built bundle under Node", () => {
  test(
    "the entry's import loads no driver, and the first open loads it and reads a server from the recorded answers",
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
      expect(answer.afterImport).toBe(false);
      expect(answer.afterOpen).toBe(true);
      expect(answer.serverVersion).toBe("3.0.2");
      expect(answer.rows).toEqual([["default"], ["probe_db"]]);
      expect(received).toEqual(["GetVersion", "ListDatabases"]);
    },
    BOUND_MS,
  );
});
