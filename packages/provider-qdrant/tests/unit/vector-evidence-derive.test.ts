/**
 * What the vector evidence harness derives from the Qdrant seed's manifest (tests/live/vector-evidence-derive.ts;
 * vector-family spec 7.3): the expected VectorFieldInfo[] per collection, the expected cells in Studio's cell form,
 * the float32 comparison of a derived cell with a REST cell, the fixture serialiser, and the build the manifest
 * records, which every capture records too.
 *
 * Studio's tests/unit/db/vector/evidence-derive.test.ts held these rules over the shared module the package's half
 * was taken from; the Qdrant describes moved here with their titles and inputs, and the engine-neutral ones
 * (manifestProvenance, compareCell, serialiseFixture, the published types) are copied over the package's copy.
 */
import { describe, expect, test } from "bun:test";
import {
  type CellComparison,
  compareCell,
  type ExcludedField,
  type ExpectedCells,
  type ExpectedVectorField,
  expectedQdrantCells,
  expectedQdrantFields,
  manifestProvenance,
  type QdrantManifest,
  type QdrantManifestCollection,
  type QdrantManifestPoint,
  type QdrantManifestVector,
  serialiseFixture,
  type VectorDTypeJson,
  type VectorKindJson,
  type VectorMetricJson,
} from "../live/vector-evidence-derive";

const QDRANT: QdrantManifest = {
  engine: "qdrant",
  server_version: "1.19.1",
  image: "ghcr.io/qdrant/qdrant/qdrant:v1.19.1",
  digest: "sha256:808d42530f48a2b88abe960165ffe81e9ec71f505d72e6404145444e0e085822",
  date: "2026-10-03T11:34:51.000Z",
  collections: {
    docs: {
      points: 1,
      vectors: [
        {
          name: "text",
          kind: "dense",
          size: 2,
          distance: "Cosine",
          datatype: "float32",
          derivable: false,
          reason: "the server normalises a Cosine vector when it is written",
        },
        { name: "image", kind: "dense", size: 2, distance: "Euclid", datatype: "float32", derivable: true },
        { name: "colbert", kind: "multi", size: 2, distance: "Dot", datatype: "float32", derivable: true },
        { name: "keywords", kind: "sparse", size: null, distance: null, datatype: "float32", derivable: true },
      ],
      sample: [
        {
          seq: 0,
          id: "18446744073709551615",
          vectors: {
            image: [1.5, -2],
            colbert: [
              [1, 2],
              [3, 4],
            ],
            keywords: { indices: [30, 7], values: [0.5, 0.25] },
          },
        },
      ],
    },
    small_dtypes: {
      points: 1,
      vectors: [
        {
          name: "t4",
          kind: "dense",
          size: 64,
          distance: "Cosine",
          datatype: "turbo4",
          derivable: false,
          reason: "turbo4 stores a reconstruction",
        },
        { name: "f16", kind: "dense", size: 4, distance: "Euclid", datatype: "float16", derivable: true },
        { name: "sp_u8", kind: "sparse", size: null, distance: null, datatype: "uint8", derivable: true },
      ],
      sample: [{ seq: 0, id: 0, vectors: { f16: [null, 1, 2, 3], sp_u8: null } }],
    },
    plain: {
      points: 1,
      vectors: [{ name: "", kind: "dense", size: 2, distance: "Dot", datatype: "float32", derivable: true }],
      sample: [{ seq: 0, id: 1, vectors: { "": [0.25, 0.5] } }],
    },
    empty_novec: { points: 0, vectors: [], sample: [] },
  },
};

