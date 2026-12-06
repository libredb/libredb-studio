/**
 * What tests/live/vector-evidence.ts derives from the Qdrant seed's manifest (vector-family spec 7.3), kept pure and
 * apart from the run, so tests/unit/vector-evidence-derive.test.ts holds every rule over small manifests.
 *
 * - The expected `VectorFieldInfo[]` of every seeded collection (spec 3.3), the target the package's schema tests
 *   reproduce from its own captures. The native-to-family tables below are this file's.
 * - The expected cells in Studio's cell form: dense as numbers, a multivector as its rows, sparse as
 *   `{indices, values}` in ascending index order, derived from what the seed says the server stores and never from a
 *   REST answer.
 * - The comparison of one expected cell with the cell a REST answer holds, as float32.
 *
 * The Qdrant half of what was Studio's tests/live/vector-evidence-derive.ts, which derived the package's
 * tests/fixtures/vector/expected-fields.json and expected-cells.json under this same path, so their `$derived.by`
 * names this file.
 */

export type VectorKindJson = "dense" | "sparse" | "multi";
export type VectorDTypeJson = "float32" | "float64" | "float16" | "bfloat16" | "int8" | "uint8" | "binary";
export type VectorMetricJson =
  | "cosine"
  | "euclidean"
  | "euclidean_squared"
  | "dot"
  | "manhattan"
  | "hamming"
  | "jaccard"
  | "other";
export type VectorIndexKindJson = "hnsw" | "flat" | "ivf" | "graph_other" | "opaque";

/** `VectorFieldInfo` of the SDK's vector entry, `@libredb/provider-sdk/vector` (spec 3.3), as JSON. */
export interface ExpectedVectorField {
  readonly name: string;
  readonly kind: VectorKindJson;
  readonly dtype: VectorDTypeJson;
  readonly dimension: number | null;
  readonly metric: VectorMetricJson | null;
  readonly nativeMetric: string | null;
  readonly indexKind: VectorIndexKindJson | null;
  readonly nativeType: string;
}

// -- the manifest, as tests/fixtures/docker/seed.py prints it ----------------------------------------------------

/** The build a seed's manifest was printed from: the server's pinned image, its digest, and the date it was printed. */
export interface ManifestBuild {
  readonly image: string;
  readonly digest: string;
  readonly date: string;
}

/**
 * The build a manifest records, which every capture records too. A manifest printed from another build than the
 * running server's, which `pinned` names, stops the run.
 */
export function manifestProvenance(
  engine: string,
  manifest: ManifestBuild & { readonly server_version: string },
  pinned: { readonly image: string; readonly digest: string },
): { readonly image: string; readonly digest: string; readonly version: string } {
  if (manifest.image !== pinned.image || manifest.digest !== pinned.digest) {
    throw new Error(
      `the ${engine} manifest records ${manifest.image}@${manifest.digest}, not ${pinned.image}@${pinned.digest}: nothing written`,
    );
  }
  return { image: manifest.image, digest: manifest.digest, version: manifest.server_version };
}

/** The HNSW settings a Qdrant collection or vector states; a key it leaves out is taken from the level above. */
export interface QdrantHnswConfig {
  readonly m?: number;
  readonly payload_m?: number | null;
}

export interface QdrantManifestVector {
  /** "" for an unnamed vector. */
  readonly name: string;
  readonly kind: VectorKindJson;
  readonly size: number | null;
  readonly distance: string | null;
  readonly datatype: string;
  /** False where the server does not return what the seed sent; `reason` then says why. */
  readonly derivable: boolean;
  readonly reason?: string;
  /** The vector's own HNSW settings, which decide over its collection's. */
  readonly hnsw_config?: QdrantHnswConfig;
}

export interface QdrantManifestPoint {
  readonly seq: number;
  readonly id: number | string;
  /** The stored form of every derivable vector, null where the point has none. */
  readonly vectors: Readonly<Record<string, unknown>>;
}

export interface QdrantManifestCollection {
  readonly points: number;
  /** The collection's HNSW settings, where they differ from the server's default. */
  readonly hnsw_config?: QdrantHnswConfig;
  readonly vectors: readonly QdrantManifestVector[];
  readonly sample: readonly QdrantManifestPoint[];
}

export interface QdrantManifest extends ManifestBuild {
  readonly engine: "qdrant";
  readonly server_version: string;
  readonly collections: Readonly<Record<string, QdrantManifestCollection>>;
}

// -- expected fields --------------------------------------------------------------------------------------------

