/**
 * Milvus's committed vector fixtures (tests/fixtures/vector/, captured by tests/live/vector-evidence.ts; vector-family
 * spec 7.3 and 8.2): the capture directory is exactly the catalog, no file holds a key or a certificate, the README
 * renders every generated block and its catalog names every capture, every capture says which build answered it, no
 * fixture holds the credential Milvus's harness run sent, the seed's manifest holds what the seed's rules need, and the
 * measured claims hold: (3,4) against the origin answers 25.0 with Milvus L2, Milvus REST answers a non-finite score
 * with an empty body, and the derived Milvus score is Infinity.
 *
 * Moved from Studio's tests/unit/db/milvus/vector-captures.test.ts with its describe paths, titles and assertions
 * kept, and the shared tests/unit/db/vector/vector-fixtures.test.ts's two whole-directory rules held over this
 * directory: its README names no compose command now, since the package's README points at
 * tests/fixtures/docker/README.md for the server, so that title holds the catalog instead.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { quoteUnsafeIntegers } from "@libredb/provider-sdk/values";
import { expectedMilvusCells, type MilvusManifest } from "../live/vector-evidence-derive";

const ROOT = path.resolve(import.meta.dir, "../..");
const VECTOR_FIXTURES = path.join(ROOT, "tests/fixtures/vector");
/** Milvus's capture directory, as tests/live/vector-evidence.ts writes it. */
const MILVUS_VECTOR_FIXTURES = path.join(VECTOR_FIXTURES, "milvus");
const parse = (text: string): unknown => JSON.parse(quoteUnsafeIntegers(text));
const read = (name: string): unknown => parse(readFileSync(path.join(MILVUS_VECTOR_FIXTURES, name), "utf8"));

const MILVUS_COLLECTIONS = [
  "default-docs_int64",
  "default-docs_varchar",
  "default-edge_values",
  "default-emb_list",
  "default-fts",
  "default-large_topk",
  "default-pk_partitioned",
  "default-scratch",
  "default-shadowed",
  "default-unloaded_big",
  "default-wide_768",
  "probe_db-notes",
];
const DERIVED = ["expected-cells", "expected-fields", "manifest"];

const CATALOG: readonly string[] = [
  ...DERIVED,
  ...MILVUS_COLLECTIONS.map((name) => `describe-${name}`),
  "query-docs_int64",
  "query-docs_varchar",
  "query-edge_values",
  "query-emb_list",
  "search-bm25",
  "search-cosine",
  "search-hamming-binary",
  "search-ip-bfloat16",
  "search-ip-sparse",
  "search-l2-float16",
  "search-l2-int8",
  "search-l2-origin",
  "search-max-sim",
  "search-non-finite",
];

const BUILD = {
  image: "milvusdb/milvus:v3.0.2",
  digest: "sha256:5f13bf88e110a517911c3e6dd8172454e90042c21e606a868084615a4302c8a0",
  version: "3.0.2",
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
    readonly request: { readonly method: string; readonly path: string; readonly headers: Record<string, string> };
  };
  readonly outcome: string;
  readonly payload: { readonly status: number; readonly bodyBytes: number; readonly body: string };
}

function captures(): Array<[string, Captured]> {
  return CATALOG.filter((name) => !DERIVED.includes(name)).map((name) => [name, read(`${name}.json`) as Captured]);
}

function filesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(path.join(directory, entry.name)) : [path.join(directory, entry.name)],
  );
}

