/**
 * A stub Firestore emulator for e2e/firestore-provider.spec.ts: plain HTTP on a fixed loopback port, the port the
 * Firestore server's FIRESTORE_EMULATOR_HOST names, answering every request from the browse and console captures of
 * the Firestore provider package's tests/fixtures/firestore/1.22.0/, read as data: core imports no provider package, so
 * the captures are read by file from the working directory, the repository root Playwright runs from. A request finds
 * its answer on the emulator lane as the package's replay matches one: the method, the path with its query pairs
 * sorted by name and then by value, and a POST's body; a key recorded more than once answers in recorded order and
 * then repeats its last answer. A request nobody recorded answers a `text/plain` 404 and is kept in `unrecorded`, so
 * the spec can say which read the capture plan still lacks; a request without the literal `Bearer owner` is kept in
 * `unauthorized`; every request is kept in `requests`.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";

/** The members of one recorded exchange the stub reads. */
interface RecordedExchange {
  readonly lane: string;
  readonly request: { readonly method: string; readonly path: string; readonly body?: string };
  readonly response: {
    readonly status: number;
    readonly contentType: string | null;
    readonly retryAfter: string | null;
    readonly text: string;
  };
}

type RecordedAnswer = RecordedExchange["response"];

/** The answer to a request nobody recorded, as the package's replay answers it. */
const UNRECORDED_ANSWER: RecordedAnswer = Object.freeze({
  status: 404,
  contentType: "text/plain; charset=utf-8",
  retryAfter: null,
  text: "404 page not found\n",
});

/** The path with its query pairs sorted by name, then by value. */
function sortedPath(requestPath: string): string {
  const at = requestPath.indexOf("?");
  if (at === -1) return requestPath;
  const pairs = [...new URLSearchParams(requestPath.slice(at + 1))].sort(([a, x], [b, y]) =>
    a === b ? (x < y ? -1 : x > y ? 1 : 0) : a < b ? -1 : 1,
  );
  return `${requestPath.slice(0, at)}?${new URLSearchParams(pairs).toString()}`;
}

/** An emulator request's place in the captures: the method, the sorted path, and a POST's body. */
function emulatorKey(request: RecordedExchange["request"]): string {
  const line = `emulator ${request.method} ${sortedPath(request.path)}`;
  return request.method === "POST" && request.body !== undefined ? `${line} ${request.body}` : line;
}

export const FIRESTORE_STUB_PORT = Number(process.env.E2E_FIRESTORE_STUB_PORT ?? 3014);
const CAPTURES = path.join(process.cwd(), "packages/provider-firestore/tests/fixtures/firestore/1.22.0");

export interface FirestoreStub {
  readonly port: number;
  readonly requests: string[];
  readonly unrecorded: string[];
  readonly unauthorized: string[];
  close(): Promise<void>;
}

export async function startFirestoreStub(port = FIRESTORE_STUB_PORT): Promise<FirestoreStub> {
  const exchanges = ["browse", "console"].flatMap(
    (scenario) =>
      (
        JSON.parse(readFileSync(path.join(CAPTURES, `${scenario}.json`), "utf8")) as {
          readonly exchanges: readonly RecordedExchange[];
        }
      ).exchanges,
  );
  const queues = new Map<string, RecordedAnswer[]>();
  for (const exchange of exchanges) {
    if (exchange.lane !== "emulator") continue;
    const key = emulatorKey(exchange.request);
    queues.set(key, [...(queues.get(key) ?? []), exchange.response]);
  }
  const served = new Map<string, number>();
  const requests: string[] = [];
  const unrecorded: string[] = [];
  const unauthorized: string[] = [];
  const server: Server = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      const method = incoming.method === "POST" ? "POST" : "GET";
      const pathAndQuery = incoming.url ?? "/";
      const body = chunks.length === 0 ? undefined : Buffer.concat(chunks).toString("utf8");
      requests.push(`${method} ${pathAndQuery}`);
      if (incoming.method !== "GET" && incoming.method !== "POST")
        unrecorded.push(`${incoming.method} ${pathAndQuery}`);
      if (incoming.headers.authorization !== "Bearer owner") unauthorized.push(`${method} ${pathAndQuery}`);
      const request = { method, path: pathAndQuery, ...(body === undefined ? {} : { body }) } as const;
      const key = emulatorKey(request);
      const queue = queues.get(key);
      let replayed = UNRECORDED_ANSWER;
      if (queue === undefined) unrecorded.push(key);
      else {
        const index = served.get(key) ?? 0;
        served.set(key, index + 1);
        replayed = queue[Math.min(index, queue.length - 1)];
      }
      outgoing.writeHead(replayed.status, {
        "content-type": replayed.contentType ?? "application/json",
        ...(replayed.retryAfter === null ? {} : { "retry-after": replayed.retryAfter }),
      });
      outgoing.end(replayed.text);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  return {
    port,
    requests,
    unrecorded,
    unauthorized,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
