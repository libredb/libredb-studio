/**
 * The Qdrant route table as test data: the 17 v1 operations of tests/fixtures/vector/routes/qdrant-v1.json, which
 * tests/live/vector-routes.ts derives from the OpenAPI document pinned at tag v1.19.1 by its sha256, in the shape
 * `createRestQdrantClient` takes. The provider's own `routes.ts` is held equal to the same file, so a client built
 * from this table builds the paths the provider's does. `standInRoutes` builds a console route table from a committed
 * route fixture, as Qdrant's console corpus test reads the full table.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { QueryKeySpec, RouteClass, RouteSpec } from "@/lib/db/console/dialect";
import type { QdrantOp, QdrantRouteTemplate, QdrantRouteTemplates } from "@/lib/db/providers/vector/qdrant/client";

interface FixtureRoute {
  readonly method: string;
  readonly path: string;
  readonly op: string;
  readonly params: Readonly<Record<string, string>>;
  readonly query: readonly string[];
}

interface FixtureTable {
  readonly $generated: { readonly sha256: string; readonly scope: string };
  readonly routes: readonly FixtureRoute[];
}

export const QDRANT_ROUTE_FIXTURE: FixtureTable = JSON.parse(
  readFileSync(join(import.meta.dir, "..", "fixtures", "vector", "routes", "qdrant-v1.json"), "utf8"),
) as FixtureTable;

/** The 17 routes as `QdrantRouteTemplates`, keyed by operation id. */
export const QDRANT_FIXTURE_ROUTES: QdrantRouteTemplates = Object.fromEntries(
  QDRANT_ROUTE_FIXTURE.routes.map((route): [QdrantOp, QdrantRouteTemplate] => [
    route.op as QdrantOp,
    { method: route.method as "GET" | "POST", path: route.path, query: route.query },
  ]),
) as QdrantRouteTemplates;

/** A request line's worth of every operation: the parameters its template declares, and a body where it posts. */
export const QDRANT_SAMPLE_REQUESTS: Readonly<
  Record<QdrantOp, { readonly params: Readonly<Record<string, string>>; readonly body?: string }>
> = Object.fromEntries(
  QDRANT_ROUTE_FIXTURE.routes.map((route) => [
    route.op,
    {
      params: Object.fromEntries(
        Object.entries(route.params).map(([name, kind]) => [name, kind === "point-id" ? "42" : "docs"]),
      ),
      ...(route.method === "POST" ? { body: "{}" } : {}),
    },
  ]),
) as Record<QdrantOp, { readonly params: Readonly<Record<string, string>>; readonly body?: string }>;

/** A route as tests/fixtures/vector/routes/*.json holds it (tests/live/vector-route-tables.ts, FixtureRoute). */
export interface FixtureRouteJson {
  readonly method: string;
  readonly path: string;
  readonly op: string;
  readonly params: Readonly<Record<string, "name" | "point-id">>;
  readonly query: readonly string[];
  readonly body: "none" | "optional" | "required";
}

export interface RouteTableJson {
  readonly engine: "qdrant";
  readonly prefix: string;
  readonly routes: readonly FixtureRouteJson[];
}

/**
 * The values each query key takes in a route table built from the route fixtures. The four keys the Qdrant v1 table
 * declares are typed as the pinned OpenAPI types them; every other key of the full table takes the boolean and
 * enumeration words the documentation passes such keys.
 */
const QUERY_KEYS: Readonly<Record<string, QueryKeySpec>> = {
  consistency: { kind: "positive-int-or-words", words: ["majority", "quorum", "all"] },
  timeout: { kind: "positive-int" },
  with: { kind: "word-list", words: ["queued", "completed", "idle_segments"] },
  completed_limit: { kind: "positive-int" },
};
const OTHER_QUERY_KEY: QueryKeySpec = {
  kind: "word-list",
  words: ["true", "false", "weak", "medium", "strong", "replica", "snapshot", "no_sync"],
};

/** A stand-in route table from a committed route fixture, each route's template its path after the prefix. */
export function standInRoutes(table: RouteTableJson, classOf: (route: FixtureRouteJson) => RouteClass): RouteSpec[] {
  return table.routes.map((route) => {
    if (!route.path.startsWith(table.prefix)) {
      throw new Error(`${route.method} ${route.path} does not start with the table's prefix ${table.prefix}`);
    }
    return {
      method: route.method,
      template: route.path.slice(table.prefix.length),
      op: route.op,
      class: classOf(route),
      params: route.params,
      query: Object.fromEntries(route.query.map((key) => [key, QUERY_KEYS[key] ?? OTHER_QUERY_KEY])),
      body: route.body,
    };
  });
}
