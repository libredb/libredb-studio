/**
 * Milvus's captured vector fields and cells read by the vector entry of the SDK, `@libredb/provider-sdk/vector`
 * (vector-family spec 3.3): every dense, embedding-list and sparse cell passes its field's check under the bounds the
 * provider declares (`MILVUS_BOUNDS`), the sparse cells read the same from Milvus's index map, every native metric the
 * fixture declares has its score text, the derived non-finite score reads "Infinity", the expected fields are
 * VectorFieldInfo values of the family's closed sets, both ways, and a probe for every field passes its check.
 *
 * Moved from Studio's tests/unit/db/milvus/vector-fixture-cells.test.ts, which read the same captures through Studio's
 * re-export of the SDK's vector entry, with its titles, describe paths, inputs and assertions kept; the bounds it held
 * as test data are the provider's own now, and the readers of the capture directory it read from Studio's
 * tests/helpers/vector-fixtures.ts and tests/helpers/milvus-vector-fixtures.ts are copied below, only what these
 * cases read.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { type TaggedJson, type TaggedObject, taggedNumber } from "@libredb/provider-sdk/console";
import {
  checkDenseElements,
  checkMultiVector,
  checkSparse,
  probeVector,
  type ScoreSemantics,
  type SparseVector,
  scoreCell,
  scoreColumnType,
  sparseFromCell,
  sparseFromIndexMap,
  VECTOR_DTYPES,
  type VectorFieldInfo,
  type VectorIndexKind,
  type VectorKind,
  type VectorMetric,
  type VectorRefusal,
  type VectorTarget,
  vectorNumbers,
} from "@libredb/provider-sdk/vector";
import { MILVUS_BOUNDS } from "../../src/routes";
import type { ExpectedCells, ExpectedVectorField } from "../live/vector-evidence-derive";

const VECTOR_FIXTURES = path.resolve(import.meta.dir, "../fixtures/vector");
/** Milvus's capture directory, as tests/live/vector-evidence.ts writes it. */
const MILVUS_VECTOR_FIXTURES = path.join(VECTOR_FIXTURES, "milvus");
const MILVUS_SPARSE_INDEX_BOUND = MILVUS_BOUNDS.sparseIndexBound;
const MILVUS_MULTIVECTOR_ELEMENTS = MILVUS_BOUNDS.maxEmbeddingElements;

function readJson<T>(directory: string, file: string): T {
  return JSON.parse(readFileSync(path.join(directory, file), "utf8")) as T;
}

/** Every seeded collection's expected vector fields, keyed by the collection name the capture writes. */
function expectedFields(directory: string): Readonly<Record<string, readonly ExpectedVectorField[]>> {
  const file = readJson<{ fields?: Record<string, ExpectedVectorField[]> }>(directory, "expected-fields.json");
  if (file.fields === undefined || Object.keys(file.fields).length === 0) {
    throw new Error(`${path.join(directory, "expected-fields.json")} holds no fields`);
  }
  return file.fields;
}

/** Every expected field of a capture directory, with the collection it belongs to. */
function allFields(directory: string): readonly { readonly collection: string; readonly field: ExpectedVectorField }[] {
  return Object.entries(expectedFields(directory)).flatMap(([collection, fields]) =>
    fields.map((field) => ({ collection, field })),
  );
}

function expectedCells(directory: string): ExpectedCells {
  const file = readJson<ExpectedCells>(directory, "expected-cells.json");
  if (!Array.isArray(file.cells) || file.cells.length === 0) {
    throw new Error(`${path.join(directory, "expected-cells.json")} holds no cells`);
  }
  return file;
}

/** The target a cell of `collection`'s `field` is checked against: the field's expected facts. */
function targetOf(directory: string, collection: string, field: string): VectorTarget {
  const found = expectedFields(directory)[collection]?.find((entry) => entry.name === field);
  if (found === undefined) throw new Error(`${directory}: ${collection} has no expected field ${field}`);
  return { name: found.name, kind: found.kind, dtype: found.dtype, dimension: found.dimension };
}

/**
 * A plain JSON value as the console reads it: every number a tagged literal, every object on no prototype. A number
 * is written as JavaScript writes it, which a JSON number literal also reads, so `3.4e+38` stays a float literal.
 */
function tagged(value: unknown): TaggedJson {
  if (typeof value === "number") return taggedNumber(String(value));
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return Object.freeze(value.map(tagged));
  const object: Record<string, TaggedJson> = Object.create(null);
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) object[key] = tagged(entry);
  return Object.freeze(object);
}

/** The self-search score derived from Milvus's seed, which is not finite. */
interface MilvusExpectedScore {
  readonly collection: string;
  readonly field: string;
  readonly score: number | "Infinity" | "-Infinity" | "NaN";
}

function milvusExpectedScore(): MilvusExpectedScore {
  const file = readJson<{ readonly milvus?: MilvusExpectedScore }>(VECTOR_FIXTURES, "expected-scores.json");
  if (file.milvus === undefined) throw new Error("tests/fixtures/vector/expected-scores.json holds no milvus score");
  return file.milvus;
}

