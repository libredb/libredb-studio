/**
 * Stand-in console dialects for the shared grammar's tests (vector-family spec 3.4).
 *
 * Two console shapes as data, with bounds this repository's tests choose: a POST-only console under a long prefix,
 * and a GET and POST console under `/`, each with a small route table in its shape. A package engine's own dialect
 * and route table are held by that engine's own tests.
 */
import type { ConsoleData, ConsoleMethod } from "@libredb/provider-sdk/manifest";
import type { ConsoleDialectSpec, RouteSpec } from "@/lib/db/console/dialect";

/** A POST-only console under a long prefix, `#` comments before the request line only, no body comments. */
export const POST_STAND_IN: ConsoleDialectSpec = Object.freeze({
  id: "post-stand-in",
  methods: ["POST"],
  pathPrefix: "/v2/vectordb/",
  shortForm: true,
  commentMarkers: ["#"],
  bodyComments: false,
  maxTextBytes: 1_048_576,
  maxDepth: 32,
  maxNodes: 4_096,
  maxNumericLeaves: 262_144,
  maxScalarLeaves: 32_768,
});

/** A GET and POST console under `/`, `//` and `#` comments before the request line, `//` comments in the body. */
export const GET_POST_STAND_IN: ConsoleDialectSpec = Object.freeze({
  id: "get-post-stand-in",
  methods: ["GET", "POST"],
  pathPrefix: "/",
  shortForm: true,
  commentMarkers: ["//", "#"],
  bodyComments: true,
  maxTextBytes: 2_097_152,
  maxDepth: 32,
  maxNodes: 4_096,
  maxNumericLeaves: 262_144,
  maxScalarLeaves: 32_768,
});

/** A small route table in each stand-in's shape, for the grammar's own tests. */
export const POST_STAND_IN_ROUTES: readonly RouteSpec[] = [
  {
    method: "POST",
    template: "collections/list",
    op: "collections.list",
    class: "read",
    params: {},
    query: {},
    body: "optional",
  },
  {
    method: "POST",
    template: "entities/search",
    op: "entities.search",
    class: "read",
    params: {},
    query: {},
    body: "required",
  },
  {
    method: "POST",
    template: "entities/query",
    op: "entities.query",
    class: "read",
    params: {},
    query: {},
    body: "required",
  },
];

export const GET_POST_STAND_IN_ROUTES: readonly RouteSpec[] = [
  { method: "GET", template: "", op: "root", class: "read", params: {}, query: {}, body: "none" },
  { method: "GET", template: "collections", op: "get_collections", class: "read", params: {}, query: {}, body: "none" },
  {
    method: "GET",
    template: "collections/aliases",
    op: "get_collections_aliases",
    class: "read",
    params: {},
    query: {},
    body: "none",
  },
  {
    method: "GET",
    template: "collections/{collection_name}",
    op: "get_collection",
    class: "read",
    params: { collection_name: "name" },
    query: {},
    body: "none",
  },
  {
    method: "GET",
    template: "collections/{collection_name}/points/{id}",
    op: "get_point",
    class: "read",
    params: { collection_name: "name", id: "point-id" },
    query: {
      consistency: { kind: "positive-int-or-words", words: ["majority", "quorum", "all"] },
      timeout: { kind: "positive-int" },
    },
    body: "none",
  },
  {
    method: "GET",
    template: "collections/{collection_name}/optimizations",
    op: "get_optimizations",
    class: "read",
    params: { collection_name: "name" },
    query: {
      with: { kind: "word-list", words: ["queued", "completed", "idle_segments"] },
      completed_limit: { kind: "positive-int" },
    },
    body: "none",
  },
  {
    method: "POST",
    template: "collections/{collection_name}/points/query",
    op: "query_points",
    class: "read",
    params: { collection_name: "name" },
    query: {
      consistency: { kind: "positive-int-or-words", words: ["majority", "quorum", "all"] },
      timeout: { kind: "positive-int" },
    },
    body: "required",
  },
  {
    method: "POST",
    template: "collections/{collection_name}/points/scroll",
    op: "scroll_points",
    class: "read",
    params: { collection_name: "name" },
    query: {},
    body: "optional",
  },
];

/**
 * A stand-in dialect and route table written as a manifest states them (`editor.language.consoleData`): the dialect
 * without its id and with its short form and body comments only where they are true, each route's params and query keys
 * as lists in the table's own order, left out where the route has none, a key's words only where the table states them. A test plants it in a package engine's manifest, which the SDK's validator then admits or refuses.
 */
export function consoleDataOf(spec: ConsoleDialectSpec, routes: readonly RouteSpec[]): ConsoleData {
  return {
    dialect: {
      methods: spec.methods as readonly ConsoleMethod[],
      pathPrefix: spec.pathPrefix,
      ...(spec.shortForm ? { shortForm: true } : {}),
      commentMarkers: spec.commentMarkers as readonly ("#" | "//")[],
      ...(spec.bodyComments ? { bodyComments: true } : {}),
      maxTextBytes: spec.maxTextBytes,
      maxDepth: spec.maxDepth,
      maxNodes: spec.maxNodes,
      maxNumericLeaves: spec.maxNumericLeaves,
      maxScalarLeaves: spec.maxScalarLeaves,
    },
    routes: routes.map((route) => ({
      method: route.method as ConsoleMethod,
      template: route.template,
      op: route.op,
      class: route.class,
      ...(Object.keys(route.params).length === 0
        ? {}
        : { params: Object.entries(route.params).map(([name, kind]) => ({ name, kind })) }),
      ...(Object.keys(route.query).length === 0
        ? {}
        : {
            query: Object.entries(route.query).map(([name, key]) =>
              key.words === undefined ? { name, kind: key.kind } : { name, kind: key.kind, words: key.words },
            ),
          }),
      body: route.body,
    })),
  };
}
