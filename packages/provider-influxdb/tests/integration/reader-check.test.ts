/**
 * The package's request reader under the SDK's reader check, as a package author runs it before shipping: Studio calls
 * the reader synchronously on its server for every request the form admits, so it must not throw, answer outside its
 * form, refuse by an undeclared code, answer one request two ways, or take longer than the SDK's budget.
 *
 * The check runs in a Node child under a 256 MiB heap and a 60 s time limit (`runRequestReaderCheck`), on a module
 * bundled here with Bun.build for Node from a temporary entry that imports the reader, its corpus and the manifest by
 * their paths, as the SDK's own check test bundles its children: Node loads no TypeScript source, and a reader that
 * never returns or allocates without bound must end the child, never this process. The SDK reads the child's last line
 * of standard output with a trailing carriage return removed, as Node on Windows ends lines with CRLF. The form read is
 * the influxdb engine's, found by its id; InfluxDB 3 states no statement language as data.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { requestReaderCorpus, runRequestReaderCheck } from "@libredb/provider-sdk/testing";
import { READER_CORPUS } from "../helpers/reader-corpus";

const BOUND_MS = 120_000;
let dir = "";
let childModule = "";

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "influxdb-reader-check-"));
  const at = (relative: string) => JSON.stringify(path.resolve(import.meta.dir, relative));
  const entry = path.join(dir, "reader-check.ts");
  writeFileSync(
    entry,
    [
      // The SDK as this package resolves it: the temporary directory has no node_modules of its own.
      `import { checkRequestReader } from ${JSON.stringify(Bun.resolveSync("@libredb/provider-sdk/testing", import.meta.dir))};`,
      `import manifest from ${at("../../libredb-provider.json")} with { type: "json" };`,
      `import { readInfluxqlAgentRequest } from ${at("../../src/language.ts")};`,
      `import { READER_CORPUS } from ${at("../helpers/reader-corpus.ts")};`,
      'const form = manifest.engines.find((engine) => engine.id === "influxdb").statementLanguageData.agent.request;',
      "const refusalCodes = form.readerRefusals.answered.map((refusal) => refusal.code);",
      "const report = checkRequestReader(readInfluxqlAgentRequest, { ...READER_CORPUS, refusalCodes });",
      'process.stdout.write(JSON.stringify(report) + "\\n");',
      "",
    ].join("\n"),
  );
  const build = await Bun.build({ entrypoints: [entry], target: "node", format: "esm", outdir: dir });
  if (!build.success) throw new Error(`Bun.build could not bundle the check's child: ${build.logs.join("\n")}`);
  childModule = path.join(dir, "reader-check.js");
}, BOUND_MS);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("the request reader check", () => {
  test(
    "the reader passes the SDK's reader check in a bounded Node child",
    () => {
      const node = Bun.which("node");
      if (node === null) throw new Error("No node on PATH: the request reader check runs under Node");
      const run = runRequestReaderCheck({ node, module: childModule, heapLimitMiB: 256, timeoutMs: 60_000 });
      if (run.kind !== "checked") throw new Error(`the check's child ended: ${JSON.stringify(run)}`);
      expect(run.report.findings).toEqual([]);
      expect(run.report.inputs).toBe(requestReaderCorpus(READER_CORPUS).length);
    },
    BOUND_MS,
  );
});
