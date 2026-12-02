/**
 * A transport stand-in for the record's `createTransport` seam: it records every request whole, and the options the
 * record built the transport with, and answers each request from the answers a test gives, keyed by the request's
 * path and query as the agent would see them. A failure is built through the failure factory the record handed the
 * transport, as the SDK's text transport builds every failure, so it is born as the package's own class.
 *
 * An answer for a request the stand-in holds none for throws a plain Error naming it: a defect of the test, never an
 * answer the provider reads.
 */
import type { TextRequest, TextResponse, TextTransport, TextTransportOptions } from "@libredb/provider-sdk/net";
import type { MtcTransportFactory } from "../../src/provider";

/** One answer: an XML text answered 200, or a function of the request and the transport's failure factory. */
export type StandInAnswer =
  | string
  | ((request: TextRequest, failures: TextTransportOptions["failures"]) => Promise<TextResponse>);

export interface StandIn {
  /** The seam the record is built over. */
  readonly createTransport: MtcTransportFactory;
  /** Every request, in order. */
  readonly recorded: TextRequest[];
  /** The options of every transport the record built, in order. */
  readonly built: TextTransportOptions[];
  /** Whether each built transport was closed, in order. */
  readonly closed: boolean[];
  /** The answers, which a test may change between reads. */
  answers: Readonly<Record<string, StandInAnswer>>;
  /** The request lines the stand-in saw, as `METHOD path?query`. */
  lines(): string[];
}

/** A stand-in answering `answers`, recording into `recorded` where a test hands its own list. */
export function standIn(answers: Readonly<Record<string, StandInAnswer>>, recorded: TextRequest[] = []): StandIn {
  const built: TextTransportOptions[] = [];
  const closed: boolean[] = [];
  const stand: StandIn = {
    recorded,
    built,
    closed,
    answers,
    lines: () =>
      recorded.map((request) => {
        const url = new URL(request.url);
        return `${request.method} ${url.pathname}${url.search}`;
      }),
    createTransport: (options) => {
      built.push(options);
      const index = closed.push(false) - 1;
      const transport: TextTransport = {
        async request(request) {
          recorded.push(request);
          const url = new URL(request.url);
          const answer = stand.answers[`${url.pathname}${url.search}`];
          if (answer === undefined) throw new Error(`the stand-in holds no answer for ${url.pathname}${url.search}`);
          if (typeof answer === "function") return answer(request, options.failures);
          return { status: 200, contentType: "application/xml", retryAfter: null, text: answer };
        },
        close() {
          closed[index] = true;
        },
      };
      return transport;
    },
  };
  return stand;
}
