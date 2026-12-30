/**
 * The result exports on the cells of a provider package's page, as the browser holds them (`packageBodyRows` in
 * tests/helpers/package-cells.ts): each export writes a package's cells as it writes a legacy provider's rows of the
 * same data, which reach the browser through the same JSON.
 */
import { describe, expect, test } from "bun:test";
import { buildResultExport, type ResultExportFormat } from "@/lib/export/result-export";
import { rowsWithNonFiniteWords } from "@/lib/api/non-finite-rows";
import {
  CELL_BIG_DIGITS,
  CELL_BYTES_HEX,
  CELL_INSTANT_TEXT,
  legacyRow,
  packageBodyRows,
  TAGGED_COLUMNS,
  taggedRow,
} from "../../../helpers/package-cells";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";

const FIELDS = TAGGED_COLUMNS.map((column) => column.name);

/** The rows a browser holds of a legacy provider's result of `taggedRow`'s data, through the editor route's JSON. */
const legacyBrowserRows = (): Record<string, unknown>[] =>
  JSON.parse(JSON.stringify(rowsWithNonFiniteWords([legacyRow()]))) as Record<string, unknown>[];

/** The file `format` writes of `rows`, under the planted SQL engine's writing. */
function exported(format: ResultExportFormat, rows: Record<string, unknown>[], engine = plantedSqlEngine().engine) {
  return buildResultExport(format, { rows, fields: FIELDS, tabName: "cells", engine }).content;
}

describe("a provider package's cells in the result exports", () => {
  test("a package engine's cells are written to CSV, JSON and SQL as a legacy engine's", () => {
    const { engine } = plantedSqlEngine();
    const packaged = packageBodyRows(TAGGED_COLUMNS, [taggedRow()]);
    const legacy = legacyBrowserRows();
    for (const format of ["csv", "json", "sql-insert", "sql-ddl"] as const) {
      expect(exported(format, packaged, engine)).toBe(exported(format, legacy, engine));
    }

    const csv = exported("csv", packaged, engine);
    for (const text of [CELL_BYTES_HEX, "NaN", "-Infinity", CELL_BIG_DIGITS, CELL_INSTANT_TEXT]) {
      expect(csv).toContain(text);
    }
    const json = JSON.parse(exported("json", packaged, engine)) as Record<string, unknown>[];
    expect(json[0]).toMatchObject({
      blob: CELL_BYTES_HEX,
      nan: "NaN",
      inf: "Infinity",
      big: CELL_BIG_DIGITS,
      at: CELL_INSTANT_TEXT,
      doc: { $: "bytes", v: "3q2+7w==" },
    });
    // The SQL insert writes the blob, its first value, as the engine's binary literal of the bytes, never a JSON text.
    expect(exported("sql-insert", packaged, engine)).toMatch(/VALUES \([^,{]*deadbeef[^,{]*,/);
  });
});
