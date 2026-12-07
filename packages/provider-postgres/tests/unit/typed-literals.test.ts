/**
 * PostgreSQL's typed literal for the SQL INSERT export (`postgresLiteral`), the function its manifest names at
 * `sqlWriting.export.typedLiteral`, called as Studio's server calls it: handed a cell, its column's declared type or
 * null, and Studio's generic writer, which `scalar` below stands in for with the escape, binary and non-finite literals
 * the manifest names. Each case is a cell of Studio's export golden (`TYPED_CELLS` in
 * tests/unit/db/sql-writing/export-fixtures.ts) and what the legacy writer (postgresLiteral in src/lib/db/providers/sql/postgres-typed-literals.ts at 704cd08d5) wrote for it, as the golden at that commit
 * records it (tests/unit/db/sql-writing/golden/postgres.txt): a literal, or the words of a skipped row; a null answer
 * leaves the cell to Studio.
 *
 * Readings Studio's export and schema diff were shaped by, moved here from their comments: on 2026-10-03 PostgreSQL
 * 18.6 answered `malformed array literal` for `'[1,2,3]'` replayed into an `integer[]`; on 18.4 a `bytea` cell written
 * as the JSON text `{"type":"Buffer","data":[...]}` was stored as 46 bytes of that text where six belonged, since
 * bytea's escape input format accepts it; on 18.6 `SELECT 'NaN'::float8, 'Infinity'::real, '-infinity'::timestamptz`
 * answers three non-finite values that `pg-types` reads as numbers and JSON writes as null, and the server reads each
 * back from its quoted word; on 18.6 `CREATE UNIQUE INDEX "ui_t_pkey"` after its CREATE TABLE is `relation "ui_t_pkey"
 * already exists` (#1395); the server refuses to change the type of a column a view reads ("cannot alter type of a
 * column used by a view or rule"); `format_type(atttypid, NULL)` is the unqualified base name; and a column default is
 * the catalog's text, such as `nextval('app.orders_id_seq'::regclass)`. On 2026-08-23 PostgreSQL 18's
 * `pg_statio_user_tables` aggregated to NULL on a database with no user tables, so the cache ratio is absent there
 * rather than zero. Materialize has no `pg_table_size()` and no `pg_stat_user_tables` and answers `unknown catalog
 * item` for a missing relation, and CockroachDB answers `unknown function`, which Studio reads as an absent panel
 * rather than a fault.
 *
 * Type readings Studio's row editor was shaped by, moved here from its comments: on 2026-09-18 PostgreSQL 16.15 handed
 * `numeric(20,4)` over `pg` as the exact text "1234567890123456.7891"; `real` is 32 bits, and a `real` key still
 * matches because the server infers the parameter's type from the column and re-reads the decimal at 32-bit precision;
 * `daterange`, `tsrange` and `tstzrange` arrive as text such as `'[2024-01-01,2024-02-01)'`, whose text is their
 * identity; `pg` hands `timestamp with time zone` back as a JavaScript `Date`, while `date` and `timestamp without time
 * zone` arrive as the server's text through the package's per-pool parsers; `numeric` holds an infinity from PostgreSQL
 * 14 on; a column declared bare `character` is `character(1)`; and `pg` hands a `bit` string back as text such as
 * `"1010"`.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, readFunctionSlots } from "@libredb/provider-sdk/calls";
import * as sql from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { postgresLiteral } from "../../src/sql-writing";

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
  return escape(typeof value === "object" ? JSON.stringify(value) : String(value));
}

/** A cell's declared type, the cell, and what the legacy writer wrote: a literal, a skipped row's words, or null. */
type Case = readonly [declared: string | undefined, value: unknown, expected: string | { unwritable: string } | null];

const CASES: readonly Case[] = [
  ["integer[]", [1], "'{\"1\"}'"],
  ["interval[]", [{ weeks: 1 }, 1.5], '\'{"{\\"weeks\\":1}","1.5"}\''],
  ["jsonb[]", ["hello", 1, null], '\'{"\\"hello\\"","1",NULL}\''],
  ["  INTEGER[] ", [1], "'{\"1\"}'"],
  ["DECIMAL(9,2)[]", ["1", 2.5, "x"], '\'{"1","2.5","x"}\''],
  ["INTERVAL", { months: 1, days: 2 }, "'1 months 2 days'"],
];

describe("PostgreSQL's typed literal", () => {
  test("the SQL INSERT export writes PostgreSQL's typed cells as its legacy writer did", () => {
    for (const [declared, value, expected] of CASES) {
      const args = [value, declared ?? null, scalar] as const;
      const answer = postgresLiteral(...args);
      expect([declared, value, answer]).toEqual([declared, value, expected]);
      expect(checkFunctionAnswer("/sqlWriting/export/typedLiteral", answer, args)).toEqual({ kind: "read", answer });
    }
  });

  test("the manifest names it at the typed literal slot and the function table serves it under that name", () => {
    expect(writing.export.typedLiteral).toBe("postgresLiteral");
    expect(readFunctionSlots(engine).names).toContainEqual({
      slot: "/sqlWriting/export/typedLiteral",
      name: "postgresLiteral",
    });
    expect(record.functions?.postgres?.postgresLiteral).toBe(postgresLiteral);
  });
});
