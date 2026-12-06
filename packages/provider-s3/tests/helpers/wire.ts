/**
 * Socket-free S3 transports and the capture format.
 *
 * `recordedS3Transport` answers each request with the next exchange of a capture written by the package's live harness
 * (tests/live/s3-evidence.ts), in order. `scriptedS3Transport` answers synthetic steps for the unit tests, each marked
 * with the document it is built from, and never reads the captures. Both are the SDK's memory byte transport
 * (`memoryByteTransport`, `@libredb/provider-sdk/testing`) built with the options the session builds its transport
 * with, so every check the wire transport makes before a socket is the SDK's own code: the lookup source asked once
 * with the origin's host when it is built, the target grammar, the request's headers, the one signer call at send time
 * with the Host the wire sends, the names and values a signer may return, and the 101 and 3xx refusals. A request the
 * SDK refuses never reaches the answerer, so it is neither recorded nor served.
 *
 * The answerer is handed every header the wire would write. Before it answers, the recorded transport compares them
 * with the recording: the method, the wire path and query, every header, the credential scope and the SignedHeaders
 * list. It never compares the signature, which no capture holds: with every signed value equal and the same secret,
 * SigV4 gives the same signature, and the signer is proven on the AWS suite vectors. It answers the recorded status,
 * selected headers, content type and encoding, and body, from which the memory transport builds the response the
 * wire transport would; a recorded answer the transport cut (its body or its headers) cannot be rebuilt and is
 * refused by name. `recordingSigner` is the harness's signer wrapper, and `answerOf`, `requestOf` and `signingInput`
 * are how its recorder writes an exchange of a live run in the capture format.
 */
import {
  type ByteRequest,
  type ByteResponse,
  type ByteTransport,
  type ByteTransportOptions,
  originHost,
  type RequestSigner,
  type SigningInput,
} from "@libredb/provider-sdk/net";
import { type MemoryByteAnswer, type MemoryByteSent, memoryByteTransport } from "@libredb/provider-sdk/testing";

/** The factory shape a session's transport is built by: the SDK's `createByteTransport`, or a replay's. */
export type S3TransportFactory = (options: ByteTransportOptions) => ByteTransport;

export interface S3RecordedAuthorization {
  readonly scheme: "AWS4-HMAC-SHA256";
  /** `<access key id>/<yyyymmdd>/<region>/s3/aws4_request`. */
  readonly credential: string;
  readonly signedHeaders: readonly string[];
}

export interface S3RecordedRequest {
  readonly method: SigningInput["method"];
  /** The path exactly as sent on the wire. */
  readonly path: string;
  /** The query exactly as sent on the wire, without "?". */
  readonly query: string;
  /** Every header sent, lower-case, without authorization. */
  readonly headers: Readonly<Record<string, string>>;
  /** null for an unsigned request. */
  readonly authorization: S3RecordedAuthorization | null;
}

export type S3RecordedBody = { readonly text: string } | { readonly base64: string } | { readonly empty: true };

export interface S3RecordedAnswer {
  readonly status: number;
  /** Exactly the headers the client asks the transport for (S3_RESPONSE_HEADERS and its prefix). */
  readonly headers: ByteResponse["headers"];
  readonly headersTruncated: boolean;
  readonly contentType: string | null;
  readonly contentEncoding: string | null;
  readonly retryAfter: string | null;
  readonly truncated: boolean;
  readonly body: S3RecordedBody;
}

export interface S3Exchange {
  /** The scenario step that sent it. */
  readonly step: string;
  readonly request: S3RecordedRequest;
  readonly answer: S3RecordedAnswer;
}

export interface S3Capture {
  /** `<set>/<scenario>.json`, relative to the captures' root. */
  readonly file: string;
  readonly scenario: string;
  readonly target: string;
  /** The scenario's injected clock offset: 0, row A8's +1,200,000 or, on Garage, -90,000,000. */
  readonly clockOffsetMs: number;
  readonly exchanges: readonly S3Exchange[];
  /** The runner's summary of the live run, which the replay must reproduce. */
  readonly result: unknown;
}

