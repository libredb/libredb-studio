/**
 * Qdrant's captured vector fields and cells read by the vector entry of the SDK, `@libredb/provider-sdk/vector`
 * (vector-family spec 3.3): every dense, multivector and sparse cell passes its field's check under the bounds the
 * provider declares (`QDRANT_BOUNDS`), the sparse cells read the same from Qdrant's two lists and from an index map,
 * every native metric the fixture declares has its score text, the printed non-finite score reads "not finite", the
 * expected fields are VectorFieldInfo values of the family's closed sets, and a probe for every field passes its check.
 *
 * Moved from Studio's tests/unit/db/qdrant/vector-fixture-cells.test.ts, which read the same captures through Studio's
 * re-export of the SDK's vector entry, with its titles, inputs and assertions kept; the bounds it held as test data are
 * the provider's own now, and the readers of the capture directory it read from Studio's tests/helpers/
 * vector-fixtures.ts are copied below, only what these cases read.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { type TaggedJson, taggedNumber } from "@libredb/provider-sdk/console";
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
  sparseFromIndicesValues,
  VECTOR_DTYPES,
  type VectorFieldInfo,
  type VectorIndexKind,
  type VectorKind,
  type VectorMetric,
  type VectorRefusal,
  type VectorTarget,
  vectorNumbers,
} from "@libredb/provider-sdk/vector";
import { QDRANT_BOUNDS } from "../../src/routes";
import type { ExpectedCells, ExpectedVectorField } from "../live/vector-evidence-derive";

const DIR = path.resolve(import.meta.dir, "../fixtures/vector");

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(path.join(DIR, file), "utf8")) as T;
}

/** Every seeded collection's expected vector fields, keyed by the collection name. */
function expectedFields(): Readonly<Record<string, readonly ExpectedVectorField[]>> {
  const file = readJson<{ fields?: Record<string, ExpectedVectorField[]> }>("expected-fields.json");
  if (file.fields === undefined || Object.keys(file.fields).length === 0) {
    throw new Error("tests/fixtures/vector/expected-fields.json holds no fields");
  }
  return file.fields;
}

/** Every expected field, with the collection it belongs to. */
function allFields(): readonly { readonly collection: string; readonly field: ExpectedVectorField }[] {
  return Object.entries(expectedFields()).flatMap(([collection, fields]) =>
    fields.map((field) => ({ collection, field })),
  );
}

function expectedCells(): ExpectedCells {
  const file = readJson<ExpectedCells>("expected-cells.json");
  if (!Array.isArray(file.cells) || file.cells.length === 0) {
    throw new Error("tests/fixtures/vector/expected-cells.json holds no cells");
  }
  return file;
}

/** The target a cell of `collection`'s `field` is checked against: the field's expected facts. */
function targetOf(collection: string, field: string): VectorTarget {
  const found = expectedFields()[collection]?.find((entry) => entry.name === field);
  if (found === undefined) throw new Error(`${collection} has no expected field ${field}`);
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

const engine = "qdrant";
const sp: VectorTarget = { name: "sp", kind: "sparse", dtype: "float32", dimension: null };

describe(`${engine}'s dense and multivector cells`, () => {
  const cells = expectedCells().cells.filter((cell) => cell.kind !== "sparse");

  test("each passes its field's check, and an element the engine could not store is refused by position", () => {
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) {
      const field = targetOf(cell.collection, cell.field);
      const where = `${cell.collection} seq ${cell.seq} ${cell.field}`;
      if (cell.kind === "multi") {
        const rows = (cell.cell as unknown[][]).map((row) => vectorNumbers(field, row.map(tagged)) as number[]);
        expect(checkMultiVector(field, rows, QDRANT_BOUNDS.maxMultivectorElements), where).toBeNull();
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
  const qdrant = expectedCells().cells.filter((cell) => cell.kind === "sparse");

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
      const field = targetOf(cell.collection, cell.field);
      expect(
        sparseFromIndicesValues(
          field,
          pair.indices.map(tagged),
          pair.values.map(tagged),
          QDRANT_BOUNDS.sparseIndexBoundExclusive,
        ),
      ).toEqual(read);
    }
  });

  test("Qdrant accepts index 4294967295, and its edge cell is inside its bound", () => {
    const edge = { indices: [4_294_967_295], values: [1] };
    expect(checkSparse(sp, edge, QDRANT_BOUNDS.sparseIndexBoundExclusive)).toBeNull();
    const qdrantEdge = qdrant.find((cell) => (cell.cell as { indices: number[] }).indices.includes(4_294_967_295));
    expect(qdrantEdge).toBeDefined();
    expect(
      checkSparse(
        sp,
        sparseFromCell(qdrantEdge?.cell, "indices-values") as SparseVector,
        QDRANT_BOUNDS.sparseIndexBoundExclusive,
      ),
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
    const named = allFields().filter(({ field }) => field.nativeMetric !== null);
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

describe("scoreCell over the fixture's non-finite score", () => {
  test("the null Qdrant prints for a score that is not finite is written as not finite", () => {
    const capture = JSON.parse(readFileSync(path.join(DIR, "search-non-finite.json"), "utf8")) as {
      payload: { body: string };
    };
    const printed = (JSON.parse(capture.payload.body) as { result: { points: { score: number | null }[] } }).result
      .points[0].score;
    expect(printed).toBeNull();
    expect(scoreCell(printed)).toBe("not finite");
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
  const fields = allFields();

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
    const euclid = allFields().filter(({ field }) => field.nativeMetric === "Euclid");
    expect(euclid.length).toBeGreaterThan(0);
    for (const { field } of euclid) expect(field.metric).toBe("euclidean");
  });

  test("a metric with no family meaning keeps its native name beside other", () => {
    for (const { field } of allFields().filter(({ field }) => field.metric === "other")) {
      expect(field.nativeMetric).not.toBeNull();
    }
  });
});

describe(`a probe for every field of ${engine}'s fixture`, () => {
  test("passes that field's own check", () => {
    for (const { collection, field } of allFields()) {
      const probe = probeVector(field);
      const where = `${collection}.${field.name}`;
      if (probe === null) {
        expect(field.dimension, where).toBeNull();
      } else if (probe.kind === "sparse") {
        expect(checkSparse(field, probe.vector, QDRANT_BOUNDS.sparseIndexBoundExclusive), where).toBeNull();
      } else if (probe.kind === "multi") {
        expect(checkMultiVector(field, probe.rows, QDRANT_BOUNDS.maxMultivectorElements), where).toBeNull();
      } else {
        expect(checkDenseElements(field, probe.values), where).toBeNull();
      }
    }
  });
});
