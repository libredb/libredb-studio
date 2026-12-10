/**
 * What the vector evidence harness derives from the Milvus seed's manifest (tests/live/vector-evidence-derive.ts;
 * vector-family spec 7.3): the expected VectorFieldInfo[] per collection, the expected cells in Studio's cell form,
 * the non-finite score REST cannot encode, the float32 comparison of a derived cell with a REST cell, and the build
 * the manifest records, which every capture records too.
 *
 * Moved from Studio's tests/unit/db/vector/evidence-derive.test.ts, which held these rules over the shared module the
 * package's copy was taken from, with every describe, title, input and assertion kept.
 */
import { describe, expect, test } from "bun:test";
import {
  type CellComparison,
  compareCell,
  type ExcludedField,
  type ExpectedCells,
  type ExpectedVectorField,
  expectedMilvusCells,
  expectedMilvusFields,
  float32SelfInnerProduct,
  manifestProvenance,
  type MilvusManifest,
  type MilvusManifestCollection,
  type MilvusManifestField,
  type MilvusManifestIndex,
  type MilvusManifestRow,
  type MilvusNonFiniteScore,
  milvusNonFiniteScore,
  type ScoreText,
  scoreText,
  serialiseFixture,
  type VectorDTypeJson,
  type VectorIndexKindJson,
  type VectorKindJson,
  type VectorMetricJson,
} from "../live/vector-evidence-derive";

const BUILD = {
  image: "milvusdb/milvus:v3.0.2",
  digest: "sha256:5f13bf88e110a517911c3e6dd8172454e90042c21e606a868084615a4302c8a0",
  date: "2026-10-03T11:34:50.000Z",
};

const MILVUS: MilvusManifest = {
  engine: "milvus",
  server_version: "v3.0.2",
  ...BUILD,
  databases: {
    default: {
      docs_varchar: {
        rows: 1,
        loaded: true,
        key: "pk",
        functions: [],
        fields: [
          { name: "pk", type: "VarChar" },
          { name: "f16", type: "Float16Vector", dim: 2 },
          { name: "bin", type: "BinaryVector", dim: 16 },
          { name: "sparse", type: "SparseFloatVector" },
          { name: "q", type: "FloatVector", dim: 2 },
        ],
        indexes: {
          f16: { type: "HNSW", metric: "L2", params: {} },
          bin: { type: "BIN_IVF_FLAT", metric: "HAMMING", params: {} },
          sparse: { type: "SPARSE_INVERTED_INDEX", metric: "IP", params: {} },
          q: { type: "AUTOINDEX", metric: "COSINE", params: {} },
        },
        sample: [
          {
            seq: 0,
            key: "vc-0000",
            values: {
              pk: "vc-0000",
              f16: [65504, 0.5],
              bin: [0, 255],
              sparse: { "900": 0.25, "17": 0.5 },
              q: [0.6, 0.8],
            },
          },
        ],
      },
      docs_int64: {
        rows: 1,
        loaded: true,
        key: null,
        functions: [],
        fields: [
          { name: "id", type: "Int64" },
          { name: "seq", type: "Int64" },
          { name: "vec", type: "FloatVector", dim: 2 },
        ],
        indexes: { vec: { type: "HNSW", metric: "COSINE", params: {} } },
        sample: [{ seq: 0, key: null, values: { seq: 0, vec: [0.6, 0.8] } }],
      },
      fts: {
        rows: 1,
        loaded: true,
        key: "id",
        functions: [{ name: "text_bm25", output: ["text_sparse"] }],
        fields: [
          { name: "id", type: "Int64" },
          { name: "text", type: "VarChar" },
          { name: "text_sparse", type: "SparseFloatVector" },
        ],
        indexes: { text_sparse: { type: "SPARSE_INVERTED_INDEX", metric: "BM25", params: {} } },
        sample: [{ seq: 0, key: 0, values: { id: 0, text: "the cat reads the logs quickly" } }],
      },
      edge_values: {
        rows: 1,
        loaded: true,
        key: "id",
        functions: [],
        fields: [
          { name: "id", type: "Int64" },
          { name: "sp", type: "SparseFloatVector" },
        ],
        indexes: { sp: { type: "SPARSE_INVERTED_INDEX", metric: "IP", params: {} } },
        sample: [{ seq: 2, key: 3, values: { id: 3, label: "non-finite-score", sp: { "1": 3.3999999521443642e38 } } }],
      },
      emb_list: {
        rows: 1,
        loaded: true,
        key: "id",
        functions: [],
        fields: [
          { name: "id", type: "Int64" },
          {
            name: "chunks",
            type: "Array",
            element_type: "Struct",
            fields: [
              { name: "note", type: "VarChar" },
              { name: "emb", type: "FloatVector", dim: 2 },
            ],
          },
        ],
        indexes: { "chunks[emb]": { type: "HNSW", metric: "MAX_SIM_COSINE", params: {} } },
        sample: [
          {
            seq: 0,
            key: 7,
            values: {
              id: 7,
              chunks: [
                { note: "a", emb: [1, 0] },
                { note: "b", emb: [0.5, 0.25] },
              ],
            },
          },
        ],
      },
    },
  },
};

