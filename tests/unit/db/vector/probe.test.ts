/**
 * Probe vectors (vector-family spec 3.3): crafted fields of every kind and element type get a probe of the field's
 * own shape, or null where its dimension is unknown. Each engine's captured fields are held by its own unit tests.
 */
import { describe, expect, test } from "bun:test";
import { probeVector } from "@libredb/provider-sdk/vector";

describe("probeVector", () => {
  test("a float probe is a unit vector of float32 elements", () => {
    expect(probeVector({ name: "v", kind: "dense", dtype: "float32", dimension: 4 })).toEqual({
      kind: "dense",
      values: [0.5, 0.5, 0.5, 0.5],
    });
    const probe = probeVector({ name: "v", kind: "dense", dtype: "float16", dimension: 3 });
    expect(probe).toEqual({ kind: "dense", values: new Array(3).fill(Math.fround(1 / Math.sqrt(3))) });
  });

  test("int8 and uint8 probes are ones, a binary probe 0x55 in each byte, a sparse probe index 0 with value 1", () => {
    expect(probeVector({ name: "v", kind: "dense", dtype: "int8", dimension: 2 })).toEqual({
      kind: "dense",
      values: [1, 1],
    });
    expect(probeVector({ name: "v", kind: "dense", dtype: "uint8", dimension: 2 })).toEqual({
      kind: "dense",
      values: [1, 1],
    });
    expect(probeVector({ name: "v", kind: "dense", dtype: "binary", dimension: 16 })).toEqual({
      kind: "dense",
      values: [0x55, 0x55],
    });
    expect(probeVector({ name: "v", kind: "sparse", dtype: "float32", dimension: null })).toEqual({
      kind: "sparse",
      vector: { indices: [0], values: [1] },
    });
  });

  test("a multivector probe is one row of the dense probe, and no probe exists without a dimension", () => {
    expect(probeVector({ name: "m", kind: "multi", dtype: "float32", dimension: 4 })).toEqual({
      kind: "multi",
      rows: [[0.5, 0.5, 0.5, 0.5]],
    });
    expect(probeVector({ name: "v", kind: "dense", dtype: "float32", dimension: null })).toBeNull();
    expect(probeVector({ name: "m", kind: "multi", dtype: "float32", dimension: null })).toBeNull();
  });

  test("no probe exists for a dimension no vector can have: a binary one that is not whole bytes, zero, or a fraction", () => {
    for (const dimension of [12, 7, 0, -8, 1.5]) {
      expect(probeVector({ name: "v", kind: "dense", dtype: "binary", dimension }), String(dimension)).toBeNull();
    }
    for (const dimension of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(probeVector({ name: "v", kind: "dense", dtype: "float32", dimension }), String(dimension)).toBeNull();
      expect(probeVector({ name: "m", kind: "multi", dtype: "float32", dimension }), String(dimension)).toBeNull();
    }
  });
});
