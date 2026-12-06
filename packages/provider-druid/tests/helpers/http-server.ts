/**
 * A Druid stand-in on a real loopback socket, for the tests of the request that carries a statement over Druid's SQL
 * endpoint (src/http-transport.ts).
 *
 * The package's request dials with the SDK's text transport, which never reads `fetch`, so a replaced `fetch` (what
 * Studio's legacy suite used) cannot stand in for the server: every request here reaches a node:http listener on
 * 127.0.0.1 over a socket. ClickHouse's package helper of the same name, adapted to the legacy suite's routes:
 * `fetchHandlerServer(route)` hands each request to a fetch-shaped `route(url, init)` and writes the `Response` it
 * returns, its body streamed chunk by chunk as the route's stream yields it, so the legacy suite's route functions
 * answer unchanged. A route that never settles holds the socket, as a server that never answers; a route that throws or
 * rejects, or whose body stream errors, destroys the socket where the answer had got to, as a server that failed.
 *
 * Every request the listener received is recorded in the shape the legacy suite recorded a `fetch` call in: the URL
 * dialled and an init of the method, the headers as received (lower-case, node:http's own) and the body, which is
 * undefined when the request carried none.
 */
import { lookup as dnsLookup } from "node:dns";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo, LookupFunction } from "node:net";
import type { LookupSource } from "@libredb/provider-sdk/net";

/** One request a listener received, in the shape a recorded `fetch` call had. */
export interface ReceivedRequest {
  /** The URL dialled: `http://127.0.0.1:<port>` and the request's path and query. */
  readonly url: string;
  readonly init: {
    readonly method: string;
    /** As received, every name lower-case. */
    readonly headers: Readonly<Record<string, string>>;
    /** The body as UTF-8 text; undefined when the request carried none. */
    readonly body: string | undefined;
  };
}

/** A listener on 127.0.0.1. */
export interface HttpServer {
  readonly port: number;
  readonly received: ReceivedRequest[];
  /** Resolves with the request whose body holds `match`, when the listener receives one. */
  arrival(match: string): Promise<ReceivedRequest>;
  close(): Promise<void>;
}

/** The fetch-shaped answer of one request: the route the legacy suite replaced `fetch` with. */
export type FetchRoute = (url: string, init: ReceivedRequest["init"]) => Response | Promise<Response>;

/** The headers node:http received, each a single string: a repeated one joined with ", ". */
function headersOf(request: IncomingMessage): Record<string, string> {
  return Object.fromEntries(
    Object.entries(request.headers).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, Array.isArray(value) ? value.join(", ") : value]],
    ),
  );
}

/** A listener on a port the system picks, handing each whole request to `answer`. */
async function listen(
  answer: (received: ReceivedRequest, response: ServerResponse, held: Set<ServerResponse>) => void,
): Promise<HttpServer> {
  const held = new Set<ServerResponse>();
  const waiting: { match: string; resolve: (request: ReceivedRequest) => void }[] = [];
  const received: ReceivedRequest[] = [];
  let port = 0;
  const listener: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const one: ReceivedRequest = {
        url: `http://127.0.0.1:${port}${request.url ?? "/"}`,
        init: { method: request.method ?? "", headers: headersOf(request), body: body === "" ? undefined : body },
      };
      received.push(one);
      for (const wait of waiting.filter((entry) => body.includes(entry.match))) {
        waiting.splice(waiting.indexOf(wait), 1);
        wait.resolve(one);
      }
      answer(one, response, held);
    });
  });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  port = (listener.address() as AddressInfo).port;
  return {
    port,
    received,
    arrival: (match) => new Promise((resolve) => waiting.push({ match, resolve })),
    close: async () => {
      for (const response of held) response.socket?.destroy();
      listener.closeAllConnections();
      await new Promise<void>((resolve) => listener.close(() => resolve()));
    },
  };
}

/** Writes `answer` to `response`: its status and headers, then its body chunk by chunk as its stream yields them. */
async function writeAnswer(answer: Response, response: ServerResponse): Promise<void> {
  response.writeHead(answer.status, Object.fromEntries(answer.headers.entries()));
  if (answer.body === null) {
    response.end();
    return;
  }
  const reader = answer.body.getReader();
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- a stream is written one chunk after the other, as it yields them.
    const { done, value } = await reader.read();
    if (done) break;
    // The socket gone (the client stopped reading) ends the copy, and cancels the route's stream.
    if (response.destroyed) {
      // oxlint-disable-next-line no-await-in-loop -- the copy ends here: the cancel is awaited once, then it returns.
      await reader.cancel();
      return;
    }
    response.write(value);
  }
  response.end();
}

/**
 * Starts a listener that hands each request to `route`, the fetch-shaped answer the legacy suite replaced `fetch` with,
 * and writes the `Response` it returns.
 */
export async function fetchHandlerServer(route: FetchRoute): Promise<HttpServer> {
  return await listen((received, response, held) => {
    held.add(response);
    Promise.resolve()
      .then(() => route(received.url, received.init))
      .then((answer) => writeAnswer(answer, response))
      .then(
        () => held.delete(response),
        () => response.socket?.destroy(),
      );
  });
}

/** A port nothing listens on: a listener opened, read and closed. */
export async function closedPort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const free = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return free;
}

/** A stand-in for the egress service's lookup: the runtime's own, for a test that dials the loopback listener. */
export const LOOPBACK_LOOKUP: LookupSource = () => dnsLookup as unknown as LookupFunction;