describe("expectedMilvusFields", () => {
  const fields = expectedMilvusFields(MILVUS);

  test("maps every vector field of every collection, and only vector fields", () => {
    expect(Object.keys(fields).sort()).toEqual([
      "default/docs_int64",
      "default/docs_varchar",
      "default/edge_values",
      "default/emb_list",
      "default/fts",
    ]);
    expect(fields["default/docs_varchar"].map((field) => field.name)).toEqual(["f16", "bin", "sparse", "q"]);
  });

  test("L2 is the squared Euclidean distance, never the plain one", () => {
    expect(fields["default/docs_varchar"][0]).toEqual({
      name: "f16",
      kind: "dense",
      dtype: "float16",
      dimension: 2,
      metric: "euclidean_squared",
      nativeMetric: "L2",
      indexKind: "hnsw",
      nativeType: "Float16Vector(2)",
    });
  });

  test("a binary field counts its dimension in bits, and a sparse field has none", () => {
    expect(fields["default/docs_varchar"][1]).toMatchObject({
      dtype: "binary",
      dimension: 16,
      metric: "hamming",
      indexKind: "ivf",
    });
    expect(fields["default/docs_varchar"][2]).toMatchObject({
      kind: "sparse",
      dimension: null,
      metric: "dot",
      nativeType: "SparseFloatVector",
    });
  });

  test("an index type the table does not name is opaque, and BM25 is the family's other metric", () => {
    expect(fields["default/docs_varchar"][3]).toMatchObject({ indexKind: "opaque", metric: "cosine" });
    expect(fields["default/fts"][0]).toMatchObject({ metric: "other", nativeMetric: "BM25", indexKind: "opaque" });
  });

  test("a metric the family has no value for is refused by name", () => {
    const unknownMetric = structuredClone(MILVUS) as unknown as {
      databases: { default: { docs_int64: { indexes: { vec: { metric: string } } } } };
    };
    unknownMetric.databases.default.docs_int64.indexes.vec.metric = "MHJACCARD";
    expect(() => expectedMilvusFields(unknownMetric as unknown as MilvusManifest)).toThrow(
      "no family value for the Milvus metric of default.docs_int64.vec MHJACCARD",
    );
  });

  test("a field with no index has neither a metric nor an index kind", () => {
    const noIndex = structuredClone(MILVUS) as unknown as {
      databases: { default: { docs_int64: { indexes: Record<string, unknown> } } };
    };
    noIndex.databases.default.docs_int64.indexes = {};
    expect(expectedMilvusFields(noIndex as unknown as MilvusManifest)["default/docs_int64"][0]).toEqual({
      name: "vec",
      kind: "dense",
      dtype: "float32",
      dimension: 2,
      metric: null,
      nativeMetric: null,
      indexKind: null,
      nativeType: "FloatVector(2)",
    });
  });

  test("a struct array's vector subfield is a multivector named field[subfield], scored by its MAX_SIM metric", () => {
    expect(fields["default/emb_list"]).toEqual([
      {
        name: "chunks[emb]",
        kind: "multi",
        dtype: "float32",
        dimension: 2,
        metric: "other",
        nativeMetric: "MAX_SIM_COSINE",
        indexKind: "hnsw",
        nativeType: "ArrayOfVector(FloatVector(2))",
      },
    ]);
  });

  test("every MAX_SIM metric of an embedding list is the family's other metric", () => {
    for (const metric of ["MAX_SIM", "MAX_SIM_COSINE", "MAX_SIM_IP", "MAX_SIM_L2"]) {
      const manifest = structuredClone(MILVUS) as unknown as {
        databases: { default: { emb_list: { indexes: Record<string, { metric: string }> } } };
      };
      manifest.databases.default.emb_list.indexes["chunks[emb]"].metric = metric;
      const [field] = expectedMilvusFields(manifest as unknown as MilvusManifest)["default/emb_list"];
      expect({ metric, family: field.metric, native: field.nativeMetric }).toEqual({
        metric,
        family: "other",
        native: metric,
      });
    }
  });

  test("a struct array's vector subfield without a dimension is refused by name", () => {
    const manifest = structuredClone(MILVUS) as unknown as {
      databases: { default: { emb_list: { fields: { fields?: { dim?: number }[] }[] } } };
    };
    delete manifest.databases.default.emb_list.fields[1].fields?.[1].dim;
    expect(() => expectedMilvusFields(manifest as unknown as MilvusManifest)).toThrow(
      "default.emb_list.chunks[emb] has no dimension in the manifest",
    );
  });

  test("every index type maps to its family kind, and a name the table does not list is opaque", () => {
    const kinds: Record<string, VectorIndexKindJson> = {
      HNSW: "hnsw",
      HNSW_SQ: "hnsw",
      HNSW_PQ: "hnsw",
      HNSW_PRQ: "hnsw",
      FLAT: "flat",
      BIN_FLAT: "flat",
      GPU_BRUTE_FORCE: "flat",
      IVF_FLAT: "ivf",
      IVF_SQ8: "ivf",
      IVF_PQ: "ivf",
      IVF_RABITQ: "ivf",
      BIN_IVF_FLAT: "ivf",
      SCANN: "ivf",
      IVF_FLAT_CC: "ivf",
      IVF_SQ_CC: "ivf",
      GPU_IVF_FLAT: "ivf",
      GPU_IVF_PQ: "ivf",
      DISKANN: "graph_other",
      AISAQ: "graph_other",
      GPU_CAGRA: "graph_other",
      AUTOINDEX: "opaque",
      SPARSE_INVERTED_INDEX: "opaque",
      SPARSE_WAND: "opaque",
      MINHASH_LSH: "opaque",
      SOME_FUTURE_INDEX: "opaque",
    };
    for (const [type, kind] of Object.entries(kinds)) {
      const manifest = structuredClone(MILVUS) as unknown as {
        databases: { default: { docs_int64: { indexes: { vec: { type: string } } } } };
      };
      manifest.databases.default.docs_int64.indexes.vec.type = type;
      const field = expectedMilvusFields(manifest as unknown as MilvusManifest)["default/docs_int64"][0];
      expect({ type, kind: field.indexKind }).toEqual({ type, kind });
    }
  });
});

