/**
 * The package's confirmation reader under the SDK's confirmation reader check, as a package author runs it before
 * shipping: Studio calls `influxqlConfirmation` synchronously on its server for every statement a run reads, on a text
 * of at most the language's `maxTextBytes`, so it must not throw, answer outside its form, name an operation the
 * language does not declare, answer one statement two ways, or take longer than the SDK's budget for its text. The
 * confirmation read is the influxdb engine's, found by its id.
 *
 * The corpus is tests/helpers/reader-corpus.ts's confirmation options, the capture statements and the rule texts as
 * seeds with the request corpus's tokens, bound by the manifest's `confirmation.maxTextBytes`, and the declared
 * operations are the manifest's. The check runs in a Node child under a 256 MiB heap and a 60 s time limit
 * (`runConfirmationReaderCheck`), on a module bundled here with Bun.build for Node from a temporary entry that imports
 * the reader, its corpus and the manifest by their paths, as reader-check.test bundles its child: Node loads no
 * TypeScript source, and a reader that never returns or allocates without bound must end the child, never this
 * process. The SDK reads the child's last line of standard output with a trailing carriage return removed, as Node on
 * Windows ends lines with CRLF.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { confirmationReaderCorpus, runConfirmationReaderCheck } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { CONFIRMATION_CORPUS } from "../helpers/reader-corpus";

const BOUND_MS = 120_000;
const confirmation = manifest.engines.find((engine) => engine.id === "influxdb")?.statementLanguageData?.confirmation;
if (confirmation == null) throw new Error("The manifest states no confirmation for the influxdb engine.");
let dir = "";
let childModule = "";

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "influxdb-confirmation-reader-check-"));
  const at = (relative: string) => JSON.stringify(path.resolve(import.meta.dir, relative));
  const entry = path.join(dir, "confirmation-reader-check.ts");
  writeFileSync(
    entry,
    [
      // The SDK as this package resolves it: the temporary directory has no node_modules of its own.
      `import { checkConfirmationReader } from ${JSON.stringify(Bun.resolveSync("@libredb/provider-sdk/testing", import.meta.dir))};`,
      `import manifest from ${at("../../libredb-provider.json")} with { type: "json" };`,
      `import { influxqlConfirmation } from ${at("../../src/language.ts")};`,
      `import { CONFIRMATION_CORPUS } from ${at("../helpers/reader-corpus.ts")};`,
      'const confirmation = manifest.engines.find((engine) => engine.id === "influxdb").statementLanguageData.confirmation;',
      "const report = checkConfirmationReader(influxqlConfirmation, {",
      "  seeds: CONFIRMATION_CORPUS.seeds,",
      "  tokens: CONFIRMATION_CORPUS.tokens,",
      "  seed: CONFIRMATION_CORPUS.seed,",
      "  maxTextBytes: confirmation.maxTextBytes,",
      "  operations: confirmation.operations,",
      "});",
      'process.stdout.write(JSON.stringify(report) + "\\n");',
      "",
    ].join("\n"),
  );
  const build = await Bun.build({ entrypoints: [entry], target: "node", format: "esm", outdir: dir });
  if (!build.success) throw new Error(`Bun.build could not bundle the check's child: ${build.logs.join("\n")}`);
  childModule = path.join(dir, "confirmation-reader-check.js");
}, BOUND_MS);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("the confirmation reader check", () => {
  test(
    "the confirmation reader passes the SDK's confirmation reader check in a bounded Node child",
    () => {
      const node = Bun.which("node");
      if (node === null) throw new Error("No node on PATH: the confirmation reader check runs under Node");
      const run = runConfirmationReaderCheck({ node, module: childModule, heapLimitMiB: 256, timeoutMs: 60_000 });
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
