/**
 * A scripted text transport, typed on the SDK's `TextTransport`, and injected time for the Databend HTTP transport tests
 * (design section 9; X16).
 *
 * `scriptedNodeTransport` stands where `createTransport` stands in `createDatabendHttpTransport`'s deps. It holds
 * a queue of expected requests, each a method, a path and the reply it gets, and records every request it receives:
 * its method, URL, path, headers (the connection's, then the request's own, merged as the shared transport merges
 * them) and body. A request that is not the next one expected is recorded as a mismatch and fails, so a test that
 * ends with `expectDone()` has seen exactly its script. The signal and the byte cap are honoured as the SDK's text
 * transport honours them: an already-aborted signal fails before anything is recorded, a reply longer than
 * `maxResponseBytes` fails as `too-large`, and a hanging reply fails only when its signal fires.
 *
 * `transportDeps` gives the rest of the deps with no real timer: a clock that moves only when the test or an injected
 * sleep moves it, sleeps that record their delay and return at once, a fixed random value, sequential UUIDs, and
 * deadlines that fire only when the test fires them, with the `TimeoutError` reason `AbortSignal.timeout()` gives.
 *
 * `capturedAnswer` replays a body of the committed local captures (the package's tests/fixtures/databend/), its
 * placeholders replaced by the test's own ids.
 *
 * `testOptions` builds the options of an open context the way the record's open does: the connection's fields, its
 * TLS settings, a tunnel's far end and route, Studio's version, and an egress service, a pass-through one unless the
 * test hands its own. `testOpenContext` is the open context the record's open is handed for the same connection, and
 * `testCallContext` the context of every later call, each deadline read on the injected clock the record reads.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  CallContext,
  ConnectionFieldValues,
  OpenContext,
  SocketEgress,
  TlsSettings,
  TunnelFarEnd,
} from "@libredb/provider-sdk/calls";
import type { TextRequest, TextResponse, TextTransport, TextTransportOptions } from "@libredb/provider-sdk/net";
import { type AuthLatch, createAuthLatch } from "../../src/auth-latch";
import { buildDatabendConnectionOptions, type DatabendConnectionOptions } from "../../src/connection-options";
import { createDatabendHttpTransport, type DatabendHttpTransportDeps } from "../../src/http-transport";
import {
  type DatabendTransport,
  type StatementOrigin,
  type StatementRequest,
  TransportError,
} from "../../src/transport";
import { passThroughEgress } from "./egress";

const CAPTURES = join(import.meta.dir, "..", "fixtures", "databend", "local-2026-10-08-v1.2.951-nightly");

export interface RecordedRequest {
  readonly method: "GET" | "POST" | "DELETE";
  readonly url: string;
  /** The URL's path, the part a script names. */
  readonly path: string;
  /** The connection's headers, then the request's own. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
}

/** What a scripted request gets: an answer, a transport failure, or nothing until its signal fires. */
export type ScriptedReply =
  | {
      readonly status: number;
      /** Text as given; anything else is serialised with JSON.stringify. Empty when absent. */
      readonly body?: unknown;
      /** `application/json` when absent. */
      readonly contentType?: string | null;
      readonly retryAfter?: string;
    }
  | { readonly fail: TransportError["kind"]; readonly truncated?: boolean }
  /** Thrown as it is, as the shared transport throws a refusal of its own before any socket. */
  | { readonly throws: Error }
  | { readonly hang: true };

export interface ScriptedStep {
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly reply: ScriptedReply | ((request: RecordedRequest) => ScriptedReply);
}

/** The shared transport's failure for an aborted signal: a deadline or a cancellation, told apart by the reason. */
function abortFailure(signal: AbortSignal): TransportError {
  const reason: unknown = signal.reason;
  return reason instanceof DOMException && reason.name === "TimeoutError"
    ? new TransportError("timeout", "The request did not finish within its time limit")
    : new TransportError("aborted", "The request was cancelled");
}

function bodyText(body: unknown): string {
  if (body === undefined) return "";
  return typeof body === "string" ? body : JSON.stringify(body);
}

export interface ScriptedNodeTransport {
  readonly factory: (options: TextTransportOptions) => TextTransport;
  /** Every request received, in order, mismatches included. */
  readonly requests: RecordedRequest[];
  /** The options of every transport the factory built. */
  readonly built: TextTransportOptions[];
  /** Requests that were not the next one expected. */
  readonly mismatches: string[];
  /** How many times close() was called. */
  closes(): number;
  /** Steps not yet taken. */
  left(): number;
  /** Adds steps to the end of the queue. */
  push(...steps: ScriptedStep[]): void;
  /** Resolves once `count` requests have been received. */
  received(count: number): Promise<void>;
  /** Asserts every step was taken and nothing else was asked. */
  expectDone(): void;
}

