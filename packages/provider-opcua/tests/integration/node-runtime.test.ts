/**
 * The package's built bundle under a real Node, as production runs it, beside the Bun this suite runs under: the
 * bundle loaded by `node` in a child, which records every module it loads through a load hook (`module.registerHooks`,
 * Node's documented synchronous hooks) and reads whether the driver's chunk, `chunks/wire-<hash>.mjs`, was loaded
 * before and after the record's first open, its record opened on an in-process OPC UA server this file starts, and
 * one console read answered, printed on a line of its own marked RESULT, since the library writes notes of its own to
 * stdout.
 *
 * The same bundle under Bun, on a host whose name resolves to a zone-indexed link-local address (the child's
 * `dns.lookup` answers one): the library's own lookup of this host's name at its evaluation meets the address Bun's
 * `dns.lookupService` throws for from inside a callback, uncaught, so the guard installed inside the built chunk before
 * the library is what keeps that child alive; an uncaught error ends it with exit 3. Node answers the same address
 * through the callback (measured on Node 24.22.1: `EAI_AGAIN`), so only the Bun child shows the guard's order.
 *
 * Each child's sockets resolve through an egress lookup that answers the loopback address, as Studio's service answers
 * for an address it admits. Each child is bounded in memory and in time, and its stdout is read line by line whatever
 * the line ending, since a child's stdout ends lines with CRLF on Windows.
 */
// The guard before the library's server, as the driver chunk's entry installs it.
import "../../src/hostname-guard";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { OPCUACertificateManager } from "node-opcua-certificate-manager";
import { OPCUAServer } from "node-opcua-server";
import { buildPackage } from "../../build-steps.mjs";
import { howItFailed } from "../helpers/spawn-outcome";

const BOUND_MS = 120_000;

let scratch = "";
let server: OPCUAServer | undefined;
let endpoint = "";

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "opcua-node-runtime-"));
  await buildPackage({ outdir: path.join(scratch, "out"), metafile: undefined });
  server = new OPCUAServer({
    port: 0,
    resourcePath: "/libredb-node-runtime",
    serverCertificateManager: new OPCUACertificateManager({
      rootFolder: path.join(scratch, "server-pki"),
      automaticallyAcceptUnknownCertificate: true,
    }),
    buildInfo: { productName: "libredb-node-runtime", buildNumber: "1", buildDate: new Date(0) },
  });
  await server.initialize();
  await server.start();
  endpoint = `opc.tcp://127.0.0.1:${server.endpoints[0]?.port}/libredb-node-runtime`;
}, BOUND_MS);

afterAll(async () => {
  await server?.shutdown(0);
  rmSync(scratch, { recursive: true, force: true });
});

/**
 * The program the Node child runs: it imports the bundle, reads whether the driver's chunk was loaded, then calls the record's own implementation, as the host does after admission,
 * with an editor's open, and prints what it saw as one JSON line.
 */
const PROGRAM = `
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
const [, , entry, endpoint, stateDirectory] = process.argv;
const loaded = [];
registerHooks({ load: (url, context, nextLoad) => { loaded.push(url); return nextLoad(url, context); } });
const wireLoaded = () => loaded.some((url) => /\\/chunks\\/wire-[^/]+\\.mjs$/.test(url));
// A URL, not the path: on Windows an absolute path is not an import specifier.
const { default: record } = await import(pathToFileURL(entry).href);
const afterImport = wireLoaded();
const env = { get: () => undefined };
const loopback = (_hostname, options, callback) => {
  if (options?.all === true) callback(null, [{ address: "127.0.0.1", family: 4 }]);
  else callback(null, "127.0.0.1", 4);
};
const socketEgress = { lookup: () => loopback };
const context = () => ({ deadline: Date.now() + 30000, signal: new AbortController().signal, env, socketEgress });
const policy = { readOnly: false, sendsStatements: true, allowExternalFileAccess: false, refuseWrites: false, managed: false, literalSeedFile: false };
const { handle } = await record.impl.open({
  ...context(), engine: "opcua", connectionId: "node-runtime", connection: { host: endpoint, securityMode: "None" },
  stateDirectory, egress: { blocksPrivateHosts: false, source: "default" }, trust: { certificates: [] }, policy,
});
const afterOpen = wireLoaded();
const answer = await record.impl.console.execute(handle, { statement: '{"read": ["i=2258"]}', page: { unlimited: true } }, context());
const [result] = answer.results;
const batch = await result.next({ maxRows: 1000, maxBytes: 1000000, measure: () => 1 });
await record.impl.close(handle, context());
const columns = result.columns.map((column) => column.name);
const rows = batch.rows.map((row) => ({ nodeId: row[columns.indexOf("nodeId")], statusCode: row[columns.indexOf("statusCode")] }));
process.stdout.write("RESULT " + JSON.stringify({ runtime: typeof process.versions.bun, afterImport, afterOpen, rows }) + "\\n");
// The library's own timers end with the process.
process.exit(0);
`;

