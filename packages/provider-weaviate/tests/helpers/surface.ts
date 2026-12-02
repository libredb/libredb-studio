/**
 * What the Weaviate unit tests share (#1566 spec 3.1, 7.3): the answers the captures under the package's
 * tests/fixtures/ hold, looked up by the request Studio would put on the wire, and fake transports that record every
 * request they are sent, read back as the operation it names, and answer from a function a test writes.
 *
 * A captured answer is found by method, path and body through the real REST client, so a request is matched as
 * `rest-client.ts` spells it; unlike the replay transport of scenario.ts, an exchange may be asked for again, and a
 * request the capture does not hold throws by name.
 *
 * `fakeClients` hands the record a transport factory, the one seam `weaviateProviderImpl` takes, so every request
 * still passes the real REST client and its route table; the transport reads each request back into the operation,
 * path parameters, query and body the client was sent, which the legacy fake client recorded, by the route table.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ObjectSourcePart } from "@libredb/provider-sdk/calls";
import type { TextRequest, TextTransport, TextTransportOptions } from "@libredb/provider-sdk/net";
import type { WeaviateAnswer, WeaviateRequest } from "../../src/client";
import { buildWeaviateConnectionOptions, type WeaviateConnectionOptions } from "../../src/connection-options";
import type { WeaviatePathState } from "../../src/execute";
import type { WeaviateSurfaceContext } from "../../src/objects";
import { WEAVIATE_OPS, type WeaviateOp } from "../../src/ops";
import { createRestWeaviateClient, type WeaviateTransportFactory } from "../../src/rest-client";
import { WEAVIATE_CLIENT_ROUTES } from "../../src/routes";
import {
  readWeaviateVersion,
  type WeaviatePath,
  type WeaviatePathKind,
  type WeaviateVersion,
} from "../../src/versions";
import type { LoggedCall } from "./call-log";
import { passThroughEgress } from "./egress";

const FIXTURES = join(import.meta.dir, "..", "fixtures");

/** One exchange of a capture: the request as sent and the answer as it crossed the seam, or null for none. */
export interface WeaviateExchange {
  readonly method: string;
  readonly path: string;
  readonly body: string | null;
  readonly answer: WeaviateAnswer | null;
}

/** The fields of a plain connection to 127.0.0.1:8080. */
export const WEAVIATE_TEST_CONNECTION = Object.freeze({ host: "127.0.0.1", port: 8080 });

/** The options a plain connection to 127.0.0.1:8080 is built with. */
export function testOptions(): WeaviateConnectionOptions {
  return buildWeaviateConnectionOptions({ connection: WEAVIATE_TEST_CONNECTION, refuseWrites: false });
}

/** A version as `GET /v1/meta` reports it. */
export function version(text: string): WeaviateVersion {
  return readWeaviateVersion(JSON.stringify({ version: text }));
}

export function answer(status: number, text: string, contentType: string | null = "application/json"): WeaviateAnswer {
  return { status, contentType, retryAfter: null, text };
}

export function json(value: unknown, status = 200): WeaviateAnswer {
  return answer(status, JSON.stringify(value));
}

/** The words Weaviate answers when a path is switched off, in the shapes measured on 1.37.4 and 1.40.2. */
export const GRAPHQL_DISABLED = json({ error: [{ message: "graphql api is disabled" }] }, 422);
export const REST_SEARCH_DISABLED = json(
  { error: [{ message: "rest search api is experimental and not enabled" }] },
  422,
);
export const routeAbsent = (path: string): WeaviateAnswer =>
  json({ code: 404, message: `path ${path} was not found` }, 404);

export function captureExchanges(file: string): readonly WeaviateExchange[] {
  return (JSON.parse(readFileSync(join(FIXTURES, file), "utf8")) as { exchanges: WeaviateExchange[] }).exchanges;
}

/** One captured answer's text, by method and path (and body, where given). */
export function capturedText(file: string, method: string, path: string, body: string | null = null): string {
  const found = captureExchanges(file).find(
    (exchange) => exchange.method === method && exchange.path === path && exchange.body === body,
  );
  if (found?.answer == null) throw new Error(`${file} holds no answer to ${method} ${path}`);
  return found.answer.text;
}

/** The server a capture recorded, answering any request it holds, as often as it is asked. */
export function capturedServer(file: string): (request: WeaviateRequest) => Promise<WeaviateAnswer> {
  const exchanges = captureExchanges(file);
  const transport: TextTransport = {
    async request(request) {
      const url = new URL(request.url);
      const path = `${url.pathname}${url.search}`;
      const body = request.body ?? null;
      const found = exchanges.find(
        (exchange) => exchange.method === request.method && exchange.path === path && exchange.body === body,
      );
      if (found?.answer == null) throw new Error(`${file} holds no answer to ${request.method} ${path} ${body ?? ""}`);
      return found.answer;
    },
    close() {},
  };
  const client = createRestWeaviateClient(testOptions(), WEAVIATE_CLIENT_ROUTES, passThroughEgress(), () => transport);
  return (request) => client.send(request, new AbortController().signal);
}

