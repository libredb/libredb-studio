/**
 * Oracle's typed literal for the SQL INSERT export (`oracleLiteral`), the function its manifest names at
 * `sqlWriting.export.typedLiteral`, called as Studio's server calls it: handed a cell, its column's declared type or
 * null, and Studio's generic writer, which `scalar` below stands in for with the escape, binary and non-finite literals
 * the manifest names. Each case is a cell of Studio's export golden (`TYPED_CELLS` in
 * tests/unit/db/sql-writing/export-fixtures.ts) and what the legacy column writers (ORACLE_COLUMN_WRITERS in src/lib/db/providers/sql/oracle-sql-writing.ts at 06446c4c0) wrote for it, as the golden at that commit
 * records it (tests/unit/db/sql-writing/golden/oracle.txt): a literal, or the words of a skipped row; a null answer
 * leaves the cell to Studio.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, readFunctionSlots } from "@libredb/provider-sdk/calls";
import * as sql from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { oracleLiteral } from "../../src/sql-writing";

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
  [
    "datetime",
    new Date("1970-01-01T00:00:00.000Z"),
    "TO_TIMESTAMP('1970-01-01 09:00:00.000', 'YYYY-MM-DD HH24:MI:SS.FF3')",
  ],
  ["Timestamp", "2026-10-07 12:34:56.789012", "TO_TIMESTAMP('2026-10-07 12:34:56.789012', 'YYYY-MM-DD HH24:MI:SS.FF')"],
  [
    "TIMESTAMP_NTZ(3)",
    new Date("1970-01-01T00:00:00.000Z"),
    "TO_TIMESTAMP('1970-01-01 09:00:00.000', 'YYYY-MM-DD HH24:MI:SS.FF3')",
  ],
  ["timestamp", "2026-10-12 13:45:30", "TO_TIMESTAMP('2026-10-12 13:45:30', 'YYYY-MM-DD HH24:MI:SS')"],
  ["DATE", new Date("2026-08-24T07:11:12.345Z"), "TO_DATE('2026-08-24 16:11:12', 'YYYY-MM-DD HH24:MI:SS')"],
  [
    "TIMESTAMP(6)",
    new Date("2026-08-24T07:11:12.345Z"),
    "TO_TIMESTAMP('2026-08-24 16:11:12.345', 'YYYY-MM-DD HH24:MI:SS.FF3')",
  ],
  [
    "TIMESTAMP(6) WITH TIME ZONE",
    new Date("2026-08-24T07:11:12.345Z"),
    "FROM_TZ(TO_TIMESTAMP('2026-08-24 07:11:12.345', 'YYYY-MM-DD HH24:MI:SS.FF3'), 'UTC')",
  ],
  [
    "TIMESTAMP WITH LOCAL TIME ZONE",
    new Date("2026-08-24T07:11:12.345Z"),
    "FROM_TZ(TO_TIMESTAMP('2026-08-24 07:11:12.345', 'YYYY-MM-DD HH24:MI:SS.FF3'), 'UTC')",
  ],
  [
    "VARCHAR2(20)",
    new Date("2026-08-24T07:11:12.345Z"),
    "TO_TIMESTAMP('2026-08-24 16:11:12.345', 'YYYY-MM-DD HH24:MI:SS.FF3')",
  ],
  [
    undefined,
    new Date("2026-08-24T07:11:12.345Z"),
    "TO_TIMESTAMP('2026-08-24 16:11:12.345', 'YYYY-MM-DD HH24:MI:SS.FF3')",
  ],
  ["DATE", new Date("-000044-03-15T12:00:00.000Z"), "TO_DATE('-0044-03-15 21:18:59', 'SYYYY-MM-DD HH24:MI:SS')"],
  [
    "TIMESTAMP(6)",
    new Date("-000044-03-15T12:00:00.000Z"),
    "TO_TIMESTAMP('-0044-03-15 21:18:59.000', 'SYYYY-MM-DD HH24:MI:SS.FF3')",
  ],
  [
    "TIMESTAMP(6) WITH TIME ZONE",
    new Date("-000044-03-15T12:00:00.000Z"),
    "FROM_TZ(TO_TIMESTAMP('-0044-03-15 12:00:00.000', 'SYYYY-MM-DD HH24:MI:SS.FF3'), 'UTC')",
  ],
  [
    "TIMESTAMP WITH LOCAL TIME ZONE",
    new Date("-000044-03-15T12:00:00.000Z"),
    "FROM_TZ(TO_TIMESTAMP('-0044-03-15 12:00:00.000', 'SYYYY-MM-DD HH24:MI:SS.FF3'), 'UTC')",
  ],
  [
    "VARCHAR2(20)",
    new Date("-000044-03-15T12:00:00.000Z"),
    "TO_TIMESTAMP('-0044-03-15 21:18:59.000', 'SYYYY-MM-DD HH24:MI:SS.FF3')",
  ],
  [
    undefined,
    new Date("-000044-03-15T12:00:00.000Z"),
    "TO_TIMESTAMP('-0044-03-15 21:18:59.000', 'SYYYY-MM-DD HH24:MI:SS.FF3')",
  ],
  ["DATE", "2026-08-24 10:11:12", "TO_DATE('2026-08-24 10:11:12', 'YYYY-MM-DD HH24:MI:SS')"],
  ["TIMESTAMP(6)", "2026-08-24 10:11:12", "TO_TIMESTAMP('2026-08-24 10:11:12', 'YYYY-MM-DD HH24:MI:SS')"],
  ["TIMESTAMP(6)", "2026-08-24 10:11:12.5", "TO_TIMESTAMP('2026-08-24 10:11:12.5', 'YYYY-MM-DD HH24:MI:SS.FF')"],
  ["DATE", "-0044-03-15 12:00:00", "TO_DATE('-0044-03-15 12:00:00', 'SYYYY-MM-DD HH24:MI:SS')"],
  ["TIMESTAMP(6)", "-0044-03-15 12:00:00", "TO_TIMESTAMP('-0044-03-15 12:00:00', 'SYYYY-MM-DD HH24:MI:SS')"],
  [
    "TIMESTAMP(6) WITH TIME ZONE",
    "2026-08-24T07:11:12.345Z",
    "FROM_TZ(TO_TIMESTAMP('2026-08-24 07:11:12.345', 'YYYY-MM-DD HH24:MI:SS.FF3'), 'UTC')",
  ],
  [
    "TIMESTAMP WITH LOCAL TIME ZONE",
    "2026-08-24T07:11:12.345Z",
    "FROM_TZ(TO_TIMESTAMP('2026-08-24 07:11:12.345', 'YYYY-MM-DD HH24:MI:SS.FF3'), 'UTC')",
  ],
];

describe("Oracle's typed literal", () => {
  test("the SQL INSERT export writes Oracle's typed cells as its legacy writer did", () => {
    // The golden renders under Asia/Tokyo, the zone a naive `Date`'s local fields are read in.
    const runnerZone = process.env.TZ;
    process.env.TZ = "Asia/Tokyo";
    try {
      for (const [declared, value, expected] of CASES) {
        const args = [value, declared ?? null, scalar] as const;
        const answer = oracleLiteral(...args);
        expect([declared, value, answer]).toEqual([declared, value, expected]);
        expect(checkFunctionAnswer("/sqlWriting/export/typedLiteral", answer, args)).toEqual({ kind: "read", answer });
      }
    } finally {
      if (runnerZone === undefined) delete process.env.TZ;
      else process.env.TZ = runnerZone;
    }
  });

  test("the manifest names it at the typed literal slot and the function table serves it under that name", () => {
    expect(writing.export.typedLiteral).toBe("oracleLiteral");
    expect(readFunctionSlots(engine).names).toContainEqual({
      slot: "/sqlWriting/export/typedLiteral",
      name: "oracleLiteral",
    });
    expect(record.functions?.oracle?.oracleLiteral).toBe(oracleLiteral);
  });
});