export function scriptedNodeTransport(steps: readonly ScriptedStep[] = []): ScriptedNodeTransport {
  const queue = [...steps];
  const requests: RecordedRequest[] = [];
  const built: TextTransportOptions[] = [];
  const mismatches: string[] = [];
  const waiters: Array<{ readonly count: number; readonly resolve: () => void }> = [];
  let closed = 0;

  const notify = (): void => {
    for (const waiter of [...waiters]) {
      if (requests.length >= waiter.count) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve();
      }
    }
  };

  const factory = (options: TextTransportOptions): TextTransport => {
    built.push(options);
    return {
      async request(request: TextRequest): Promise<TextResponse> {
        if (request.signal.aborted) throw abortFailure(request.signal);
        const path = new URL(request.url).pathname;
        const seen: RecordedRequest = {
          method: request.method,
          url: request.url,
          path,
          headers: { ...options.headers, ...request.headers },
          ...(request.body === undefined ? {} : { body: request.body }),
        };
        requests.push(seen);
        notify();
        const step = queue[0];
        if (step === undefined || step.method !== request.method || step.path !== path) {
          const expected = step === undefined ? "nothing" : `${step.method} ${step.path}`;
          mismatches.push(`expected ${expected}, got ${request.method} ${path}`);
          throw new Error(`Unexpected request ${request.method} ${path}`);
        }
        queue.shift();
        const reply = typeof step.reply === "function" ? step.reply(seen) : step.reply;
        if ("hang" in reply) {
          return new Promise<TextResponse>((_resolve, reject) => {
            request.signal.addEventListener("abort", () => reject(abortFailure(request.signal)), { once: true });
          });
        }
        if ("fail" in reply) throw new TransportError(reply.fail, `scripted ${reply.fail}`, reply);
        if ("throws" in reply) throw reply.throws;
        const text = bodyText(reply.body);
        if (Buffer.byteLength(text) > request.maxResponseBytes) {
          throw new TransportError("too-large", "The response exceeded the limit for one response");
        }
        return {
          status: reply.status,
          contentType: reply.contentType === undefined ? "application/json" : reply.contentType,
          retryAfter: reply.retryAfter ?? null,
          text,
        };
      },
      close() {
        closed += 1;
      },
    };
  };

  return {
    factory,
    requests,
    built,
    mismatches,
    closes: () => closed,
    left: () => queue.length,
    push: (...more) => queue.push(...more),
    received: (count) =>
      new Promise<void>((resolve) => {
        waiters.push({ count, resolve });
        notify();
      }),
    expectDone() {
      if (mismatches.length > 0) throw new Error(`Unexpected requests: ${mismatches.join("; ")}`);
      if (queue.length > 0) {
        throw new Error(`Steps not taken: ${queue.map((step) => `${step.method} ${step.path}`).join("; ")}`);
      }
    },
  };
}

/** The n-th UUID `newId` gives, from 1. */
function testUuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

/** The query id of a POST whose `newId` draw was the n-th: its UUID's 32 hex digits. */
export function testQueryId(n: number): string {
  return testUuid(n).replaceAll("-", "");
}

export interface TestDeadline {
  readonly ms: number;
  readonly signal: AbortSignal;
}

export interface TransportTestDeps {
  readonly deps: DatabendHttpTransportDeps;
  /** Every deadline asked for, in order. */
  readonly deadlines: TestDeadline[];
  /** Every sleep asked for, in ms. */
  readonly sleeps: number[];
  now(): number;
  advance(ms: number): void;
  /** Fires every pending deadline of `ms`, as `AbortSignal.timeout()` fires. */
  fire(ms: number): void;
  /** Runs `hook` at the start of every later sleep, such as firing a deadline while a resend waits. */
  onSleep(hook: (ms: number) => void): void;
}

export const TEST_START = Date.UTC(2026, 9, 8, 2, 0, 0);

