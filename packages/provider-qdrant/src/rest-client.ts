/**
 * The Qdrant REST client (vector-family spec 6.1): the one implementation of `QdrantClient`, and the only file of
 * the package that builds a path or a transport.
 *
 * It is given the route table when it is built and sends through the SDK's text transport (`createTextTransport`), one
 * keep-alive Agent per session with the `api-key` header set once, so every rule of that transport holds for every
 * request: no proxy variable, no redirect followed, no global agent, no `fetch`, a byte cap on every answer and nothing
 * sent twice (QE2, QE3). The transport's idle bound (`IDLE_SOCKET_MS`, #1419) sits below this server's keep-alive:
 * Qdrant 1.19.1 (actix-web) closes an idle keep-alive connection after 5 s (measured 4.8 s after its answer), and a
 * request written on a pooled socket as it closed failed with ECONNRESET, measured on 2026-10-03/04. Every socket
 * dials through the lookup the call's egress service answers (`egress.ts`), and a call without the service is refused
 * before any transport is built.
 *
 * What it can send is closed three ways (QE10, QE16). The table must name exactly the 17 operations, so there is no
 * operation for a health, telemetry, metrics or snapshot-download path. A request may fill only the parameters its
 * route's template declares and carry only the query keys its route declares, so a key can never ride in a query
 * string. And a `GET` takes no body, while a `POST` takes one or none, as the OpenAPI document declares its bodies
 * optional. Each refusal is raised before the wire.
 *
 * A path parameter is refused when it is empty, `.` or `..`, holds `/` or a NUL, or is longer than 255 characters:
 * the server's own read-path rule, checked here because URL parsing would turn a dot segment into another route.
 * The dot-segment, slash and NUL checks apply to the value once percent-decoded as well, so `%2e%2e` or `a%2fb` is
 * refused too and a proxy that decodes the path sees no dot segment (QE1). Every other character reaches the server
 * through `encodeURIComponent`, so a collection from before 1.5 named `a:b` still opens. The answer is handed back
 * whatever its status: the error table (`error-table.ts`) reads it.
 *
 * Beside the table it sends exactly two more requests, the agent read-only proof's no-op writes (`QdrantProbe`): an
 * alias update with no action and a point delete of no point. Their methods, paths and bodies are written here and
 * nowhere else, the delete's collection is held to the same path rule, and no console request can name either.
 *
 * It has no logger and logs nothing at any level (QE19).
 */
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import {
  createTextTransport,
  endpointUrl,
  type TextTransport,
  type TextTransportOptions,
} from "@libredb/provider-sdk/net";
import {
  QDRANT_OPS,
  type QdrantAnswer,
  type QdrantClient,
  type QdrantOp,
  type QdrantProbe,
  type QdrantRequest,
  type QdrantRouteTemplate,
  type QdrantRouteTemplates,
} from "./client";
import type { QdrantConnectionOptions } from "./connection-options";
import { egressLookup, requireEgress } from "./egress";
import { DatabaseConfigError, QueryError } from "./errors";
import { QDRANT_FAILURES } from "./transport-failures";

/** How the client gets its transport; a test hands in a recording one. */
export type QdrantTransportFactory = (options: TextTransportOptions) => TextTransport;

const MAX_NAME_LENGTH = 255;
const PARAMETER = /^\{([a-z_]+)\}$/;
const QUERY_KEY = /^[a-z_]+$/;

const INVALID_NAME =
  "A collection name or point id in the request path is empty, `.` or `..`, holds `/` or a NUL character, as written or once percent-decoded, or is longer than 255 characters, so nothing was sent.";

const MALFORMED_NAME =
  "A collection name or point id in the request path is not well-formed Unicode text, so nothing was sent.";

/** One piece of a path template: a literal segment, or the name of the parameter that fills it. */
type Segment = { readonly literal: string } | { readonly parameter: string };

interface Route {
  readonly method: "GET" | "POST";
  readonly segments: readonly Segment[];
  readonly parameters: ReadonlySet<string>;
  readonly query: ReadonlySet<string>;
}

function compile(op: string, template: QdrantRouteTemplate): Route {
  if (template.method !== "GET" && template.method !== "POST") {
    throw new TypeError(`The Qdrant route table gives ${op} a method that is neither GET nor POST`);
  }
  if (!template.path.startsWith("/"))
    throw new TypeError(`The Qdrant route table gives ${op} a path that is not absolute`);
  const segments = template.path
    .split("/")
    .slice(1)
    .map((segment): Segment => {
      const parameter = PARAMETER.exec(segment)?.[1];
      if (parameter !== undefined) return { parameter };
      // A literal segment is a plain word: anything else (a brace, a dot, an encoded byte) is a template this client cannot read.
      if (segment !== "" && !/^[a-z]+$/.test(segment)) {
        throw new TypeError(`The Qdrant route table gives ${op} a path segment this client cannot read`);
      }
      return { literal: segment };
    });
  for (const key of template.query) {
    if (!QUERY_KEY.test(key))
      throw new TypeError(`The Qdrant route table gives ${op} a query key this client cannot read`);
  }
  return {
    method: template.method,
    segments,
    parameters: new Set(segments.flatMap((segment) => ("parameter" in segment ? [segment.parameter] : []))),
    query: new Set(template.query),
  };
}