export interface S3ScriptedStep {
  /** When present, the request must carry these values. */
  readonly expect?: {
    readonly method?: "GET" | "HEAD";
    readonly path?: string;
    readonly query?: string;
    readonly headers?: Readonly<Record<string, string>>;
  };
  /** The answer, or the error the transport rejects with (a socket reset, a TransportError). */
  readonly answer: S3RecordedAnswer | Error;
  /**
   * Every scripted answer is marked, and never lands among the captures, so a capture holds only what a server
   * answered.
   */
  readonly synthetic: true;
  /** The measurement or document the answer is built from. */
  readonly source: string;
}

export interface S3RecordedTransport {
  /** Builds the session's transport from the options the session builds it with. */
  readonly createTransport: S3TransportFactory;
  /** Every request the client made, in order, as the capture format records it. */
  readonly sent: readonly S3RecordedRequest[];
  /** The replay clock, which the session's signer reads. */
  readonly clock: () => Date;
  /** Names the scenario step the next requests belong to, for the mismatch message. */
  setStep(step: string): void;
  /** Fails when a recorded exchange was not consumed. */
  assertConsumed(): void;
}

const SIGV4 = /^AWS4-HMAC-SHA256 Credential=([^,]+), SignedHeaders=([^,]+), Signature=[0-9a-f]+$/;

/** The authorization header reduced to what a capture keeps: never the signature. */
export function parseAuthorization(value: string): S3RecordedAuthorization {
  const match = SIGV4.exec(value);
  if (match === null) throw new Error("the authorization header is not a SigV4 authorization");
  return { scheme: "AWS4-HMAC-SHA256", credential: match[1], signedHeaders: match[2].split(";") };
}

/** What a capture records of one request: every header the wire writes, the authorization reduced. */
function recordedRequest(sent: MemoryByteSent): S3RecordedRequest {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(sent.headers)) if (name !== "authorization") headers[name] = value;
  const authorization = sent.headers.authorization;
  return {
    method: sent.method,
    path: sent.target.path,
    query: sent.target.query,
    headers,
    authorization: authorization === undefined ? null : parseAuthorization(authorization),
  };
}

const fatalUtf8 = new TextDecoder("utf-8", { fatal: true });

export function recordedBody(bytes: Uint8Array): S3RecordedBody {
  if (bytes.length === 0) return { empty: true };
  try {
    return { text: fatalUtf8.decode(bytes) };
  } catch {
    return { base64: Buffer.from(bytes).toString("base64") };
  }
}

export function bodyBytes(body: S3RecordedBody): Buffer {
  if ("empty" in body) return Buffer.alloc(0);
  if ("text" in body) return Buffer.from(body.text, "utf8");
  return Buffer.from(body.base64, "base64");
}

/** What a capture records of one answer a live transport gave. */
export function answerOf(response: ByteResponse): S3RecordedAnswer {
  return {
    status: response.status,
    headers: response.headers,
    headersTruncated: response.headersTruncated,
    contentType: response.contentType,
    contentEncoding: response.contentEncoding,
    retryAfter: response.retryAfter,
    truncated: response.truncated,
    body: recordedBody(response.bytes),
  };
}

/** What a capture records of one request of a live run: the signer's input headers and the headers it returned. */
export function requestOf(input: SigningInput, returned: Readonly<Record<string, string>>): S3RecordedRequest {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.headers)) headers[name.toLowerCase()] = value;
  for (const [name, value] of Object.entries(returned))
    if (name.toLowerCase() !== "authorization") headers[name.toLowerCase()] = value;
  const authorization = Object.entries(returned).find(([name]) => name.toLowerCase() === "authorization")?.[1];
  return {
    method: input.method,
    path: input.path,
    query: input.query,
    headers,
    authorization: authorization === undefined ? null : parseAuthorization(authorization),
  };
}

/**
 * The input the byte transport hands its signer: every header it sets, with lower-case names, the signer's excluded.
 * The harness records an unsigned request with it too, so the replay rebuilds the same headers for both.
 */
export function signingInput(
  options: ByteTransportOptions,
  request: ByteRequest,
  acceptEncoding: string | undefined,
): SigningInput {
  const host = originHost(options.origin, (message) => new Error(message));
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(options.headers)) headers[name.toLowerCase()] = value;
  for (const [name, value] of Object.entries(request.headers ?? {})) headers[name.toLowerCase()] = value;
  headers.host = host;
  // The byte transport's own accept-encoding is never signed; the recording carries the value it sent.
  if (acceptEncoding !== undefined) headers["accept-encoding"] = acceptEncoding;
  return Object.freeze({
    method: request.method,
    host,
    path: request.target.path,
    query: request.target.query,
    headers: Object.freeze(headers),
    body: "",
  });
}

