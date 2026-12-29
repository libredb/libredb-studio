/**
 * The request reader of a planted console language, as a provider package's function table would export it, written
 * on the SDK's console grammar (`@libredb/provider-sdk/console`) over a console table of its own: the read routes
 * agent mode may send, and one destructive route of the same prefix that the console holds and the agent's list does
 * not. It is pure and total: a function of the request text alone that never throws and answers one request one way.
 *
 * `readAcmeConsole` reads the text with `parseConsole` and refuses, by the code its language declares:
 * - `grammar`, a text the grammar refuses (the grammar's own sentence is never answered: the declared one is);
 * - `route-not-admitted`, a request of a route outside the agent's list;
 * - `name`, a request whose collection name is not one to four dozen letters, digits, underscores or hyphens.
 * It admits any other with the identity `<method> <template> <params> <body>`, the params in the route's own order and
 * the body as the tagged JSON text the grammar read, so two spellings of one request (the short form, a comment line,
 * a body's white space) share one identity.
 *
 * No file is read and nothing but the SDK's console entry is imported, so the module bundles into the SDK's request
 * reader check's Node child as it is.
 */
import type { RequestReading } from "@libredb/provider-sdk/calls";
import {
  type ConsoleDialectSpec,
  parseConsole,
  RequestRefusal,
  type RouteSpec,
  toJsonText,
} from "@libredb/provider-sdk/console";

/** The planted console's dialect: GET and POST under `/`, the short form, `#` comments before the request line. */
const ACME_CONSOLE_SPEC: ConsoleDialectSpec = Object.freeze({
  id: "acme-console",
  methods: Object.freeze(["GET", "POST"]),
  pathPrefix: "/",
  shortForm: true,
  commentMarkers: Object.freeze(["#"]),
  bodyComments: false,
  maxTextBytes: 4096,
  maxDepth: 32,
  maxNodes: 4096,
  maxNumericLeaves: 262_144,
  maxScalarLeaves: 32_768,
});

/** The planted console's routes. */
const ACME_CONSOLE_ROUTES: readonly RouteSpec[] = Object.freeze<RouteSpec[]>([
  {
    method: "GET",
    template: "collections",
    op: "collections/list",
    class: "read",
    params: {},
    query: {},
    body: "none",
  },
  {
    method: "GET",
    template: "collections/{collection}",
    op: "collections/get",
    class: "read",
    params: { collection: "name" },
    query: {},
    body: "none",
  },
  {
    method: "POST",
    template: "collections/{collection}/points/query",
    op: "points/query",
    class: "read",
    params: { collection: "name" },
    query: {},
    body: "optional",
  },
  {
    method: "POST",
    template: "collections/{collection}/points/delete",
    op: "points/delete",
    class: "destructive",
    params: { collection: "name" },
    query: {},
    body: "required",
  },
]);

/** The operations of the routes agent mode may send. */
const AGENT_OPERATIONS: readonly string[] = Object.freeze(["collections/list", "collections/get", "points/query"]);

/** A collection name the planted engine serves. */
const COLLECTION_NAME = /^[A-Za-z0-9_-]{1,48}$/;

/** The planted console language's request reader. */
export function readAcmeConsole(text: string): RequestReading {
  let request: ReturnType<typeof parseConsole>;
  try {
    request = parseConsole(ACME_CONSOLE_SPEC, ACME_CONSOLE_ROUTES, text);
  } catch (error) {
    if (error instanceof RequestRefusal) return { admitted: false, refusal: "grammar" };
    throw error;
  }
  if (!AGENT_OPERATIONS.includes(request.route.op)) return { admitted: false, refusal: "route-not-admitted" };
  const params = Object.keys(request.route.params).map((name) => request.params[name] ?? "");
  if (!params.every((value) => COLLECTION_NAME.test(value))) return { admitted: false, refusal: "name" };
  return {
    admitted: true,
    identity: `${request.route.method} ${request.route.template} ${JSON.stringify(params)} ${toJsonText(request.body)}`,
  };
}