/** The route table, held to exactly the 17 operations: one more or one fewer is a programming error, raised at once. */
function compileRoutes(routes: QdrantRouteTemplates): ReadonlyMap<string, Route> {
  const given = new Set(Object.keys(routes));
  if (given.size !== QDRANT_OPS.length || QDRANT_OPS.some((op) => !given.has(op))) {
    throw new TypeError("The Qdrant route table must name exactly the 17 operations of the v1 console");
  }
  return new Map(QDRANT_OPS.map((op) => [op, compile(op, routes[op])]));
}

function configError(message: string): DatabaseConfigError {
  return new DatabaseConfigError(message);
}

function refuse(message: string): never {
  throw new QueryError(message);
}

/** A dot segment, or a value holding `/` or a NUL: what would take a path out of its one segment. */
function escapesItsSegment(value: string): boolean {
  return value === "." || value === ".." || value.includes("/") || value.includes("\0");
}

/**
 * The value percent-decoded once, so a proxy that decodes it sees no dot segment. A value that is not valid
 * percent-encoding is checked as written.
 */
function percentDecoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** QE1's read-path rule for one path parameter, then its encoding. The server counts the 255 in characters, as this does. */
function segmentOf(value: unknown): string {
  if (
    typeof value !== "string" ||
    value === "" ||
    [...value].length > MAX_NAME_LENGTH ||
    escapesItsSegment(value) ||
    escapesItsSegment(percentDecoded(value))
  ) {
    refuse(INVALID_NAME);
  }
  try {
    return encodeURIComponent(value);
  } catch {
    // A lone surrogate: text no URL can carry.
    refuse(MALFORMED_NAME);
  }
}

function pathOf(route: Route, request: QdrantRequest): string {
  for (const name of Object.keys(request.params)) {
    if (!route.parameters.has(name))
      refuse("The request names a path parameter its route does not declare, so nothing was sent.");
  }
  const segments = route.segments.map((segment) =>
    "literal" in segment
      ? segment.literal
      : segmentOf(Object.hasOwn(request.params, segment.parameter) ? request.params[segment.parameter] : undefined),
  );
  return `/${segments.join("/")}`;
}

function queryOf(route: Route, request: QdrantRequest): URLSearchParams | undefined {
  const entries = Object.entries(request.query);
  if (entries.length === 0) return undefined;
  const params = new URLSearchParams();
  for (const [key, value] of entries) {
    if (!route.query.has(key))
      refuse("The request carries a query key its route does not declare, so nothing was sent.");
    if (typeof value !== "string") refuse("The request carries a query value that is not text, so nothing was sent.");
    params.set(key, value);
  }
  return params;
}

/** The read-only proof's two requests, each with its method, path and body fixed; the collection is the one variable. */
function probeRequest(probe: QdrantProbe): { readonly path: string; readonly body: string } {
  switch (probe.kind) {
    case "empty-alias-update":
      return { path: "/collections/aliases", body: '{"actions":[]}' };
    case "empty-point-delete":
      return { path: `/collections/${segmentOf(probe.collection)}/points/delete`, body: '{"points":[]}' };
    default:
      return refuse("The request names a probe this client does not send, so nothing was sent.");
  }
}

export function createRestQdrantClient(
  options: QdrantConnectionOptions,
  routes: QdrantRouteTemplates,
  socketEgress: SocketEgress | undefined,
  createTransport: QdrantTransportFactory = createTextTransport,
): QdrantClient {
  const table = compileRoutes(routes);
  const egress = requireEgress(socketEgress);
  const transport = createTransport({
    origin: options.origin,
    tls: options.tls,
    maxSockets: options.maxSockets,
    headers: options.headers,
    lookup: (host) => egressLookup(egress, host),
    failures: QDRANT_FAILURES,
    // A connect that never completes names the host, the port and the seconds waited, as a connection failure.
    reportsUnreachable: true,
  });
  const answered = async (
    method: "GET" | "POST",
    url: string,
    body: string | undefined,
    signal: AbortSignal,
  ): Promise<QdrantAnswer> => {
    const answer = await transport.request({
      method,
      url,
      ...(body === undefined ? {} : { body }),
      signal,
      maxResponseBytes: options.responseCapBytes,
    });
    return {
      status: answer.status,
      contentType: answer.contentType,
      retryAfter: answer.retryAfter,
      text: answer.text,
    };
  };
  return {
    async send(request: QdrantRequest, signal: AbortSignal): Promise<QdrantAnswer> {
      const route = table.get(request.op as QdrantOp);
      if (route === undefined) refuse("The request names an operation this client does not send, so nothing was sent.");
      if (route.method === "GET" && request.body !== undefined) {
        refuse("The request gives a body to a route that takes none, so nothing was sent.");
      }
      if (request.body !== undefined && typeof request.body !== "string") {
        refuse("The request gives a body that is not JSON text, so nothing was sent.");
      }
      const url = endpointUrl(options.origin, pathOf(route, request), configError, queryOf(route, request));
      return answered(route.method, url, request.body, signal);
    },
    async probe(probe: QdrantProbe, signal: AbortSignal): Promise<QdrantAnswer> {
      const { path, body } = probeRequest(probe);
      return answered("POST", endpointUrl(options.origin, path, configError), body, signal);
    },
    close(): void {
      transport.close();
    },
  };
}
