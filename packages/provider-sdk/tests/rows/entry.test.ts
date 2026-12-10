/**
 * The row helpers entry, `@libredb/provider-sdk/rows`: the names a result's columns are keyed under and rows read
 * positionally keyed by those names, each also exported by the package root.
 */
import { describe, expect, test } from "bun:test";
import * as packageRoot from "@libredb/provider-sdk";
import * as rows from "@libredb/provider-sdk/rows";

describe("the rows entry", () => {
  test("the rows entry exports exactly its six names, and the package root exports each by identity", () => {
    const names = Object.keys(rows).sort();
    expect(names).toEqual([
      "UNNAMED_FIELD",
      "keyRowsByPosition",
      "numberedRepeatBase",
      "unionFields",
      "uniqueFieldNames",
      "uniquelyKeyedRows",
    ]);
    for (const name of names) {
      expect({
        name,
        same: (packageRoot as Record<string, unknown>)[name] === (rows as Record<string, unknown>)[name],
      }).toEqual({
        name,
        same: true,
      });
    }
  });
});
