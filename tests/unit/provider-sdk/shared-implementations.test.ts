/**
 * One implementation: the row helpers, the shared SQL writing functions core exports and binds, the composed
 * statement primitives and catalog rows module of agent mode, the declared column types collector the legacy SQL
 * providers import, Studio's SQL span and word readers with the grammar compiler, its statement splitter with the
 * leading and operative keyword readers and the parenthesised run reader, the console's tagged JSON values, its
 * bounds, lexer, refused route sentences and body readers, and the vector family's pure layer are the SDK's own, by
 * identity,
 * so Studio and a provider package built on the same SDK version compute one answer, and core's `keyRowsByPosition`
 * adds only its error class to the SDK's rule.
 */
import { describe, expect, test } from "bun:test";
import * as sdkAgent from "@libredb/provider-sdk/agent";
import * as sdkConsole from "@libredb/provider-sdk/console";
import * as sdkRows from "@libredb/provider-sdk/rows";
import * as sdkSql from "@libredb/provider-sdk/sql";
import * as sdkVector from "@libredb/provider-sdk/vector";
import { SHARED_SQL_WRITING_FUNCTIONS } from "@libredb/provider-sdk/sql";
import * as catalogRows from "@/lib/agent/catalog-rows";
import * as primitives from "@/lib/agent/composed-sql-primitives";
import * as canonicalJson from "@/lib/db/canonical-json";
import * as consoleBounds from "@/lib/db/console/bounds";
import * as consoleLexer from "@/lib/db/console/lexer";
import * as consoleRoutePattern from "@/lib/db/console/route-pattern";
import * as taggedJson from "@/lib/db/console/tagged-json";
import * as taggedReaders from "@/lib/db/console/tagged-readers";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { QueryError } from "@/lib/db/errors";
import * as columnTypes from "@/lib/db/providers/sql/column-types";
import * as leadingKeyword from "@/lib/sql/leading-keyword";
import * as operativeKeyword from "@/lib/sql/operative-keyword";
import * as parenthesised from "@/lib/sql/parenthesised";
import * as spans from "@/lib/sql/spans";
import * as statementSplitter from "@/lib/sql/statement-splitter";
import { quoteLiteral } from "@/lib/sql/values";
import * as words from "@/lib/sql/words";
import * as objectPath from "@/lib/db/object-path";
import * as sqlGrammar from "@/lib/db/sql-grammar";
import { SQL_WRITING_FUNCTIONS } from "@/lib/db/sql-writing";
import * as exportShared from "@/lib/db/sql-writing/export-shared";
import * as shared from "@/lib/db/sql-writing/shared";
import { keyRowsByPosition } from "@/lib/db/utils/positional-rows";
import * as resultFields from "@/lib/db/utils/result-fields";
import * as vectorCount from "@/lib/db/vector/count";
import * as vectorDense from "@/lib/db/vector/dense";
import * as vectorFloat32 from "@/lib/db/vector/float32";
import * as vectorProbe from "@/lib/db/vector/probe";
import * as vectorScore from "@/lib/db/vector/score";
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

  test("core's keyRowsByPosition answers the SDK's rows, and refuses in the SDK's sentence as a QueryError naming the provider and the statement", () => {
    const provider = SHIPPED_DATABASE_TYPES[0];
    expect(provider).toBeDefined();
    const fields = ["a", "a (2)"];
    const rows = [
      [1, 2],
      [3, 4],
    ];
    const unreached = (message: string): Error => {
      throw new Error(`no row was expected to be refused: ${message}`);
    };
    expect(keyRowsByPosition(fields, rows, provider, "SELECT 1")).toEqual(
      sdkRows.keyRowsByPosition(fields, rows, unreached),
    );

    const sentences: string[] = [];
    const sdkRefusal = new Error("the SDK's refusal");
    expect(() =>
      sdkRows.keyRowsByPosition(fields, [[1]], (message) => {
        sentences.push(message);
        return sdkRefusal;
      }),
    ).toThrow(sdkRefusal);
    expect(sentences).toHaveLength(1);

    let thrown: unknown;
    try {
      keyRowsByPosition(fields, [[1]], provider, "SELECT a, a FROM t");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(QueryError);
    expect((thrown as QueryError).message).toBe(sentences[0] as string);
    expect((thrown as QueryError).provider).toBe(provider);
    expect((thrown as QueryError).query).toBe("SELECT a, a FROM t");
  });

  test("each shared SQL writing function Studio binds and exports is the SDK's function of its vocabulary name, and so is the binary text", () => {
    const exported: Readonly<Record<string, unknown>> = { ...shared, ...exportShared };
    const bound = SQL_WRITING_FUNCTIONS.shared as unknown as Readonly<
      Record<string, Readonly<Record<string, unknown>>>
    >;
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
    for (const name of ["AgentComposedSqlError", "MAX_CATALOG_SELECTOR_LENGTH", "assertSelector"]) {
      const same = (primitives as Record<string, unknown>)[name] === (sdkAgent as Record<string, unknown>)[name];
      expect({ name, same }).toEqual({ name, same: true });
    }
    for (const name of ["attach", "emptyTable", "markPrimary", "numeric", "qualified", "text", "truthy"]) {
      const same = (catalogRows as Record<string, unknown>)[name] === (sdkAgent as Record<string, unknown>)[name];
      expect({ name, same }).toEqual({ name, same: true });
    }
    // Core's by-type equalsClause writes the clause the SDK's writes with the literal writer core's row names.
    const provider = SHIPPED_DATABASE_TYPES[0];
    expect(provider).toBeDefined();
    const writer = (value: string): string => quoteLiteral(value, provider);
    expect(primitives.equalsClause("name", " o'k ", "table", provider)).toBe(
      sdkAgent.equalsClause("name", " o'k ", "table", writer),
    );
    expect(primitives.equalsClause("name", undefined, "table", provider)).toBe("");
  });

  test("the declared column types collector core's column types module exports is the SDK's, by identity", () => {
    expect(typeof sdkSql.declaredColumnTypes).toBe("function");
    expect(columnTypes.declaredColumnTypes).toBe(sdkSql.declaredColumnTypes);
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

  test("each name core's bounds, lexer, route-pattern and tagged-readers modules export is the SDK's console entry's binding of that name", () => {
    const modules: [string, Record<string, unknown>, readonly string[]][] = [
      ["bounds", consoleBounds, ["exceedsUtf8Bytes", "utf8ByteLength"]],
      ["lexer", consoleLexer, ["INITIAL_CONSOLE_STATE", "consoleLineStatesEqual", "tokenizeLine"]],
      ["route-pattern", consoleRoutePattern, ["refusedRouteSentenceFor", "routePatternMatches"]],
      ["tagged-readers", taggedReaders, ["hasValue", "isTaggedObject", "kindOf", "shownText", "taggedReaders"]],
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
      ["count", vectorCount, ["countLabel"]],
      ["dense", vectorDense, ["DTYPE_RANGES", "checkDenseElements", "checkMultiVector", "vectorNumbers"]],
      ["float32", vectorFloat32, ["isFiniteFloat32"]],
      ["probe", vectorProbe, ["probeVector"]],
      ["score", vectorScore, ["nonFiniteScoreWarning", "scoreCell", "scoreColumnType"]],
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