/**
 * The answer a server wrote, rebuilt from a recording: the recorded selected headers, then the content type, encoding
 * and retry-after the transport reads apart from the selection, each as one header line, and the body.
 */
function answerLines(answer: S3RecordedAnswer): MemoryByteAnswer {
  const read: [string, string | null][] = [
    ["content-type", answer.contentType],
    ["content-encoding", answer.contentEncoding],
    ["retry-after", answer.retryAfter],
  ];
  const selected = new Set(answer.headers.map(([name]) => name));
  return {
    status: answer.status,
    headers: [
      ...answer.headers,
      ...read.flatMap(([name, value]) => (value === null || selected.has(name) ? [] : [[name, value] as const])),
    ],
    body: bodyBytes(answer.body),
  };
}

/** `20261009T141900Z` as a Date. */
export function amzDate(text: string): Date {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(text);
  if (match === null) throw new Error(`${JSON.stringify(text)} is not an x-amz-date`);
  const [, y, mo, d, h, mi, s] = match;
  return new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)));
}

/**
 * The replay clock, read at the exchange `current()` names: a signed exchange's recorded
 * x-amz-date, so the signer's date equals the live run's; an unsigned exchange's recorded `date` header plus the
 * capture's clock offset, so a skew sentence's minutes equal the live run's; an exchange recorded without a `date`
 * uses the previous exchange's.
 */
function replayClock(capture: S3Capture, current: () => number): () => Date {
  return () => {
    const at = Math.min(current(), capture.exchanges.length - 1);
    if (at < 0) return new Date(0);
    const exchange = capture.exchanges[at];
    const signedDate = exchange.request.authorization === null ? undefined : exchange.request.headers["x-amz-date"];
    if (signedDate !== undefined) return amzDate(signedDate);
    for (let index = at; index >= 0; index--) {
      const date = capture.exchanges[index].answer.headers.find(([name]) => name === "date")?.[1];
      if (date !== undefined) return new Date(Date.parse(date) + capture.clockOffsetMs);
    }
    throw new Error(`${capture.scenario}: no exchange up to ${at + 1} recorded a date header`);
  };
}

/**
 * The options with their signer wrapped so `before` runs just before each sign: the memory transport signs a request
 * before it hands it to the answerer, and the replay clock must name that request's exchange when the signer reads it.
 */
function signingAt(options: ByteTransportOptions, before: () => void): ByteTransportOptions {
  const { signer } = options;
  if (signer === undefined) return options;
  return {
    ...options,
    signer: {
      headerNames: signer.headerNames,
      sign(input) {
        before();
        return signer.sign(input);
      },
    },
  };
}

