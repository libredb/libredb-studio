/**
 * The browser reads an engine's statement text only through what its catalog entry serves (docs/providers/CONTRACT.md,
 * clause C-116): each browser reader of statement text reads the grammar row the entry composes (`sqlTextOf` in
 * src/lib/db/sql-grammar), never a grammar looked up by the engine's type, so a package engine is read under the
 * grammar its register row reviewed and a bundled one under its own row, by one path. The shared statement analysis the
 * web editor and the analysis route both compose loads no capability ladder, since the route hands it the editor
 * language.
 *
 * The by-type grammar readers that stay, each with the item that moves it: the query route and the limiter's explain
 * count (src/app/api/db/query/route.ts, src/lib/db/utils/query-limiter.ts, LP-05), the agent's plan draft
 * (src/lib/agent/plan-draft.ts, LP-07), the explain strategies under src/lib/explain (LP-05), the published by-type
 * `ResultsGrid` wrapper (src/components/ResultsGrid.tsx, the library's next major), and the legacy records' composer
 * and bridge, which read Studio's own table for its own engines.
 *
 * Every browser writer of a literal, a name or a bind reads the engine's SQL writing from its catalog entry
 * (`sqlWritingOf` in src/lib/db/sql-writing), so a package engine's import, pivot statement, test data, inline edit and
 * schema diff migration are written under its declared SQL writing. The by-type SQL writing accessors
 * (src/lib/sql/values.ts, `quoteIdentifier` of src/lib/sql/identifier.ts) keep their legacy callers: the providers and
 * the agent's table profile and composed SQL primitives (LP-07).
 *
 * Each module is read as source: its value imports by Bun's transpiler, so a type-only import, which loads nothing, is
 * passed over (tests/helpers/value-import-closure.ts), and its import declarations by the TypeScript parser, by the
 * imported name, so an alias cannot hide one.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { valueImportClosure, valueImportsOf } from "../../helpers/value-import-closure";

const ROOT = path.resolve(import.meta.dir, "../../..");

/** The modules that hold the capability ladder an editor language is read from. */
const LADDER = ["src/lib/editor/tab-language.ts", "src/lib/editor/dialect-editors.ts"];

/** The by-type grammar lookup module. */
const BY_TYPE_GRAMMAR = "src/lib/sql/grammar.ts";

/** The names that look a grammar up by type in Studio's grammar table. */
const BY_TYPE_GRAMMAR_NAMES = ["sqlGrammarFor", "SQL_GRAMMAR"];

/** The browser's readers of statement text. */
const STATEMENT_TEXT_READERS = [
  "src/components/QueryEditor.tsx",
  "src/lib/editor/sql-completions.ts",
  "src/lib/db/editor-language/sql.ts",
  "src/hooks/use-query-execution.ts",
  "src/lib/editor/sandbox-refusal.ts",
  "src/lib/editor/statement-analysis.ts",
  "src/lib/sql/dangerous-query.ts",
  "src/lib/sql/run-target.ts",
  "src/components/studio/BottomPanel.tsx",
  "src/hooks/use-inline-editing.ts",
  "src/lib/sql/update-target.ts",
  "src/lib/export/result-export.ts",
];

/** Every name `module` imports by an import declaration, as `<specifier> :: <imported name>`, type imports included. */
function importedNames(module: string): string[] {
  const text = readFileSync(path.join(ROOT, module), "utf8");
  const kind = module.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(module, text, ts.ScriptTarget.Latest, false, kind);
  return source.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) return [];
    const bindings = statement.importClause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) return [];
    return bindings.elements.map(
      (element) =>
        `${statement.moduleSpecifier.getText(source).slice(1, -1)} :: ${(element.propertyName ?? element.name).text}`,
    );
  });
}

/** What of a by-type grammar lookup `module` reaches: the lookup module by value, and each lookup name it imports. */
function byTypeGrammarReads(module: string): string[] {
  return [
    ...valueImportsOf(module).filter((imported) => imported === BY_TYPE_GRAMMAR),
    ...importedNames(module).filter((name) => BY_TYPE_GRAMMAR_NAMES.includes(name.split(" :: ")[1] ?? "")),
  ];
}

/** The by-type SQL writing accessors. */
const BY_TYPE_VALUES = "src/lib/sql/values.ts";
const BY_TYPE_IDENTIFIER = "@/lib/sql/identifier";

/** The names that look an SQL writing row up by type in Studio's SQL writing table. */
const BY_TYPE_WRITING_NAMES = ["sqlWritingFor", "SQL_WRITING"];

/** The browser's writers of a literal, a name or a bind. */
const SQL_WRITERS = [
  "src/components/DataImportModal.tsx",
  "src/components/PivotTable.tsx",
  "src/components/TestDataGenerator.tsx",
  "src/hooks/use-inline-editing.ts",
  "src/lib/schema-diff/migration-generator.ts",
];

/** What of a by-type SQL writing lookup `module` reaches: the values module by value, and each lookup it imports. */
function byTypeWritingReads(module: string): string[] {
  return [
    ...valueImportsOf(module).filter((imported) => imported === BY_TYPE_VALUES),
    ...importedNames(module).filter((name) => {
      const [specifier, imported] = name.split(" :: ");
      return (
        BY_TYPE_WRITING_NAMES.includes(imported ?? "") ||
        (specifier === BY_TYPE_IDENTIFIER && imported === "quoteIdentifier")
      );
    }),
  ];
}

describe("the browser's readers of statement text", () => {
  test("the browser's statement text readers read a grammar only from the engine's catalog entry", () => {
    for (const reader of STATEMENT_TEXT_READERS) {
      expect([reader, byTypeGrammarReads(reader)]).toEqual([reader, []]);
    }
    // Control: the published by-type grid wrapper reads its grammar by type, and the reading finds it.
    expect(byTypeGrammarReads("src/components/ResultsGrid.tsx")).toEqual([BY_TYPE_GRAMMAR]);
  });

  test("the browser's SQL writers read an engine's SQL writing only from its catalog entry", () => {
    for (const writer of SQL_WRITERS) {
      expect([writer, byTypeWritingReads(writer)]).toEqual([writer, []]);
    }
    // Control: the by-type accessors' own test imports the values module and quoting by value, and the reading finds
    // both. The agent's table profile, the first control, reads its engine record's identifier writer instead, and
    // Databend's object reads, the second, moved into its provider package with the SDK's quoting.
    expect(byTypeWritingReads("tests/unit/sql/values.test.ts")).toEqual([
      BY_TYPE_VALUES,
      "@/lib/sql/identifier :: quoteIdentifier",
    ]);
  });

  test("statement analysis loads no capability ladder", () => {
    const shared = valueImportClosure("src/lib/editor/statement-analysis.ts");
    expect(shared.unresolved).toEqual([]);
    expect(LADDER.filter((module) => shared.modules.includes(module))).toEqual([]);
    // Control: the analysis route, which computes the editor language, loads the ladder.
    const route = valueImportClosure("src/app/api/db/statement/analyze/route.ts");
    expect(route.modules).toContain("src/lib/editor/tab-language.ts");
  });
});