describe("expectedQdrantFields", () => {
  const fields = expectedQdrantFields(QDRANT);

  test("Euclid is the plain Euclidean distance, and a multivector says so in its native type", () => {
    expect(fields.docs[1]).toEqual({
      name: "image",
      kind: "dense",
      dtype: "float32",
      dimension: 2,
      metric: "euclidean",
      nativeMetric: "Euclid",
      indexKind: "hnsw",
      nativeType: "float32(2)",
    });
    expect(fields.docs[2]).toMatchObject({ kind: "multi", metric: "dot", nativeType: "float32(2) multivector" });
  });

  test("a sparse vector has no dimension and scores by dot product, with its datatype in the native type", () => {
    expect(fields.small_dtypes[2]).toEqual({
      name: "sp_u8",
      kind: "sparse",
      dtype: "uint8",
      dimension: null,
      metric: "dot",
      nativeMetric: null,
      indexKind: "opaque",
      nativeType: "sparse uint8",
    });
  });

  test('turbo4 is read as float32, an unnamed vector keeps the name "", and a collection with no vector has none', () => {
    expect(fields.small_dtypes[0]).toMatchObject({ dtype: "float32", nativeType: "turbo4(64)" });
    expect(fields.plain[0]).toMatchObject({ name: "", metric: "dot" });
    expect(fields.empty_novec).toEqual([]);
  });

  test("a vector with no HNSW setting of its own or of its collection takes the server's default, m 16, and is hnsw", () => {
    expect(fields.docs.map((field) => field.indexKind)).toEqual(["hnsw", "hnsw", "hnsw", "opaque"]);
  });

  test("the vector's own HNSW setting decides over its collection's: m 0 is flat, or opaque with payload_m above 0", () => {
    const withConfig = (collectionConfig: object | undefined, vectorConfig: object | undefined) => {
      const manifest = structuredClone(QDRANT) as unknown as {
        collections: { plain: { hnsw_config?: object; vectors: { hnsw_config?: object }[] } };
      };
      if (collectionConfig !== undefined) manifest.collections.plain.hnsw_config = collectionConfig;
      if (vectorConfig !== undefined) manifest.collections.plain.vectors[0].hnsw_config = vectorConfig;
      return expectedQdrantFields(manifest as unknown as QdrantManifest).plain[0].indexKind;
    };
    expect(withConfig({ m: 0 }, undefined)).toBe("flat");
    expect(withConfig({ m: 0, payload_m: 0 }, undefined)).toBe("flat");
    expect(withConfig({ m: 0, payload_m: 16 }, undefined)).toBe("opaque");
    expect(withConfig({ m: 0 }, { m: 32 })).toBe("hnsw");
    expect(withConfig({ m: 16 }, { m: 0 })).toBe("flat");
    expect(withConfig({ m: 16, payload_m: 8 }, { m: 0 })).toBe("opaque");
    expect(withConfig({ m: 0, payload_m: 8 }, { payload_m: 0 })).toBe("flat");
  });

  test("a sparse vector is opaque whatever its collection's HNSW setting", () => {
    const manifest = structuredClone(QDRANT) as unknown as { collections: { docs: { hnsw_config?: object } } };
    manifest.collections.docs.hnsw_config = { m: 0 };
    expect(expectedQdrantFields(manifest as unknown as QdrantManifest).docs[3].indexKind).toBe("opaque");
  });
});

describe("expectedQdrantCells", () => {
  const { cells, excluded } = expectedQdrantCells(QDRANT);
  const cell = (collection: string, field: string) =>
    cells.find((entry) => entry.collection === collection && entry.field === field);

  test("a sparse cell is {indices, values} in ascending index order, its values moved with their indices", () => {
    expect(cell("docs", "keywords")?.cell).toEqual({ indices: [7, 30], values: [0.25, 0.5] });
  });

  test("a float16 element that overflowed stays null, and a point without a vector has a null cell", () => {
    expect(cell("small_dtypes", "f16")?.cell).toEqual([null, 1, 2, 3]);
    expect(cell("small_dtypes", "sp_u8")?.cell).toBeNull();
  });

  test('a point is addressed by its id, exact above 2^53, and an unnamed vector by ""', () => {
    expect(cell("docs", "image")?.match).toEqual({ field: "id", value: "18446744073709551615" });
    expect(cell("plain", "")?.cell).toEqual([0.25, 0.5]);
  });

  test("a vector the server does not return as sent is excluded with the manifest's reason", () => {
    expect(excluded).toEqual([
      { collection: "docs", field: "text", reason: "the server normalises a Cosine vector when it is written" },
      { collection: "small_dtypes", field: "t4", reason: "turbo4 stores a reconstruction" },
    ]);
  });
});

describe("manifestProvenance", () => {
  const pinned = { image: QDRANT.image, digest: QDRANT.digest };

  test("the build the manifest records is what every capture of its engine records", () => {
    expect(manifestProvenance("qdrant", QDRANT, pinned)).toEqual({
      image: "ghcr.io/qdrant/qdrant/qdrant:v1.19.1",
      digest: "sha256:808d42530f48a2b88abe960165ffe81e9ec71f505d72e6404145444e0e085822",
      version: "1.19.1",
    });
  });

  test("a manifest of another build than the running server's stops the run by name", () => {
    expect(() => manifestProvenance("qdrant", { ...QDRANT, digest: "sha256:00" }, pinned)).toThrow(
      `the qdrant manifest records ${QDRANT.image}@sha256:00, not ${QDRANT.image}@${QDRANT.digest}: nothing written`,
    );
  });
});

