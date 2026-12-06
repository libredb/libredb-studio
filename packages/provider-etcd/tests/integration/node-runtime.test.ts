/**
 * The package's built bundle under a real Node, as production runs it, beside the Bun this suite runs under: the
 * bundle loaded by `node` in a child, which records every module it loads through a load hook (`module.registerHooks`,
 * Node's documented synchronous hooks) and reads whether the driver's chunk, `chunks/wire-<hash>.mjs`, was loaded
 * before and after the record's first open, its record opened on a local gRPC server this file starts from the
 * package's own descriptor, answering from what etcd v3.7.2 answered (the package's tests/fixtures/etcd/etcd captures
 * auth-status-off, status and range-key), and one console command read back. The child is bounded in memory and in
 * time, and its stdout is read line by line whatever the line ending, since a child's stdout ends lines with CRLF on
 * Windows.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  loadPackageDefinition,
  Server,
  ServerCredentials,
  type ServiceDefinition,
  type UntypedServiceImplementation,
} from "@grpc/grpc-js";
import { buildPackage } from "../../build-steps.mjs";
import { etcdDefinition } from "../../src/grpc-client";
import { etcdFixture } from "../helpers/fixtures";
import { howItFailed } from "../helpers/spawn-outcome";

const BOUND_MS = 120_000;

/** A capture's answer, its bytes as the wire carries them. */
function captured(name: string): object {
  return etcdFixture<object>(`etcd/${name}`);
}

let scratch = "";
let server: Server | undefined;
let port = 0;
const received: string[] = [];

/** A unary handler that records its method and answers `answer`. */
function answering(method: string, answer: object) {
  return (_call: unknown, callback: (error: null, answer: object) => void) => {
    received.push(method);
    callback(null, answer);
  };
}

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "etcd-node-runtime-"));
  await buildPackage({ outdir: path.join(scratch, "out"), metafile: undefined });
  const etcdserverpb = loadPackageDefinition(etcdDefinition()).etcdserverpb as Record<
    string,
    { readonly service: ServiceDefinition }
  >;
  server = new Server();
  const services: ReadonlyArray<readonly [string, UntypedServiceImplementation]> = [
    ["Auth", { AuthStatus: answering("Auth/AuthStatus", captured("auth-status-off")) }],
    ["Maintenance", { Status: answering("Maintenance/Status", captured("status")) }],
    ["KV", { Range: answering("KV/Range", captured("range-key")) }],
  ];
  for (const [name, implementation] of services) {
    const service = etcdserverpb[name]?.service;
    if (service === undefined) throw new Error(`the descriptor holds no etcdserverpb.${name}`);
    server.addService(service, implementation);
  }
  port = await new Promise<number>((resolve, reject) =>
    server?.bindAsync("127.0.0.1:0", ServerCredentials.createInsecure(), (error, bound) =>
      error ? reject(error) : resolve(bound),
    ),
  );
}, BOUND_MS);

afterAll(async () => {
  server?.forceShutdown();
  rmSync(scratch, { recursive: true, force: true });
});

/**
 * The program the Node child runs: it imports the bundle, reads whether the driver's chunk was loaded, then calls the
 * record's own implementation, as the host does after admission, with a pass-through egress service over Node's own
 * lookup, and prints what it saw as one JSON line.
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
const { handle } = await record.impl.open({
  ...context(), engine: "etcd", connectionId: "node-runtime", connection: { host: "127.0.0.1", port: Number(port) },
  egress: { blocksPrivateHosts: false, source: "default" }, trust: { certificates: [] }, policy,
});
const afterOpen = wireLoaded();
const answer = await record.impl.console.execute(handle, { statement: "get /app/cfg", page: { unlimited: true } }, context());
const [result] = answer.results;
const batch = await result.next({ maxRows: 1000, maxBytes: 1000000, measure: () => 1 });
await record.impl.close(handle, context());
const columns = result.columns.map((column) => column.name);
const row = Object.fromEntries(columns.map((name, index) => [name, batch.rows[0][index]]));
process.stdout.write(JSON.stringify({ runtime: typeof process.versions.bun, afterImport, afterOpen, key: row.key, value: row.value }) + "\\n");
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
      expect(answer.key).toBe("/app/cfg");
      expect(typeof answer.value).toBe("string");
      expect(received).toEqual(["Auth/AuthStatus", "Maintenance/Status", "KV/Range"]);
    },
    BOUND_MS,
  );
});
