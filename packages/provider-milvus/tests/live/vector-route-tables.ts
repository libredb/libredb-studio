/**
 * The Milvus console's route table as test data (vector-family spec 3.4 and 8.2), derived from a pinned source by
 * tests/live/vector-routes.ts and committed under tests/fixtures/vector/routes/. Pure, so
 * tests/unit/route-tables.test.ts holds every rule over small inputs.
 *
 * The 15 routes of the v1 console, read from a one-row-per-endpoint summary of Milvus's REST reference at v3.0.x
 * (milvus-io/web-content, commit 78d9def7), pinned by its sha256: method, path, and each body key with its type and
 * whether it is required. The provider holds its src/routes.ts equal to the file route for route.
 *
 * Moved from Studio's tests/live/vector-route-tables.ts with every rule kept.
 */
import { createHash } from "node:crypto";

export const MILVUS_TSV_SHA256 = "e85963fdb0aaf506f89ba0cc3825fbd480d61c671fa08b7ef7f6245acdabb723";
export const MILVUS_PREFIX = "/v2/vectordb/";

/** The Milvus console's v1 routes, in the order its route table lists them. */
export const MILVUS_V1_ROUTES = [
  "databases/list",
  "databases/describe",
  "collections/list",
  "collections/describe",
  "collections/get_stats",
  "collections/get_load_state",
  "partitions/list",
  "indexes/list",
  "indexes/describe",
  "aliases/list",
  "aliases/describe",
  "entities/query",
  "entities/get",
  "entities/search",
  "entities/hybrid_search",
] as const;

export interface BodyKey {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
}

export interface FixtureRoute {
  readonly method: string;
  /** The full path, the dialect prefix included. */
  readonly path: string;
  readonly op: string;
  readonly params: Readonly<Record<string, "name" | "point-id">>;
  readonly query: readonly string[];
  readonly body: "none" | "optional" | "required";
  /** Every body key the reference names. */
  readonly bodyKeys?: readonly BodyKey[];
}

export interface RouteTable {
  readonly $generated: {
    readonly by: string;
    readonly source: string;
    readonly sha256: string;
    readonly scope: "v1" | "full";
  };
  readonly engine: "milvus";
  readonly prefix: string;
  readonly routes: readonly FixtureRoute[];
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function bodyKeys(cell: string, route: string): BodyKey[] {
  if (cell.trim() === "") return [];
  return cell.split(/,\s*/).map((entry) => {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)(\*?):(.+)$/.exec(entry.trim());
    if (match === null) throw new Error(`${route}: cannot read the body key "${entry}"`);
    return { name: match[1], type: match[3], required: match[2] === "*" };
  });
}

/** The 15 v1 routes, in table order; a route missing from the summary, or listed twice, is refused. */
export function milvusRoutesFromTsv(tsv: string): FixtureRoute[] {
  const rows = new Map<string, string[]>();
  for (const line of tsv.split("\n")) {
    const cells = line.split("\t");
    const target = cells[1] ?? "";
    if (cells.length < 4 || !target.startsWith(MILVUS_PREFIX)) continue;
    const route = target.slice(MILVUS_PREFIX.length);
    if (!(MILVUS_V1_ROUTES as readonly string[]).includes(route)) continue;
    if (rows.has(route)) throw new Error(`the summary lists ${MILVUS_PREFIX}${route} twice`);
    rows.set(route, cells);
  }
  return MILVUS_V1_ROUTES.map((route) => {
    const cells = rows.get(route);
    if (cells === undefined) throw new Error(`the summary has no row for ${MILVUS_PREFIX}${route}`);
    if (cells[0] !== "POST") throw new Error(`${MILVUS_PREFIX}${route} is ${cells[0]} in the summary, not POST`);
    const keys = bodyKeys(cells[3], route);
    return {
      method: "POST",
      path: `${MILVUS_PREFIX}${route}`,
      op: route,
      params: {},
      query: [],
      body: keys.some((key) => key.required) ? "required" : "optional",
      bodyKeys: keys,
    };
  });
}
