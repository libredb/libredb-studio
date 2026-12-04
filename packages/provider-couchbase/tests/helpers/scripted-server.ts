/**
 * A scripted Couchbase cluster on a real loopback socket, for the package's tests.
 *
 * The package dials with the SDK's text transport, which never reads `globalThis.fetch`, so a replaced `fetch` (what
 * Studio's legacy suite installed, its `installFetch`) cannot stand in for the cluster: every request here reaches a
 * node:http (or node:https) listener on 127.0.0.1 over a socket. The listener routes as `installFetch` did, by the
 * request's path: a test's `route` answers each request, and the default route answers the management API's
 * `/pools/default/nodeServices` with one node advertising this listener's own port for the management and query
 * services, so the query origin the transport discovers is this listener again, under the node's hostname. A test
 * builds the transport with a lookup that answers 127.0.0.1 for every name (tests/helpers/egress.ts), so a node's
 * hostname reaches the listener and the URL recorded keeps the name the transport dialled.
 *
 * Every request is recorded as the transport sent it: its method, its URL rebuilt from the Host header the transport
 * wrote and the request target, its headers and its body.
 */
import {
  createServer as createHttpServer,
  type IncomingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";

/** One request the listener received. */
export interface ScriptedRequest {
  readonly method: string;
  /** The URL as the transport addressed it: the scheme, the Host header it wrote and the request target. */
  readonly url: string;
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

/** A canned answer: a status and a JSON payload or a text, or a writer that takes the response over. */
export type ScriptedAnswer =
  | {
      readonly status?: number;
      /** Serialised with JSON.stringify under `application/json`. */
      readonly json?: unknown;
      /** Written as it is, under the content type `headers` states or `text/plain`. */
      readonly text?: string;
      readonly headers?: Readonly<Record<string, string>>;
    }
  | { readonly write: (response: ServerResponse) => void };

export interface ScriptedServer {
  readonly port: number;
  /** `http` or `https`, as the listener was started. */
  readonly scheme: "http" | "https";
  /** Every request received, in order. */
  readonly requests: ScriptedRequest[];
  /** Answers each request; replaced by a test to script another cluster. */
  route: (request: ScriptedRequest) => ScriptedAnswer;
  /** The URL of each request received, in order. */
  urls(): string[];
  /** The parsed body of each `POST /query/service` received, in order. */
  queryBodies(): Record<string, unknown>[];
  /** The nodeServices payload of one node named `hostname` advertising this listener's port for every service. */
  nodeServices(hostname?: string): unknown;
  close(): Promise<void>;
}

/** The management path the transport discovers the query service on. */
export const NODE_SERVICES_PATH = "/pools/default/nodeServices";
/** The query service's path. */
export const QUERY_PATH = "/query/service";
/** The hostname the default nodeServices answer gives its one node. */
const NODE_HOSTNAME = "node1.local";

/** A statement's answer as the query service writes it, one row, overridable member by member. */
export function successPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    requestID: "0e0e0e",
    signature: { id: "string", city: "string" },
    results: [{ id: "hotel::1", city: "Bursa" }],
    status: "success",
    metrics: { elapsedTime: "2.5ms", executionTime: "1.234ms", resultCount: 1, mutationCount: 0 },
    ...overrides,
  };
}

/** The default route: nodeServices advertises this listener, a statement answers `successPayload()`, anything else 404. */
function defaultRoute(server: Pick<ScriptedServer, "nodeServices">): (request: ScriptedRequest) => ScriptedAnswer {
  return (request) => {
    if (request.path === NODE_SERVICES_PATH) return { json: server.nodeServices() };
    if (request.path === QUERY_PATH) return { json: successPayload() };
    return { status: 404, json: {} };
  };
}

function writeAnswer(response: ServerResponse, answer: ScriptedAnswer): void {
  if ("write" in answer) {
    answer.write(response);
    return;
  }
  const text = answer.json === undefined ? (answer.text ?? "") : JSON.stringify(answer.json);
  const contentType = answer.json === undefined ? "text/plain" : "application/json";
  response.writeHead(answer.status ?? 200, { "content-type": contentType, ...answer.headers });
  response.end(text);
}

/**
 * Starts a listener on 127.0.0.1 on a port the system picks, plain HTTP or, given `tls`, HTTPS with that certificate,
 * answering with the default route until a test replaces `route`.
 */
export async function startScriptedServer(
  options: { readonly tls?: { readonly cert: string; readonly key: string } } = {},
): Promise<ScriptedServer> {
  const scheme = options.tls === undefined ? "http" : "https";
  const onRequest = (request: import("node:http").IncomingMessage, response: ServerResponse): void => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const target = request.url ?? "/";
      const received: ScriptedRequest = {
        method: request.method ?? "",
        url: `${scheme}://${request.headers.host ?? ""}${target}`,
        path: new URL(target, "http://listener").pathname,
        headers: request.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      server.requests.push(received);
      writeAnswer(response, server.route(received));
    });
  };
  const listener: Server =
    options.tls === undefined
      ? createHttpServer(onRequest)
      : (createHttpsServer({ cert: options.tls.cert, key: options.tls.key }, onRequest) as unknown as Server);
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const port = (listener.address() as AddressInfo).port;
  const server: ScriptedServer = {
    port,
    scheme,
    requests: [],
    route: () => ({ status: 404, json: {} }),
    urls: () => server.requests.map((request) => request.url),
    queryBodies: () =>
      server.requests
        .filter((request) => request.path === QUERY_PATH)
        .map((request) => JSON.parse(request.body) as Record<string, unknown>),
    nodeServices: (hostname = NODE_HOSTNAME) => ({
      nodesExt: [{ hostname, services: { mgmt: port, mgmtSSL: port, n1ql: port, n1qlSSL: port } }],
    }),
    close: async () => {
      listener.closeAllConnections();
      await new Promise<void>((resolve) => listener.close(() => resolve()));
    },
  };
  server.route = defaultRoute(server);
  return server;
}

/** A port nothing listens on: a listener opened, read and closed. */
export async function closedPort(): Promise<number> {
  const probe = createHttpServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const free = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return free;
}
