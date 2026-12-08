/**
 * One implementation: the row helpers, the shared SQL writing functions core exports and binds, the composed
 * statement primitives and catalog rows module of agent mode, Studio's SQL span and word readers with the grammar compiler, its statement splitter with the
 * leading and operative keyword readers and the parenthesised run reader, the confirmation forms reader (its per-grammar memo core's own), the console's tagged JSON values and its
 * lexer, and the vector family's sparse and type modules are the SDK's own, by identity,
 * so Studio and a provider package built on the same SDK version compute one answer.
 */
import { describe, expect, test } from "bun:test";
import * as sdkAgent from "@libredb/provider-sdk/agent";
import * as sdkConsole from "@libredb/provider-sdk/console";
import * as sdkRows from "@libredb/provider-sdk/rows";
import * as sdkSql from "@libredb/provider-sdk/sql";
import * as sdkVector from "@libredb/provider-sdk/vector";
import { DEFAULT_SQL_GRAMMAR, SHARED_SQL_WRITING_FUNCTIONS, type SqlGrammar } from "@libredb/provider-sdk/sql";
import * as primitives from "@/lib/agent/composed-sql-primitives";
import * as canonicalJson from "@/lib/db/canonical-json";
import * as consoleLexer from "@/lib/db/console/lexer";
import * as taggedJson from "@/lib/db/console/tagged-json";
import * as confirmForms from "@/lib/sql/confirm-forms";
import * as leadingKeyword from "@/lib/sql/leading-keyword";
import * as operativeKeyword from "@/lib/sql/operative-keyword";
import * as parenthesised from "@/lib/sql/parenthesised";
import * as spans from "@/lib/sql/spans";
import * as statementSplitter from "@/lib/sql/statement-splitter";
import * as words from "@/lib/sql/words";
import * as objectPath from "@/lib/db/object-path";
import * as sqlGrammar from "@/lib/db/sql-grammar";
import { SQL_WRITING_FUNCTIONS } from "@/lib/db/sql-writing";
import * as exportShared from "@/lib/db/sql-writing/export-shared";
import * as shared from "@/lib/db/sql-writing/shared";
import * as resultFields from "@/lib/db/utils/result-fields";
import * as vectorSparse from "@/lib/db/vector/sparse";
import * as vectorTypes from "@/lib/db/vector/types";

