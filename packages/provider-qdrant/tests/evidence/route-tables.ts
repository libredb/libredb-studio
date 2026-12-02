/**
 * The Qdrant half of the vector consoles' route tables as test data (vector-family spec 3.4 and 8.2): the 17
 * operations of the v1 console and the full v1.19.1 table, read from the OpenAPI document at tag v1.19.1, pinned by
 * its sha256: method, path, path parameters, query keys, and the body's presence and schema.
 *
 * The parts of the Qdrant half of Studio's tests/live/vector-route-tables.ts at 6e716e6bd that the package's tests
 * and its OpenAPI writer (tests/live/qdrant-openapi.ts) read: the pin, the 17 operations, the table's types and the
 * digest a pinned source is checked by. The derivation itself (`qdrantRoutesFromOpenApi`) stays in Studio's live
 * module with the writer that runs it, which derived the package's tests/fixtures/routes/ files; the package's
 * routes.test.ts and routes-drift.test.ts hold routes.ts equal to them route for route. Pure.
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
