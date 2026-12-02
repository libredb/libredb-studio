/**
 * The route table derivation (tests/evidence/route-tables.ts, which tests/live/vector-routes.ts runs to write
 * tests/fixtures/routes/; vector-family spec 3.4 and 8.2): its rules over small inputs, and the committed tables it
 * wrote: their pinned source's sha256 and their scope, the 17 v1 operations with their query keys and path
 * parameters, and the 69 operations of the full table.
 *
 * The derivation's describes moved from Studio's tests/unit/db/vector/route-tables.test.ts, and the committed tables'
 * from its tests/unit/db/qdrant/route-fixtures.test.ts, with their titles and assertions kept.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  type FixtureRoute,
  QDRANT_SPEC_SHA256,
  QDRANT_V1_OPERATIONS,
  QDRANT_V1_QUERY_KEYS,
  qdrantRoutesFromOpenApi,
  type RouteTable,
  sha256Hex,
} from "../evidence/route-tables";

const OPENAPI = {
  paths: {
    "/collections/{collection_name}/points/{id}": {
      get: {
        operationId: "get_point",
        parameters: [
          { name: "collection_name", in: "path" },
          { name: "id", in: "path" },
          { name: "consistency", in: "query" },
          { name: "timeout", in: "query" },
        ],
      },
    },
    "/collections/{collection_name}/points": {
      put: {
        operationId: "upsert_points",
        parameters: [{ name: "wait", in: "query" }],
        requestBody: { required: true },
      },
      post: {
        operationId: "get_points",
        parameters: [{ name: "collection_name", in: "path" }],
        requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/PointRequest" } } } },
      },
      parameters: [],
    },
  },
};

describe("qdrantRoutesFromOpenApi", () => {
  test("the full table keeps every operation, every query key, and the body's presence and schema", () => {
    expect(qdrantRoutesFromOpenApi(OPENAPI, "full")).toEqual([
      {
        method: "GET",
        path: "/collections/{collection_name}/points/{id}",
        op: "get_point",
        params: { collection_name: "name", id: "point-id" },
        query: ["consistency", "timeout"],
        body: "none",
        bodySchema: null,
      },
      {
        method: "PUT",
        path: "/collections/{collection_name}/points",
        op: "upsert_points",
        params: {},
        query: ["wait"],
        body: "required",
        bodySchema: null,
      },
      {
        method: "POST",
        path: "/collections/{collection_name}/points",
        op: "get_points",
        params: { collection_name: "name" },
        query: [],
        body: "optional",
        bodySchema: "PointRequest",
      },
    ]);
  });

  test("the v1 table refuses a document that lacks a v1 operation", () => {
    expect(() => qdrantRoutesFromOpenApi(OPENAPI, "v1")).toThrow(
      "the OpenAPI document lacks or repeats a v1 operation: found get_point, get_points",
    );
  });

  test("an operation without an operationId is refused", () => {
    expect(() => qdrantRoutesFromOpenApi({ paths: { "/": { get: {} } } }, "full")).toThrow("GET / has no operationId");
  });
});

describe("sha256Hex", () => {
  test("is the hex SHA-256 of a text", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
});

const ROOT = path.resolve(import.meta.dir, "../..");
const table = (name: string): RouteTable =>
  JSON.parse(readFileSync(path.join(ROOT, "tests/fixtures/routes", name), "utf8")) as RouteTable;

describe("the committed route tables", () => {
  const qdrantV1 = table("qdrant-v1.json");
  const qdrantFull = table("qdrant-full.json");

  test("the two Qdrant tables record their pinned source's sha256 and their scope", () => {
    expect(qdrantV1.$generated).toMatchObject({ sha256: QDRANT_SPEC_SHA256, scope: "v1" });
    expect(qdrantFull.$generated).toMatchObject({ sha256: QDRANT_SPEC_SHA256, scope: "full" });
  });

  test("Qdrant v1 is the 17 operations, each a GET or a POST", () => {
    expect(qdrantV1.routes.map((route) => route.op).sort()).toEqual([...QDRANT_V1_OPERATIONS].sort());
    for (const route of qdrantV1.routes) expect(["GET", "POST"]).toContain(route.method);
  });

  test("Qdrant v1 takes consistency and timeout on the eight point reads, with and completed_limit on optimizations, and nothing elsewhere", () => {
    const pointReads = [
      "get_point",
      "get_points",
      "scroll_points",
      "count_points",
      "facet",
      "query_points",
      "query_batch_points",
      "query_points_groups",
    ];
    for (const route of qdrantV1.routes) {
      const expected = pointReads.includes(route.op)
        ? ["consistency", "timeout"]
        : route.op === "get_optimizations"
          ? ["with", "completed_limit"]
          : [];
      expect({ op: route.op, query: route.query }).toEqual({ op: route.op, query: expected });
    }
  });

  test("every query key of the v1 table is one of QDRANT_V1_QUERY_KEYS, and each of those is used", () => {
    const routes: readonly FixtureRoute[] = qdrantV1.routes;
    const used = [...new Set(routes.flatMap((route) => route.query))].sort();
    expect(used).toEqual([...QDRANT_V1_QUERY_KEYS].sort());
  });

  test("a point id is the one path parameter of kind point-id", () => {
    const point = qdrantV1.routes.find((route) => route.op === "get_point");
    expect(point?.params).toEqual({ collection_name: "name", id: "point-id" });
  });

  test("the full Qdrant table holds all 69 operations of v1.19.1, the v1 table among them", () => {
    expect(qdrantFull.routes).toHaveLength(69);
    const full = new Set(qdrantFull.routes.map((route) => `${route.method} ${route.path}`));
    for (const route of qdrantV1.routes) expect(full.has(`${route.method} ${route.path}`)).toBe(true);
  });
});
