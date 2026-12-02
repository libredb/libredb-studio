/**
 * A provider package's result that states vector columns, as data: the columns a package's execute answers
 * (`VECTOR_RESULT_COLUMNS`, each column's `vector` shape the SDK's `VectorColumnShape`), one row of cells in the form
 * each shape declares (`vectorResultRow`), and what a result built from them serves (`VECTOR_RESULT_COLUMN_TYPES`,
 * `VECTOR_RESULT_VECTOR_COLUMNS`). The names are engine-neutral: a dense column, a sparse column in each of the two
 * cell encodings, a multivector column, a typed column with no vector and an array column with no vector, whose cell a
 * reader draws as JSON. The module imports nothing of Studio and nothing of Bun.
 */
import type { Column, VectorColumnShape } from "@libredb/provider-sdk/calls";

/** The columns of `vectorResultRow`, in its order. */
export const VECTOR_RESULT_COLUMNS: readonly Column[] = Object.freeze([
  Object.freeze({ name: "id", type: "int64" }),
  Object.freeze({
    name: "embedding",
    type: "vector(float32, 4)",
    vector: Object.freeze({ kind: "dense", dtype: "float32", dimension: 4 }),
  }),
  Object.freeze({
    name: "terms",
    vector: Object.freeze({ kind: "sparse", dtype: "float32", dimension: null, sparseEncoding: "index-map" }),
  }),
  Object.freeze({
    name: "weights",
    vector: Object.freeze({ kind: "sparse", dtype: "float32", dimension: null, sparseEncoding: "indices-values" }),
  }),
  Object.freeze({ name: "patches", vector: Object.freeze({ kind: "multi", dtype: "float32", dimension: 2 }) }),
  Object.freeze({ name: "tags" }),
] satisfies Column[]);

/** One row of `VECTOR_RESULT_COLUMNS`, fresh per call, so no reader can write into another case's cell. */
export function vectorResultRow(): unknown[] {
  return [
    1,
    [0.5, -0.25, 0, 1],
    { "3": 0.5, "17": 1 },
    { indices: [3, 17], values: [0.5, 1] },
    [
      [1, 2],
      [3, 4],
    ],
    [1, 2, 3],
  ];
}

/** The `columnTypes` a result of `VECTOR_RESULT_COLUMNS` serves: the two columns that state a type. */
export const VECTOR_RESULT_COLUMN_TYPES: Readonly<Record<string, string>> = Object.freeze({
  id: "int64",
  embedding: "vector(float32, 4)",
});

/** The `vectorColumns` a result of `VECTOR_RESULT_COLUMNS` serves: the four columns that state a vector shape. */
export const VECTOR_RESULT_VECTOR_COLUMNS: Readonly<Record<string, VectorColumnShape>> = Object.freeze({
  embedding: { kind: "dense", dtype: "float32", dimension: 4 },
  terms: { kind: "sparse", dtype: "float32", dimension: null, sparseEncoding: "index-map" },
  weights: { kind: "sparse", dtype: "float32", dimension: null, sparseEncoding: "indices-values" },
  patches: { kind: "multi", dtype: "float32", dimension: 2 },
});
