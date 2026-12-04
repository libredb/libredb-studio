/**
 * A Trino coordinator stand-in on a real loopback socket, for the tests of the client protocol transport
 * (src/http-transport.ts).
 *
 * The package's transport dials with the SDK's text transport, which never reads `fetch`, so a replaced `fetch` (what
 * Studio's legacy suite used) cannot stand in for the coordinator: every request here reaches a node:http listener
 * over a socket. The listener hands each request to a fetch-shaped handler, `(url, init) => Response`, and writes the
 * `Response` it answers back as the coordinator would write it: its status, its headers (the `X-Trino-*` response
 * headers a test sets among them) and its body, a stream's chunks written as the socket drains and the stream cancelled
 * when the client destroys the socket. So the route functions of the legacy suite answer unchanged; the URL a handler
 * is handed is rebuilt from the request's own Host header and path. A handler that throws, or whose promise rejects,
 * has its socket destroyed, which the client reads as a connection that failed before a complete answer.
 */
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** One request as a fetch-shaped handler is handed it: the method, the headers lower-cased, and the body as text. */
export interface ReceivedInit {
  readonly method: string;
  readonly headers: Record<string, string>;
  /** Undefined for a request that carried no body. */
  readonly body: string | undefined;
}

/** Answers one request, as a replaced `fetch` would have. */
export type FetchHandler = (url: string, init: ReceivedInit) => Response | Promise<Response>;

/** A listener handing every request to a fetch-shaped handler. */
export interface FetchHandlerServer {
  readonly port: number;
  close(): Promise<void>;
}

/** The headers of a request, each name lower-cased as node:http reads it, a repeated one joined with ", ". */
function headersOf(request: IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (value !== undefined) headers[name] = Array.isArray(value) ? value.join(", ") : value;
  }
  return headers;
}

/** Writes `answer` back: the head, then the body chunk by chunk as the socket drains, cancelled once the socket closes. */
async function writeBack(answer: Response, response: ServerResponse): Promise<void> {
  const headers: Record<string, string> = {};
  answer.headers.forEach((value, name) => {
    headers[name] = value;
  });
  response.writeHead(answer.status, headers);
  if (answer.body === null) {
    response.end();
    return;
  }
  const reader = answer.body.getReader();
  const closed = once(response, "close");
  response.once("close", () => {
    // The client destroyed the socket (or the answer ended): a stream still open is cancelled, as a fetch body is when
    // its reader stops. Settled already, its cancel resolves at once.
    void reader.cancel();
  });
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one chunk at a time, written as the socket drains.
    const { done, value } = await reader.read();
    if (done || response.destroyed) break;
    // oxlint-disable-next-line no-await-in-loop -- the next chunk waits for the socket to drain or close.
    if (!response.write(value)) await Promise.race([once(response, "drain"), closed]);
  }
  if (!response.destroyed) response.end();
}

/**
 * Starts a listener on `host` (127.0.0.1 unless a test asks for the IPv6 loopback), on a port the system picks, that
 * hands every request to `handler`.
 */
export async function fetchHandlerServer(
  handler: FetchHandler,
  host: "127.0.0.1" | "::1" = "127.0.0.1",
): Promise<FetchHandlerServer> {
  const listener: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const init: ReceivedInit = {
        method: request.method ?? "",
        headers: headersOf(request),
        body: chunks.length === 0 ? undefined : Buffer.concat(chunks).toString("utf8"),
      };
      const url = `http://${request.headers.host ?? ""}${request.url ?? "/"}`;
      Promise.resolve()
        .then(() => handler(url, init))
        .then((answer) => writeBack(answer, response))
        .catch(() => {
          // A handler that threw stands in for a connection that failed: the socket goes without an answer.
          response.socket?.destroy();
        });
    });
  });
  await new Promise<void>((resolve) => listener.listen(0, host, resolve));
  return {
    port: (listener.address() as AddressInfo).port,
    close: async () => {
      listener.closeAllConnections();
      await new Promise<void>((resolve) => listener.close(() => resolve()));
    },
  };
}

/** A port nothing listens on: a listener opened, read and closed. */
export async function closedPort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const free = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return free;
}