describe("expectedMilvusCells", () => {
  const { cells, excluded } = expectedMilvusCells(MILVUS);
  const cell = (collection: string, field: string) =>
    cells.find((entry) => entry.collection === collection && entry.field === field);

  test("a sparse cell is an index map in ascending index order", () => {
    expect(Object.keys(cell("default/docs_varchar", "sparse")?.cell as object)).toEqual(["17", "900"]);
  });

  test("dense and binary cells are the stored numbers and bytes, addressed by the primary key", () => {
    expect(cell("default/docs_varchar", "f16")).toEqual({
      collection: "default/docs_varchar",
      seq: 0,
      match: { field: "pk", value: "vc-0000" },
      field: "f16",
      kind: "dense",
      dtype: "float16",
      cell: [65504, 0.5],
    });
    expect(cell("default/docs_varchar", "bin")?.cell).toEqual([0, 255]);
  });

  test("a collection whose key the server assigns is addressed by seq", () => {
    expect(cell("default/docs_int64", "vec")?.match).toEqual({ field: "seq", value: 0 });
  });

  test("an embedding-list cell is its subfield's vector of every struct element, in element order", () => {
    expect(cell("default/emb_list", "chunks[emb]")).toEqual({
      collection: "default/emb_list",
      seq: 0,
      match: { field: "id", value: 7 },
      field: "chunks[emb]",
      kind: "multi",
      dtype: "float32",
      cell: [
        [1, 0],
        [0.5, 0.25],
      ],
    });
  });

  test("a struct element without the subfield is refused by name", () => {
    const manifest = structuredClone(MILVUS) as unknown as {
      databases: { default: { emb_list: { sample: { values: { chunks: Record<string, unknown>[] } }[] } } };
    };
    delete manifest.databases.default.emb_list.sample[0].values.chunks[1].emb;
    expect(() => expectedMilvusCells(manifest as unknown as MilvusManifest)).toThrow(
      "default/emb_list seq 0 chunks[emb] element 1 holds no emb in the manifest",
    );
  });

  test("a server function's output is excluded by name, because the seed never writes it", () => {
    expect(excluded).toEqual([
      {
        collection: "default/fts",
        field: "text_sparse",
        reason: "a server function's output, which the seed never writes",
      },
    ]);
  });
});

