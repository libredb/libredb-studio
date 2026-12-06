/**
 * The seam of the SQL grammar registry: each engine function module it imports, the module holding the functions
 * Studio's grammar function table binds for one engine, reaches the contract's types, the shared building blocks and
 * its listed leaf and nothing else, so no engine can read, reuse or reshape another engine's functions (spec 5.5). The
 * listed leaves are each legacy engine's census (`grammarFunctionModule.leaf`, tests/helpers/engine-census/), each
 * importing nothing. Every engine's grammar facts are its declaration's, composed by the registry.
 *
 * The fresh-process half loads each engine, the readers of the registry and the statement redaction, as the first
 * import of a new `bun` process. An import cycle through the registry shows up there as a
 * temporal-dead-zone error at load, which a test process that has already loaded the registry
 * through another path never sees.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { howItFailed } from "../../../helpers/spawn-outcome";
import { censusOf } from "../../../helpers/engine-census";
import { legacyEngineIds } from "../../../helpers/shipped-engines";
import { engineModules, importsOf, REGISTRY_DIR, REGISTRY_INDEX, ROOT, resolveSpecifier } from "./engine-modules";

const TYPES = "@/lib/db/sql-grammar/types";
const SHARED = "@/lib/db/sql-grammar/shared";

/** Each legacy engine whose census states a grammar function module, with that module, in id order. */
const STATED = legacyEngineIds()
  .flatMap((id) => {
    const stated = censusOf(id).grammarFunctionModule;
    return stated === null ? [] : [{ id, ...stated }];
  })
  .sort((a, b) => (a.id as string).localeCompare(b.id));

/** The one non-contract import each listed engine module may make, as its engine's census states it. */
const LEAVES: Readonly<Record<string, string>> = Object.fromEntries(
  STATED.flatMap(({ id, leaf }) => (leaf === null ? [] : [[id, leaf]])),
);

const MODULES = engineModules();

describe("the engine modules the registry imports", () => {
  test("are the function modules of the engines whose declaration or legacy register row names a grammar function", () => {
    expect(MODULES.map((m) => m.id)).toEqual(STATED.map(({ id }) => id));
    expect(MODULES.map((m) => m.exportNames)).toEqual(STATED.map(({ exports }) => exports));
    // No legacy engine states a module since PostgreSQL's completion quoting, the last grammar function module, left
    // with PostgreSQL for its provider package (#3177): a module stated again is held by the rules below. None makes an
    // import outside the contract since MongoDB's module, the one that listed a leaf, left with its move into its
    // provider package.
    expect(STATED).toEqual([]);
    expect(LEAVES).toEqual({});
  });

  test("the registry imports each engine module exactly once", () => {
    const counts = new Map<string, number>();
    for (const entry of importsOf(REGISTRY_INDEX)) {
      const path = resolveSpecifier(entry.specifier, REGISTRY_INDEX);
      if (path !== null) counts.set(path, (counts.get(path) ?? 0) + 1);
    }
    for (const engine of MODULES) expect([engine.id, counts.get(engine.path)]).toEqual([engine.id, 1]);
  });
});

describe("each engine module imports only the contract", () => {
  for (const engine of MODULES) {
    test(`${engine.id} imports the types, the shared blocks and its listed leaf only`, () => {
      const leaf = LEAVES[engine.id];
      const imports = importsOf(engine.path);
      const offending = imports.filter(
        (entry) =>
          !(entry.specifier === TYPES && entry.typeOnly) && entry.specifier !== SHARED && entry.specifier !== leaf,
      );
      expect({ id: engine.id, offending }).toEqual({ id: engine.id, offending: [] });
      if (leaf !== undefined) expect(imports.some((entry) => entry.specifier === leaf)).toBe(true);
    });
  }

  for (const [id, leaf] of Object.entries(LEAVES)) {
    test(`${id}'s leaf ${leaf} imports nothing`, () => {
      const engine = MODULES.find((m) => m.id === id);
      expect(engine).toBeDefined();
      const path = resolveSpecifier(leaf, engine?.path ?? "") as string;
      expect(importsOf(path)).toEqual([]);
    });
  }

  test("no engine module imports the no-connection spec", () => {
    const named = new Set([join(REGISTRY_DIR, "no-connection.ts")]);
    const importers = MODULES.filter((engine) =>
      importsOf(engine.path).some((entry) => named.has(resolveSpecifier(entry.specifier, engine.path) ?? "")),
    ).map((engine) => engine.id);
    expect(importers).toEqual([]);
  });
});

describe("the contract's own modules", () => {
  test("types.ts has only type-only imports", () => {
    const imports = importsOf(join(REGISTRY_DIR, "types.ts"));
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((entry) => !entry.typeOnly)).toEqual([]);
  });

  test("shared.ts imports nothing", () => {
    expect(importsOf(join(REGISTRY_DIR, "shared.ts"))).toEqual([]);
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