export function recordedS3Transport(capture: S3Capture): S3RecordedTransport {
  const sent: S3RecordedRequest[] = [];
  let next = 0;
  let current = 0;
  let step = "";
  const fail = (index: number, what: string, actual: unknown, recorded: unknown): never => {
    throw new Error(
      `${capture.scenario} step ${capture.exchanges[index]?.step ?? step} (exchange ${index + 1}): ${what} sent ${JSON.stringify(actual)}, recorded ${JSON.stringify(recorded)}`,
    );
  };
  const answer = (request: MemoryByteSent): MemoryByteAnswer => {
    const index = next++;
    const exchange = capture.exchanges[index];
    if (exchange === undefined)
      throw new Error(
        `${capture.scenario}: request ${index + 1} has no recorded exchange: ${request.method} ${request.target.path}${request.target.query === "" ? "" : `?${request.target.query}`}`,
      );
    current = index;
    const recorded = exchange.request;
    const actual = recordedRequest(request);
    sent.push(actual);
    if (actual.method !== recorded.method) fail(index, "method", actual.method, recorded.method);
    if (actual.path !== recorded.path) fail(index, "path", actual.path, recorded.path);
    if (actual.query !== recorded.query) fail(index, "query", actual.query, recorded.query);
    if ((actual.authorization === null) !== (recorded.authorization === null))
      fail(
        index,
        "authorization",
        actual.authorization === null ? "none" : "signed",
        recorded.authorization === null ? "none" : "signed",
      );
    const names = new Set([...Object.keys(actual.headers), ...Object.keys(recorded.headers)]);
    for (const name of [...names].sort())
      if (actual.headers[name] !== recorded.headers[name])
        fail(index, `header ${name}`, actual.headers[name] ?? null, recorded.headers[name] ?? null);
    if (actual.authorization !== null && recorded.authorization !== null) {
      if (actual.authorization.credential !== recorded.authorization.credential)
        fail(index, "credential", actual.authorization.credential, recorded.authorization.credential);
      if (actual.authorization.signedHeaders.join(";") !== recorded.authorization.signedHeaders.join(";"))
        fail(index, "signedHeaders", actual.authorization.signedHeaders, recorded.authorization.signedHeaders);
      for (const name of Object.keys(actual.headers))
        if (name.startsWith("x-amz-") && !actual.authorization.signedHeaders.includes(name))
          throw new Error(
            `${capture.scenario} step ${exchange.step} (exchange ${index + 1}): ${name} is sent but not signed`,
          );
      if (actual.headers["x-amz-content-sha256"] === undefined)
        throw new Error(
          `${capture.scenario} step ${exchange.step} (exchange ${index + 1}): a signed request carries no x-amz-content-sha256`,
        );
    }
    if (exchange.answer.truncated || exchange.answer.headersTruncated)
      throw new Error(
        `${capture.scenario} step ${exchange.step} (exchange ${index + 1}): the recorded answer was cut, which a replay cannot serve`,
      );
    return answerLines(exchange.answer);
  };
  return {
    createTransport: (options) =>
      memoryByteTransport(
        signingAt(options, () => {
          current = next;
        }),
        answer,
      ),
    sent,
    clock: replayClock(capture, () => current),
    setStep(name) {
      step = name;
    },
    assertConsumed() {
      const left = capture.exchanges.length - next;
      if (left > 0) {
        const first = capture.exchanges[next].request;
        throw new Error(
          `${capture.scenario}: ${left} recorded exchange(s) were not sent, the first ${first.method} ${first.path}`,
        );
      }
    },
  };
}

export function scriptedS3Transport(steps: readonly S3ScriptedStep[]): S3RecordedTransport {
  for (const step of steps) if (step.synthetic !== true) throw new Error("a scripted step must be marked synthetic");
  const sent: S3RecordedRequest[] = [];
  let next = 0;
  let stepName = "";
  const answer = (request: MemoryByteSent): MemoryByteAnswer => {
    const index = next++;
    const step = steps[index];
    if (step === undefined)
      throw new Error(
        `scripted: request ${index + 1} (${stepName}) has no scripted step: ${request.method} ${request.target.path}`,
      );
    const actual = recordedRequest(request);
    sent.push(actual);
    const wanted = step.expect ?? {};
    for (const field of ["method", "path", "query"] as const)
      if (wanted[field] !== undefined && actual[field] !== wanted[field])
        throw new Error(
          `scripted step ${index + 1} (${step.source}): ${field} sent ${JSON.stringify(actual[field])}, scripted ${JSON.stringify(wanted[field])}`,
        );
    for (const [name, value] of Object.entries(wanted.headers ?? {}))
      if (actual.headers[name] !== value)
        throw new Error(
          `scripted step ${index + 1} (${step.source}): header ${name} sent ${JSON.stringify(actual.headers[name] ?? null)}, scripted ${JSON.stringify(value)}`,
        );
    if (step.answer instanceof Error) throw step.answer;
    return answerLines(step.answer);
  };
  return {
    createTransport: (options) => memoryByteTransport(options, answer),
    sent,
    clock: () => new Date("2026-10-09T12:00:00Z"),
    setStep(name) {
      stepName = name;
    },
    assertConsumed() {
      if (next < steps.length)
        throw new Error(`scripted: ${steps.length - next} step(s) were not sent, the first from ${steps[next].source}`);
    },
  };
}

/** The harness's signer wrapper: hands each input and the headers the signer returned to `sink`, unchanged. */
export function recordingSigner(
  signer: RequestSigner,
  sink: (input: SigningInput, headers: Readonly<Record<string, string>>) => void,
): RequestSigner {
  return {
    headerNames: signer.headerNames,
    sign(input) {
      const headers = signer.sign(input);
      sink(input, headers);
      return headers;
    },
  };
}