export function transportDeps(
  script: ScriptedNodeTransport,
  overrides: { readonly latch?: AuthLatch; readonly random?: number } = {},
): TransportTestDeps {
  let now = TEST_START;
  let ids = 0;
  const deadlines: Array<TestDeadline & { readonly controller: AbortController }> = [];
  const sleeps: number[] = [];
  const clock = () => now;
  let sleeping: (ms: number) => void = () => {};
  return {
    deps: {
      createTransport: script.factory,
      latch: overrides.latch ?? createAuthLatch({ now: clock }),
      sleep: async (ms) => {
        sleeping(ms);
        sleeps.push(ms);
        now += ms;
      },
      random: () => overrides.random ?? 0.5,
      now: clock,
      newId: () => testUuid(++ids),
      deadline: (ms) => {
        const controller = new AbortController();
        deadlines.push({ ms, signal: controller.signal, controller });
        return controller.signal;
      },
    },
    deadlines,
    sleeps,
    now: clock,
    advance: (ms) => {
      now += ms;
    },
    onSleep: (hook) => {
      sleeping = hook;
    },
    fire: (ms) => {
      for (const deadline of deadlines) {
        if (deadline.ms === ms && !deadline.signal.aborted) {
          deadline.controller.abort(new DOMException("The operation timed out.", "TimeoutError"));
        }
      }
    },
  };
}

/** A signal that a test aborts as the user's cancel, or as the statement deadline the provider folds in. */
export function runSignal(): { readonly signal: AbortSignal; cancel(): void; expire(): void } {
  const controller = new AbortController();
  return {
    signal: controller.signal,
    cancel: () => controller.abort(),
    expire: () => controller.abort(new DOMException("The operation timed out.", "TimeoutError")),
  };
}

/** The node id the answers below carry, in the shape the transport accepts. */
export const TEST_NODE = "node_1-a";

/** One 200 answer of the query API, every field a test leaves out at a plain, finished, single-page value. */
export function answerBody(fields: Record<string, unknown>): Record<string, unknown> {
  return {
    id: "",
    session_id: "",
    node_id: TEST_NODE,
    state: "Succeeded",
    session: {
      catalog: "default",
      database: "default",
      role: "account_admin",
      settings: { http_json_result_mode: "display" },
      txn_state: "AutoCommit",
      need_sticky: false,
      need_keep_alive: false,
    },
    error: null,
    warnings: [],
    has_result_set: true,
    schema: [],
    data: [],
    affect: null,
    next_uri: null,
    ...fields,
  };
}

/**
 * The `response` of exchange `index` of a committed capture, its placeholders (`<query-2>`, `<session-5>`,
 * `<node-1>`) replaced by `values`, as a scripted reply.
 */
export function capturedAnswer(
  scenario: string,
  index: number,
  values: Readonly<Record<string, string>>,
): ScriptedReply & { readonly status: number; readonly body: string } {
  const capture = JSON.parse(readFileSync(join(CAPTURES, `${scenario}.json`), "utf8")) as {
    exchanges: Array<{ response: { status: number; headers: Record<string, string>; body: unknown } }>;
  };
  const { response } = capture.exchanges[index];
  let text = JSON.stringify(response.body);
  for (const [placeholder, value] of Object.entries(values)) text = text.replaceAll(placeholder, value);
  return { status: response.status, body: text, contentType: response.headers["content-type"] ?? null };
}

// A named placeholder user; the password is generated per run, never written as a literal.
export const TEST_USER = "reader";
export const TEST_PASSWORD = crypto.randomUUID();
const TEST_VERSION = "1.2.3";

/** A Databend connection's fields on loopback, where a password may travel without TLS, with `overrides` on top. */
function testConnection(overrides: Record<string, unknown> = {}): ConnectionFieldValues {
  return {
    host: "127.0.0.1",
    port: 8000,
    user: TEST_USER,
    password: TEST_PASSWORD,
    ...overrides,
  } as ConnectionFieldValues;
}

/**
 * The validated options of an open of `testConnection(overrides)`, with `tls` as the open's TLS settings and through
 * an SSH tunnel when `tunnel` is given: its far end, and its route where the test hands one, as a host that hands the
 * route would. The egress service is a pass-through one unless `egress` is given.
 */
export function testOptions(
  overrides: Record<string, unknown> = {},
  {
    tls,
    tunnel,
    egress = passThroughEgress(),
  }: {
    readonly tls?: TlsSettings;
    readonly tunnel?: { readonly farEnd: TunnelFarEnd; readonly route?: string };
    readonly egress?: SocketEgress;
  } = {},
): DatabendConnectionOptions {
  return buildDatabendConnectionOptions({
    connection: testConnection(overrides),
    ...(tls === undefined ? {} : { tls }),
    ...(tunnel === undefined ? {} : { tunnelFarEnd: tunnel.farEnd }),
    ...(tunnel?.route === undefined ? {} : { tunnelRoute: tunnel.route }),
    studioVersion: TEST_VERSION,
    socketEgress: egress,
  });
}

