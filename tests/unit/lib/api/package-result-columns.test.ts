/**
 * The column channels of a provider package's result (`packageColumnChannels` in src/lib/api/package-result-columns.ts):
 * the declared types of the columns that state one, as `columnTypes`, and the vector shapes of the columns that state
 * one, as `vectorColumns`, each key absent when no column states it, read by both builders of a package's result.
 */
import { describe, expect, test } from "bun:test";
import type { Column } from "@libredb/provider-sdk/calls";
import { packagePageBody } from "@/lib/api/editor-query";
import { packageColumnChannels } from "@/lib/api/package-result-columns";
import { readOnlyPageResult } from "@/lib/api/session-target";
import type { PageRecord } from "@/lib/provider-host/core/console";
import { valuePage } from "../../../helpers/package-cells";
import {
  VECTOR_RESULT_COLUMN_TYPES,
  VECTOR_RESULT_COLUMNS,
  VECTOR_RESULT_VECTOR_COLUMNS,
  vectorResultRow,
} from "../../../helpers/package-vector-result";

/** A page record holding `rows`, every row the package answered, released by no one. */
function pageRecord(rows: readonly (readonly unknown[])[]): PageRecord {
  return {
    kind: "page",
    page: { rows, bytes: 0, end: "done" },
    resultCount: 1,
    rowCount: rows.length,
    pageApplied: false,
    executionTimeMs: 1,
    warnings: [],
    release: () => {},
  };
}

/** The editor page body of `columns` with one row. */
function editorBody(columns: readonly Column[]): Record<string, unknown> {
  const record = pageRecord([vectorResultRow().slice(0, columns.length)]);
  return packagePageBody(
    record,
    valuePage(record, columns),
    { limit: 1, offset: 0, holds: 1, nextPage: false },
    "code-only",
    { type: undefined, forms: [] },
    "/api/db/query",
  ).body as unknown as Record<string, unknown>;
}

describe("packageColumnChannels", () => {
  test("a package column's vector shape is served as vectorColumns, and a result without one has none", () => {
    const channels = packageColumnChannels(VECTOR_RESULT_COLUMNS);
    expect(channels).toEqual({
      columnTypes: { ...VECTOR_RESULT_COLUMN_TYPES },
      vectorColumns: { ...VECTOR_RESULT_VECTOR_COLUMNS },
    });
    expect(Object.keys(channels)).toEqual(["columnTypes", "vectorColumns"]);
    expect(Object.keys(channels.vectorColumns ?? {})).toEqual(["embedding", "terms", "weights", "patches"]);
    // A dense or multi column's served shape has no sparseEncoding key; a sparse column's has its own.
    expect(Object.hasOwn(channels.vectorColumns?.embedding ?? {}, "sparseEncoding")).toBe(false);
    expect(Object.hasOwn(channels.vectorColumns?.patches ?? {}, "sparseEncoding")).toBe(false);
    expect(channels.vectorColumns?.weights?.sparseEncoding).toBe("indices-values");

    // Both builders serve the same record as the helper, and keep the keys around it in their order.
    const body = editorBody(VECTOR_RESULT_COLUMNS);
    expect(body.vectorColumns).toEqual(channels.vectorColumns);
    expect(body.columnTypes).toEqual(channels.columnTypes);
    expect(Object.keys(body).slice(0, 5)).toEqual(["rows", "fields", "columnTypes", "vectorColumns", "rowCount"]);
    const result = readOnlyPageResult(pageRecord([vectorResultRow()]), VECTOR_RESULT_COLUMNS);
    expect(result.vectorColumns).toEqual(channels.vectorColumns);
    expect(result.columnTypes).toEqual(channels.columnTypes);

    // A result whose columns state no vector has no vectorColumns key, and one that states nothing has neither key.
    const untyped: Column[] = [{ name: "a" }, { name: "b", type: 3 as unknown as string }];
    expect(packageColumnChannels(untyped)).toEqual({});
    expect(Object.hasOwn(packageColumnChannels([{ name: "a", type: "text" }]), "vectorColumns")).toBe(false);
    expect(Object.hasOwn(editorBody(untyped), "vectorColumns")).toBe(false);
    expect(Object.hasOwn(readOnlyPageResult(pageRecord([[1, 2]]), untyped), "vectorColumns")).toBe(false);
  });

  test("a page held to a metadata-only operation serves no vector column, whatever the package's columns state", () => {
    const record = { ...pageRecord([[1, "x"]]), metadataColumns: ["name", "kind"] };
    const result = readOnlyPageResult(record, VECTOR_RESULT_COLUMNS);
    expect(result.fields).toEqual(["name", "kind"]);
    expect(Object.hasOwn(result, "vectorColumns")).toBe(false);
    expect(Object.hasOwn(result, "columnTypes")).toBe(false);
  });

  test("each served shape is a fresh frozen copy, and a column named __proto__ or constructor stays a key", () => {
    const shape = { kind: "dense", dtype: "int8", dimension: 2 } as { kind: "dense"; dtype: "int8"; dimension: number };
    const columns: Column[] = [
      { name: "__proto__", vector: shape },
      { name: "constructor", vector: { kind: "multi", dtype: "float64", dimension: 3 } },
    ];
    const { vectorColumns } = packageColumnChannels(columns);
    expect(Object.keys(vectorColumns ?? {})).toEqual(["__proto__", "constructor"]);
    expect(Object.hasOwn(vectorColumns ?? {}, "__proto__")).toBe(true);
    const served = (vectorColumns as Record<string, unknown>).__proto__;
    expect(served).not.toBe(shape);
    expect(Object.isFrozen(served)).toBe(true);
    expect(Object.isFrozen(vectorColumns)).toBe(true);
    shape.dimension = 9;
    expect((served as { dimension: number }).dimension).toBe(2);
  });
});
