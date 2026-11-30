/**
 * One implementation: the row helpers core exports are the SDK's own, by identity, so Studio and a provider package
 * built on the same SDK version compute one answer, and core's `keyRowsByPosition` adds only its error class to the
 * SDK's rule.
 */
import { describe, expect, test } from "bun:test";
import * as sdkRows from "@libredb/provider-sdk/rows";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { QueryError } from "@/lib/db/errors";
import * as objectPath from "@/lib/db/object-path";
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
});
