/**
 * The package's built bundle under a real Node, as production runs it, and under Bun: the bundle loaded in a child,
 * its record opened on an in-process RESP peer this process serves on loopback (tests/helpers/resp-peer.ts), one
 * `PING` run through the console, and the session closed. Importing the entry loads no driver; the first open loads
 * the driver chunk, whose patched ioredis names its own version, 5.11.1, in `CLIENT SETINFO LIB-VER` (the build's
 * exact rewrite of `getPackageMeta`). Each child is bounded in time by the spawn's timeout, and the Node child in
 * memory by `--max-old-space-size=256` (Bun takes no heap ceiling, and this case allocates nothing unbounded); its
 * stdout is read line by line whatever the line ending, since a child's stdout ends lines with CRLF on Windows.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPackage } from "../../build-steps.mjs";
import { RespPeer } from "../helpers/resp-peer";
import { howItFailed } from "../helpers/spawn-outcome";

const BOUND_MS = 120_000;

let scratch = "";
let peer: RespPeer | undefined;

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "redis-node-runtime-"));
  await buildPackage({ outdir: path.join(scratch, "out"), metafile: undefined });
  peer = await RespPeer.start((words) => (words[0]?.toUpperCase() === "PING" ? { status: "PONG" } : undefined));
}, BOUND_MS);

afterAll(async () => {
  await peer?.close();
  rmSync(scratch, { recursive: true, force: true });
});

/**
 * The program a child runs: it imports the entry, says which modules the runtime had loaded by then that name ioredis,
 * calls the record's own implementation as the host does after admission, and prints what it read as one JSON line.
 */
const PROGRAM = `
import { pathToFileURL } from "node:url";
const [, , entry, port] = process.argv;
// A URL, not the path: on Windows an absolute path is not an import specifier.
const { default: record } = await import(pathToFileURL(entry).href);
const env = { get: () => undefined };
const context = () => ({ deadline: Date.now() + 30000, signal: AbortSignal.timeout(30000), env });
const policy = { readOnly: false, sendsStatements: true, allowExternalFileAccess: false, refuseWrites: false, managed: false, literalSeedFile: false };
const { handle } = await record.impl.open({
  ...context(), engine: "redis", connectionId: "node-runtime",
  connection: { host: "127.0.0.1", port: Number(port) },
  egress: { blocksPrivateHosts: false, source: "default" }, trust: { certificates: [] }, policy,
});
const answer = await record.impl.console.execute(handle, { statement: "PING", page: { unlimited: true } }, context());
const [result] = answer.results;
const batch = await result.next({ maxRows: 10, maxBytes: 65536, measure: (row) => JSON.stringify(row).length });
await result.close();
await record.impl.close(handle, context());
process.stdout.write(JSON.stringify({ bun: typeof process.versions.bun, columns: result.columns.map((c) => c.name), rows: batch.rows }) + "\\n");
`;

/** The one JSON line the program printed under `runtime`, Node's child with its memory bound. */
async function run(runtime: "node" | "bun"): Promise<{ bun: string; columns: string[]; rows: unknown[][] }> {
  const binary = runtime === "node" ? Bun.which("node") : process.execPath;
  if (binary === null) throw new Error("node is not on PATH: production runs the package under Node.js");
  const program = path.join(scratch, `program-${runtime}.mjs`);
  writeFileSync(program, PROGRAM);
  const bound = runtime === "node" ? ["--max-old-space-size=256"] : [];
  const child = Bun.spawn(
    [binary, ...bound, program, path.join(scratch, "out", "dist", "index.mjs"), String(peer?.port)],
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
  return JSON.parse(lines[0] as string);
}

describe("the built bundle", () => {
  for (const runtime of ["node", "bun"] as const) {
    test(
      `the built bundle under ${runtime} answers PING on the first open and sends the driver version it carries`,
      async () => {
        const before = peer?.commands.length ?? 0;
        const answer = await run(runtime);
        expect(answer.bun).toBe(runtime === "node" ? "undefined" : "string");
        expect(answer.columns).toEqual(["result"]);
        expect(answer.rows).toEqual([["PONG"]]);
        const sent = peer?.commands.slice(before) ?? [];
        const setinfo = sent.filter((words) => words[0]?.toUpperCase() === "CLIENT");
        // The version the build read from the ioredis it bundles, never "error-fetching-version" (A5).
        expect(setinfo.map((words) => words.slice(1).map((word) => word.toUpperCase()))).toContainEqual([
          "SETINFO",
          "LIB-VER",
          "5.11.1",
        ]);
        expect(sent.filter((words) => words[0]?.toUpperCase() === "PING")).toHaveLength(1);
      },
      BOUND_MS,
    );
  }
});