const engine = "milvus";
const sp: VectorTarget = { name: "sp", kind: "sparse", dtype: "float32", dimension: null };

describe(`${engine}'s dense and multivector cells`, () => {
  const cells = expectedCells(MILVUS_VECTOR_FIXTURES).cells.filter((cell) => cell.kind !== "sparse");

  test("each passes its field's check, and an element the engine could not store is refused by position", () => {
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) {
      const field = targetOf(MILVUS_VECTOR_FIXTURES, cell.collection, cell.field);
      const where = `${cell.collection} seq ${cell.seq} ${cell.field}`;
      if (cell.kind === "multi") {
        const rows = (cell.cell as unknown[][]).map((row) => vectorNumbers(field, row.map(tagged)) as number[]);
        expect(checkMultiVector(field, rows, MILVUS_MULTIVECTOR_ELEMENTS), where).toBeNull();
        continue;
      }
      const elements = cell.cell as (number | null)[];
      const numbers = vectorNumbers(field, elements.map(tagged));
      if (elements.includes(null)) {
        expect((numbers as VectorRefusal).index, where).toBe(elements.indexOf(null));
      } else {
        expect(checkDenseElements(field, numbers as number[]), where).toBeNull();
      }
    }
  });
});

describe("Milvus's embedding-list cells (spec 3.3)", () => {
  test("each emb_list row is a multivector cell that passes checkMultiVector at Milvus's element bound", () => {
    const multi = expectedCells(MILVUS_VECTOR_FIXTURES).cells.filter((cell) => cell.kind === "multi");
    expect(multi.map((cell) => `${cell.collection} ${cell.field} ${String(cell.match.value)}`)).toEqual([
      "default/emb_list chunks[emb] 1",
      "default/emb_list chunks[emb] 2",
      "default/emb_list chunks[emb] 3",
    ]);
    for (const cell of multi) {
      const field = targetOf(MILVUS_VECTOR_FIXTURES, cell.collection, cell.field);
      expect(field).toMatchObject({ kind: "multi", dtype: "float32", dimension: 4 });
      const rows = (cell.cell as unknown[][]).map((row) => vectorNumbers(field, row.map(tagged)) as number[]);
      expect(checkMultiVector(field, rows, MILVUS_MULTIVECTOR_ELEMENTS)).toBeNull();
    }
  });
});

describe("Milvus's sparse cells", () => {
  const milvus = expectedCells(MILVUS_VECTOR_FIXTURES).cells.filter((cell) => cell.kind === "sparse");

  test("the fixture holds sparse cells", () => {
    expect(milvus.length).toBeGreaterThan(0);
  });

  test("normalise to {indices, values} from Milvus's index map", () => {
    for (const cell of milvus) {
      const read = sparseFromCell(cell.cell, "index-map") as SparseVector;
      expect(read, `${cell.collection} ${cell.field}`).not.toBeNull();
      expect(sparseFromCell({ indices: read.indices, values: read.values }, "indices-values")).toEqual(read);
      const field = targetOf(MILVUS_VECTOR_FIXTURES, cell.collection, cell.field);
      expect(sparseFromIndexMap(field, tagged(cell.cell) as TaggedObject, MILVUS_SPARSE_INDEX_BOUND)).toEqual(read);
    }
  });

  test("Milvus refuses index 4294967295, and its edge cell is inside its bound", () => {
    const edge = { indices: [4_294_967_295], values: [1] };
    expect(checkSparse(sp, edge, MILVUS_SPARSE_INDEX_BOUND)?.sentence).toBe(
      'Vector field "sp" (float32, sparse): index 4294967295 is not an integer from 0 to below 4294967295.',
    );
    const milvusEdge = milvus.find((cell) => Object.keys(cell.cell as object).includes("4294967294"));
    expect(milvusEdge).toBeDefined();
    expect(
      checkSparse(sp, sparseFromCell(milvusEdge?.cell, "index-map") as SparseVector, MILVUS_SPARSE_INDEX_BOUND),
    ).toBeNull();
  });
});

/** Each native metric of Milvus's fixture as its provider's score table will describe it, and the column's text. */
const SCORES: Readonly<
  Record<string, { readonly semantics: Omit<ScoreSemantics, "metric" | "nativeName">; readonly text: string }>
> = {
  COSINE: { semantics: { kind: "similarity", better: "higher" }, text: "Float, COSINE, higher is closer" },
  IP: { semantics: { kind: "similarity", better: "higher" }, text: "Float, IP, higher is closer" },
  BM25: { semantics: { kind: "similarity", better: "higher" }, text: "Float, BM25, higher is closer" },
  L2: { semantics: { kind: "distance", better: "lower" }, text: "Float, L2 (squared Euclidean), lower is closer" },
  HAMMING: { semantics: { kind: "distance", better: "lower" }, text: "Float, HAMMING, lower is closer" },
  // An embedding list's MAX_SIM score is a sum of best matches, with no family metric and no stated direction.
  MAX_SIM_COSINE: {
    semantics: { kind: "similarity", better: null },
    text: "Float, MAX_SIM_COSINE, rows are in rank order",
  },
};

