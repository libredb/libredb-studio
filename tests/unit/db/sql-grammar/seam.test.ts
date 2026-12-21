/**
 * The seam of the SQL grammar registry: each engine function module it imports, the module holding one engine's
 * grammar functions, reaches the contract's types, the shared building blocks and
 * nothing else, so no engine can read, reuse or reshape another engine's functions (spec 5.5). The registry imports
 * none since every engine's grammar functions are its provider package's; a module imported again is held by the rules
 * below. Every engine's grammar facts are its declaration's, composed by the registry.
 *
 * The fresh-process half loads each engine, the readers of the registry and the statement redaction, as the first
 * import of a new `bun` process. An import cycle through the registry shows up there as a
 * temporal-dead-zone error at load, which a test process that has already loaded the registry
 * through another path never sees.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { howItFailed } from "../../../helpers/spawn-outcome";
import {
  engineModules,
  importsOf,
  importsOfFiles,
  REGISTRY_DIR,
  REGISTRY_INDEX,
  ROOT,
  resolveSpecifier,
} from "./engine-modules";

const TYPES = "@/lib/db/sql-grammar/types";
const SHARED = "@/lib/db/sql-grammar/shared";

const MODULES = await engineModules();

describe("the engine modules the registry imports", () => {
  test("are none: every engine's grammar functions are its provider package's", () => {
    // PostgreSQL's completion quoting, the last grammar function module, left with PostgreSQL for its provider package
    // (#3177).
    expect(MODULES.map((m) => m.id)).toEqual([]);
  });

  test("the registry imports each engine module exactly once", async () => {
    const counts = new Map<string, number>();
    for (const entry of await importsOf(REGISTRY_INDEX)) {
      const path = resolveSpecifier(entry.specifier, REGISTRY_INDEX);
      if (path !== null) counts.set(path, (counts.get(path) ?? 0) + 1);
    }
    for (const engine of MODULES) expect([engine.id, counts.get(engine.path)]).toEqual([engine.id, 1]);
  });
});

describe("each engine module imports only the contract", () => {
  for (const engine of MODULES) {
    test(`${engine.id} imports the types and the shared blocks only`, async () => {
      const offending = (await importsOf(engine.path)).filter(
        (entry) => !(entry.specifier === TYPES && entry.typeOnly) && entry.specifier !== SHARED,
      );
      expect({ id: engine.id, offending }).toEqual({ id: engine.id, offending: [] });
    });
  }

  test("no engine module imports the no-connection spec", async () => {
    const named = new Set([join(REGISTRY_DIR, "no-connection.ts")]);
    const imports = await importsOfFiles(MODULES.map((engine) => engine.path));
    const importers = MODULES.filter((engine, index) =>
      imports[index].some((entry) => named.has(resolveSpecifier(entry.specifier, engine.path) ?? "")),
    ).map((engine) => engine.id);
    expect(importers).toEqual([]);
  });
});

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
  for (const engine of MODULES) {
    test(engine.id, () => loadsAlone(engine.path));
  }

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
