/**
 * The Milvus console's route table as test data (tests/fixtures/vector/routes/, derived by
 * tests/live/vector-route-tables.ts, which tests/live/vector-routes.ts runs; vector-family spec 3.4 and 8.2): the
 * derivation's rules over small inputs, and the committed table: its generator, its pinned source's sha256 and its
 * scope, that it is the derivation of the pinned source committed beside it, the 15 v1 routes, and every body key's
 * type.
 *
 * The derivation's describes moved from Studio's tests/unit/db/vector/route-tables.test.ts, and the committed table's
 * from its tests/unit/db/milvus/route-fixtures.test.ts, with their titles and assertions kept.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  type BodyKey,
  MILVUS_TSV_SHA256,
  MILVUS_V1_ROUTES,
  milvusRoutesFromTsv,
  type RouteTable,
  sha256Hex,
} from "../live/vector-route-tables";

/** One summary row per v1 route, in the summary's own column layout, and one route v1 does not run. */
function summary(routes: readonly string[]): string {
  const rows = routes.map(
    (route) => `POST\t/v2/vectordb/${route}\t${route}\tdbName:string, collectionName*:string\t\tv2/x.mdx\t3.0.x\tNone`,
  );
  return [...rows, "POST\t/v2/vectordb/collections/drop\tDrop\tcollectionName*:string\t\tv2/x.mdx\t3.0.x\tNone"].join(
    "\n",
  );
}

describe("milvusRoutesFromTsv", () => {
  test("keeps the v1 routes alone, in table order, with each body key's type and whether it is required", () => {
    const routes = milvusRoutesFromTsv(summary([...MILVUS_V1_ROUTES].reverse()));
    expect(routes.map((route) => route.op)).toEqual([...MILVUS_V1_ROUTES]);
    expect(routes[0]).toEqual({
      method: "POST",
      path: "/v2/vectordb/databases/list",
      op: "databases/list",
      params: {},
      query: [],
      body: "required",
      bodyKeys: [
        { name: "dbName", type: "string", required: false },
        { name: "collectionName", type: "string", required: true },
      ],
    });
  });

  test("a route with no required key has an optional body", () => {
    const text = summary(MILVUS_V1_ROUTES.filter((route) => route !== "databases/list")).concat(
      "\nPOST\t/v2/vectordb/databases/list\tList Databases\t\t\tv2/x.mdx\t3.0.x\tNone",
    );
    expect(milvusRoutesFromTsv(text)[0]).toMatchObject({ body: "optional", bodyKeys: [] });
  });

  test("a v1 route the summary lacks, or lists twice, is refused", () => {
    expect(() => milvusRoutesFromTsv(summary(MILVUS_V1_ROUTES.slice(1)))).toThrow(
      "the summary has no row for /v2/vectordb/databases/list",
    );
    expect(() => milvusRoutesFromTsv(summary([...MILVUS_V1_ROUTES, "entities/get"]))).toThrow(
      "the summary lists /v2/vectordb/entities/get twice",
    );
  });
});

describe("sha256Hex", () => {
  test("is the hex SHA-256 of a text", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
});

const ROOT = path.resolve(import.meta.dir, "../..");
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

  test("the Milvus table is the derivation of its committed pinned source, whose sha256 is the pinned one", () => {
    const source = readFileSync(path.join(ROOT, "tests/fixtures/vector/routes/rest-summary-v3.0.x.tsv"), "utf8");
    expect(sha256Hex(source)).toBe(MILVUS_TSV_SHA256);
    expect(milvusRoutesFromTsv(source)).toEqual([...milvus.routes]);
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
