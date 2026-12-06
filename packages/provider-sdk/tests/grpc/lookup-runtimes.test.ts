/**
 * The channel's lookup cases under Node, the production runtime: a child runs a bundle of
 * packages/provider-sdk/tests/helpers/grpc-lookup-cases.ts, the same cases channel.test.ts runs under Bun, and its
 * facts must be the same. The case that bounds re-resolution runs only here, in a child of its own: a resolver that
 * asked its lookup on every request would loop at the lookup's speed, so the child has a bounded heap and the spawn a
 * timeout, and such a regression fails within seconds instead of growing in the test process.
 *
 * Every child line ends with "\n" on Linux and macOS and may end with "\r\n" on Windows; the report is read as the last
 * line, trimmed.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOUNDED_DIALS, BOUNDED_LOOKUPS, LOOKUP_FACTS, TLS_FACTS } from "../helpers/grpc-lookup-cases";
import { ADDRESS_IDENTITY, makeNetTlsMaterial, NAME_IDENTITY } from "../helpers/tls-material";

const HELPER = join(import.meta.dir, "../helpers/grpc-lookup-cases.ts");

const CHILD = [
  `import { BOUNDED_CASE, LOOKUP_CASES, TLS_CASE } from ${JSON.stringify(HELPER)};`,
  'import { readFileSync } from "node:fs";',
  "const [mode, materialFile] = process.argv.slice(2);",
  "let report;",
  'if (mode === "bounded") {',
  "  report = await BOUNDED_CASE();",
  "} else {",
  "  const facts = {};",
  "  for (const [name, run] of Object.entries(LOOKUP_CASES)) facts[name] = await run();",
  '  const tls = await TLS_CASE(JSON.parse(readFileSync(materialFile, "utf8")));',
  "  report = { version: process.version, facts, tls };",
  "}",
  'process.stdout.write(JSON.stringify(report) + "\\n");',
  "process.exit(0);",
  "",
].join("\n");

describe("the channel's lookup cases in a Node child", () => {
  let work = "";
  let node = "";

  /** Runs the child in `mode` under a 256 MiB heap and `timeoutMs`, and answers its report. */
  async function runChild<Report>(mode: string, timeoutMs: number): Promise<Report> {
    const child = Bun.spawn(
      [node, "--max-old-space-size=256", join(work, "child.js"), mode, join(work, "material.json")],
      {
        cwd: work,
        stdout: "pipe",
        stderr: "pipe",
        timeout: timeoutMs,
      },
    );
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (exitCode !== 0 || child.signalCode !== null) {
      throw new Error(`The ${mode} child exited ${exitCode} (signal ${child.signalCode}): ${stderr}`);
    }
    return JSON.parse(stdout.trim().split("\n").at(-1) as string) as Report;
  }

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), "grpc-lookup-"));
    const onPath = Bun.which("node");
    if (onPath === null)
      throw new Error("No node on PATH: this file runs the cases under Node; install Node 24 or later");
    node = onPath;
    const material = makeNetTlsMaterial();
    writeFileSync(
      join(work, "material.json"),
      JSON.stringify({
        ca: material.ca,
        byName: material.byName,
        byAddress: material.byAddress,
        nameIdentity: NAME_IDENTITY,
        addressIdentity: ADDRESS_IDENTITY,
      }),
    );
    writeFileSync(join(work, "child.ts"), CHILD);
    const build = await Bun.build({
      entrypoints: [join(work, "child.ts")],
      target: "node",
      format: "esm",
      outdir: work,
    });
    if (!build.success) throw new Error(`Bun.build could not bundle the child: ${build.logs.join("\n")}`);
  }, 60_000);

  afterAll(() => {
    rmSync(work, { recursive: true, force: true });
  });

  test("the lookup cases under Node", async () => {
    const report = await runChild<{ version: string; facts: unknown; tls: unknown }>("cases", 90_000);
    expect(report.version).toMatch(/^v\d+\.\d+\.\d+/);
    expect(report.facts).toEqual(LOOKUP_FACTS);
    expect(report.tls).toEqual(TLS_FACTS);
  }, 120_000);

  test("under a server that drops every socket, the lookup is asked at most twice per dial until the third dial", async () => {
    const report = await runChild<{ calls: boolean; lookups: number; dials: number }>("bounded", 30_000);
    expect(report.calls).toBe(true);
    expect(report.lookups).toBeLessThanOrEqual(BOUNDED_LOOKUPS);
    expect(report.dials).toBe(BOUNDED_DIALS);
  }, 45_000);
});
