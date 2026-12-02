/**
 * Milvus's captured vector fields and cells read by the shared vector layer (vector-family spec 3.3): Milvus's cases
 * moved out of the shared tests tests/unit/db/vector/{dense, sparse, score, types, probe}.test.ts, with their titles,
 * describe paths, inputs and assertions kept, and the lines naming Milvus of the three titles that held both engines
 * ("both engines' sparse cells" and "Milvus L2 is the squared distance and Qdrant Euclid is not") moved under new
 * titles naming Milvus. The score table entries Milvus's fields name and the closed sets the field check reads are
 * copied; the capture directory and the bounds are tests/helpers/milvus-vector-fixtures.ts. The layer's rules stay in
 * the shared tests on crafted cases: sparseFromIndexMap and sparseFromIndicesValues hold the two encodings, the
 * `scoreColumnType` and `scoreCell` tables hold the score text, and tests/unit/db/vector/evidence-derive.test.ts
 * holds the Euclidean derivations. Milvus's switch removes tests/unit/db/milvus/ whole and names these titles in its
 * case table.
 */
import { describe, expect, test } from "bun:test";
import type { TaggedObject } from "@/lib/db/console/tagged-json";
import {
  checkDenseElements,
  checkMultiVector,
  type VectorRefusal,
  type VectorTarget,
  vectorNumbers,
} from "@/lib/db/vector/dense";
import { probeVector } from "@/lib/db/vector/probe";
import { scoreCell, scoreColumnType } from "@/lib/db/vector/score";
import { checkSparse, type SparseVector, sparseFromCell, sparseFromIndexMap } from "@/lib/db/vector/sparse";
import {
  type ScoreSemantics,
  VECTOR_DTYPES,
  type VectorFieldInfo,
  type VectorIndexKind,
  type VectorKind,
  type VectorMetric,
} from "@/lib/db/vector/types";
import type { ExpectedVectorField } from "../../../live/vector-evidence-derive";
import {
  MILVUS_MULTIVECTOR_ELEMENTS,
  MILVUS_SPARSE_INDEX_BOUND,
  MILVUS_VECTOR_FIXTURES,
  milvusExpectedScore,
} from "../../../helpers/milvus-vector-fixtures";
import { allFields, expectedCells, tagged, targetOf } from "../../../helpers/vector-fixtures";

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