const QDRANT_DTYPES: Readonly<Record<string, VectorDTypeJson>> = {
  float32: "float32",
  float16: "float16",
  uint8: "uint8",
  // turbo4 stores a quantised reconstruction, and Studio reads its elements as float32.
  turbo4: "float32",
};

/** Qdrant `Euclid` is the plain Euclidean distance, never the squared one. */
const QDRANT_METRICS: Readonly<Record<string, VectorMetricJson>> = {
  Cosine: "cosine",
  Euclid: "euclidean",
  Dot: "dot",
  Manhattan: "manhattan",
};

/** Qdrant's default HNSW `m` (`storage.hnsw_index.m`), which a collection that states none takes. */
const QDRANT_DEFAULT_HNSW_M = 16;

/**
 * A dense or multivector field's index kind from its effective HNSW settings, its own over its collection's: `m`
 * above 0 is `hnsw`; `m` 0 is `flat`, unless `payload_m` is above 0, which builds a payload-only graph, `opaque`.
 */
function qdrantIndexKind(collection: QdrantManifestCollection, vector: QdrantManifestVector): VectorIndexKindJson {
  const m = vector.hnsw_config?.m ?? collection.hnsw_config?.m ?? QDRANT_DEFAULT_HNSW_M;
  if (m > 0) return "hnsw";
  const payloadM = vector.hnsw_config?.payload_m ?? collection.hnsw_config?.payload_m ?? 0;
  return payloadM > 0 ? "opaque" : "flat";
}

function lookup<T>(table: Readonly<Record<string, T>>, key: string | null, what: string): T {
  const found = key === null ? undefined : table[key];
  if (found === undefined) throw new Error(`no family value for the ${what} ${String(key)}`);
  return found;
}

/** The expected fields of every Qdrant collection, keyed by its name. */
export function expectedQdrantFields(manifest: QdrantManifest): Record<string, ExpectedVectorField[]> {
  const out: Record<string, ExpectedVectorField[]> = {};
  for (const [name, collection] of Object.entries(manifest.collections)) {
    out[name] = collection.vectors.map((vector) => {
      const dtype = lookup(QDRANT_DTYPES, vector.datatype, `Qdrant datatype of ${name}.${vector.name}`);
      if (vector.kind === "sparse") {
        // A sparse vector declares no distance: its score is a dot product, and the index is Qdrant's own.
        return {
          name: vector.name,
          kind: "sparse",
          dtype,
          dimension: null,
          metric: "dot",
          nativeMetric: null,
          indexKind: "opaque",
          nativeType: `sparse ${vector.datatype}`,
        };
      }
      return {
        name: vector.name,
        kind: vector.kind,
        dtype,
        dimension: vector.size,
        metric: lookup(QDRANT_METRICS, vector.distance, `Qdrant distance of ${name}.${vector.name}`),
        nativeMetric: vector.distance,
        indexKind: qdrantIndexKind(collection, vector),
        nativeType: `${vector.datatype}(${vector.size})${vector.kind === "multi" ? " multivector" : ""}`,
      };
    });
  }
  return out;
}

// -- expected cells ---------------------------------------------------------------------------------------------

export interface ExpectedCell {
  /** The collection's name. */
  readonly collection: string;
  readonly seq: number;
  /** How a REST row is found for this cell: the field it is addressed by, and its value. */
  readonly match: { readonly field: string; readonly value: unknown };
  readonly field: string;
  readonly kind: VectorKindJson;
  readonly dtype: VectorDTypeJson;
  readonly cell: unknown;
}

export interface ExcludedField {
  readonly collection: string;
  readonly field: string;
  readonly reason: string;
}

export interface ExpectedCells {
  readonly cells: readonly ExpectedCell[];
  readonly excluded: readonly ExcludedField[];
}

function indicesValues(value: unknown, where: string): { indices: number[]; values: (number | null)[] } {
  const pair = value as { indices?: unknown; values?: unknown };
  if (!Array.isArray(pair?.indices) || !Array.isArray(pair.values) || pair.indices.length !== pair.values.length) {
    throw new Error(`${where} is not a sparse {indices, values} pair of equal lengths in the manifest`);
  }
  const values = pair.values as (number | null)[];
  const order = (pair.indices as number[]).map((index, position) => ({ index, value: values[position] }));
  order.sort((a, b) => a.index - b.index);
  return { indices: order.map((entry) => entry.index), values: order.map((entry) => entry.value) };
}