export type Answering = (request: WeaviateRequest, signal: AbortSignal) => WeaviateAnswer | Promise<WeaviateAnswer>;

/** The capture's server with some operations answered otherwise. */
export function overriding(base: Answering, answers: Partial<Record<WeaviateRequest["op"], Answering>>): Answering {
  return (request, signal) => (answers[request.op] ?? base)(request, signal);
}

/**
 * The request the REST client was sent, read back from what it put on the wire by the route table: the one route of
 * the request's method whose template matches its path, a literal segment before a parameter, its parameters
 * percent-decoded, its query keys and its body.
 */
export function requestOf(sent: TextRequest): WeaviateRequest {
  const url = new URL(sent.url);
  const segments = url.pathname.split("/").slice(1);
  const matches: { readonly op: WeaviateOp; readonly params: Record<string, string> }[] = [];
  for (const op of WEAVIATE_OPS) {
    const route = WEAVIATE_CLIENT_ROUTES[op];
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
  readonly factory: WeaviateTransportFactory;
  /** The options each transport was built with, in order: one per session. */
  readonly built: TextTransportOptions[];
  /** Every request sent, as `{ method: op, args: [request] }`. */
  readonly calls: LoggedCall[];
  readonly signals: AbortSignal[];
  closed: number;
  inFlight: number;
  maxInFlight: number;
  /** Resolves once `count` requests have been sent, woken by each request, never by a timer. */
  sent(count: number): Promise<void>;
}

/** A transport factory whose transports record every request, as the operation it names, and answer through `answering`. */
export function fakeClients(answering: Answering): FakeClients {
  const waiters: (() => void)[] = [];
  const record: FakeClients = {
    factory: undefined as unknown as WeaviateTransportFactory,
    built: [],
    calls: [],
    signals: [],
    closed: 0,
    inFlight: 0,
    maxInFlight: 0,
    async sent(count) {
      while (record.calls.length < count) {
        // oxlint-disable-next-line no-await-in-loop -- each wait ends at the next request.
        await new Promise<void>((resolve) => waiters.push(resolve));
      }
    },
  };
  (record as { factory: WeaviateTransportFactory }).factory = (options) => {
    record.built.push(options);
    return {
      async request(sent) {
        const request = requestOf(sent);
        const signal = sent.signal ?? new AbortController().signal;
        record.calls.push({ method: request.op, args: [request] });
        record.signals.push(signal);
        for (const wake of waiters.splice(0)) wake();
        record.inFlight += 1;
        record.maxInFlight = Math.max(record.maxInFlight, record.inFlight);
        try {
          return await answering(request, signal);
        } finally {
          record.inFlight -= 1;
        }
      },
      close() {
        record.closed += 1;
      },
    };
  };
  return record;
}

/** An answer that never comes: it rejects with the signal's reason once the signal aborts. */
export function hanging(_request: WeaviateRequest, signal: AbortSignal): Promise<WeaviateAnswer> {
  return new Promise((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

/**
 * A hanging answer that says when it is reached: `answer` never comes and rejects with the signal's reason once the
 * signal aborts, and `reached` resolves the first time a request reaches it, so a test cancels a running request after
 * a signal the fixture gives, never after a timer.
 */
export function hangingFixture(): { readonly answer: Answering; readonly reached: Promise<void> } {
  let reach: () => void = () => {};
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  return {
    reached,
    answer: (request, signal) => {
      reach();
      return hanging(request, signal);
    },
  };
}

export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("resolved");
}

/** The session's path memory, as the record keeps it, with what it holds visible to a test. */
export function pathMemory(initial: Partial<Record<WeaviatePathKind, WeaviatePath>> = {}): WeaviatePathState & {
  readonly known: Map<WeaviatePathKind, WeaviatePath>;
} {
  const known = new Map(Object.entries(initial) as [WeaviatePathKind, WeaviatePath][]);
  return {
    known,
    get: (kind) => known.get(kind),
    set: (kind, path) => {
      known.set(kind, path);
    },
  };
}

/** A surface context over `answering`, recording every request it sends. */
export function surfaceContext(
  answering: Answering,
  over: {
    readonly version?: string;
    readonly scoped?: boolean;
    readonly paths?: WeaviatePathState;
    readonly readsObjects?: boolean;
  } = {},
): { readonly context: WeaviateSurfaceContext<WeaviateOp>; readonly calls: LoggedCall[] } {
  const calls: LoggedCall[] = [];
  const signal = new AbortController().signal;
  return {
    calls,
    context: {
      send: async (request, given) => {
        calls.push({ method: request.op, args: [request] });
        return answering(request, given);
      },
      signal,
      version: version(over.version ?? "1.40.2"),
      paths: over.paths ?? pathMemory(),
      scoped: over.scoped ?? false,
      readsObjects: over.readsObjects ?? true,
    },
  };
}

/** A Source part with its text: what every Weaviate part is, since none is ever unavailable. */
export function renderedPart(part: ObjectSourcePart): Extract<ObjectSourcePart, { readonly text: string }> {
  if (!("text" in part)) throw new Error(`the part ${part.id} has no text`);
  return part;
}