describe("the built bundle under Node", () => {
  test(
    "the entry's import loads no driver, and the first open loads it and reads a server",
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
          endpoint,
          path.join(scratch, "client-pki"),
        ],
        { stdout: "pipe", stderr: "pipe", timeout: 60_000 },
      );
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      if (exitCode !== 0) throw new Error(`${howItFailed(child)}: ${stderr}`);
      // The library writes notes of its own to stdout (creating the client's certificate), so the answer is the marked line.
      const lines = stdout.split(/\r?\n/).filter((line) => line.startsWith("RESULT "));
      expect(lines, stdout).toHaveLength(1);
      const answer = JSON.parse((lines[0] as string).slice("RESULT ".length));
      expect(answer.runtime).toBe("undefined");
      expect(answer.afterImport).toBe(false);
      expect(answer.afterOpen).toBe(true);
      expect(answer.rows).toEqual([{ nodeId: "i=2258", statusCode: "Good" }]);
    },
    BOUND_MS,
  );
});

/**
 * The program the Bun child runs: it answers every name lookup with a zone-indexed address, imports the bundle and
 * opens the record, which loads the driver's chunk, reads one value, closes, and waits half a second for the library's
 * un-awaited lookup of this host's name to answer before it prints that it is alive.
 */
const BUN_PROGRAM = `
import dns from "node:dns";
import { pathToFileURL } from "node:url";
const [, , entry, endpoint, stateDirectory] = process.argv;
dns.lookup = (_name, options, callback) => {
  const answer = typeof options === "function" ? options : callback;
  queueMicrotask(() => answer(null, "fe80::18aa:2794:76e0:ef24%15", 6));
};
process.on("uncaughtException", (error) => {
  console.error("uncaught " + (error.code ?? "") + " " + error.message);
  process.exit(3);
});
const { default: record } = await import(pathToFileURL(entry).href);
const env = { get: () => undefined };
const loopback = (_hostname, options, callback) => {
  if (options?.all === true) callback(null, [{ address: "127.0.0.1", family: 4 }]);
  else callback(null, "127.0.0.1", 4);
};
const socketEgress = { lookup: () => loopback };
const context = () => ({ deadline: Date.now() + 30000, signal: new AbortController().signal, env, socketEgress });
const policy = { readOnly: false, sendsStatements: true, allowExternalFileAccess: false, refuseWrites: false, managed: false, literalSeedFile: false };
const { handle } = await record.impl.open({
  ...context(), engine: "opcua", connectionId: "bun-runtime", connection: { host: endpoint, securityMode: "None" },
  stateDirectory, egress: { blocksPrivateHosts: false, source: "default" }, trust: { certificates: [] }, policy,
});
await record.impl.close(handle, context());
setTimeout(() => {
  process.stdout.write("RESULT alive\\n");
  process.exit(0);
}, 500);
`;

describe("the built bundle under Bun", () => {
  test(
    "the built chunk installs its hostname guard before the library, so a zone-indexed host name raises nothing uncaught",
    async () => {
      const program = path.join(scratch, "bun-program.mjs");
      writeFileSync(program, BUN_PROGRAM);
      const child = Bun.spawn(
        [
          process.execPath,
          program,
          path.join(scratch, "out", "dist", "index.mjs"),
          endpoint,
          path.join(scratch, "bun-client-pki"),
        ],
        { stdout: "pipe", stderr: "pipe", timeout: 60_000 },
      );
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      if (exitCode !== 0) throw new Error(`${howItFailed(child)}: ${stderr}`);
      expect(stdout.split(/\r?\n/).filter((line) => line.startsWith("RESULT "))).toEqual(["RESULT alive"]);
      expect(stderr).not.toContain("uncaught");
    },
    BOUND_MS,
  );
});
