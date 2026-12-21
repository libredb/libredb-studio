/**
 * Sparse vectors (vector-family spec 3.3): one in-memory form read from either written form, and the index bound as
 * engine data, over crafted cells. Each engine's captured sparse cells are held by its own unit tests.
 */
import { describe, expect, test } from "bun:test";
import { taggedNumber, type TaggedObject } from "@libredb/provider-sdk/console";
import type { VectorRefusal, VectorTarget } from "@libredb/provider-sdk/vector";
import {
  checkSparse,
  type SparseVector,
  sparseFromCell,
  sparseFromIndexMap,
  sparseFromIndicesValues,
} from "@libredb/provider-sdk/vector";
import { tagged } from "../../../helpers/vector-fixtures";

const sp: VectorTarget = { name: "sp", kind: "sparse", dtype: "float32", dimension: null };
const map = (value: Record<string, unknown>) => tagged(value) as TaggedObject;

describe("sparseFromIndexMap", () => {
  test("reads canonical decimal keys into ascending indices", () => {
    expect(sparseFromIndexMap(sp, map({ "900": 0.25, "17": 0.5, "0": 1 }), 1000)).toEqual({
      indices: [0, 17, 900],
      values: [1, 0.5, 0.25],
    });
  });

  test("refuses a key that is not plain decimal digits, and a value that is not a number", () => {
    expect((sparseFromIndexMap(sp, map({ "017": 1 }), 1000) as VectorRefusal).sentence).toBe(
      'Vector field "sp" (float32, sparse): the key "017" is not an index written as plain decimal digits.',
    );
    expect((sparseFromIndexMap(sp, map({ "1": "x" }), 1000) as VectorRefusal).sentence).toBe(
      'Vector field "sp" (float32, sparse): the value at index 1 is not a number.',
    );
  });

  test("applies the bound the provider gives", () => {
    expect((sparseFromIndexMap(sp, map({ "1000": 1 }), 1000) as VectorRefusal).index).toBe(0);
  });
});

describe("sparseFromIndicesValues", () => {
  test("reads two parallel lists into ascending indices", () => {
    expect(sparseFromIndicesValues(sp, [taggedNumber("7"), 3], [taggedNumber("0.5"), 0.25], 10)).toEqual({
      indices: [3, 7],
      values: [0.25, 0.5],
    });
  });

  test("refuses lists of different lengths, an index that is not an integer and a value that is not a number", () => {
    expect((sparseFromIndicesValues(sp, [taggedNumber("1")], [], 10) as VectorRefusal).sentence).toBe(
      'Vector field "sp" (float32, sparse): 1 indices and 0 values given; the two lists pair up.',
    );
    expect((sparseFromIndicesValues(sp, [taggedNumber("1.5")], [taggedNumber("1")], 10) as VectorRefusal).index).toBe(
      0,
    );
    expect((sparseFromIndicesValues(sp, [taggedNumber("1")], [null], 10) as VectorRefusal).sentence).toBe(
      'Vector field "sp" (float32, sparse): value 0 is not a number.',
    );
  });
});

describe("a refusal's index is the position the element was written at", () => {
  const ints = (...numbers: number[]) => numbers.map((number) => taggedNumber(String(number)));

  test("in two parallel lists written out of order, not the position after sorting", () => {
    const bound = 2 ** 32;
    expect(sparseFromIndicesValues(sp, ints(5, 3, -1), ints(1, 1, 1), bound)).toMatchObject({
      index: 2,
      sentence: `Vector field "sp" (float32, sparse): index -1 is not an integer from 0 to below ${bound}.`,
    });
    expect(sparseFromIndicesValues(sp, ints(5, 3, 9), [1, 1e39, 1], bound)).toMatchObject({
      index: 1,
      sentence: 'Vector field "sp" (float32, sparse): the value at index 3 is 1e+39, not a finite float32.',
    });
    expect(sparseFromIndicesValues(sp, ints(7, 3, 7), ints(1, 1, 1), bound)).toMatchObject({
      index: 2,
      sentence: 'Vector field "sp" (float32, sparse): index 7 is given twice.',
    });
  });

  test("in an index map, the position among its keys as the object holds them", () => {
    expect(sparseFromIndexMap(sp, map({ b: 1, "3": 1e39 }), 1000)).toMatchObject({ index: null });
    expect(sparseFromIndexMap(sp, map({ "900": 1, "17": 1e39 }), 1000)).toMatchObject({ index: 0 });
  });
});

describe("checkSparse", () => {
  test("refuses unequal lengths, an index out of range or repeated, and a value that is not a finite float32", () => {
    const check = (vector: SparseVector) => checkSparse(sp, vector, 10)?.sentence;
    expect(check({ indices: [1, 2], values: [1] })).toBe(
      'Vector field "sp" (float32, sparse): 2 indices and 1 values; the two lists pair up.',
    );
    expect(check({ indices: [-1], values: [1] })).toBe(
      'Vector field "sp" (float32, sparse): index -1 is not an integer from 0 to below 10.',
    );
    expect(check({ indices: [10], values: [1] })).toBe(
      'Vector field "sp" (float32, sparse): index 10 is not an integer from 0 to below 10.',
    );
    expect(check({ indices: [1.5], values: [1] })).toBe(
      'Vector field "sp" (float32, sparse): index 1.5 is not an integer from 0 to below 10.',
    );
    expect(check({ indices: [2, 2], values: [1, 1] })).toBe(
      'Vector field "sp" (float32, sparse): index 2 is given twice.',
    );
    expect(check({ indices: [2], values: [1e39] })).toBe(
      'Vector field "sp" (float32, sparse): the value at index 2 is 1e+39, not a finite float32.',
    );
    expect(check({ indices: [0, 9], values: [0.5, 3.4e38] })).toBeUndefined();
  });
});

describe("sparseFromCell", () => {
  test("reads a cell of the declared encoding, and answers null for any other shape", () => {
    expect(sparseFromCell({ "5": 1, "2": 0.5 }, "index-map")).toEqual({ indices: [2, 5], values: [0.5, 1] });
    expect(sparseFromCell({ indices: [5, 2], values: [1, 0.5] }, "indices-values")).toEqual({
      indices: [2, 5],
      values: [0.5, 1],
    });
    for (const [cell, encoding] of [
      [null, "index-map"],
      [[1], "index-map"],
      ["x", "indices-values"],
      [{ a: 1 }, "index-map"],
      [{ "1": "x" }, "index-map"],
      [{ indices: [1] }, "indices-values"],
      [{ indices: [1], values: [1, 2] }, "indices-values"],
      [{ indices: [1.5], values: [1] }, "indices-values"],
      [{ indices: [1], values: [null] }, "indices-values"],
    ] as const) {
      expect(sparseFromCell(cell, encoding), JSON.stringify(cell)).toBeNull();
    }
  });
});
