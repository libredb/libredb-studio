/**
 * The completion entry, `@libredb/provider-sdk/completion`: its refusals, its compiler, its reader of the items at a
 * cursor and its writer of one name list's name of a path, each value also exported by the package root; no name it
 * exports holds an engine id, as the isolation ratchet defines one; and its files import nothing but each other, the
 * tokenizer entry, the shell word reader, the canonical JSON text, the UTF-8 byte count, the manifest's generated
 * types and the leaf table of absent readings, so the entry loads in a browser as on a server and a package's own
 * tests run the completion the browser runs.
 * The entry's names are read from its source text with the TypeScript parser, so its type names count beside its
 * run-time ones. The test lists a directory and reads specifiers; it compares no path, so it reaches the same step on
 * Linux, macOS and Windows.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as packageRoot from "@libredb/provider-sdk";
import * as completion from "@libredb/provider-sdk/completion";
import ts from "typescript";
import { engineIds } from "../helpers/engine-ids";

const DIRECTORY = path.join(import.meta.dir, "../../src/completion");

/** The specifiers a file of the entry may import besides its own siblings. */
const ALLOWED = new Set([
  "../tokenizer/tokenize",
  "../console/shell-words",
  "../console/bounds",
  "../sql/canonical-json",
  "../manifest/manifest-types.generated",
  "../manifest/absent-readings",
]);

/** Every name the entry's export declarations list. */
function entryExports(): string[] {
  const file = path.join(DIRECTORY, "index.ts");
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  return source.statements.flatMap((statement) => {
    if (!ts.isExportDeclaration(statement)) return [];
    const clause = statement.exportClause;
    if (clause === undefined || !ts.isNamedExports(clause)) return ["*"];
    return clause.elements.map((element) => element.name.text);
  });
}

describe("the completion entry", () => {
  test("the completion entry exports the refusals, the compiler, the items at a cursor and a spelled name, and imports nothing outside the SDK", () => {
    const values = Object.keys(completion).sort();
    expect(values).toEqual([
      "COMPLETION_MAX_BYTES",
      "COMPLETION_MAX_TEXT",
      "CompletionDataError",
      "compileCompletions",
      "completionItemsAt",
      "completionRefusals",
      "composeCompletionData",
      "spelledName",
    ]);
    for (const name of values) {
      expect({
        name,
        same: (packageRoot as Record<string, unknown>)[name] === (completion as Record<string, unknown>)[name],
      }).toEqual({ name, same: true });
    }
    expect([completion.COMPLETION_MAX_BYTES, completion.COMPLETION_MAX_TEXT]).toEqual([32_768, 262_144]);

    const names = entryExports().sort();
    expect(names).toEqual([
      "COMPLETION_MAX_BYTES",
      "COMPLETION_MAX_TEXT",
      "CompiledCompletions",
      "CompletionAnswer",
      "CompletionDataError",
      "CompletionItem",
      "CompletionRefusal",
      "CompletionRefusalRule",
      "CompletionSchemaObject",
      "ComposedEditorCompletion",
      "compileCompletions",
      "completionItemsAt",
      "completionRefusals",
      "composeCompletionData",
      "spelledName",
    ]);
    const ids = engineIds();
    expect(ids.size).toBeGreaterThan(40);
    expect(names.filter((name) => [...ids].some((id) => name.toLowerCase().includes(id.toLowerCase())))).toEqual([]);

    const files = readdirSync(DIRECTORY).filter((file) => file.endsWith(".ts"));
    const outside = files.flatMap((file) =>
      ts
        .preProcessFile(readFileSync(path.join(DIRECTORY, file), "utf8"), true, true)
        .importedFiles.map((reference) => reference.fileName)
        .filter((specifier) => !specifier.startsWith("./") && !ALLOWED.has(specifier))
        .map((specifier) => `${file}: ${specifier}`),
    );
    expect(outside).toEqual([]);
  });
});