describe(`scoreColumnType over ${engine}'s fields`, () => {
  test("writes the score text of every native metric the fixture declares", () => {
    const named = allFields(MILVUS_VECTOR_FIXTURES).filter(({ field }) => field.nativeMetric !== null);
    expect(named.length).toBeGreaterThan(0);
    for (const { collection, field } of named) {
      const entry = SCORES[field.nativeMetric as string];
      expect(entry, `${collection}.${field.name}: ${field.nativeMetric}`).toBeDefined();
      expect(scoreColumnType({ ...entry.semantics, metric: field.metric, nativeName: field.nativeMetric })).toBe(
        entry.text,
      );
    }
  });
});

describe("the Milvus embedding list's score text (spec 3.3)", () => {
  test("names the MAX_SIM metric the fixture captured, and says only that rows are in rank order", () => {
    const field = allFields(MILVUS_VECTOR_FIXTURES).find(
      ({ collection, field: entry }) => collection === "default/emb_list" && entry.name === "chunks[emb]",
    )?.field;
    expect(field?.nativeMetric).toStartWith("MAX_SIM");
    expect(
      scoreColumnType({
        kind: "similarity",
        better: null,
        metric: field?.metric ?? null,
        nativeName: field?.nativeMetric ?? null,
      }),
    ).toBe(`Float, ${field?.nativeMetric}, rows are in rank order`);
  });
});

describe("scoreCell and nonFiniteScoreWarning over both fixtures' non-finite scores", () => {
  test("the Milvus self-search score derived from the seed is Infinity, written as the word", () => {
    const milvus = milvusExpectedScore();
    expect(milvus.score).toBe("Infinity");
    expect(scoreCell(Number(milvus.score))).toBe("Infinity");
  });
});

// The fixtures' field shape is VectorFieldInfo's, both ways, so the expected files and the type cannot drift.
const asInfo = (field: ExpectedVectorField): VectorFieldInfo => field;
const asExpected = (field: VectorFieldInfo): ExpectedVectorField => field;

const KINDS: readonly VectorKind[] = ["dense", "sparse", "multi"];
const METRICS: readonly VectorMetric[] = [
  "cosine",
  "euclidean",
  "euclidean_squared",
  "dot",
  "manhattan",
  "hamming",
  "jaccard",
  "other",
];
const INDEX_KINDS: readonly VectorIndexKind[] = ["hnsw", "flat", "ivf", "graph_other", "opaque"];

describe(`${engine}'s expected fields`, () => {
  const fields = allFields(MILVUS_VECTOR_FIXTURES);

  test("are VectorFieldInfo values of the family's closed sets", () => {
    expect(fields.length).toBeGreaterThan(0);
    for (const { collection, field } of fields) {
      const info = asInfo(field);
      expect(asExpected(info)).toBe(field);
      expect(KINDS, `${collection}.${field.name}`).toContain(info.kind);
      expect(VECTOR_DTYPES, `${collection}.${field.name}`).toContain(info.dtype);
      if (info.metric !== null) expect(METRICS).toContain(info.metric);
      if (info.indexKind !== null) expect(INDEX_KINDS).toContain(info.indexKind);
      expect(info.kind === "sparse" ? info.dimension : typeof info.dimension, `${collection}.${field.name}`).toBe(
        info.kind === "sparse" ? null : "number",
      );
    }
  });
});

describe("the Euclidean metrics stay apart", () => {
  test("Milvus L2 is the squared distance", () => {
    const l2 = allFields(MILVUS_VECTOR_FIXTURES).filter(({ field }) => field.nativeMetric === "L2");
    expect(l2.length).toBeGreaterThan(0);
    for (const { field } of l2) expect(field.metric).toBe("euclidean_squared");
  });

  test("a metric with no family meaning keeps its native name beside other", () => {
    for (const { field } of allFields(MILVUS_VECTOR_FIXTURES).filter(({ field }) => field.metric === "other")) {
      expect(field.nativeMetric).not.toBeNull();
    }
  });
});

describe(`a probe for every field of ${engine}'s fixture`, () => {
  test("passes that field's own check", () => {
    for (const { collection, field } of allFields(MILVUS_VECTOR_FIXTURES)) {
      const probe = probeVector(field);
      const where = `${collection}.${field.name}`;
      if (probe === null) {
        expect(field.dimension, where).toBeNull();
      } else if (probe.kind === "sparse") {
        expect(checkSparse(field, probe.vector, MILVUS_SPARSE_INDEX_BOUND), where).toBeNull();
      } else if (probe.kind === "multi") {
        expect(checkMultiVector(field, probe.rows, MILVUS_MULTIVECTOR_ELEMENTS), where).toBeNull();
      } else {
        expect(checkDenseElements(field, probe.values), where).toBeNull();
      }
    }
  });
});
