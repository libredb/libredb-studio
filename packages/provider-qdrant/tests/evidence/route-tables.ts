/**
 * The Qdrant half of the vector consoles' route tables as test data (vector-family spec 3.4 and 8.2): the 17
 * operations of the v1 console and the full v1.19.1 table, read from the OpenAPI document at tag v1.19.1, pinned by
 * its sha256: method, path, path parameters, query keys, and the body's presence and schema.
 *
 * The Qdrant half of what was Studio's tests/live/vector-route-tables.ts: the pin, the 17 operations, the v1 query
 * keys, the table's types, the digest a pinned source is checked by, and the derivation `qdrantRoutesFromOpenApi` that
 * tests/live/vector-routes.ts runs to write tests/fixtures/routes/; the package's routes.test.ts and
 * routes-drift.test.ts hold routes.ts equal to the v1 file route for route. Pure: it hashes and reads, and writes
 * nothing.
 */
import { createHash } from "node:crypto";

export const QDRANT_SPEC_SHA256 = "eb3e5d71ba74e1d99124ca1a77d563bbfa47084f04a13ef9b197e339f5a4ce0a";

/** The Qdrant console's 17 v1 read operations, by OpenAPI operationId. */
export const QDRANT_V1_OPERATIONS = [
  "root",
  "get_collections",
  "get_collection",
  "collection_exists",
  "get_collections_aliases",
  "get_collection_aliases",
  "get_points",
  "get_point",
  "scroll_points",
  "count_points",
  "query_points",
  "query_batch_points",
  "query_points_groups",
  "facet",
  "get_optimizations",
  "list_snapshots",
  "collection_cluster_info",
] as const;

/** The query keys v1 accepts, on the routes whose OpenAPI declares them. */
export const QDRANT_V1_QUERY_KEYS = ["consistency", "timeout", "with", "completed_limit"] as const;

export interface FixtureRoute {
  readonly method: string;
  /** The full path, the dialect prefix included, with Qdrant's path parameters as `{name}`. */
  readonly path: string;
  readonly op: string;
  readonly params: Readonly<Record<string, "name" | "point-id">>;
  readonly query: readonly string[];
  readonly body: "none" | "optional" | "required";
  /** The OpenAPI schema the body references, or null where it references none. */
  readonly bodySchema?: string | null;
}

export interface RouteTable {
  readonly $generated: {
    readonly by: string;
    readonly source: string;
    readonly sha256: string;
    readonly scope: "v1" | "full";
  };
  readonly engine: "qdrant";
  readonly prefix: string;
  readonly routes: readonly FixtureRoute[];
}

/** The SHA-256 of `text`, as hex: the digest a pinned source is checked by. */
export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

interface OpenApiOperation {
  readonly operationId?: string;
  readonly parameters?: readonly { readonly name: string; readonly in: string }[];
  readonly requestBody?: {
    readonly required?: boolean;
    readonly content?: Readonly<Record<string, { readonly schema?: { readonly $ref?: string } }>>;
  };
}

const HTTP_METHODS = ["get", "put", "post", "delete", "patch"];

/**
 * Every operation of the document, in its own order, or the 17 v1 operations with only the v1 query keys; a v1
 * operation the document lacks or repeats is refused.
 */
export function qdrantRoutesFromOpenApi(document: unknown, scope: "v1" | "full"): FixtureRoute[] {
  const paths = (document as { paths?: Readonly<Record<string, Readonly<Record<string, OpenApiOperation>>>> }).paths;
  if (paths === undefined) throw new Error("the OpenAPI document has no paths");
  const routes: FixtureRoute[] = [];
  for (const [template, operations] of Object.entries(paths)) {
    for (const [method, operation] of Object.entries(operations)) {
      if (!HTTP_METHODS.includes(method)) continue;
      const op = operation.operationId;
      if (op === undefined) throw new Error(`${method.toUpperCase()} ${template} has no operationId`);
      if (scope === "v1" && !(QDRANT_V1_OPERATIONS as readonly string[]).includes(op)) continue;
      const parameters = operation.parameters ?? [];
      const query = parameters.filter((parameter) => parameter.in === "query").map((parameter) => parameter.name);
      const reference = operation.requestBody?.content?.["application/json"]?.schema?.$ref;
      routes.push({
        method: method.toUpperCase(),
        path: template,
        op,
        params: Object.fromEntries(
          parameters
            .filter((parameter) => parameter.in === "path")
            .map((parameter) => [parameter.name, parameter.name === "id" ? "point-id" : "name"]),
        ),
        query:
          scope === "v1" ? query.filter((key) => (QDRANT_V1_QUERY_KEYS as readonly string[]).includes(key)) : query,
        body:
          operation.requestBody === undefined
            ? "none"
            : operation.requestBody.required === true
              ? "required"
              : "optional",
        bodySchema: reference === undefined ? null : reference.replace("#/components/schemas/", ""),
      });
    }
  }
  if (scope === "v1") {
    const found = routes.map((route) => route.op).sort();
    const wanted = [...QDRANT_V1_OPERATIONS].sort();
    if (found.join(",") !== wanted.join(",")) {
      throw new Error(`the OpenAPI document lacks or repeats a v1 operation: found ${found.join(", ")}`);
    }
  }
  return routes;
}