/**
 * The context of a call made at `now` on the injected clock, its deadline `deadlineMs` later, under `signal`, which a
 * test aborts as the caller's cancel or, with a `TimeoutError` reason, as the call's deadline (`runSignal`).
 */
export function testCallContext(
  now: number,
  { signal = new AbortController().signal, deadlineMs = 60_000 }: { signal?: AbortSignal; deadlineMs?: number } = {},
): CallContext {
  return { deadline: now + deadlineMs, signal, env: { get: () => undefined } };
}

/**
 * The open context of a session over `testConnection(overrides)`, made at `now` on the injected clock, as Studio's host
 * hands it to an editor's open: the TLS settings, a tunnel's far end and route where the test gives them, Studio's
 * version, and an egress service, a pass-through one unless the test hands its own.
 */
export function testOpenContext(
  now: number,
  overrides: Record<string, unknown> = {},
  {
    tls,
    tunnel,
    egress = passThroughEgress(),
  }: {
    readonly tls?: TlsSettings;
    readonly tunnel?: { readonly farEnd: TunnelFarEnd; readonly route?: string };
    readonly egress?: SocketEgress;
  } = {},
): OpenContext {
  return {
    ...testCallContext(now),
    engine: "databend",
    connectionId: "databend-test",
    connection: testConnection(overrides),
    ...(tls === undefined ? {} : { tls }),
    ...(tunnel === undefined ? {} : { tunnelFarEnd: tunnel.farEnd }),
    ...(tunnel?.route === undefined ? {} : { tunnelRoute: tunnel.route }),
    studioVersion: TEST_VERSION,
    socketEgress: egress,
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: {
      readOnly: false,
      sendsStatements: false,
      allowExternalFileAccess: false,
      refuseWrites: false,
      managed: false,
      literalSeedFile: false,
    },
  };
}

export interface TransportHarness {
  readonly script: ScriptedNodeTransport;
  readonly time: TransportTestDeps;
  readonly options: DatabendConnectionOptions;
  readonly transport: DatabendTransport;
}

/** A transport over a scripted node transport and injected time. */
export function transportHarness(
  steps: readonly ScriptedStep[],
  {
    options = testOptions(),
    latch,
    random,
  }: { readonly options?: DatabendConnectionOptions; readonly latch?: AuthLatch; readonly random?: number } = {},
): TransportHarness {
  const script = scriptedNodeTransport(steps);
  const time = transportDeps(script, { latch, random });
  return { script, time, options, transport: createDatabendHttpTransport(options, time.deps) };
}

/**
 * One statement request, with a signal that never fires unless one is given, and the call's time left as its
 * deadline, 60 s unless one is given.
 */
export function statement(
  sql: string,
  {
    origin = "user",
    rowCut = 1000,
    signal = new AbortController().signal,
    timeoutMs = 60_000,
  }: {
    readonly origin?: StatementOrigin;
    readonly rowCut?: number;
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
  } = {},
): StatementRequest {
  return { sql, origin, rowCut, signal, timeoutMs };
}

/** The ids of the n-th statement a harness runs, from 1, when no ROLLBACK drew an id in between. */
export function idsOf(n: number): { readonly queryId: string; readonly sessionId: string; readonly routeHint: string } {
  const base = (n - 1) * 3;
  return { queryId: testQueryId(base + 1), sessionId: testUuid(base + 2), routeHint: testUuid(base + 3) };
}

/** A 200 answer of statement `ids`, with `fields` on top. */
export function ok(
  ids: { readonly queryId: string; readonly sessionId: string },
  fields: Record<string, unknown> = {},
): ScriptedReply {
  return { status: 200, body: answerBody({ id: ids.queryId, session_id: ids.sessionId, ...fields }) };
}

/** The paths of statement `queryId`. */
export function pathsOf(queryId: string) {
  return {
    page: (n: number) => `/v1/query/${queryId}/page/${n}`,
    final: `/v1/query/${queryId}/final`,
    kill: `/v1/query/${queryId}/kill`,
  };
}

/**
 * The ids a request on the wire carries: the query id header a POST sends, and the session id inside its
 * `x-databend-session`, so a local server can answer as Databend answers our own statement.
 */
export function wireIds(headers: Readonly<Record<string, string | string[] | undefined>>): {
  readonly queryId: string;
  readonly sessionId: string;
} {
  const session = JSON.parse(Buffer.from(String(headers["x-databend-session"]), "base64url").toString("utf8")) as {
    id: string;
  };
  return { queryId: String(headers["x-databend-query-id"] ?? ""), sessionId: session.id };
}
