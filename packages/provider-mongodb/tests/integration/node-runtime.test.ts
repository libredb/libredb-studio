/**
 * The package's built bundle under a real Node, as production runs it, and under Bun. The build writes the entry and
 * the chunks it imports; the driver's chunk is the one its single literal `import()` reaches (build.test's "the real
 * build"). Two children per runtime: one imports the entry from a copy of the output that lacks the driver's chunk, so
 * an import that read the driver would fail there, and reads the record; the other imports the whole output and opens
 * the record against a loopback port where nothing listens, which loads the driver chunk and answers the package's
 * connection kind, read from the error's provider record (`Symbol.for("libredb.provider-error")`, the SDK's
 * `PROVIDER_ERROR_KEY`), within the open's deadline.
 *
 * Each child is bounded in time by the spawn's timeout, and the Node child in memory by `--max-old-space-size=256` (Bun
 * takes no heap ceiling, and this case allocates nothing unbounded); its stdout is read line by line whatever the line
 * ending, since a child's stdout ends lines with CRLF on Windows. The closed port is one this process bound on 127.0.0.1
 * and closed again, so a connect to it is refused on Linux, macOS and Windows alike.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPackage } from "../../build-steps.mjs";

const BOUND_MS = 120_000;

let scratch = "";
let closedPort = 0;

type Edge = { path: string; kind: string; external?: boolean };
type Metafile = { outputs: Record<string, { imports: Edge[]; entryPoint?: string }> };

/** A port on 127.0.0.1 this process bound and closed, so nothing listens there. */
async function portNothingListensOn(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the loopback listener has no port");
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return address.port;
}

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "mongodb-node-runtime-"));
  const out = path.join(scratch, "out");
  await buildPackage({ outdir: out, metafile: path.join(scratch, "meta.json") });
  // The copy without the driver's chunk: the one output a dynamic import of the bundle names is left out (a built-in
  // module the driver imports dynamically is external, no output).
  const meta = JSON.parse(readFileSync(path.join(scratch, "meta.json"), "utf8")) as Metafile;
  const lazy = Object.values(meta.outputs).flatMap((output) =>
    output.imports.filter((edge) => edge.kind === "dynamic-import" && edge.external !== true).map((edge) => edge.path),
  );
  expect(new Set(lazy).size).toBe(1);
  const driverChunk = path.basename(lazy[0] as string);
  cpSync(out, path.join(scratch, "no-driver"), {
    recursive: true,
    filter: (source) => path.basename(source) !== driverChunk,
  });
  closedPort = await portNothingListensOn();
}, BOUND_MS);

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/**
 * The program a child runs: it imports the entry and reads its record, and with a port it opens the record as the host
 * does after admission and prints what the open threw, each as one JSON line.
 */
const PROGRAM = `
import { pathToFileURL } from "node:url";
const [, , entry, port] = process.argv;
// A URL, not the path: on Windows an absolute path is not an import specifier.
const { default: record } = await import(pathToFileURL(entry).href);
const read = {
  bun: typeof process.versions.bun,
  engines: record.manifest.engines.map((engine) => engine.id),
  functions: Object.keys(record.functions.mongodb).sort(),
};
if (port === undefined) {
  process.stdout.write(JSON.stringify(read) + "\\n");
} else {
  const env = { get: () => undefined };
  const policy = { readOnly: false, sendsStatements: true, allowExternalFileAccess: false, refuseWrites: false, managed: false, literalSeedFile: false };
  const started = Date.now();
  try {
    await record.impl.open({
      deadline: Date.now() + 3000, signal: AbortSignal.timeout(3000), env, engine: "mongodb", connectionId: "node-runtime",
      connection: { host: "127.0.0.1", port: Number(port) },
      egress: { blocksPrivateHosts: false, source: "default" }, trust: { certificates: [] }, policy,
    });
    process.stdout.write(JSON.stringify({ ...read, opened: true }) + "\\n");
  } catch (error) {
    const kind = error?.[Symbol.for("libredb.provider-error")]?.kind ?? null;
    process.stdout.write(JSON.stringify({ ...read, kind, message: String(error?.message), ms: Date.now() - started }) + "\\n");
  }
}
`;

interface ChildAnswer {
  readonly bun: string;
  readonly engines: string[];
  readonly functions: string[];
  readonly opened?: true;
  readonly kind?: string | null;
  readonly message?: string;
  readonly ms?: number;
}

/** The one JSON line the program printed under `runtime`, Node's child with its memory bound. */
async function run(runtime: "node" | "bun", output: "out" | "no-driver", port?: number): Promise<ChildAnswer> {
  const binary = runtime === "node" ? Bun.which("node") : process.execPath;
  if (binary === null) throw new Error("node is not on PATH: production runs the package under Node.js");
  const program = path.join(scratch, `program-${runtime}.mjs`);
  writeFileSync(program, PROGRAM);
  const bound = runtime === "node" ? ["--max-old-space-size=256"] : [];
  const entry = path.join(scratch, output, "dist", "index.mjs");
  const child = Bun.spawn([binary, ...bound, program, entry, ...(port === undefined ? [] : [String(port)])], {
    stdout: "pipe",
    stderr: "pipe",
    timeout: 60_000,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exitCode !== 0) throw new Error(`the ${runtime} child exited ${exitCode}: ${stderr}`);
  const lines = stdout.split(/\r?\n/).filter((line) => line !== "");
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0] as string) as ChildAnswer;
}

describe("the built bundle", () => {
  for (const runtime of ["node", "bun"] as const) {
    test(
      `the built entry loads under ${runtime} with the driver's chunk absent, so importing it reads no driver`,
      async () => {
        const answer = await run(runtime, "no-driver");
        expect(answer).toEqual({
          bun: runtime === "node" ? "undefined" : "string",
          engines: ["mongodb"],
          functions: [
            "discoveredConnection",
            "inventoryCheck",
            "mongoAgentRequest",
            "mongoConfirmation",
            "mongoIndexCardCheck",
            "mongodbCount",
            "mongodbSelect",
            "mongodbTable",
            "pasteReader",
            "redactionReader",
          ],
        });
      },
      BOUND_MS,
    );

    test(
      `the built bundle under ${runtime} opens against a closed loopback port and answers the connection kind`,
      async () => {
        const answer = await run(runtime, "out", closedPort);
        expect(answer.opened).toBeUndefined();
        expect(answer.kind).toBe("connection");
        expect(answer.message).toContain("ECONNREFUSED");
        // Within the open's deadline of 3 s, which the session's connect races, and never the driver's 30 s.
        expect(answer.ms).toBeLessThan(10_000);
      },
      BOUND_MS,
    );
  }
});
