/**
 * Qdrant's captured vector fields and cells read by the shared vector layer (vector-family spec 3.3): Qdrant's cases
 * moved out of the shared tests tests/unit/db/vector/{dense, sparse, score, types, probe}.test.ts, with their titles,
 * describe paths, inputs and assertions kept, and the lines naming Qdrant of the three titles that held both engines
 * ("both engines' sparse cells" and "Milvus L2 is the squared distance and Qdrant Euclid is not") moved under new
 * titles naming Qdrant. The score table entries Qdrant's fields name and the closed sets the field check reads are
 * copied; the capture directory and the bounds are tests/helpers/qdrant-vector-fixtures.ts. The layer's rules stay in
 * the shared tests on crafted cases: sparseFromIndexMap and sparseFromIndicesValues hold the two encodings, the
 * `scoreColumnType` and `scoreCell` tables hold the score text, and tests/unit/db/vector/evidence-derive.test.ts
 * holds the Euclidean derivations. Qdrant's switch removes tests/unit/db/qdrant/ whole and names these titles in its
 * case table.
 */
import { describe, expect, test } from "bun:test";
import {
  checkDenseElements,
  checkMultiVector,
  type VectorRefusal,
  type VectorTarget,
  vectorNumbers,
} from "@/lib/db/vector/dense";
import { probeVector } from "@/lib/db/vector/probe";
import { scoreCell, scoreColumnType } from "@/lib/db/vector/score";
import { checkSparse, type SparseVector, sparseFromCell, sparseFromIndicesValues } from "@/lib/db/vector/sparse";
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
  QDRANT_MULTIVECTOR_ELEMENTS,
  QDRANT_SPARSE_INDEX_BOUND,
  QDRANT_VECTOR_FIXTURES,
  qdrantExpectedScore,
} from "../../../helpers/qdrant-vector-fixtures";
import { allFields, expectedCells, tagged, targetOf } from "../../../helpers/vector-fixtures";

const engine = "qdrant";
const sp: VectorTarget = { name: "sp", kind: "sparse", dtype: "float32", dimension: null };

describe(`${engine}'s dense and multivector cells`, () => {
  const cells = expectedCells(QDRANT_VECTOR_FIXTURES).cells.filter((cell) => cell.kind !== "sparse");

  test("each passes its field's check, and an element the engine could not store is refused by position", () => {
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) {
      const field = targetOf(QDRANT_VECTOR_FIXTURES, cell.collection, cell.field);
      const where = `${cell.collection} seq ${cell.seq} ${cell.field}`;
      if (cell.kind === "multi") {
        const rows = (cell.cell as unknown[][]).map((row) => vectorNumbers(field, row.map(tagged)) as number[]);
        expect(checkMultiVector(field, rows, QDRANT_MULTIVECTOR_ELEMENTS), where).toBeNull();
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

describe("Qdrant's sparse cells", () => {
  const qdrant = expectedCells(QDRANT_VECTOR_FIXTURES).cells.filter((cell) => cell.kind === "sparse");

  test("the fixture holds sparse cells", () => {
    expect(qdrant.length).toBeGreaterThan(0);
  });

  test("normalise to {indices, values} from Qdrant's two lists", () => {
    for (const cell of qdrant) {
      const pair = cell.cell as { indices: number[]; values: number[] };
      const read = sparseFromCell(pair, "indices-values") as SparseVector;
      expect(read, `${cell.collection} ${cell.field}`).not.toBeNull();
      const asMap = Object.fromEntries(read.indices.map((index, position) => [String(index), read.values[position]]));
      expect(sparseFromCell(asMap, "index-map")).toEqual(read);
      const field = targetOf(QDRANT_VECTOR_FIXTURES, cell.collection, cell.field);
      expect(
        sparseFromIndicesValues(field, pair.indices.map(tagged), pair.values.map(tagged), QDRANT_SPARSE_INDEX_BOUND),
      ).toEqual(read);
    }
  });

  test("Qdrant accepts index 4294967295, and its edge cell is inside its bound", () => {
    const edge = { indices: [4_294_967_295], values: [1] };
    expect(checkSparse(sp, edge, QDRANT_SPARSE_INDEX_BOUND)).toBeNull();
    const qdrantEdge = qdrant.find((cell) => (cell.cell as { indices: number[] }).indices.includes(4_294_967_295));
    expect(qdrantEdge).toBeDefined();
    expect(
      checkSparse(sp, sparseFromCell(qdrantEdge?.cell, "indices-values") as SparseVector, QDRANT_SPARSE_INDEX_BOUND),
    ).toBeNull();
  });
});

/** Each native metric of Qdrant's fixture as its provider's score table will describe it, and the column's text. */
const SCORES: Readonly<
  Record<string, { readonly semantics: Omit<ScoreSemantics, "metric" | "nativeName">; readonly text: string }>
> = {
  Cosine: { semantics: { kind: "similarity", better: "higher" }, text: "Float, Cosine, higher is closer" },
  Dot: { semantics: { kind: "similarity", better: "higher" }, text: "Float, Dot, higher is closer" },
  Euclid: { semantics: { kind: "distance", better: "lower" }, text: "Float, Euclid, lower is closer" },
  Manhattan: { semantics: { kind: "distance", better: "lower" }, text: "Float, Manhattan, lower is closer" },
};

describe(`scoreColumnType over ${engine}'s fields`, () => {
  test("writes the score text of every native metric the fixture declares", () => {
    const named = allFields(QDRANT_VECTOR_FIXTURES).filter(({ field }) => field.nativeMetric !== null);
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

describe("scoreCell and nonFiniteScoreWarning over both fixtures' non-finite scores", () => {
  test("the null Qdrant prints for a score that is not finite is written as not finite", () => {
    const qdrant = qdrantExpectedScore();
    expect(qdrant.printed).toBeNull();
    expect(scoreCell(qdrant.printed)).toBe("not finite");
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
  const fields = allFields(QDRANT_VECTOR_FIXTURES);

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
  test("Qdrant Euclid is the plain distance", () => {
    const euclid = allFields(QDRANT_VECTOR_FIXTURES).filter(({ field }) => field.nativeMetric === "Euclid");
    expect(euclid.length).toBeGreaterThan(0);
    for (const { field } of euclid) expect(field.metric).toBe("euclidean");
  });

  test("a metric with no family meaning keeps its native name beside other", () => {
    for (const { field } of allFields(QDRANT_VECTOR_FIXTURES).filter(({ field }) => field.metric === "other")) {
      expect(field.nativeMetric).not.toBeNull();
    }
  });
});

describe(`a probe for every field of ${engine}'s fixture`, () => {
  test("passes that field's own check", () => {
    for (const { collection, field } of allFields(QDRANT_VECTOR_FIXTURES)) {
      const probe = probeVector(field);
      const where = `${collection}.${field.name}`;
      if (probe === null) {
        expect(field.dimension, where).toBeNull();
      } else if (probe.kind === "sparse") {
        expect(checkSparse(field, probe.vector, QDRANT_SPARSE_INDEX_BOUND), where).toBeNull();
      } else if (probe.kind === "multi") {
        expect(checkMultiVector(field, probe.rows, QDRANT_MULTIVECTOR_ELEMENTS), where).toBeNull();
      } else {
        expect(checkDenseElements(field, probe.values), where).toBeNull();
      }
    }
  });
});
