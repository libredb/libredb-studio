/**
 * The tree click and Generate Command for a Qdrant collection (vector-family spec 6.7): each output round-tripped
 * through the real console parser, every probe accepted by the shared vector checks for its field, and every name
 * kept in its place, whatever characters it holds.
 */
import { describe, expect, test } from "bun:test";
import { parseConsole } from "@libredb/provider-sdk/console";
import { toJsonText, type TaggedObject } from "@libredb/provider-sdk/console";
import { qdrantSelectQuery, qdrantTableQuery } from "../../src/generators";
import { QDRANT_CONSOLE, QDRANT_ROUTES } from "../../src/routes";
import { qdrantDeclaredColumns, readQdrantCollection } from "../../src/schema";
import { vectorNameOfColumn, vectorTargetOfType } from "../../src/type-spelling";
import { checkDenseElements, checkMultiVector, vectorNumbers } from "@libredb/provider-sdk/vector";
import { checkSparse, sparseFromIndicesValues } from "@libredb/provider-sdk/vector";
import {
  type ColumnSchema,
  checkFunctionAnswer,
  DIALECT_REQUEST_MAX_BYTES,
  type DialectRequestFunction,
  dialectRequestArguments,
} from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import legacyGenerators from "../fixtures/legacy-generators.json" with { type: "json" };
import { resultOf, SEEDED_COLLECTIONS, vectorCapture } from "../helpers/surface-fixtures";

const [engine] = (manifestJson as unknown as ProviderManifest).engines;

const parse = (text: string) => parseConsole(QDRANT_CONSOLE, QDRANT_ROUTES, text);
const columnsOf = (collection: string) =>
  qdrantDeclaredColumns(readQdrantCollection(collection, resultOf(vectorCapture(`describe-${collection}`))));

/** The names a tree can list: a legacy name, spaces, URL delimiters, a line break, non-ASCII, percent signs. */
const NAMES = ["docs", "a:b", "with space", "hash#name", "q?x=1", "line\nbreak", "ünïcode", "100%", "%2e%2e", "a+b"];

describe("qdrantTableQuery", () => {
  test("docs: the scroll of the design, run at once", () => {
    expect(qdrantTableQuery(["docs"])).toBe(
      'POST /collections/docs/points/scroll\n{"limit": 100, "with_payload": true, "with_vector": false}',
    );
  });

  test.each(NAMES)("the click on %j scrolls exactly that collection", (name) => {
    const request = parse(qdrantTableQuery([name]));
    expect(request.route.op).toBe("scroll_points");
    expect(request.params).toEqual({ collection_name: name });
    expect(toJsonText(request.body)).toBe('{"limit":100,"with_payload":true,"with_vector":false}');
  });
});

