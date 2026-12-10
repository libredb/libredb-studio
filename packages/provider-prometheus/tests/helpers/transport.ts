/**
 * A recording stand-in for the SDK's text transport, built by the factory the record takes as its `createTransport`
 * seam (`send.ts`'s `TransportFactory`), so a test of the record sees every request the session's sender would have
 * put on the wire and answers it from memory: no socket, no global replaced and no `mock.module()`.
 *
 * Every request is recorded as the legacy provider's tests recorded what left the process: its method, origin, path,
 * URL parameters, form body, response byte cap and signal, beside the connection headers the transport was built with.
 * An answer is the status, content type and body a server sent (`InboundResponse`), and a failure is built by the
 * failure factory the record built the transport with (`fail`), so it is born as the package's own class in the
 * legacy sender's categories, exactly as the SDK's transport would build it. A request whose signal is already aborted,
 * or aborts while it is held, fails as the SDK's transport fails it: a timer's `TimeoutError` reason is the deadline,
 * any other reason a cancel.
 */
import type {
  TextRequest,
  TextResponse,
  TextTransport,
  TextTransportOptions,
  TransportFailureKind,
} from "@libredb/provider-sdk/net";
import type { InboundResponse, TransportFactory } from "../../src/send";

/** One request as it reached the transport. */
export interface SentRequest {
  readonly method: string;
  /** The origin of the URL the request was sent to. */
  readonly origin: string;
  readonly pathname: string;
  /** The URL's own parameters: where every read that is not a query carries them. */
  readonly search: URLSearchParams;
  /** The URL's query text as written, "" for none. */
  readonly searchText: string;
  /** The form body a query carries; null on a request with none. */
  readonly form: URLSearchParams | null;
  /** The connection headers the transport was built with, which every request of the session carries. */
  readonly headers: Readonly<Record<string, string>>;
  /** The most bytes its answer may hold, which the SDK's transport enforces as the body streams. */
  readonly maxBytes: number;
  readonly signal: AbortSignal;
}

/** What a test answers one request with: the request as recorded, and the failure factory of its transport. */
export interface Asked {
  readonly request: SentRequest;
  /** A failure of `kind`, built by the record's own failure factory, as the SDK's transport builds one. */
  fail(kind: TransportFailureKind, message: string): Error;
}

export type Answer = (asked: Asked) => InboundResponse | Promise<InboundResponse>;

export interface RecordingTransport {
  readonly factory: TransportFactory;
  /** Every request, in order, across every transport the factory built. */
  readonly sent: SentRequest[];
  /** The options of every transport the factory built: one per session. */
  readonly built: TextTransportOptions[];
  /** How many transports were closed. */
  closed(): number;
  /** Replaces how every later request is answered. */
  answerWith(answer: Answer): void;
}

/** The failure a signal aborted with, as the SDK's transport reads it: the reason's name, never the runtime's error. */
function abortFailure(signal: AbortSignal, fail: Asked["fail"]): Error {
  const reason = signal.reason as { readonly name?: unknown } | undefined;
  return reason?.name === "TimeoutError"
    ? fail("timeout", "The request did not finish within its time limit")
    : fail("aborted", "The request was aborted");
}

function record(request: TextRequest, options: TextTransportOptions): SentRequest {
  const url = new URL(request.url);
  return {
    method: request.method,
    origin: url.origin,
    pathname: url.pathname,
    search: url.searchParams,
    searchText: url.search,
    form: request.form === undefined ? null : new URLSearchParams(request.form),
    headers: options.headers,
    maxBytes: request.maxResponseBytes,
    signal: request.signal,
  };
}

/** A recording transport answering every request with `answer`, until `answerWith` replaces it. */
export function recordingTransport(answer: Answer): RecordingTransport {
  const sent: SentRequest[] = [];
  const built: TextTransportOptions[] = [];
  let closed = 0;
  let current = answer;
  const factory: TransportFactory = (options): TextTransport => {
    built.push(options);
    const fail = (kind: TransportFailureKind, message: string): Error => options.failures.failure(kind, message);
    return {
      async request(request: TextRequest): Promise<TextResponse> {
        const seen = record(request, options);
        const signal = seen.signal;
        if (signal.aborted) throw abortFailure(signal, fail);
        sent.push(seen);
        const answered = await Promise.race([
          Promise.resolve(current({ request: seen, fail })),
          new Promise<never>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(abortFailure(signal, fail)), { once: true });
          }),
        ]);
        return { status: answered.status, contentType: answered.contentType, retryAfter: null, text: answered.body };
      },
      close() {
        closed += 1;
      },
    };
  };
  return {
    factory,
    sent,
    built,
    closed: () => closed,
    answerWith(next) {
      current = next;
    },
  };
}
