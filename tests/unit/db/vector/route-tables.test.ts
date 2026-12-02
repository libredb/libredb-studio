/**
 * The Milvus console's route table as test data (tests/fixtures/vector/routes/, derived by
 * tests/live/vector-route-tables.ts; vector-family spec 3.4 and 8.2): the derivation's rules over small inputs. The
 * committed table is held by tests/unit/db/milvus/route-fixtures.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { MILVUS_V1_ROUTES, milvusRoutesFromTsv, sha256Hex } from "../../../live/vector-route-tables";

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
