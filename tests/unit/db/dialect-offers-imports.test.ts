/**
 * The four offers of an engine's dialect row (`offersColumnProfiling`, `offersCodeGeneration`, `offersCountQuery` and
 * `offersSqlExport`, src/lib/db/types.ts) take the row their reader passes, the engine's catalog entry's, so the module
 * they live in loads no dialect registry: not src/lib/db/query-dialects.ts, and no generated module of the engine
 * catalog. Every row menu, the result export and the provider types that import src/lib/db/types.ts by value then reach
 * no generated module through it.
 *
 * Walked with tests/helpers/value-import-closure.ts, so a type-only import is left out and a re-export is counted.
 */
import { describe, expect, test } from "bun:test";
import { valueImportClosure } from "../../helpers/value-import-closure";

const ENTRY = "src/lib/db/types.ts";

describe("dialect offer imports", () => {
  test("src/lib/db/types.ts loads no dialect registry and no generated module", () => {
    const closure = valueImportClosure(ENTRY);
    expect(closure.unresolved).toEqual([]);
    // Vacuity: the walk entered the module itself.
    expect(closure.modules).toContain(ENTRY);
    expect(closure.modules.filter((module) => module.endsWith(".generated.ts"))).toEqual([]);
    expect(closure.modules).not.toContain("src/lib/db/query-dialects.ts");
  });
});