describe("compareCell", () => {
  test("numbers compare as float32, so the shortest float32 text equals the double it came from", () => {
    expect(compareCell([0.1676955372095108], [0.16769554])).toEqual({ status: "equal" });
    expect(compareCell([0.1], [0.2])).toEqual({ status: "differs", detail: "cell[0]: expected 0.1, REST holds 0.2" });
  });

  test("zero keeps its sign: -0 equals only -0", () => {
    expect(compareCell([-0], [-0])).toEqual({ status: "equal" });
    expect(compareCell([-0], [0])).toEqual({ status: "differs", detail: "cell[0]: expected -0, REST holds 0" });
    expect(compareCell([0], [-0])).toEqual({ status: "differs", detail: "cell[0]: expected 0, REST holds -0" });
  });

  test("null equals only null", () => {
    expect(compareCell([null, 1], [null, 1])).toEqual({ status: "equal" });
    expect(compareCell([null], [65504])).toEqual({
      status: "differs",
      detail: "cell[0]: expected null, REST holds 65504",
    });
  });

  test("a REST cell of another shape is not comparable, which is not a difference", () => {
    expect(compareCell([0, 255], "AP8=")).toEqual({ status: "not-comparable", detail: "cell: REST holds string" });
    expect(compareCell({ "1": 0.5 }, [[1, 0.5]])).toEqual({
      status: "not-comparable",
      detail: "cell: REST holds an array",
    });
  });

  test("objects compare key by key, and a missing key is a difference", () => {
    expect(compareCell({ indices: [7], values: [0.25] }, { values: [0.25], indices: [7] })).toEqual({
      status: "equal",
    });
    expect(compareCell({ "1": 0.5, "2": 0.5 }, { "1": 0.5 })).toEqual({
      status: "differs",
      detail: "cell: expected the keys 1,2, REST holds 1",
    });
  });

  test("arrays of another length differ", () => {
    expect(compareCell([[1, 2]], [[1, 2, 3]])).toEqual({
      status: "differs",
      detail: "cell[0]: expected 2 elements, REST holds 3",
    });
  });
});

describe("serialiseFixture", () => {
  test("writes -0 as -0.0, so the file parses back to the signed zero the seed stored", () => {
    const text = serialiseFixture({ cell: [-0, 0, 1.5, -2], nested: { zero: -0 } });
    expect(text).toBe(
      '{\n  "cell": [\n    -0.0,\n    0,\n    1.5,\n    -2\n  ],\n  "nested": {\n    "zero": -0.0\n  }\n}\n',
    );
    const parsed = JSON.parse(text) as { cell: number[]; nested: { zero: number } };
    expect(Object.is(parsed.cell[0], -0)).toBe(true);
    expect(Object.is(parsed.cell[1], 0)).toBe(true);
    expect(Object.is(parsed.nested.zero, -0)).toBe(true);
  });

  test("refuses content that already holds its placeholder for the signed zero", () => {
    expect(() => serialiseFixture({ text: "\u0000negative-zero\u0000" })).toThrow(
      "the content holds the serialiser's placeholder for -0",
    );
  });
});

describe("the published types", () => {
  test("name the manifests' parts and what each derivation returns", () => {
    const collections: readonly QdrantManifestCollection[] = Object.values(QDRANT.collections);
    const vectors: readonly QdrantManifestVector[] = collections.flatMap((collection) => collection.vectors);
    const points: readonly QdrantManifestPoint[] = collections.flatMap((collection) => collection.sample);
    expect([vectors.length > 0, points.length > 0]).toEqual([true, true]);

    const fields: readonly ExpectedVectorField[] = Object.values(expectedQdrantFields(QDRANT)).flat();
    const kinds: readonly VectorKindJson[] = fields.map((field) => field.kind);
    const dtypes: readonly VectorDTypeJson[] = fields.map((field) => field.dtype);
    const metrics: readonly (VectorMetricJson | null)[] = fields.map((field) => field.metric);
    expect([kinds.length, dtypes.length, metrics.length]).toEqual([fields.length, fields.length, fields.length]);

    const cells: ExpectedCells = expectedQdrantCells(QDRANT);
    const excluded: readonly ExcludedField[] = cells.excluded;
    expect(excluded.every((entry) => entry.reason.length > 0)).toBe(true);
    const comparison: CellComparison = compareCell(cells.cells[0]?.cell, cells.cells[0]?.cell);
    expect(comparison).toEqual({ status: "equal" });
  });
});
