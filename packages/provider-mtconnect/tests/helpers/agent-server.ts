/**
 * A loopback MTConnect agent for the package's tests: a node:http server, or a node:https one with the TLS material a
 * test hands, that answers each request line from the answers the test gives, keyed by the request's path and query
 * as the agent sees them, and records every request line it was asked, so a case can assert what never reached it.
 *
 * A request no answer names is answered 599 with a plain-text body: not 404, which is an answer the provider reads,
 * since a missing capture is a defect of the test rather than of the provider, so it has to look different.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";

/** One answer: an XML text served 200, or a handler of its own. */
export type AgentAnswer = string | ((request: IncomingMessage, response: ServerResponse) => void);

export interface AgentServer {
  /** Every request line the server was asked, in order, as `request.url`. */
  readonly seen: string[];
  readonly port: () => number;
  stop(): Promise<void>;
}

/** Starts a server on 127.0.0.1 answering `answers`; with `tls`, over https. */
export async function startAgentServer(
  answers: (line: string) => AgentAnswer | undefined,
  tls?: { readonly cert: string; readonly key: string },
): Promise<AgentServer> {
  const seen: string[] = [];
  const handle = (request: IncomingMessage, response: ServerResponse): void => {
    const line = request.url ?? "";
    seen.push(line);
    const answer = answers(line);
    if (answer === undefined) {
      response.writeHead(599, { "content-type": "text/plain" });
      response.end(`no capture for ${line}`);
      return;
    }
    if (typeof answer === "function") {
      answer(request, response);
      return;
    }
    response.writeHead(200, { "content-type": "application/xml" });
    response.end(answer);
  };
  const server: Server = tls === undefined ? createServer(handle) : createHttpsServer(tls, handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    seen,
    port: () => port,
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