describe("the vector fixtures", () => {
  test("Milvus's directory is exactly the catalog", () => {
    const onDisk = readdirSync(MILVUS_VECTOR_FIXTURES)
      .map((file) => file.replace(/\.json$/, ""))
      .sort();
    expect(onDisk).toEqual([...CATALOG].sort());
  });

  test("no file holds a key or a certificate", () => {
    const files = filesUnder(VECTOR_FIXTURES);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const where = path.relative(ROOT, file);
      expect({ where, key: /-----BEGIN|PRIVATE KEY/.test(readFileSync(file, "utf8")) }).toEqual({ where, key: false });
    }
  });

  test("the README renders every generated block, and its catalog names every capture", () => {
    const readme = readFileSync(path.join(VECTOR_FIXTURES, "README.md"), "utf8");
    for (const block of ["provenance", "cross-check", "catalog"]) {
      expect(readme).toMatch(new RegExp(`<!-- generated:${block} -->\\n\\|`));
    }
    for (const [name, capture] of captures()) {
      expect(readme).toContain(`| \`milvus/${name}.json\` | ${capture.outcome} |`);
    }
  });

  test("every Milvus capture names the pinned build, the server version, the date and the runtime, and calls one surface", () => {
    for (const [name, capture] of captures()) {
      expect({
        name,
        engine: capture.$captured.engine,
        image: capture.$captured.image,
        digest: capture.$captured.digest,
        version: capture.$captured.version,
      }).toEqual({ name, engine: "milvus", ...BUILD });
      expect(capture.$captured.date).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(capture.$captured.runtime).toMatch(/^(bun|node) \d/);
      expect(capture.$captured.surface.length).toBeGreaterThan(0);
      expect(["pass", "fail", "empty-body"]).toContain(capture.outcome);
    }
  });

  test("no file holds the credential Milvus's harness run sent, in any form, and every Milvus capture writes its authorization header as <token>", () => {
    const token = "root:Milvus";
    for (const file of filesUnder(VECTOR_FIXTURES)) {
      const text = readFileSync(file, "utf8");
      const where = path.relative(ROOT, file);
      expect({ where, token: text.includes(token) }).toEqual({ where, token: false });
      expect({ where, base64: text.includes(Buffer.from(token).toString("base64")) }).toEqual({ where, base64: false });
      expect({ where, value: /\\?"Milvus\\?"/.test(text) }).toEqual({ where, value: false });
    }
    for (const [name, capture] of captures()) {
      expect({ name, headers: capture.$captured.request.headers }).toEqual({
        name,
        headers: { authorization: "<token>" },
      });
    }
  });

  test("(3,4) against the origin answers 25.0 with Milvus L2, the squared distance", () => {
    const milvus = parse((read("search-l2-origin.json") as Captured).payload.body) as {
      data: { distance: number }[];
    };
    expect(milvus.data[0].distance).toBe(25);
  });

  test("a non-finite score: Milvus REST answers HTTP 200 with an empty body", () => {
    const milvus = read("search-non-finite.json") as Captured;
    expect(milvus.outcome).toBe("empty-body");
    expect(milvus.payload).toEqual({ status: 200, bodyBytes: 0, body: "" });
  });

  test("the expected score: Infinity derived for Milvus from the manifest", () => {
    const score = (
      parse(readFileSync(path.join(VECTOR_FIXTURES, "expected-scores.json"), "utf8")) as {
        milvus: { score: string; doubleSelfInnerProduct: number; cell: Record<string, number> };
      }
    ).milvus;
    expect(score.score).toBe("Infinity");
    expect(score.cell).toEqual({ "1": 3.3999999521443642e38 });
    expect(score.doubleSelfInnerProduct).toBeGreaterThan(3.4028234663852886e38);
  });
});

interface MilvusManifestJson {
  readonly server_version: string;
  readonly databases: Record<
    string,
    Record<string, { rows: number; loaded: boolean; num_partitions: number | null; properties: Record<string, string> }>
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
  test("Milvus's names the pinned build it was printed from and its date, which comes before the engine's first capture", () => {
    const manifest = read("manifest.json") as ManifestBuildJson;
    expect({ image: manifest.image, digest: manifest.digest, version: manifest.server_version }).toEqual(BUILD);
    expect(manifest.date).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const first = captures()
      .map(([, capture]) => capture.$captured.date)
      .sort()[0];
    expect(manifest.date <= first).toBe(true);
  });

