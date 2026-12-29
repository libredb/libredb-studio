/**
 * The browser reads an engine's statement text only through what its catalog entry serves:
 * each browser reader of statement text reads the grammar row the entry composes (`sqlTextOf` in
 * src/lib/db/sql-grammar), never a grammar looked up by the engine's type, so a package engine is read under the
 * grammar its register row reviewed and a bundled one under its own row, by one path.
 *
 * The by-type grammar readers that stay, each with the item that moves it: the query route and the limiter's explain
 * count (src/app/api/db/query/route.ts, src/lib/db/utils/query-limiter.ts, LP-05), the agent's plan draft
 * (src/lib/agent/plan-draft.ts, LP-07), the published
 * `ResultsGrid` wrapper (src/components/ResultsGrid.tsx, which takes no type and reads the compatibility grammar),
 * and the legacy records' composer and bridge, which read Studio's own table for its own engines.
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
import * as ts from "typescript/ast";
import { parseSources } from "../../../scripts/typescript-syntax.mjs";
import { valueImportsOf } from "../../helpers/value-import-closure";

const ROOT = path.resolve(import.meta.dir, "../../..");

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

/**
 * For each of `modules`, every name it imports by an import declaration, as `<specifier> :: <imported name>`, type
 * imports included.
 */
async function importedNames(modules: readonly string[]): Promise<string[][]> {
  const sources = await parseSources(
    modules.map((module) => ({
      path: module,
      text: readFileSync(path.join(ROOT, module), "utf8"),
      kind: module.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    })),
  );
  return sources.map(moduleImportedNames);
}

/** Every name one parsed module imports by an import declaration, as `importedNames` writes it. */
function moduleImportedNames(source: ts.SourceFile): string[] {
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

/**
 * What of a by-type grammar lookup each of `modules` reaches: the lookup module by value, and each lookup name it
 * imports.
 */
async function byTypeGrammarReads(modules: readonly string[]): Promise<string[][]> {
  const names = await importedNames(modules);
  return modules.map((module, index) => [
    ...valueImportsOf(module).filter((imported) => imported === BY_TYPE_GRAMMAR),
    ...names[index].filter((name) => BY_TYPE_GRAMMAR_NAMES.includes(name.split(" :: ")[1] ?? "")),
  ]);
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

/**
 * What of a by-type SQL writing lookup each of `modules` reaches: the values module by value, and each lookup it
 * imports.
 */
async function byTypeWritingReads(modules: readonly string[]): Promise<string[][]> {
  const names = await importedNames(modules);
  return modules.map((module, index) => [
    ...valueImportsOf(module).filter((imported) => imported === BY_TYPE_VALUES),
    ...names[index].filter((name) => {
      const [specifier, imported] = name.split(" :: ");
      return (
        BY_TYPE_WRITING_NAMES.includes(imported ?? "") ||
        (specifier === BY_TYPE_IDENTIFIER && imported === "quoteIdentifier")
      );
    }),
  ]);
}

describe("the browser's readers of statement text", () => {
  test("the browser's statement text readers read a grammar only from the engine's catalog entry", async () => {
    const reads = await byTypeGrammarReads(STATEMENT_TEXT_READERS);
    for (const [index, reader] of STATEMENT_TEXT_READERS.entries()) {
      expect([reader, reads[index]]).toEqual([reader, []]);
    }
    // Control: the published grid wrapper reads the grammar module this reading looks for, and the reading finds it.
    const [control] = await byTypeGrammarReads(["src/components/ResultsGrid.tsx"]);
    expect(control).toEqual([BY_TYPE_GRAMMAR]);
  });

  test("the browser's SQL writers read an engine's SQL writing only from its catalog entry", async () => {
    const reads = await byTypeWritingReads(SQL_WRITERS);
    for (const [index, writer] of SQL_WRITERS.entries()) {
      expect([writer, reads[index]]).toEqual([writer, []]);
    }
    // Control: the by-type accessors' own test imports the values module and quoting by value, and the reading finds
    // both. The agent's table profile, the first control, reads its engine record's identifier writer instead, and
    // Databend's object reads, the second, moved into its provider package with the SDK's quoting.
    const [control] = await byTypeWritingReads(["tests/unit/sql/values.test.ts"]);
    expect(control).toEqual([BY_TYPE_VALUES, "@/lib/sql/identifier :: quoteIdentifier"]);
  });
});
