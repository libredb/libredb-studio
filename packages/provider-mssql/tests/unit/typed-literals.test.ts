/**
 * SQL Server's typed literal for the SQL INSERT export (`mssqlLiteral`), the function its manifest names at
 * `sqlWriting.export.typedLiteral`, called as Studio's server calls it: handed a cell, its column's declared type or
 * null, and Studio's generic writer, which `scalar` below stands in for with the escape, binary and non-finite literals
 * the manifest names. Each case is a cell of Studio's export golden (`TYPED_CELLS` in
 * tests/unit/db/sql-writing/export-fixtures.ts) and what the legacy writer (MSSQL_TYPED_LITERAL in src/lib/db/providers/sql/mssql-sql-writing.ts at 99045ca7a) wrote for it, as the golden at that commit
 * records it (tests/unit/db/sql-writing/golden/mssql.txt): a literal, or the words of a skipped row; a null answer
 * leaves the cell to Studio.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, readFunctionSlots } from "@libredb/provider-sdk/calls";
import * as sql from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { mssqlLiteral } from "../../src/sql-writing";

const [engine] = manifestJson.engines;
const writing = engine.sqlWriting;
const escape = (sql as unknown as Record<string, (text: string) => string>)[writing.escapeLiteral];
const binary = (sql as unknown as Record<string, (bytes: Uint8Array) => string>)[writing.export.binaryLiteral];
const nonFinite: Record<string, string> = writing.export.nonFinite;

/** Studio's generic writer for a scalar, as the export writes one under this manifest's literals. */
function scalar(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "bigint" || typeof value === "boolean") return String(value);
  if (typeof value === "number") {
    if (Number.isFinite(value)) return String(value);
    return nonFinite[Number.isNaN(value) ? "NaN" : value > 0 ? "Infinity" : "-Infinity"];
  }
  if (value instanceof Date) return escape(value.toISOString());
  if (value instanceof Uint8Array) return binary(value);
  const buffer = value as { type?: unknown; data?: unknown };
  if (typeof value === "object" && buffer.type === "Buffer" && Array.isArray(buffer.data)) {
    return binary(Uint8Array.from(buffer.data as number[]));
  }
  return escape(typeof value === "object" ? JSON.stringify(value) : String(value));
}

/** A cell's declared type, the cell, and what the legacy writer wrote: a literal, a skipped row's words, or null. */
type Case = readonly [declared: string | undefined, value: unknown, expected: string | { unwritable: string } | null];

const CASES: readonly Case[] = [
  ["boolean", true, "1"],
  [undefined, true, "1"],
  ["bit", false, "0"],
  ["datetime", "2026-10-04 12:34:56.123", "N'2026-10-04T12:34:56.123'"],
  ["smalldatetime", "2026-10-04 12:35:00", "N'2026-10-04T12:35:00'"],
  [" SmallDateTime ", "2026-10-04 12:35:00", "N'2026-10-04T12:35:00'"],
  ["Boolean", true, "1"],
  ["BOOLEAN", true, "1"],
];

describe("SQL Server's typed literal", () => {
  test("the SQL INSERT export writes SQL Server's typed cells as its legacy writer did", () => {
    for (const [declared, value, expected] of CASES) {
      const args = [value, declared ?? null, scalar] as const;
      const answer = mssqlLiteral(...args);
      expect([declared, value, answer]).toEqual([declared, value, expected]);
      expect(checkFunctionAnswer("/sqlWriting/export/typedLiteral", answer, args)).toEqual({ kind: "read", answer });
    }
  });

  test("the manifest names it at the typed literal slot and the function table serves it under that name", () => {
    expect(writing.export.typedLiteral).toBe("mssqlLiteral");
    expect(readFunctionSlots(engine).names).toContainEqual({
      slot: "/sqlWriting/export/typedLiteral",
      name: "mssqlLiteral",
    });
    expect(record.functions?.mssql?.mssqlLiteral).toBe(mssqlLiteral);
  });
});
