/**
 * One implementation: the row helpers, the shared SQL writing functions core exports and binds, the composed
 * statement primitives and catalog rows module of agent mode, and the declared column types collector the legacy SQL
 * providers import are the SDK's own, by identity, so Studio and a provider package built on the same SDK version
 * compute one answer, and core's `keyRowsByPosition` adds only its error class to the SDK's rule.
 */
import { describe, expect, test } from "bun:test";
import * as sdkAgent from "@libredb/provider-sdk/agent";
import * as sdkRows from "@libredb/provider-sdk/rows";
import * as sdkSql from "@libredb/provider-sdk/sql";
import { SHARED_SQL_WRITING_FUNCTIONS } from "@libredb/provider-sdk/sql";
import * as catalogRows from "@/lib/agent/catalog-rows";
import * as primitives from "@/lib/agent/composed-sql-primitives";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { QueryError } from "@/lib/db/errors";
import * as columnTypes from "@/lib/db/providers/sql/column-types";
import { quoteLiteral } from "@/lib/sql/values";
import * as objectPath from "@/lib/db/object-path";
import { SQL_WRITING_FUNCTIONS } from "@/lib/db/sql-writing";
import * as exportShared from "@/lib/db/sql-writing/export-shared";
import * as shared from "@/lib/db/sql-writing/shared";
import { keyRowsByPosition } from "@/lib/db/utils/positional-rows";
import * as resultFields from "@/lib/db/utils/result-fields";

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
});
