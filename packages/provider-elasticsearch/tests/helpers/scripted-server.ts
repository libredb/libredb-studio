/**
 * A scripted search cluster on a real loopback socket, for the package's tests.
 *
 * The package dials with the SDK's text transport, which never reads `globalThis.fetch`, so a replaced `fetch` (what
 * Studio's legacy suites installed) cannot stand in for the cluster: every request here reaches a node:http (or
 * node:https) listener on 127.0.0.1 over a socket. A test's `route` answers each request; until a test replaces it, the
 * listener answers 404 with an empty object. A test builds the transport with a lookup that answers 127.0.0.1 for every
 * name (tests/helpers/egress.ts), so a request to a name no resolver knows reaches the listener and the URL recorded
 * keeps the name the transport dialled.
 *
 * Every request is recorded as the transport sent it, before `route` is asked for its answer: its method, its URL
 * rebuilt from the Host header the transport wrote and the request target, its headers and its body.
 */
import {
  createServer as createHttpServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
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

/**
 * A canned answer: a status and a JSON payload or a text, or a writer that takes the response over, or `"hold"` for a
 * request the listener never answers (its socket stays open until the transport ends it or the listener closes).
 */
export type ScriptedAnswer =
  | {
      readonly status?: number;
      /** Serialised with JSON.stringify under `application/json`. */
      readonly json?: unknown;
      /** Written as it is, under the content type `headers` states or `application/json`. */
      readonly text?: string;
      readonly headers?: Readonly<Record<string, string>>;
    }
  | { readonly write: (response: ServerResponse) => void }
  | "hold";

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
  close(): Promise<void>;
}

function writeAnswer(response: ServerResponse, answer: ScriptedAnswer): void {
  if (answer === "hold") return;
  if ("write" in answer) {
    answer.write(response);
    return;
  }
  const text = answer.json === undefined ? (answer.text ?? "") : JSON.stringify(answer.json);
  response.writeHead(answer.status ?? 200, { "content-type": "application/json", ...answer.headers });
  response.end(text);
}

/**
 * Starts a listener on 127.0.0.1 on a port the system picks, plain HTTP or, given `tls`, HTTPS with that certificate,
 * answering 404 with an empty object until a test replaces `route`.
 */
export async function startScriptedServer(
  options: { readonly tls?: { readonly cert: string; readonly key: string } } = {},
): Promise<ScriptedServer> {
  const scheme = options.tls === undefined ? "http" : "https";
  const onRequest = (request: IncomingMessage, response: ServerResponse): void => {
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
    close: async () => {
      listener.closeAllConnections();
      await new Promise<void>((resolve) => listener.close(() => resolve()));
    },
  };
  return server;
}