describe("qdrantSelectQuery", () => {
  test("plain: the design's text for the unnamed vector", () => {
    expect(qdrantSelectQuery(["plain"], columnsOf("plain"))).toBe(
      [
        "// Replace query with your vector: the unnamed vector, Dense(4, float32, Dot)",
        "POST /collections/plain/points/query",
        '{"query": [0.5, 0.5, 0.5, 0.5], "limit": 10, "with_payload": true}',
      ].join("\n"),
    );
  });

  test("docs: the first dense vector with using, and a comment line for every other vector", () => {
    const lines = qdrantSelectQuery(["docs"], columnsOf("docs")).split("\n");
    expect(lines.slice(0, 4)).toEqual([
      '// Replace query with your vector: vector "image", Dense(64, float32, Euclid)',
      '// Also in this collection: vector "colbert", Multi(16, float32, Dot, max_sim)',
      '// Also in this collection: vector "text", Dense(384, float32, Cosine; stored normalised)',
      '// Also in this collection: vector "keywords", Sparse(idf)',
    ]);
    expect(lines[4]).toBe("POST /collections/docs/points/query");
    expect(lines[5]).toStartWith('{"query": [0.125, 0.125,');
    expect(lines[5]).toEndWith('], "using": "image", "limit": 10, "with_payload": true}');
  });

  test("a sparse-only collection gets the design's sparse probe", () => {
    const columns: ColumnSchema[] = [{ name: "vector.kw", type: "Sparse(idf)", nullable: true, isPrimary: false }];
    expect(qdrantSelectQuery(["s"], columns).split("\n").slice(1)).toEqual([
      "POST /collections/s/points/query",
      '{"query": {"indices": [0], "values": [1.0]}, "using": "kw", "limit": 10, "with_payload": true}',
    ]);
  });

  test("a multivector-only collection gets a one-row matrix", () => {
    const columns: ColumnSchema[] = [
      { name: "vector.m", type: "Multi(4, float32, Dot, max_sim)", nullable: true, isPrimary: false },
    ];
    expect(qdrantSelectQuery(["s"], columns).split("\n")[2]).toBe(
      '{"query": [[0.5, 0.5, 0.5, 0.5]], "using": "m", "limit": 10, "with_payload": true}',
    );
  });

  test("a uint8 vector's probe is written as doubles of 1", () => {
    const columns: ColumnSchema[] = [
      { name: "vector.u", type: "Dense(3, uint8, Euclid)", nullable: true, isPrimary: false },
    ];
    expect(qdrantSelectQuery(["s"], columns).split("\n")[2]).toBe(
      '{"query": [1.0, 1.0, 1.0], "using": "u", "limit": 10, "with_payload": true}',
    );
  });

  test("a collection with no vector gets a comment and no request", () => {
    expect(qdrantSelectQuery(["empty_novec"], columnsOf("empty_novec"))).toBe(
      '// Collection "empty_novec" declares no vector to search.',
    );
  });

  test("payload columns, a sampled one included, are never taken for a vector", () => {
    const columns: ColumnSchema[] = [
      {
        name: "payload.vector.x",
        type: "Dense(4, float32, Dot)",
        nullable: true,
        isPrimary: false,
        provenance: "sampled",
      },
      { name: "category", type: "keyword", nullable: true, isPrimary: false },
    ];
    expect(qdrantSelectQuery(["c"], columns)).toBe('// Collection "c" declares no vector to search.');
  });

  test.each([...SEEDED_COLLECTIONS].filter((name) => name !== "empty_novec"))(
    "%s: the request parses, aims at its vector and passes that vector's checks",
    (collection) => {
      const columns = columnsOf(collection);
      const request = parse(qdrantSelectQuery([collection], columns));
      expect(request.route.op).toBe("query_points");
      const body = request.body as TaggedObject;
      const using = typeof body.using === "string" ? body.using : "";
      const column = columns.find((entry) => vectorNameOfColumn(entry.name) === using);
      const target = column === undefined ? null : vectorTargetOfType(using, column.type);
      if (target === null) throw new Error(`${collection}: the query aims at no declared vector`);
      if (target.kind === "sparse") {
        const query = body.query as TaggedObject;
        const sparse = sparseFromIndicesValues(target, query.indices as never, query.values as never, 4_294_967_296);
        expect("sentence" in sparse ? sparse : checkSparse(target, sparse, 4_294_967_296)).toBeNull();
      } else if (target.kind === "multi") {
        const rows = (body.query as never[]).map((row) => vectorNumbers(target, row));
        expect(checkMultiVector(target, rows as number[][], 1_048_575)).toBeNull();
      } else {
        const values = vectorNumbers(target, body.query as never);
        expect("sentence" in values ? values : checkDenseElements(target, values)).toBeNull();
      }
    },
  );

  test.each(NAMES)("Generate Command on %j queries exactly that collection", (name) => {
    expect(parse(qdrantSelectQuery([name], columnsOf("plain"))).params).toEqual({ collection_name: name });
  });

  test("a vector name with a line break stays inside its comment and its string", () => {
    const columns: ColumnSchema[] = [
      { name: "vector.a\nGET /collections", type: "Dense(2, float32, Dot)", nullable: true, isPrimary: false },
    ];
    const text = qdrantSelectQuery(["c"], columns);
    expect(text.split("\n")).toHaveLength(3);
    const request = parse(text);
    expect(request.route.op).toBe("query_points");
    expect((request.body as TaggedObject).using).toBe("a\nGET /collections");
  });
});

describe("the request functions Studio calls through the function table", () => {
  /** What Studio's server answers for a request function at `slot`: the function's text, held to the request form. */
  function written(slot: "table" | "select", path: readonly string[], columns: readonly ColumnSchema[]): unknown {
    const name = engine?.editor.dialect?.requestFunctions?.[slot];
    if (name === undefined) throw new Error(`The manifest names no request function at ${slot}.`);
    const args = dialectRequestArguments(path, columns);
    const write = record.functions?.qdrant?.[name] as DialectRequestFunction | undefined;
    if (write === undefined) throw new Error(`The function table serves no function ${name}.`);
    return checkFunctionAnswer(`/editor/dialect/requestFunctions/${slot}`, write(...args), args);
  }

  test("the tree click and Generate Command are the legacy generators' texts for every captured collection", () => {
    // tests/fixtures/legacy-generators.json holds what the legacy dialect generators wrote for each seeded collection
    // of the captures, from the columns the legacy schema module declared for it, read from Studio's tree at the parent
    // of the move by the lane's generator, never typed.
    expect(legacyGenerators.collections.map((entry) => entry.collection)).toEqual([...SEEDED_COLLECTIONS]);
    for (const { collection, columns, table, select } of legacyGenerators.collections) {
      const declared = columnsOf(collection);
      expect(declared.map(({ name, type }) => ({ name, type }))).toEqual(columns);
      expect([collection, written("table", [collection], declared)]).toEqual([
        collection,
        { kind: "read", answer: table },
      ]);
      expect([collection, written("select", [collection], declared)]).toEqual([
        collection,
        { kind: "read", answer: select },
      ]);
    }
  });

  test("Studio hands an empty column list where it holds none, and Generate Command says no vector is declared", () => {
    expect(written("select", ["docs"], [])).toEqual({ kind: "read", answer: qdrantSelectQuery(["docs"], []) });
    expect(written("select", ["docs"], [])).toEqual({
      kind: "read",
      answer: '// Collection "docs" declares no vector to search.',
    });
  });

  test("Generate Command at Qdrant's largest dense size fits the request form's bound", () => {
    const columns: ColumnSchema[] = [
      { name: "vector", type: "Dense(65536, float32, Cosine)", nullable: true, isPrimary: false },
    ];
    const answer = written("select", ["docs"], columns) as { kind: string; answer: string };
    expect(answer.kind).toBe("read");
    expect(Buffer.byteLength(answer.answer, "utf8")).toBeLessThanOrEqual(DIALECT_REQUEST_MAX_BYTES);
    expect(answer.answer.split("\n").at(-1)).toStartWith('{"query": [');
  });
});