describe("core's shared helpers are the SDK's", () => {
  test("each name core's result-fields module exports is the SDK's row helper of that name, and core's object-path module states no comparePaths", () => {
    const names = Object.keys(resultFields).sort();
    expect(names).toEqual([
      "UNNAMED_FIELD",
      "numberedRepeatBase",
      "unionFields",
      "uniqueFieldNames",
      "uniquelyKeyedRows",
    ]);
    for (const name of names) {
      const same = (resultFields as Record<string, unknown>)[name] === (sdkRows as Record<string, unknown>)[name];
      expect({ name, same }).toEqual({ name, same: true });
    }
    // object-path.ts is in the VS Code extension's host bundle, which never carries workspace package code
    // (vscode-extension/scripts/bundle-checks.mjs, `hostViolations`), so every reader imports the SDK's order.
    expect("comparePaths" in objectPath).toBe(false);
  });

  test("each shared SQL writing function Studio binds and exports is the SDK's function of its vocabulary name, and so is the binary text", () => {
    const exported: Readonly<Record<string, unknown>> = { ...shared, ...exportShared };
    const bound = SQL_WRITING_FUNCTIONS as unknown as Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    let checked = 0;
    for (const [slot, names] of Object.entries(SHARED_SQL_WRITING_FUNCTIONS) as [string, readonly string[]][]) {
      for (const name of names) {
        const sdk = (sdkSql as Record<string, unknown>)[name];
        expect({ name, type: typeof sdk }).toEqual({ name, type: "function" });
        expect({ name, exported: exported[name] === sdk, bound: bound[slot]?.[name] === sdk }).toEqual({
          name,
          exported: true,
          bound: true,
        });
        checked += 1;
      }
    }
    // Counted, so an empty vocabulary cannot pass.
    expect(checked).toBe(23);
    expect(exportShared.binaryText).toBe(sdkSql.binaryText);
  });

  test("core's composed statement primitives and catalog rows module are the SDK's", () => {
    for (const name of ["AgentComposedSqlError", "MAX_CATALOG_SELECTOR_LENGTH"]) {
      const same = (primitives as Record<string, unknown>)[name] === (sdkAgent as Record<string, unknown>)[name];
      expect({ name, same }).toEqual({ name, same: true });
    }
    // Core's by-type equalsClause wrote the clause the SDK's writes with the literal writer a bundled row names until
    // LibreDB, the last bundled engine, moved into its provider package (#3182): no bundled row is left to name one, and
    // the by-type writer goes with the legacy machinery in M18a (backlog PP398).
  });

  test("each name core's spans and words modules export is the SDK's reader of that name, and core's grammar compiler is the SDK's", () => {
    const modules: readonly [string, Readonly<Record<string, unknown>>, readonly string[]][] = [
      [
        "spans",
        spans,
        [
          "IDENTIFIER_PART",
          "IDENTIFIER_START",
          "SPAN_GRAMMAR_FACTS",
          "hasCodeCharacter",
          "hasLoneCarriageReturnInLineComment",
          "hasUnterminatedSpan",
          "readSqlSpan",
          "spanGrammarOf",
        ],
      ],
      ["words", words, ["findCodeWord", "indexCodeWords", "readSqlWord"]],
    ];
    for (const [module, exported, expected] of modules) {
      const names = Object.keys(exported).sort();
      expect({ module, names }).toEqual({ module, names: [...expected] });
      for (const name of names) {
        const sdk = (sdkSql as Record<string, unknown>)[name];
        expect({ module, name, defined: sdk !== undefined, same: exported[name] === sdk }).toEqual({
          module,
          name,
          defined: true,
          same: true,
        });
      }
    }
    expect(typeof sdkSql.grammarFromFacts).toBe("function");
    expect(sqlGrammar.grammarFromFacts).toBe(sdkSql.grammarFromFacts);
    // The compiler compares a declared fact with its absent reading by canonical JSON text, and the grant register's
    // digests hash the same text, so core's canonical text is the SDK's too.
    expect(typeof sdkSql.canonicalJsonText).toBe("function");
    expect(canonicalJson.canonicalJsonText).toBe(sdkSql.canonicalJsonText);
  });

  test("each name core's statement splitter, leading keyword, operative keyword and parenthesised run modules export is the SDK's reader of that name", () => {
    const modules: readonly [string, Readonly<Record<string, unknown>>, readonly string[]][] = [
      [
        "statement-splitter",
        statementSplitter,
        [
          "countCodeStatements",
          "isMultiStatement",
          "splitCursorTargets",
          "splitExecutionUnits",
          "splitStatements",
          "unitIsModuleBody",
        ],
      ],
      ["leading-keyword", leadingKeyword, ["readLeadingKeyword"]],
      [
        "operative-keyword",
        operativeKeyword,
        ["cteListRuns", "readCteBodyWrite", "readOperativeKeyword", "readOperativeKeywordAt"],
      ],
      ["parenthesised", parenthesised, ["ParenthesisedRuns"]],
    ];
    for (const [module, exported, expected] of modules) {
      const names = Object.keys(exported).sort();
      expect({ module, names }).toEqual({ module, names: [...expected] });
      for (const name of names) {
        const sdk = (sdkSql as Record<string, unknown>)[name];
        expect({ module, name, defined: sdk !== undefined, same: exported[name] === sdk }).toEqual({
          module,
          name,
          defined: true,
          same: true,
        });
      }
    }
  });

  test("core's confirmation forms are the SDK's: its two readers by identity, and its compiled forms the SDK's compile of the grammar, one record per grammar", () => {
    expect(Object.keys(confirmForms).sort()).toEqual([
      "confirmFormQuery",
      "exemptForms",
      "formInCode",
      "formOperates",
      "hasConfirmCodeForm",
      "operatingForms",
    ]);
    expect(typeof sdkSql.formOperates).toBe("function");
    expect(confirmForms.formOperates).toBe(sdkSql.formOperates);
    expect(typeof sdkSql.formInCode).toBe("function");
    expect(confirmForms.formInCode).toBe(sdkSql.formInCode);

    // A grammar record that states a form of each list; the forms are planted, no engine's.
    const grammar: SqlGrammar = {
      ...DEFAULT_SQL_GRAMMAR,
      confirmForms: [["DROP", "STAGE"]],
      confirmFormsWhen: [{ form: ["CREATE", "STAGE"], when: "URL" }],
      confirmExemptForms: [["ALTER", "SESSION"]],
      confirmCodeForms: [["EXECUTE", "IMMEDIATE"], { prefix: "SYSTEM$" }],
    };
    const compiled = sdkSql.compileConfirmForms(grammar);
    expect(confirmForms.operatingForms(grammar)).toEqual(compiled.operating);
    expect(confirmForms.exemptForms(grammar)).toEqual(compiled.exempt);
    expect(confirmForms.confirmFormQuery(grammar)).toEqual(compiled.query);
    // One record per grammar: asked again, core answers what it answered, and another grammar record its own.
    expect(confirmForms.operatingForms(grammar)).toBe(confirmForms.operatingForms(grammar));
    expect(confirmForms.confirmFormQuery(grammar)).toBe(confirmForms.confirmFormQuery(grammar));
    const other: SqlGrammar = { ...grammar };
    expect(confirmForms.operatingForms(other)).not.toBe(confirmForms.operatingForms(grammar));
    expect(confirmForms.operatingForms(other)).toEqual(confirmForms.operatingForms(grammar));

    for (const text of [
      "SELECT SYSTEM$WAIT(1)",
      "SELECT 'SYSTEM$WAIT(1)'",
      "BEGIN EXECUTE IMMEDIATE 'x'; END",
      "SELECT 1",
    ]) {
      expect({ text, core: confirmForms.hasConfirmCodeForm(text, grammar) }).toEqual({
        text,
        core: sdkSql.hasConfirmCodeForm(text, grammar),
      });
    }
  });

  test("each name core's tagged-json module exports is the SDK's console entry's binding of that name", () => {
    const names = Object.keys(taggedJson).sort();
    expect(names).toEqual(["checkIntRange", "isTaggedFloat", "isTaggedInt", "taggedNumber", "toJsonText"]);
    for (const name of names) {
      const sdk = (sdkConsole as Record<string, unknown>)[name];
      expect({ name, defined: sdk !== undefined, same: (taggedJson as Record<string, unknown>)[name] === sdk }).toEqual(
        {
          name,
          defined: true,
          same: true,
        },
      );
    }
    // The readers of a typed number check its tag by class, so a tag core's parser builds is the SDK's tag.
    expect(sdkConsole.isTaggedInt(taggedJson.taggedNumber("7"))).toBe(true);
  });

  test("each name core's lexer module exports is the SDK's console entry's binding of that name", () => {
    const modules: [string, Record<string, unknown>, readonly string[]][] = [
      ["lexer", consoleLexer, ["INITIAL_CONSOLE_STATE", "consoleLineStatesEqual", "tokenizeLine"]],
    ];
    for (const [module, exported, expected] of modules) {
      const names = Object.keys(exported).sort();
      expect({ module, names }).toEqual({ module, names: [...expected] });
      for (const name of names) {
        const sdk = (sdkConsole as Record<string, unknown>)[name];
        expect({ module, name, defined: sdk !== undefined, same: exported[name] === sdk }).toEqual({
          module,
          name,
          defined: true,
          same: true,
        });
      }
    }
  });

  test("each name core's vector modules export is the SDK's vector entry's binding of that name", () => {
    const modules: [string, Record<string, unknown>, readonly string[]][] = [
      ["sparse", vectorSparse, ["checkSparse", "sparseFromCell", "sparseFromIndexMap", "sparseFromIndicesValues"]],
      ["types", vectorTypes, ["VECTOR_DTYPES"]],
    ];
    for (const [module, exported, expected] of modules) {
      const names = Object.keys(exported).sort();
      expect({ module, names }).toEqual({ module, names: [...expected] });
      for (const name of names) {
        const sdk = (sdkVector as Record<string, unknown>)[name];
        expect({ module, name, defined: sdk !== undefined, same: exported[name] === sdk }).toEqual({
          module,
          name,
          defined: true,
          same: true,
        });
      }
    }
  });
});
