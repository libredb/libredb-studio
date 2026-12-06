/**
 * The package's built bundle under a real Node, as production runs it, and under Bun: the bundle loaded in a child,
 * its record opened on the in-process NETCONF device this process serves over real SSH (`capture-device.ts`), the
 * host key checked against its pin, the device's hello and YANG library read, health and the overview answered, and
 * the session closed with a close-session. The bundle carries ssh2 with no native binding, so this is the pure
 * JavaScript path. Each child is bounded in memory and in time, and its stdout is read line by line whatever the line
 * ending, since a child's stdout ends lines with CRLF on Windows.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPackage } from "../../build-steps.mjs";
import { type CaptureDevice, startCaptureDevice } from "../helpers/capture-device";
import { howItFailed } from "../helpers/spawn-outcome";

const BOUND_MS = 120_000;

let scratch = "";
let device: CaptureDevice | undefined;

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "netconf-node-runtime-"));
  await buildPackage({ outdir: path.join(scratch, "out"), metafile: undefined });
  device = await startCaptureDevice();
}, BOUND_MS);

afterAll(() => {
  device?.close();
  rmSync(scratch, { recursive: true, force: true });
});

/**
 * The program a child runs: it calls the record's own implementation, as the host does after admission, with an
 * egress service answering the runtime's own lookup, and prints what it read as one JSON line.
 */
const PROGRAM = `
import { lookup } from "node:dns";
import { pathToFileURL } from "node:url";
const [, , entry, port, pin, password] = process.argv;
// A URL, not the path: on Windows an absolute path is not an import specifier.
const { default: record } = await import(pathToFileURL(entry).href);
const env = { get: () => undefined };
const socketEgress = { lookup: () => lookup };
const context = () => ({ deadline: Date.now() + 30000, signal: AbortSignal.timeout(30000), env, socketEgress });
const policy = { readOnly: false, sendsStatements: true, allowExternalFileAccess: false, refuseWrites: false, managed: false, literalSeedFile: false };
const { handle } = await record.impl.open({
  ...context(), engine: "netconf", connectionId: "node-runtime",
  connection: { host: "127.0.0.1", port: Number(port), user: "ro-pass", password, hostKeyFingerprint: pin },
  egress: { blocksPrivateHosts: false, source: "default" }, trust: { certificates: [] }, policy,
});
const health = await record.impl.health(handle, context());
const panel = await record.impl.monitoring.panel(handle, { panel: "overview" }, context());
await record.impl.close(handle, context());
process.stdout.write(JSON.stringify({ bun: typeof process.versions.bun, health, version: panel.overview.version }) + "\\n");
`;

/** The one JSON line the program printed under `runtime`, with the memory bound the runtime takes. */
async function run(
  runtime: "node" | "bun",
): Promise<{ bun: string; health: { databaseSize: string }; version: string }> {
  const binary = runtime === "node" ? Bun.which("node") : process.execPath;
  if (binary === null) throw new Error("node is not on PATH: production runs the package under Node.js");
  const program = path.join(scratch, `program-${runtime}.mjs`);
  writeFileSync(program, PROGRAM);
  const bound = runtime === "node" ? ["--max-old-space-size=256"] : ["--smol"];
  const child = Bun.spawn(
    [
      binary,
      ...bound,
      program,
      path.join(scratch, "out", "dist", "index.mjs"),
      String(device?.port),
      device?.pin ?? "",
      randomUUID(),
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
  return JSON.parse(lines[0] as string);
}

describe("the built bundle", () => {
  test("the real build writes the entry, its chunks and the notices, and nothing else", () => {
    const out = path.join(scratch, "out");
    expect(readdirSync(out).sort()).toEqual(["THIRD_PARTY_NOTICES.txt", "dist"]);
    expect(readdirSync(path.join(out, "dist")).sort()).toEqual(["chunks", "index.mjs"]);
    const chunks = readdirSync(path.join(out, "dist", "chunks"));
    // The driver chunk, which only the record's one dynamic import reaches, and the code it shares with the entry.
    expect(chunks.filter((file) => file.startsWith("wire-"))).toHaveLength(1);
    expect(chunks.every((file) => file.endsWith(".mjs"))).toBe(true);
  });

  for (const runtime of ["node", "bun"] as const) {
    test(
      `the built bundle under ${runtime} completes a handshake and a hello and reads the device's YANG library`,
      async () => {
        const before = device?.requests.length ?? 0;
        const answer = await run(runtime);
        expect(answer.bun).toBe(runtime === "node" ? "undefined" : "string");
        expect(answer.health.databaseSize).toBe("52 modules in the YANG library");
        expect(answer.version).toBe("NETCONF with NMDA (get-data)");
        // The YANG library, the datastore list, and the close: nothing else was sent.
        const sent = device?.requests.slice(before) ?? [];
        expect(sent).toHaveLength(3);
        expect(sent[0]).toContain("<modules-state>");
        expect(sent[1]).toContain("<yang-library>");
        expect(sent[2]).toContain("<close-session/>");
      },
      BOUND_MS,
    );
  }
});
