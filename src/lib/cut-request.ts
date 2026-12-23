/**
 * Holds every request to Node.js's own rule for a client that left: its error is told to whoever listens, or to nobody.
 *
 * - Why it exists. When a connection closes under a request that is not answered yet, Node.js destroys the request with
 *   an ECONNRESET, and `IncomingMessage` emits that error only where somebody listens for it. A request that passed
 *   src/proxy.ts no longer does: Next.js copies the members of a plain Readable over it (`replaceRequestBody` in
 *   `next/dist/server/body-streams.js`), `_destroy` and the listeners among them.
 * - What it does. It reads the request starts the request drain reads (src/lib/shutdown-drain.ts), and as a connection
 *   closes, before Node.js destroys the requests that wait on it, it gives each one without an `error` listener a
 *   listener that does nothing. That is Node.js's own rule, no wider: a request somebody listens on is left alone, and
 *   every other uncaught exception still ends the process.
 * - What it does not see. A request that reached the server before the subscription, in the first milliseconds of a
 *   boot, as the drain does not either.
 * - Until when. tests/unit/lib/cut-request-runtimes.test.ts closes connections under Next.js's own code, with and
 *   without this, on every listed Node.js and on Bun. Its case without this fails once a Next.js release keeps the rule:
 *   this module can go then.
 */
import { nodeRequestStarts, REQUEST_START_CHANNEL, type RequestStarts } from "@/lib/shutdown-drain";

/** The part of a node:http request this uses. */
interface CutRequest {
  listenerCount(event: "error"): number;
  on(event: "error", listener: () => void): unknown;
}

interface RequestStart {
  readonly request: CutRequest;
  readonly response: { once(event: "finish", listener: () => void): unknown };
  readonly socket: { prependListener(event: "close", listener: () => void): unknown };
}

/** The request, the response and the socket a message names, or an Error naming the channel when one is not usable. */
function fieldsOf(message: unknown): RequestStart {
  const { request, response, socket } = (message ?? {}) as {
    [Name in keyof RequestStart]?: Partial<RequestStart[Name]>;
  };
  if (
    typeof request?.listenerCount !== "function" ||
    typeof request.on !== "function" ||
    typeof response?.once !== "function" ||
    typeof socket?.prependListener !== "function"
  ) {
    throw new Error(
      `A message on ${REQUEST_START_CHANNEL} has no request, response or socket with the events of a node:http one: the experimental channel changed in this Node.js or Bun release (src/lib/cut-request.ts)`,
    );
  }
  return { request, response, socket } as RequestStart;
}

/** Subscribes to the request starts at once, for as long as the process runs. */
export function guardCutRequests(starts: RequestStarts = nodeRequestStarts): void {
  // The requests not answered yet on each connection: a client may send several before the first answer.
  const waiting = new WeakMap<object, Set<CutRequest>>();
  starts((message) => {
    const { request, response, socket } = fieldsOf(message);
    let requests = waiting.get(socket);
    if (requests === undefined) {
      requests = new Set();
      waiting.set(socket, requests);
      const onThisConnection = requests;
      // Before the listener Node.js destroys the requests from, which it attached when the connection opened.
      socket.prependListener("close", () => {
        for (const cut of onThisConnection) if (cut.listenerCount("error") === 0) cut.on("error", () => {});
      });
    }
    requests.add(request);
    const answered = requests;
    // As Node.js counts them: an answer given up before it was sent closes too, and its request still waits.
    response.once("finish", () => answered.delete(request));
  });
}