  test("Milvus holds the research's objects and the ones the fixtures add, each with its row count and load state", () => {
    const manifest = read("manifest.json") as MilvusManifestJson;
    const rows = Object.fromEntries(
      Object.entries(manifest.databases).flatMap(([database, collections]) =>
        Object.entries(collections).map(([name, collection]) => [
          `${database}.${name}`,
          [collection.rows, collection.loaded],
        ]),
      ),
    );
    expect(rows).toEqual({
      "default.docs_int64": [2000, true],
      "default.docs_varchar": [500, true],
      "default.edge_values": [5, true],
      "default.emb_list": [3, true],
      "default.fts": [200, true],
      "default.large_topk": [100, true],
      "default.pk_partitioned": [2000, true],
      "default.scratch": [0, true],
      "default.shadowed": [6, true],
      "default.unloaded_big": [50000, false],
      "default.wide_768": [1000, true],
      "probe_db.notes": [100, true],
    });
    expect(manifest.databases.default.pk_partitioned.num_partitions).toBe(1024);
    expect(manifest.databases.default.large_topk.properties).toEqual({ query_mode: "large_topk" });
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
  const milvusFields = (read("expected-fields.json") as { fields: Record<string, ExpectedField[]> }).fields;

  test("every Milvus expected field uses the family's closed sets", () => {
    for (const field of Object.values(milvusFields).flat()) {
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

  test("Milvus L2 is euclidean_squared, never euclidean", () => {
    const l2 = Object.values(milvusFields)
      .flat()
      .filter((field) => field.metric?.startsWith("euclidean"));
    expect(l2.length).toBeGreaterThan(0);
    for (const field of l2) expect(field.metric).toBe("euclidean_squared");
  });

  test("every vector type has its expected field: Milvus binary counts bits, a sparse vector has no dimension", () => {
    expect(milvusFields["default/docs_varchar"].map((field) => [field.name, field.dtype, field.dimension])).toEqual([
      ["f16", "float16", 8],
      ["bf16", "bfloat16", 8],
      ["bin", "binary", 16],
      ["sparse", "float32", null],
      ["i8", "int8", 8],
    ]);
    expect(milvusFields["default/fts"]).toEqual([
      expect.objectContaining({ name: "text_sparse", kind: "sparse", metric: "other", nativeMetric: "BM25" }),
    ]);
  });

  test("Milvus sparse cells are index maps", () => {
    const milvusCells = (read("expected-cells.json") as { cells: { kind: string; cell: unknown }[] }).cells;
    for (const cell of milvusCells.filter((entry) => entry.kind === "sparse")) {
      expect(Array.isArray(cell.cell)).toBe(false);
      expect(Object.keys(cell.cell as object)).not.toContain("indices");
    }
  });

  test("the committed Milvus expected cells are exactly what its manifest derives, signed zeros included", () => {
    const milvus = read("expected-cells.json") as { cells: unknown; excluded: unknown };
    const fromMilvus = expectedMilvusCells(read("manifest.json") as MilvusManifest);
    expect({ cells: milvus.cells, excluded: milvus.excluded }).toEqual({ ...fromMilvus });
    const edge = (
      milvus.cells as { collection: string; field: string; match: { value: unknown }; cell: number[] }[]
    ).find((entry) => entry.collection === "default/edge_values" && entry.field === "f32" && entry.match.value === 3);
    expect(Object.is(edge?.cell[0], -0)).toBe(true);
  });

  test("the excluded Milvus fields are named with their reasons", () => {
    const excluded = (
      read("expected-cells.json") as { excluded: { collection: string; field: string }[] }
    ).excluded.map((entry) => `${entry.collection}.${entry.field}`);
    expect(excluded).toEqual(["default/fts.text_sparse"]);
  });
});

describe("the Milvus embedding list (spec 3.3)", () => {
  interface DescribeAnswer {
    readonly data: { readonly indexes: readonly { readonly fieldName: string; readonly metricType: string }[] };
  }
  const fields = (read("expected-fields.json") as { fields: Record<string, ExpectedField[]> }).fields;
  const nativeMetric = (field: ExpectedField) =>
    (field as ExpectedField & { nativeMetric: string | null }).nativeMetric;

  test("chunks[emb] is a float32 multivector of dimension 4, scored by the MAX_SIM metric its describe capture names", () => {
    const described = parse((read("describe-default-emb_list.json") as Captured).payload.body) as DescribeAnswer;
    const captured = described.data.indexes.find((index) => index.fieldName === "chunks[emb]")?.metricType;
    expect(captured).toStartWith("MAX_SIM");
    const field = fields["default/emb_list"].find((entry) => entry.name === "chunks[emb]") as ExpectedField;
    expect([field.kind, field.dtype, field.dimension, field.metric, nativeMetric(field)]).toEqual([
      "multi",
      "float32",
      4,
      "other",
      captured as string,
    ]);
  });

  test("every emb_list row has a multivector cell equal to the struct array REST answered, element by element", () => {
    const cells = (
      read("expected-cells.json") as {
        cells: { collection: string; field: string; kind: string; match: { value: unknown }; cell: number[][] }[];
      }
    ).cells.filter((entry) => entry.collection === "default/emb_list" && entry.kind === "multi");
    expect(cells.map((entry) => entry.match.value)).toEqual([1, 2, 3]);
    const rows = (
      parse((read("query-emb_list.json") as Captured).payload.body) as {
        data: { id: number; chunks: { emb: number[] }[] }[];
      }
    ).data;
    for (const cell of cells) {
      const row = rows.find((entry) => entry.id === cell.match.value);
      expect(row, `REST row ${String(cell.match.value)}`).toBeDefined();
      expect({ id: cell.match.value, cell: cell.cell }).toEqual({
        id: cell.match.value,
        cell: (row as (typeof rows)[number]).chunks.map((element) => element.emb),
      });
    }
  });

  test("the MAX_SIM search of id 3's embedding list ranks id 3 first", () => {
    const capture = read("search-max-sim.json") as Captured;
    expect(capture.outcome).toBe("pass");
    const hits = (parse(capture.payload.body) as { data: { id: number; distance: number }[] }).data;
    expect(hits[0].id).toBe(3);
    expect(hits.map((hit) => hit.distance)).toEqual([...hits.map((hit) => hit.distance)].sort((a, b) => b - a));
  });
});
