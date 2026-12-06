/**
 * The package's two readers of fsquery under the SDK's checks, as a package author runs them before shipping: Studio
 * calls the agent's request reader and the confirmation reader synchronously on its server, so neither may throw,
 * answer outside its form, refuse by an undeclared code or name an undeclared operation, answer one text two ways, or
 * take longer than the SDK's budget.
 *
 * Each check runs in a Node child under a 256 MiB heap and a 60 s time limit (`runRequestReaderCheck`,
 * `runConfirmationReaderCheck`), on a module bundled here with Bun.build for Node from a temporary entry that imports
 * the reader, its corpus and the manifest by their paths, as the SDK's own check test bundles its children: Node loads
 * no TypeScript source, and a reader that never returns or allocates without bound must end the child, never this
 * process. The SDK reads the child's last line of standard output with a trailing carriage return removed, as Node on
 * Windows ends lines with CRLF. InfluxDB's two checks, the readers' names changed.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  confirmationReaderCorpus,
  requestReaderCorpus,
  runConfirmationReaderCheck,
  runRequestReaderCheck,
} from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { CONFIRMATION_CORPUS, READER_CORPUS } from "../helpers/reader-corpus";

const BOUND_MS = 120_000;
const confirmation = manifest.engines[0]?.statementLanguageData?.confirmation;
let dir = "";

/** The child module bundled from `lines`, an entry written beside it. */
async function bundle(name: string, lines: readonly string[]): Promise<string> {
  const entry = path.join(dir, `${name}.ts`);
  writeFileSync(entry, [...lines, ""].join("\n"));
  const build = await Bun.build({ entrypoints: [entry], target: "node", format: "esm", outdir: dir });
  if (!build.success) throw new Error(`Bun.build could not bundle the check's child: ${build.logs.join("\n")}`);
  return path.join(dir, `${name}.js`);
}

const at = (relative: string) => JSON.stringify(path.resolve(import.meta.dir, relative));
// The SDK as this package resolves it: the temporary directory has no node_modules of its own.
const testing = JSON.stringify(Bun.resolveSync("@libredb/provider-sdk/testing", import.meta.dir));
let requestModule = "";
let confirmationModule = "";

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "firestore-reader-check-"));
  requestModule = await bundle("reader-check", [
    `import { checkRequestReader } from ${testing};`,
    `import manifest from ${at("../../libredb-provider.json")} with { type: "json" };`,
    `import { readFsqueryAgentRequest } from ${at("../../src/language.ts")};`,
    `import { READER_CORPUS } from ${at("../helpers/reader-corpus.ts")};`,
    "const form = manifest.engines[0].statementLanguageData.agent.request;",
    "const refusalCodes = form.readerRefusals.answered.map((refusal) => refusal.code);",
    "const report = checkRequestReader(readFsqueryAgentRequest, { ...READER_CORPUS, refusalCodes });",
    'process.stdout.write(JSON.stringify(report) + "\\n");',
  ]);
  confirmationModule = await bundle("confirmation-reader-check", [
    `import { checkConfirmationReader } from ${testing};`,
    `import manifest from ${at("../../libredb-provider.json")} with { type: "json" };`,
    `import { fsqueryConfirmation } from ${at("../../src/language.ts")};`,
    `import { CONFIRMATION_CORPUS } from ${at("../helpers/reader-corpus.ts")};`,
    "const confirmation = manifest.engines[0].statementLanguageData.confirmation;",
    "const report = checkConfirmationReader(fsqueryConfirmation, {",
    "  seeds: CONFIRMATION_CORPUS.seeds,",
    "  tokens: CONFIRMATION_CORPUS.tokens,",
    "  seed: CONFIRMATION_CORPUS.seed,",
    "  maxTextBytes: confirmation.maxTextBytes,",
    "  operations: confirmation.operations,",
    "});",
    'process.stdout.write(JSON.stringify(report) + "\\n");',
  ]);
}, BOUND_MS);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** The Node the children run under; a machine with none fails the case by name. */
function node(): string {
  const found = Bun.which("node");
  if (found === null) throw new Error("No node on PATH: the reader checks run under Node");
  return found;
}

describe("the request reader check", () => {
  test(
    "the reader passes the SDK's reader check in a bounded Node child",
    () => {
      const run = runRequestReaderCheck({ node: node(), module: requestModule, heapLimitMiB: 256, timeoutMs: 60_000 });
      if (run.kind !== "checked") throw new Error(`the check's child ended: ${JSON.stringify(run)}`);
      expect(run.report.findings).toEqual([]);
      expect(run.report.inputs).toBe(requestReaderCorpus(READER_CORPUS).length);
    },
    BOUND_MS,
  );
});

describe("the confirmation reader check", () => {
  test(
    "the confirmation reader passes the SDK's confirmation reader check in a bounded Node child",
    () => {
      if (confirmation == null) throw new Error("The manifest states no confirmation.");
      const run = runConfirmationReaderCheck({
        node: node(),
        module: confirmationModule,
        heapLimitMiB: 256,
        timeoutMs: 60_000,
      });
      if (run.kind !== "checked") throw new Error(`the check's child ended: ${JSON.stringify(run)}`);
      expect(run.report.findings).toEqual([]);
      expect(run.report.inputs).toBe(
        confirmationReaderCorpus({
          seeds: CONFIRMATION_CORPUS.seeds,
          tokens: CONFIRMATION_CORPUS.tokens,
          seed: CONFIRMATION_CORPUS.seed,
          maxTextBytes: confirmation.maxTextBytes,
        }).length,
      );
    },
    BOUND_MS,
  );
});
