/**
 * A stub RabbitMQ management API for e2e/rabbitmq-provider.spec.ts: plain HTTP on a loopback port the system picks,
 * answering every GET from the 4.3.6 capture `session-studio-reader` of the RabbitMQ provider package's
 * tests/fixtures/, read as data: core imports no provider package, so the capture is read by file from the working
 * directory, the repository root Playwright runs from. A GET finds its answer by the exchange's recorded `path` and
 * `query`, the query being the request's pairs decoded, sorted and joined by "&" as the capture states it. A request
 * nobody recorded answers a `text/plain` 404 and is kept in `unrecorded`, so a failing spec can say which read the
 * capture plan lacks; every request is kept in `requests`. The stub opens no AMQP listener: stream reads in the
 * browser are the manual live pass.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

/** The members of one recorded exchange the stub reads. */
interface RecordedExchange {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly status: number;
  readonly contentType: string | null;
  readonly body: string;
}

/** A GET's place in the capture: its path as sent, and its query's pairs decoded, sorted and joined by "&". */
function placeOf(requestPath: string, query: string): string {
  return `${requestPath}?${query}`;
}

export interface RabbitMQStub {
  readonly port: number;
  readonly requests: string[];
  readonly unrecorded: string[];
  close(): Promise<void>;
}

export async function startRabbitMQStub(): Promise<RabbitMQStub> {
  const capture = JSON.parse(
    readFileSync(
      path.join(process.cwd(), "packages/provider-rabbitmq/tests/fixtures/4.3.6/management/session-studio-reader.json"),
      "utf8",
    ),
  ) as { readonly exchanges: readonly RecordedExchange[] };
  const answers = new Map(
    capture.exchanges
      .filter((exchange) => exchange.method === "GET")
      .map((exchange) => [placeOf(exchange.path, exchange.query), exchange]),
  );
  const requests: string[] = [];
  const unrecorded: string[] = [];
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const query = [...url.searchParams]
      .map(([name, value]) => `${name}=${value}`)
      .sort()
      .join("&");
    const key = `${request.method ?? "?"} ${url.pathname}${query === "" ? "" : `?${query}`}`;
    requests.push(key);
    const answer = request.method === "GET" ? answers.get(placeOf(url.pathname, query)) : undefined;
    if (!answer) {
      unrecorded.push(key);
      response.writeHead(404, { "content-type": "text/plain" }).end("not recorded");
      return;
    }
    response.writeHead(answer.status, { "content-type": answer.contentType ?? "application/json" }).end(answer.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    unrecorded,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
