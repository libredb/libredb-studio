/**
 * The vector entry, `@libredb/provider-sdk/vector`: the vector family's pure layer, what a vector field is, what a
 * score means and what a count claims, with the checks, readers and labels every vector engine shares, each also
 * exported by the package root. No name the entry exports holds an engine id or the id of a statement language one
 * engine alone speaks. The entry's names are read from its source text with the TypeScript parser, so its type names
 * count beside its run-time ones; the parser reads LF and CRLF alike and the test compares no path, so it reaches the
 * same step on Linux, macOS and Windows. The behaviour cases are engine-neutral: core's suites over the engines'
 * fixtures read the same functions through core's re-exports (tests/unit/db/vector/).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as packageRoot from "@libredb/provider-sdk";
import { taggedNumber } from "@libredb/provider-sdk/console";
import * as vector from "@libredb/provider-sdk/vector";
import ts from "typescript";
import { engineIds } from "../helpers/engine-ids";
import { singleEngineStatementLanguages } from "../helpers/statement-languages";

const ENTRY = path.join(import.meta.dir, "../../src/vector/index.ts");

/** Every name the entry's export declarations list, and whether each declaration is a named list. */
function entryExports(): { names: string[]; everyDeclarationNamed: boolean } {
  const source = ts.createSourceFile(ENTRY, readFileSync(ENTRY, "utf8"), ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  let everyDeclarationNamed = true;
  for (const statement of source.statements) {
    if (!ts.isExportDeclaration(statement)) continue;
    const clause = statement.exportClause;
    if (clause === undefined || !ts.isNamedExports(clause)) {
      everyDeclarationNamed = false;
      continue;
    }
    for (const element of clause.elements) names.push(element.name.text);
  }
  return { names, everyDeclarationNamed };
}

const VALUES = [
  "DTYPE_RANGES",
  "VECTOR_DTYPES",
  "checkDenseElements",
  "checkMultiVector",
  "checkSparse",
  "countLabel",
  "isFiniteFloat32",
  "nonFiniteScoreWarning",
  "probeVector",
  "scoreCell",
  "scoreColumnType",
  "sparseFromCell",
  "sparseFromIndexMap",
  "sparseFromIndicesValues",
  "vectorNumbers",
];
const TYPES = [
  "CountKind",
  "DTypeRange",
  "ProbeVector",
  "ScoreCell",
  "ScoreKind",
  "ScoreSemantics",
  "SparseEncoding",
  "SparseVector",
  "VectorDType",
  "VectorFieldInfo",
  "VectorIndexKind",
  "VectorKind",
  "VectorMetric",
  "VectorRefusal",
  "VectorTarget",
];

describe("the vector entry", () => {
  test("the vector entry exports exactly its names, each also from the package root, and names no engine or single-engine language", () => {
    const { names, everyDeclarationNamed } = entryExports();
    expect(everyDeclarationNamed).toBe(true);
    expect([...names].sort()).toEqual([...VALUES, ...TYPES].sort());
    expect(Object.keys(vector).sort()).toEqual(VALUES);
    for (const name of VALUES) {
      expect({
        name,
        same: (packageRoot as Record<string, unknown>)[name] === (vector as Record<string, unknown>)[name],
      }).toEqual({ name, same: true });
    }
    const ids = new Set([...engineIds(), ...singleEngineStatementLanguages()]);
    expect(names.filter((name) => [...ids].some((id) => name.toLowerCase().includes(id.toLowerCase())))).toEqual([]);
  });

  test("the vector entry's checks, readers and labels answer the family's rules", () => {
    const dense = (dtype: vector.VectorDType, dimension: number | null): vector.VectorTarget => ({
      name: "v",
      kind: "dense",
      dtype,
      dimension,
    });
    // An element past float16's bound is refused after rounding; a binary field's bits must be whole bytes.
    expect(vector.checkDenseElements(dense("float16", 2), [1, 65520])).toEqual({
      field: "v",
      dtype: "float16",
      index: 1,
      sentence: 'Vector field "v" (float16): element 1 is 65520, not a finite number of absolute value at most 65504.',
    });
    expect(vector.checkDenseElements(dense("binary", 12), [1, 2])?.sentence).toBe(
      'Vector field "v" (binary): the field\'s dimension is 12 bits, which is not a whole number of bytes, so no byte vector fits it.',
    );
    expect(vector.checkDenseElements(dense("float32", 2), [1, -0.5])).toBeNull();
    // A multivector is bounded by its element count.
    expect(
      vector.checkMultiVector(
        { ...dense("float32", 2), kind: "multi" },
        [
          [1, 2],
          [3, 4],
        ],
        3,
      )?.sentence,
    ).toBe('Vector field "v" (float32): 2 rows hold 4 elements, above the bound of 3.');
    // A console literal past the safe range is refused by position; a typed float is its double.
    expect(vector.vectorNumbers(dense("float64", null), [taggedNumber("1.5"), 2])).toEqual([1.5, 2]);
    expect(vector.vectorNumbers(dense("float64", null), [taggedNumber("9007199254740993")])).toMatchObject({
      index: 0,
    });
    // A sparse vector names a repeated index, and either encoding reads into one ascending form.
    const sparse: vector.VectorTarget = { name: "", kind: "sparse", dtype: "float32", dimension: null };
    expect(vector.checkSparse(sparse, { indices: [3, 3], values: [1, 2] }, 10)?.sentence).toBe(
      "The unnamed vector (float32, sparse): index 3 is given twice.",
    );
    const ascending = { indices: [3, 17], values: [0.5, 1] };
    expect(vector.sparseFromCell({ "17": 1, "3": 0.5 }, "index-map")).toEqual(ascending);
    expect(vector.sparseFromCell({ indices: [17, 3], values: [1, 0.5] }, "indices-values")).toEqual(ascending);
    expect(vector.sparseFromCell([1, 2], "index-map")).toBeNull();
    expect(vector.sparseFromCell({ indices: [1] }, "indices-values")).toBeNull();
    expect(vector.sparseFromIndexMap(sparse, Object.assign(Object.create(null), { "3": 0.5 }), 10)).toEqual({
      indices: [3],
      values: [0.5],
    });
    expect(vector.sparseFromIndicesValues(sparse, [taggedNumber("3")], [taggedNumber("0.5")], 10)).toEqual({
      indices: [3],
      values: [0.5],
    });
    // A probe per kind, and none where no vector fits the dimension.
    expect(vector.probeVector(dense("int8", 2))).toEqual({ kind: "dense", values: [1, 1] });
    expect(vector.probeVector(dense("binary", 16))).toEqual({ kind: "dense", values: [0x55, 0x55] });
    expect(vector.probeVector({ ...dense("uint8", 1), kind: "multi" })).toEqual({ kind: "multi", rows: [[1]] });
    expect(vector.probeVector(sparse)).toEqual({ kind: "sparse", vector: { indices: [0], values: [1] } });
    expect(vector.probeVector(dense("binary", 12))).toBeNull();
    // A score cell words a value JSON cannot carry, and the column says a squared Euclidean distance is squared.
    expect([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, null, 0.5].map(vector.scoreCell)).toEqual([
      "NaN",
      "Infinity",
      "-Infinity",
      "not finite",
      0.5,
    ]);
    expect(
      vector.scoreColumnType({ kind: "distance", better: "lower", metric: "euclidean_squared", nativeName: "l2" }),
    ).toBe("Float, l2 (squared Euclidean), lower is closer");
    expect(vector.nonFiniteScoreWarning(2).message).toStartWith("2 rows have scores");
    // A count is exact only where the engine computed it exactly.
    expect([vector.countLabel("exact"), vector.countLabel("estimate")]).toEqual([
      "Int64, exact count",
      "Int64, estimate",
    ]);
    expect(vector.isFiniteFloat32(1e39)).toBe(false);
    expect(vector.VECTOR_DTYPES).toHaveLength(7);
    expect(Object.keys(vector.DTYPE_RANGES).sort()).toEqual([...vector.VECTOR_DTYPES].sort());
  });
});
