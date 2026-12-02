/**
 * Milvus's committed route table (tests/fixtures/vector/routes/milvus-v1.json, written by tests/live/vector-routes.ts
 * from tests/live/vector-route-tables.ts; vector-family spec 3.4 and 8.2): its generator, its pinned source's sha256
 * and its scope, the 15 v1 routes, and every body key's type.
 *
 * Milvus's cases moved out of the shared tests/unit/db/vector/route-tables.test.ts: "Milvus v1 is the 15 routes ..."
 * and "every Milvus body key ..." with their describe path and titles kept, and Milvus's lines of "each records the
 * generator, its pinned source's sha256 and its scope" under a title naming Milvus. The derivation's rules and
 * `sha256Hex` stay there, over small inputs. Milvus's switch removes tests/unit/db/milvus/ whole and names these
 * titles in its case table.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { type BodyKey, MILVUS_TSV_SHA256, MILVUS_V1_ROUTES, type RouteTable } from "../../../live/vector-route-tables";

const ROOT = path.resolve(import.meta.dir, "../../../..");
const table = (name: string): RouteTable =>
  JSON.parse(readFileSync(path.join(ROOT, "tests/fixtures/vector/routes", name), "utf8")) as RouteTable;

describe("the committed route tables", () => {
  const milvus = table("milvus-v1.json");

  test("the Milvus table records the generator, its pinned source's sha256 and its scope", () => {
    expect(milvus.$generated).toMatchObject({
      by: "tests/live/vector-routes.ts",
      sha256: MILVUS_TSV_SHA256,
      scope: "v1",
    });
  });

  test("Milvus v1 is the 15 routes, every one a POST under /v2/vectordb/ with no query string", () => {
    expect(milvus.prefix).toBe("/v2/vectordb/");
    expect(milvus.routes.map((route) => route.op)).toEqual([...MILVUS_V1_ROUTES]);
    for (const route of milvus.routes) {
      expect(route).toMatchObject({ method: "POST", path: `/v2/vectordb/${route.op}`, query: [], params: {} });
    }
    const search = milvus.routes.find((route) => route.op === "entities/search");
    expect(search?.bodyKeys?.filter((key) => key.required).map((key) => key.name)).toEqual(["collectionName", "data"]);
  });

  test("every Milvus body key names its type and whether it is required", () => {
    const keys: readonly BodyKey[] = milvus.routes.flatMap((route) => route.bodyKeys ?? []);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect({ name: typeof key.name, type: typeof key.type, required: typeof key.required }).toEqual({
        name: "string",
        type: "string",
        required: "boolean",
      });
    }
  });
});
