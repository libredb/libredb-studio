/**
 * The package's built bundle under a real Node, as production runs it, beside the Bun this suite runs under: the
 * bundle loaded by `node` in a child, its record opened against the emulator, here a local node:http server that answers
 * from what the pinned emulator 1.22.0 answered the same requests (the package's tests/fixtures/firestore/1.22.0/
 * console capture, read through tests/helpers/firestore-replay.ts), and one console statement read back over the SDK's
 * own text transport. The emulator is named by `FIRESTORE_EMULATOR_HOST`, which the child's environment reader answers
 * as Studio's host answers a declared variable. The child is bounded in memory and in time, and its stdout is read line
 * by line whatever the line ending, since a child's stdout ends lines with CRLF on Windows.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPackage } from "../../build-steps.mjs";
import { readCapture, replayAnswer, UNRECORDED_ANSWER } from "../helpers/firestore-replay";
import { FIRESTORE_EMULATOR, FIRESTORE_STATEMENTS } from "../live/firestore-evidence-plan";

const BOUND_MS = 120_000;
const CAPTURE = readCapture(path.resolve(import.meta.dir, "../fixtures/firestore/1.22.0/console.json"));
/** The plan's first statement, the tree click's preview of `users`, which the console capture answered. */
const STATEMENT = FIRESTORE_STATEMENTS[0]?.text ?? "";

let scratch = "";
let server: Server | undefined;
let port = 0;
const received: string[] = [];
const missed: string[] = [];

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "firestore-node-runtime-"));
  await buildPackage({ outdir: path.join(scratch, "out"), metafile: undefined });
  const answer = replayAnswer(CAPTURE.exchanges);
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const method = request.method === "POST" ? "POST" : "GET";
      const requestPath = request.url ?? "/";
      const body = chunks.length === 0 ? undefined : Buffer.concat(chunks).toString("utf8");
      received.push(`${method} ${new URL(requestPath, "http://127.0.0.1").pathname}`);
      const replayed = answer("emulator", { method, path: requestPath, ...(body === undefined ? {} : { body }) });
      if (replayed === UNRECORDED_ANSWER) missed.push(`${method} ${requestPath}`);
      response.writeHead(replayed.status, { "content-type": replayed.contentType ?? "application/json" });
      response.end(replayed.text);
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
 * pass-through egress service over Node's own lookup and an environment that sets `FIRESTORE_EMULATOR_HOST` alone,
 * and prints the answer as one JSON line.
 */
const PROGRAM = `
import { lookup } from "node:dns";
import { pathToFileURL } from "node:url";
const [, , entry, port, project, statement] = process.argv;
// A URL, not the path: on Windows an absolute path is not an import specifier.
const { default: record } = await import(pathToFileURL(entry).href);
const env = { get: (name) => (name === "FIRESTORE_EMULATOR_HOST" ? "127.0.0.1:" + port : undefined) };
const socketEgress = { lookup: () => lookup };
const context = () => ({ deadline: Date.now() + 30000, signal: AbortSignal.timeout(30000), env, socketEgress });
const policy = { readOnly: false, sendsStatements: true, allowExternalFileAccess: false, refuseWrites: false, managed: false, literalSeedFile: false };
const { handle } = await record.impl.open({
  ...context(), engine: "firestore", connectionId: "node-runtime", connection: { database: project },
  egress: { blocksPrivateHosts: false, source: "default" }, trust: { certificates: [] }, policy,
});
const { cautions } = await record.impl.testConnection.check(handle, context());
const answer = await record.impl.console.execute(handle, { statement, page: { unlimited: true } }, context());
const [result] = answer.results;
const batch = await result.next({ maxRows: 1000, maxBytes: 1000000, measure: () => 1 });
await record.impl.close(handle, context());
const columns = result.columns.map((column) => column.name);
process.stdout.write(JSON.stringify({ runtime: typeof process.versions.bun, cautions, columns, rows: batch.rows.length }) + "\\n");
`;

describe("the built bundle under Node", () => {
  test(
    "the built bundle opens against the emulator replay under Node",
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
          FIRESTORE_EMULATOR.project,
          STATEMENT,
        ],
        { stdout: "pipe", stderr: "pipe", timeout: 60_000 },
      );
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      if (exitCode !== 0) {
        throw new Error(`the Node child failed with exit ${exitCode}, signal ${String(child.signalCode)}: ${stderr}`);
      }
      const lines = stdout.split(/\r?\n/).filter((line) => line !== "");
      expect(lines).toHaveLength(1);
      const answer = JSON.parse(lines[0] as string);
      // Run by Node, not Bun: the runtime production loads a package bundle under.
      expect(answer.runtime).toBe("undefined");
      expect(answer.cautions.map((caution: { id: string }) => caution.id)).toEqual(["emulator"]);
      expect(answer.columns[0]).toBe("__name__");
      expect(answer.rows).toBeGreaterThan(0);
      // The open's one id page, then the statement's one query, each answered from the capture, and nothing else.
      expect(received.map((line) => line.split(":").at(-1))).toEqual(["listCollectionIds", "runQuery"]);
      expect(missed).toEqual([]);
    },
    BOUND_MS,
  );
});
