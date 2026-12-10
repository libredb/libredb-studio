/**
 * The tokenizer entry, `@libredb/provider-sdk/tokenizer`: the compiler, the line tokenizer and its trace, the refusals
 * and the state helpers, each value also exported by the package root; no name it exports holds an engine id, as the
 * isolation ratchet defines one; and its files import nothing but each other, the manifest's generated types and the
 * leaf table of absent readings, so the entry loads in a browser as on a server and a package's own tests run the
 * tokenizer the browser runs.
 * The entry's names are read from its source text with the TypeScript parser, so its type names count beside its
 * run-time ones. The test lists a directory and reads specifiers; it compares no path, so it reaches the same step on
 * Linux, macOS and Windows.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as packageRoot from "@libredb/provider-sdk";
import * as tokenizer from "@libredb/provider-sdk/tokenizer";
import ts from "typescript";
import { engineIds } from "../helpers/engine-ids";

const DIRECTORY = path.join(import.meta.dir, "../../src/tokenizer");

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

describe("the tokenizer entry", () => {
  test("the tokenizer entry exports the compiler, the line tokenizer and the refusals, and imports nothing outside the SDK", () => {
    const values = Object.keys(tokenizer).sort();
    expect(values).toEqual([
      "INITIAL_TOKENIZER_STATE",
      "TOKENIZER_STEPS_PER_CHARACTER",
      "TokenizerDataError",
      "compileTokenizer",
      "composeTokenizerData",
      "tokenizeEditorLine",
      "tokenizerRefusals",
      "tokenizerStatesEqual",
      "traceEditorLine",
    ]);
    for (const name of values) {
      expect({
        name,
        same: (packageRoot as Record<string, unknown>)[name] === (tokenizer as Record<string, unknown>)[name],
      }).toEqual({ name, same: true });
    }

    const names = entryExports().sort();
    expect(names).toEqual([
      "CompiledTokenizer",
      "ComposedEditorTokenizer",
      "INITIAL_TOKENIZER_STATE",
      "TOKENIZER_STEPS_PER_CHARACTER",
      "TokenizedLine",
      "TokenizerDataError",
      "TokenizerLineState",
      "TokenizerMatch",
      "TokenizerPatternReason",
      "TokenizerRefusal",
      "TokenizerRefusalRule",
      "TokenizerToken",
      "TracedLine",
      "compileTokenizer",
      "composeTokenizerData",
      "tokenizeEditorLine",
      "tokenizerRefusals",
      "tokenizerStatesEqual",
      "traceEditorLine",
    ]);
    const ids = engineIds();
    expect(ids.size).toBeGreaterThan(40);
    expect(names.filter((name) => [...ids].some((id) => name.toLowerCase().includes(id.toLowerCase())))).toEqual([]);

    const files = readdirSync(DIRECTORY).filter((file) => file.endsWith(".ts"));
    expect(files.sort()).toEqual(["index.ts", "matcher.ts", "pattern.ts", "tokenize.ts"]);
    const outside = files.flatMap((file) =>
      ts
        .preProcessFile(readFileSync(path.join(DIRECTORY, file), "utf8"), true, true)
        .importedFiles.map((reference) => reference.fileName)
        .filter(
          (specifier) =>
            !specifier.startsWith("./") &&
            specifier !== "../manifest/manifest-types.generated" &&
            specifier !== "../manifest/absent-readings",
        )
        .map((specifier) => `${file}: ${specifier}`),
    );
    expect(outside).toEqual([]);
  });

  test("a tokenizer with refusals is not compiled, and the error names each refusal's rule and pointer", () => {
    const data = {
      ignoreCase: false,
      states: [{ name: "root", rules: [{ pattern: "x*", token: "plain" as const, push: "nowhere" }] }],
    };
    expect(tokenizer.tokenizerRefusals(data)).toEqual([
      { rule: "tokenizer-pattern-matches-empty", pointer: "/states/0/rules/0/pattern", reason: "empty-match" },
      { rule: "tokenizer-state-undeclared", pointer: "/states/0/rules/0/push" },
    ]);
    let thrown: unknown;
    try {
      tokenizer.compileTokenizer(data);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(tokenizer.TokenizerDataError);
    const error = thrown as InstanceType<typeof tokenizer.TokenizerDataError>;
    expect(error.refusals).toEqual(tokenizer.tokenizerRefusals(data));
    expect(error.message).toContain("tokenizer-pattern-matches-empty at /states/0/rules/0/pattern");
    expect(error.message).toContain("tokenizer-state-undeclared at /states/0/rules/0/push");
  });
});
