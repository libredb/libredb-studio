/**
 * The `send` a Qdrant surface is handed, as a recording double (vector-family spec 3.13): every request is recorded
 * in order before it is answered, as `{ method: op, args: [collection, body] }` for `expectCalls`, and answered from
 * the recorded captures by default. A test that needs a failure or a slow answer passes its own `answer`.
 *
 * It stands in for what the record (`provider.ts`) builds around the client: no permit and no wording of failures
 * here, so the object and monitoring modules are tested for what they send and how they read the answers.
 *
 * `fakeClients` is the same recording one seam further out: a transport factory for the record, whose requests are
 * read back into the operations the REST client was sent.
 */
import type { TextRequest, TextResponse, TextTransport, TextTransportOptions } from "@libredb/provider-sdk/net";
import { QDRANT_OPS, type QdrantAnswer, type QdrantOp, type QdrantRequest, type QdrantSend } from "../../src/client";
import { QDRANT_ROUTE_TEMPLATES } from "../../src/provider";
import type { QdrantTransportFactory } from "../../src/rest-client";
import type { LoggedCall } from "./call-log";
import { recordedAnswer } from "./surface-fixtures";

export interface RecordingSend {
  readonly send: QdrantSend<QdrantOp>;
  readonly calls: LoggedCall[];
  /** The most requests that were in flight at once. */
  maxInFlight(): number;
}

export function recordingSend(
  answer: (request: QdrantRequest) => QdrantAnswer | Promise<QdrantAnswer> = recordedAnswer,
): RecordingSend {
  const calls: LoggedCall[] = [];
  let inFlight = 0;
  let most = 0;
  const send: QdrantSend<QdrantOp> = async (request) => {
    calls.push({ method: request.op, args: [request.params.collection_name ?? null, request.body ?? null] });
    inFlight += 1;
    most = Math.max(most, inFlight);
    try {
      return await answer(request);
    } finally {
      inFlight -= 1;
    }
  };
  return { send, calls, maxInFlight: () => most };
}

/** How a fake transport answers one request, read back as the request the REST client was sent. */
export type Answering = (request: QdrantRequest, signal: AbortSignal) => QdrantAnswer | Promise<QdrantAnswer>;

/**
 * The request the REST client was sent, read back from what it put on the wire by the route table: the one route of
 * the request's method whose template matches its path, a literal segment before a parameter, its parameters
 * percent-decoded, its query keys and its body. A line no route answers, such as the read-only proof's probes, throws
 * by name: the record's surfaces and console send none.
 */
function requestOf(sent: TextRequest): QdrantRequest {
  const url = new URL(sent.url);
  const segments = url.pathname.split("/").slice(1);
  const matches: { readonly op: QdrantOp; readonly params: Record<string, string> }[] = [];
  for (const op of QDRANT_OPS) {
    const route = QDRANT_ROUTE_TEMPLATES[op];
    const template = route.path.split("/").slice(1);
    if (route.method !== sent.method || template.length !== segments.length) continue;
    const params: Record<string, string> = {};
    const matched = template.every((part, index) => {
      const parameter = /^\{([a-z_]+)\}$/.exec(part)?.[1];
      if (parameter === undefined) return part === segments[index];
      params[parameter] = decodeURIComponent(segments[index] as string);
      return true;
    });
    if (matched) matches.push({ op, params });
  }
  matches.sort((a, b) => Object.keys(a.params).length - Object.keys(b.params).length);
  const found = matches[0];
  if (found === undefined) throw new Error(`no route answers ${sent.method} ${url.pathname}`);
  return {
    op: found.op,
    params: found.params,
    query: Object.fromEntries(url.searchParams),
    ...(sent.body === undefined ? {} : { body: sent.body }),
  };
}

export interface FakeClients {
  /** The transport factory the record is built with. */
  readonly factory: QdrantTransportFactory;
  /** The options each transport was built with, in order: one per session. */
  readonly built: TextTransportOptions[];
  /** Every request sent, as `recordingSend` records it: `{ method: op, args: [collection, body] }`. */
  readonly calls: LoggedCall[];
  /** How many transports were closed. */
  closed(): number;
  /** The most requests that were in flight at once. */
  maxInFlight(): number;
  /** Resolves once `count` requests have been sent, woken by each request, never by a timer. */
  sent(count: number): Promise<void>;
}

/**
 * A transport factory whose transports record every request, as the operation it names, and answer through
 * `answering`, the recorded server by default. It is the one seam `qdrantProviderImpl` takes, so every request still
 * passes the real REST client and its route table, and the record is tested for what it sends and how it words it.
 */
export function fakeClients(answering: Answering = recordedAnswer): FakeClients {
  const calls: LoggedCall[] = [];
  const built: TextTransportOptions[] = [];
  const waiters: { readonly count: number; readonly wake: () => void }[] = [];
  let closed = 0;
  let inFlight = 0;
  let most = 0;
  const factory: QdrantTransportFactory = (options): TextTransport => {
    built.push(options);
    return {
      async request(sent): Promise<TextResponse> {
        const request = requestOf(sent);
        calls.push({ method: request.op, args: [request.params.collection_name ?? null, request.body ?? null] });
        for (const waiter of waiters.filter(({ count }) => calls.length >= count)) {
          waiters.splice(waiters.indexOf(waiter), 1);
          waiter.wake();
        }
        inFlight += 1;
        most = Math.max(most, inFlight);
        try {
          return await answering(request, sent.signal ?? new AbortController().signal);
        } finally {
          inFlight -= 1;
        }
      },
      close() {
        closed += 1;
      },
    };
  };
  return {
    factory,
    built,
    calls,
    closed: () => closed,
    maxInFlight: () => most,
    sent: (count) =>
      calls.length >= count ? Promise.resolve() : new Promise<void>((wake) => waiters.push({ count, wake })),
  };
}
