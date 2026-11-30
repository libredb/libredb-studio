/**
 * The browser reads an engine's statement text only through what its catalog entry serves (docs/providers/CONTRACT.md,
 * clause C-116): the shared statement analysis the web editor and the analysis route both compose loads no capability
 * ladder, since the route hands it the editor language.
 *
 * Each module is read as source, by Bun's transpiler, so a type-only import, which loads nothing, is passed over
 * (tests/helpers/value-import-closure.ts).
 */
import { describe, expect, test } from "bun:test";
import { valueImportClosure } from "../../helpers/value-import-closure";

/** The modules that hold the capability ladder an editor language is read from. */
const LADDER = ["src/lib/editor/tab-language.ts", "src/lib/editor/dialect-editors.ts"];

describe("the browser's readers of statement text", () => {
  test("statement analysis loads no capability ladder", () => {
    const shared = valueImportClosure("src/lib/editor/statement-analysis.ts");
    expect(shared.unresolved).toEqual([]);
    expect(LADDER.filter((module) => shared.modules.includes(module))).toEqual([]);
    // Control: the analysis route, which computes the editor language, loads the ladder.
    const route = valueImportClosure("src/app/api/db/statement/analyze/route.ts");
    expect(route.modules).toContain("src/lib/editor/tab-language.ts");
  });
});
