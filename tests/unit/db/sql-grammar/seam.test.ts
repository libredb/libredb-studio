/**
 * The seam of the SQL grammar registry (spec 5.5): the contract's `types.ts` takes only types and `shared.ts` imports
 * nothing, so neither can reach the registry. Studio holds no engine's grammar function: each is its provider
 * package's, and every engine's grammar facts are its declaration's, composed by the registry.
 *
 * The fresh-process half loads the registry, its readers and the statement redaction, each as the first
 * import of a new `bun` process. An import cycle through the registry shows up there as a
 * temporal-dead-zone error at load, which a test process that has already loaded the registry
 * through another path never sees.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { howItFailed } from "../../../helpers/spawn-outcome";
import { importsOf, REGISTRY_DIR, ROOT } from "./engine-modules";

describe("the contract's own modules", () => {
  test("types.ts has only type-only imports", async () => {
    const imports = await importsOf(join(REGISTRY_DIR, "types.ts"));
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((entry) => !entry.typeOnly)).toEqual([]);
  });

  test("shared.ts imports nothing", async () => {
    expect(await importsOf(join(REGISTRY_DIR, "shared.ts"))).toEqual([]);
  });
});

/** Loads `path` as the first import of a new process; stderr must stay empty, since a load error writes there. */
function loadsAlone(path: string): void {
  const run = Bun.spawnSync(["bun", "-e", `await import(${JSON.stringify(path)})`], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderr = run.stderr.toString();
  expect({ path, outcome: run.exitCode === 0 ? "ok" : howItFailed(run), stderr }).toEqual({
    path,
    outcome: "ok",
    stderr: "",
  });
}

describe("each module loads first in a fresh process", () => {
  for (const reader of [
    "src/lib/db/sql-grammar/index.ts",
    "src/lib/sql/grammar.ts",
    "src/lib/sql/spans.ts",
    "src/lib/db/sql-grammar/statement-redaction.ts",
    "src/lib/query-events/redact.ts",
  ]) {
    test(reader, () => loadsAlone(join(ROOT, reader)));
  }
});
