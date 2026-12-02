/**
 * Qdrant's committed vector fixtures (tests/fixtures/vector/, captured by tests/live/vector-evidence.ts; vector-family
 * spec 7.3 and 8.2): the directory is exactly the catalog and its README, no file holds a key or a certificate, the
 * README renders every generated block, every capture says which build answered it, the seed's manifest holds what
 * the seed's rules need, and the measured claims hold: (3,4) against the origin answers 5.0 with Qdrant Euclid, and
 * Qdrant prints a non-finite score as null.
 *
 * Moved from Studio's tests/unit/db/qdrant/vector-captures.test.ts with their describe paths, titles and assertions
 * kept, and the shared tests/unit/db/vector/vector-fixtures.test.ts's two whole-directory rules held over this
 * directory. Studio's "the expected score: null as Qdrant printed it" read the score its shared expected-scores.json
 * copied from search-non-finite.json; the package keeps no copy, and "a non-finite score: Qdrant prints null" reads
 * the capture itself.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { quoteUnsafeIntegers } from "@libredb/provider-sdk/values";
import { expectedQdrantCells, type QdrantManifest } from "../live/vector-evidence-derive";

const parse = (text: string): unknown => JSON.parse(quoteUnsafeIntegers(text));
const VECTOR_FIXTURES = path.resolve(import.meta.dir, "../fixtures/vector");
const read = (name: string): unknown => parse(readFileSync(path.join(VECTOR_FIXTURES, name), "utf8"));

const QDRANT_COLLECTIONS = ["docs", "edge_values", "empty_novec", "payload_spread", "plain", "scratch", "small_dtypes"];
const DERIVED = ["expected-cells", "expected-fields", "manifest"];

const CATALOG: readonly string[] = [
  ...DERIVED,
  "aliases",
  ...QDRANT_COLLECTIONS.map((name) => `describe-${name}`),
  "retrieve-edge_values",
  "retrieve-plain",
  "retrieve-small_dtypes",
  "root",
  "scroll-docs",
  "search-cosine",
  "search-dot",
  "search-euclid",
  "search-euclid-origin",
  "search-manhattan",
  "search-multivector",
  "search-non-finite",
  "search-sparse",
];

const BUILD = {
  image: "ghcr.io/qdrant/qdrant/qdrant:v1.19.1",
  digest: "sha256:808d42530f48a2b88abe960165ffe81e9ec71f505d72e6404145444e0e085822",
  version: "1.19.1",
};

interface Captured {
  readonly $captured: {
    readonly engine: string;
    readonly image: string;
    readonly digest: string;
    readonly version: string;
    readonly date: string;
    readonly runtime: string;
    readonly surface: string;
  };
  readonly outcome: string;
  readonly payload: { readonly status: number; readonly bodyBytes: number; readonly body: string };
}

function captures(): Array<[string, Captured]> {
  return CATALOG.filter((name) => !DERIVED.includes(name)).map((name) => [name, read(`${name}.json`) as Captured]);
}

describe("the vector fixtures", () => {
  test("Qdrant's directory is exactly the catalog", () => {
    const onDisk = readdirSync(VECTOR_FIXTURES)
      .map((file) => file.replace(/\.json$/, ""))
      .sort();
    expect(onDisk).toEqual([...CATALOG, "README.md"].sort());
  });

  test("no file holds a key or a certificate", () => {
    const files = readdirSync(VECTOR_FIXTURES);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect({
        file,
        key: /-----BEGIN|PRIVATE KEY/.test(readFileSync(path.join(VECTOR_FIXTURES, file), "utf8")),
      }).toEqual({
        file,
        key: false,
      });
    }
  });

  test("the README renders every generated block, and its catalog names every capture", () => {
    const readme = readFileSync(path.join(VECTOR_FIXTURES, "README.md"), "utf8");
    for (const block of ["provenance", "cross-check", "catalog"]) {
      expect(readme).toMatch(new RegExp(`<!-- generated:${block} -->\\n\\|`));
    }
    for (const [name] of captures()) expect(readme).toContain(`| \`${name}.json\` | pass |`);
  });

  test("every Qdrant capture names the pinned build, the server version, the date and the runtime, and calls one surface", () => {
    for (const [name, capture] of captures()) {
      expect({
        name,
        engine: capture.$captured.engine,
        image: capture.$captured.image,
        digest: capture.$captured.digest,
        version: capture.$captured.version,
      }).toEqual({ name, engine: "qdrant", ...BUILD });
      expect(capture.$captured.date).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(capture.$captured.runtime).toMatch(/^(bun|node) \d/);
      expect(capture.$captured.surface.length).toBeGreaterThan(0);
      expect(["pass", "fail", "empty-body"]).toContain(capture.outcome);
    }
  });

  test("(3,4) against the origin answers 5.0 with Qdrant Euclid", () => {
    const qdrant = parse((read("search-euclid-origin.json") as Captured).payload.body) as {
      result: { points: { score: number }[] };
    };
    expect(qdrant.result.points[0].score).toBe(5);
  });

  test("a non-finite score: Qdrant prints null", () => {
    const qdrant = read("search-non-finite.json") as Captured;
    expect(
      (parse(qdrant.payload.body) as { result: { points: { score: unknown }[] } }).result.points[0].score,
    ).toBeNull();
  });
});

interface QdrantManifestJson {
  readonly collections: Record<
    string,
    { points: number; aliases: string[]; payload_keys?: Record<string, { points: number; types: string[] }> }
  >;
}

/** What every manifest records of the build it was printed from (vector-family spec 7.3), beside its contents. */
interface ManifestBuildJson {
  readonly image: string;
  readonly digest: string;
  readonly server_version: string;
  readonly date: string;
}