export function expectedQdrantCells(manifest: QdrantManifest): ExpectedCells {
  const cells: ExpectedCell[] = [];
  const excluded: ExcludedField[] = [];
  for (const [name, collection] of Object.entries(manifest.collections)) {
    for (const vector of collection.vectors) {
      if (!vector.derivable) {
        if (vector.reason === undefined) throw new Error(`${name}.${vector.name} is not derivable and says not why`);
        excluded.push({ collection: name, field: vector.name, reason: vector.reason });
        continue;
      }
      const dtype = lookup(QDRANT_DTYPES, vector.datatype, `Qdrant datatype of ${name}.${vector.name}`);
      for (const point of collection.sample) {
        const value = point.vectors[vector.name];
        if (value === undefined)
          throw new Error(`${name} point ${String(point.id)} holds no ${vector.name} in the manifest`);
        cells.push({
          collection: name,
          seq: point.seq,
          match: { field: "id", value: point.id },
          field: vector.name,
          kind: vector.kind,
          dtype,
          cell:
            vector.kind === "sparse" && value !== null
              ? indicesValues(value, `${name} point ${String(point.id)} ${vector.name}`)
              : value,
        });
      }
    }
  }
  return { cells, excluded };
}

// -- the comparison with REST -----------------------------------------------------------------------------------

/** JSON text that writes a negative zero as -0, which JSON.stringify writes as 0. */
function signedText(value: unknown): string {
  return Object.is(value, -0) ? "-0" : JSON.stringify(value);
}

const NEGATIVE_ZERO = "\u0000negative-zero\u0000";

/**
 * A fixture file's text: JSON indented by two, with a newline at the end, and every negative zero written as -0.0,
 * which JSON.parse reads back as -0. JSON.stringify alone writes -0 as 0, and the seed stores -0 on purpose.
 */
export function serialiseFixture(content: object): string {
  const placeholder = JSON.stringify(NEGATIVE_ZERO);
  if (JSON.stringify(content).includes(placeholder)) {
    throw new Error("the content holds the serialiser's placeholder for -0");
  }
  const text = JSON.stringify(content, (_key, value: unknown) => (Object.is(value, -0) ? NEGATIVE_ZERO : value), 2);
  return `${text.replaceAll(placeholder, "-0.0")}\n`;
}

export type CellComparison =
  | { readonly status: "equal" }
  | { readonly status: "differs" | "not-comparable"; readonly detail: string };

const EQUAL: CellComparison = { status: "equal" };

/**
 * Compares an expected cell with the cell a REST answer holds: numbers as float32, null only with null, arrays
 * element by element, objects key by key. A REST cell of another shape is `not-comparable`, which the run reports; a
 * difference in value is `differs`, which stops the run.
 */
export function compareCell(expected: unknown, rest: unknown, at = "cell"): CellComparison {
  if (expected === null) {
    return rest === null
      ? EQUAL
      : { status: "differs", detail: `${at}: expected null, REST holds ${JSON.stringify(rest)}` };
  }
  if (typeof expected === "number") {
    if (typeof rest === "number" && Object.is(Math.fround(expected), Math.fround(rest))) return EQUAL;
    return { status: "differs", detail: `${at}: expected ${signedText(expected)}, REST holds ${signedText(rest)}` };
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(rest)) return { status: "not-comparable", detail: `${at}: REST holds ${typeof rest}` };
    if (rest.length !== expected.length) {
      return { status: "differs", detail: `${at}: expected ${expected.length} elements, REST holds ${rest.length}` };
    }
    for (let index = 0; index < expected.length; index++) {
      const compared = compareCell(expected[index], rest[index], `${at}[${index}]`);
      if (compared.status !== "equal") return compared;
    }
    return EQUAL;
  }
  if (typeof expected === "object") {
    if (rest === null || typeof rest !== "object" || Array.isArray(rest)) {
      return {
        status: "not-comparable",
        detail: `${at}: REST holds ${Array.isArray(rest) ? "an array" : typeof rest}`,
      };
    }
    const want = Object.keys(expected).sort();
    const have = Object.keys(rest).sort();
    if (want.join(",") !== have.join(",")) {
      return { status: "differs", detail: `${at}: expected the keys ${want.join(",")}, REST holds ${have.join(",")}` };
    }
    for (const key of want) {
      const compared = compareCell(
        (expected as Record<string, unknown>)[key],
        (rest as Record<string, unknown>)[key],
        `${at}.${key}`,
      );
      if (compared.status !== "equal") return compared;
    }
    return EQUAL;
  }
  throw new Error(`${at}: an expected cell holds a ${typeof expected}`);
}
