/**
 * Qdrant's committed route tables (tests/fixtures/vector/routes/qdrant-v1.json and qdrant-full.json, written by
 * tests/live/vector-routes.ts from tests/live/vector-route-tables.ts; vector-family spec 3.4 and 8.2): their pinned
 * source's sha256 and their scope, the 17 v1 operations with their query keys and path parameters, and the 69
 * operations of the full table.
 *
 * Qdrant's cases moved out of the shared tests/unit/db/vector/route-tables.test.ts with their describe path and
 * titles kept, and Qdrant's lines of "each records the generator, its pinned source's sha256 and its scope" under a
 * title naming Qdrant. The derivation's rules and `sha256Hex` stay there, over small inputs. Qdrant's switch removes
 * tests/unit/db/qdrant/ whole and names these titles in its case table.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  type FixtureRoute,
  QDRANT_SPEC_SHA256,
  QDRANT_V1_OPERATIONS,
  QDRANT_V1_QUERY_KEYS,
  type RouteTable,
} from "../../../live/vector-route-tables";

const ROOT = path.resolve(import.meta.dir, "../../../..");
const table = (name: string): RouteTable =>
  JSON.parse(readFileSync(path.join(ROOT, "tests/fixtures/vector/routes", name), "utf8")) as RouteTable;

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