describe("the seeds' manifests", () => {
  test("Qdrant's names the pinned build it was printed from and its date, which comes before the engine's first capture", () => {
    const manifest = read("manifest.json") as ManifestBuildJson;
    expect({ image: manifest.image, digest: manifest.digest, version: manifest.server_version }).toEqual(BUILD);
    expect(manifest.date).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const first = captures()
      .map(([, capture]) => capture.$captured.date)
      .sort()[0];
    expect(manifest.date <= first).toBe(true);
  });

  test("Qdrant holds the research's objects, edge_values and payload_spread, with the payload spread the sample rules need", () => {
    const manifest = read("manifest.json") as QdrantManifestJson;
    expect(Object.fromEntries(Object.entries(manifest.collections).map(([name, c]) => [name, c.points]))).toEqual({
      docs: 2000,
      edge_values: 3,
      empty_novec: 0,
      payload_spread: 20000,
      plain: 300,
      scratch: 0,
      small_dtypes: 200,
    });
    expect(manifest.collections.docs.aliases).toEqual(["docs_alias"]);
    expect(manifest.collections.plain.aliases).toEqual(["plain_alias"]);
    const keys = manifest.collections.payload_spread.payload_keys ?? {};
    expect(keys.attr_0).toEqual({ points: 400, types: ["string"] });
    expect(keys.legacy_code).toEqual({ points: 200, types: ["string"] });
    expect(keys.rare_flag).toEqual({ points: 20, types: ["bool"] });
    expect(keys.variant).toEqual({ points: 20000, types: ["integer", "string"] });
    expect(keys.price).toEqual({ points: 20000, types: ["float", "integer"] });
  });
});

interface ExpectedField {
  readonly name: string;
  readonly kind: string;
  readonly dtype: string;
  readonly dimension: number | null;
  readonly metric: string | null;
  readonly indexKind: string | null;
}

describe("the derived files", () => {
  const qdrantFields = (read("expected-fields.json") as { fields: Record<string, ExpectedField[]> }).fields;

  test("every Qdrant expected field uses the family's closed sets", () => {
    for (const field of Object.values(qdrantFields).flat()) {
      expect(["dense", "sparse", "multi"]).toContain(field.kind);
      expect(["float32", "float64", "float16", "bfloat16", "int8", "uint8", "binary"]).toContain(field.dtype);
      expect([
        "cosine",
        "euclidean",
        "euclidean_squared",
        "dot",
        "manhattan",
        "hamming",
        "jaccard",
        "other",
        null,
      ]).toContain(field.metric);
      expect(["hnsw", "flat", "ivf", "graph_other", "opaque", null]).toContain(field.indexKind);
    }
  });

  test("Qdrant Euclid is euclidean, never euclidean_squared", () => {
    const euclid = Object.values(qdrantFields)
      .flat()
      .filter((field) => field.metric?.startsWith("euclidean"));
    expect(euclid.length).toBeGreaterThan(0);
    for (const field of euclid) expect(field.metric).toBe("euclidean");
  });

  test("every Qdrant vector type has its expected field, and a collection with no vector has none", () => {
    expect(qdrantFields.docs.map((field) => [field.name, field.kind])).toEqual([
      ["text", "dense"],
      ["image", "dense"],
      ["colbert", "multi"],
      ["keywords", "sparse"],
    ]);
    expect(qdrantFields.empty_novec).toEqual([]);
  });

  test("Qdrant sparse cells are {indices, values}, and a float16 overflow stays null", () => {
    const qdrantCells = (
      read("expected-cells.json") as {
        cells: { collection: string; field: string; kind: string; match: { value: unknown }; cell: unknown }[];
      }
    ).cells;
    for (const cell of qdrantCells.filter((entry) => entry.kind === "sparse" && entry.cell !== null)) {
      const { indices, values } = cell.cell as { indices: number[]; values: number[] };
      expect(indices.length).toBe(values.length);
    }
    const overflow = qdrantCells.find(
      (entry) => entry.collection === "edge_values" && entry.field === "f16" && entry.match.value === 2,
    );
    expect(overflow?.cell).toEqual([null, 1, 2, 3]);
  });

  test("the committed Qdrant expected cells are exactly what its manifest derives", () => {
    const qdrant = read("expected-cells.json") as { cells: unknown; excluded: unknown };
    const fromQdrant = expectedQdrantCells(read("manifest.json") as QdrantManifest);
    expect({ cells: qdrant.cells, excluded: qdrant.excluded }).toEqual({ ...fromQdrant });
  });

  test("the excluded Qdrant fields are named with their reasons", () => {
    const excluded = (
      read("expected-cells.json") as { excluded: { collection: string; field: string }[] }
    ).excluded.map((entry) => `${entry.collection}.${entry.field}`);
    expect(excluded.sort()).toEqual(["docs.text", "scratch.", "small_dtypes.f16", "small_dtypes.t4"]);
  });
});