describe("the non-finite score", () => {
  test("a 3.4e38 sparse value's self inner product is Infinity in float32 and finite in double", () => {
    const score = milvusNonFiniteScore(MILVUS);
    expect(score.score).toBe("Infinity");
    expect(score.doubleSelfInnerProduct).toBe(1.1559999674581679e77);
    expect(score).toMatchObject({
      collection: "default/edge_values",
      id: 3,
      field: "sp",
      cell: { "1": 3.3999999521443642e38 },
    });
  });

  test("float32 accumulation overflows where double does not, and a finite sum stays a number", () => {
    expect(float32SelfInnerProduct([3, 4])).toBe(25);
    expect(float32SelfInnerProduct([2e19, 2e19])).toBe(Number.POSITIVE_INFINITY);
    expect(scoreText(25)).toBe(25);
    expect(scoreText(Number.NEGATIVE_INFINITY)).toBe("-Infinity");
    expect(scoreText(Number.NaN)).toBe("NaN");
  });

  test("a manifest without the labelled row is refused", () => {
    const without = structuredClone(MILVUS) as unknown as { databases: { default: Record<string, unknown> } };
    delete without.databases.default.edge_values;
    expect(() => milvusNonFiniteScore(without as unknown as MilvusManifest)).toThrow(
      "the Milvus manifest has no edge_values row labelled non-finite-score",
    );
  });
});

describe("manifestProvenance", () => {
  const pinned = { image: BUILD.image, digest: BUILD.digest };

  test("the build the manifest records is what every capture of its engine records", () => {
    expect(manifestProvenance("milvus", MILVUS, pinned)).toEqual({
      image: "milvusdb/milvus:v3.0.2",
      digest: "sha256:5f13bf88e110a517911c3e6dd8172454e90042c21e606a868084615a4302c8a0",
      version: "v3.0.2",
    });
  });

  test("a manifest of another build than the running server's stops the run by name", () => {
    expect(() => manifestProvenance("milvus", { ...MILVUS, digest: "sha256:00" }, pinned)).toThrow(
      `the milvus manifest records milvusdb/milvus:v3.0.2@sha256:00, not milvusdb/milvus:v3.0.2@${BUILD.digest}: nothing written`,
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
    const milvusCollections: readonly MilvusManifestCollection[] = Object.values(MILVUS.databases).flatMap(
      (collections) => Object.values(collections),
    );
    const milvusFields: readonly MilvusManifestField[] = milvusCollections.flatMap((collection) => collection.fields);
    const milvusIndexes: readonly MilvusManifestIndex[] = milvusCollections.flatMap((collection) =>
      Object.values(collection.indexes),
    );
    const milvusRows: readonly MilvusManifestRow[] = milvusCollections.flatMap((collection) => collection.sample);
    expect([milvusFields.length > 0, milvusIndexes.length > 0, milvusRows.length > 0]).toEqual([true, true, true]);

    const fields: readonly ExpectedVectorField[] = Object.values(expectedMilvusFields(MILVUS)).flat();
    const kinds: readonly VectorKindJson[] = fields.map((field) => field.kind);
    const dtypes: readonly VectorDTypeJson[] = fields.map((field) => field.dtype);
    const metrics: readonly (VectorMetricJson | null)[] = fields.map((field) => field.metric);
    expect([kinds.length, dtypes.length, metrics.length]).toEqual([fields.length, fields.length, fields.length]);

    const cells: ExpectedCells = expectedMilvusCells(MILVUS);
    const excluded: readonly ExcludedField[] = cells.excluded;
    expect(excluded.every((entry) => entry.reason.length > 0)).toBe(true);

    const nonFinite: MilvusNonFiniteScore = milvusNonFiniteScore(MILVUS);
    const score: ScoreText = nonFinite.score;
    expect(score).toBe("Infinity");
    const comparison: CellComparison = compareCell(nonFinite.cell, { "1": 3.4e38 });
    expect(comparison).toEqual({ status: "equal" });
  });
});
