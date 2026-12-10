/**
 * The request of `@libredb/provider-sdk/net`, `createTextTransport`, called as a provider package calls it: with the
 * lookup of its call's socket egress service and a failure factory of its own, against listeners on 127.0.0.1.
 *
 * Each measured rule of the transport holds under a test of its own name: the lookup is stated and every socket is
 * dialled through it, a refusal it calls back with is the request's error by reference, an https origin states its
 * verification and identity, no redirect is followed, a 101 and a body past its cap are refused, an idle socket is
 * closed before a server's keep-alive timeout, identity encoding only, a deadline or a cancel destroys the socket and
 * nothing is sent again, no failure sentence carries a header value, a query string or a body, and close stops
 * everything. Every refusal and failure is the caller's own error. A test waits on a signal a listener gives (a
 * request reaching it, a socket closing), never on a timer followed by an assertion on a promise.
 */
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import path from "node:path";
import ts from "typescript";
import {
  createTextTransport,
  endpointUrl,
  type HttpOrigin,
  httpOrigin,
  type LookupSource,
  type TextRequest,
  type TextTransportOptions,
  type TlsMaterial,
  type TransportFailureDetail,
  type TransportFailureKind,
  type TransportFailures,
} from "@libredb/provider-sdk/net";
import { REFUSED_LOOPBACK_PORT } from "@libredb/provider-sdk/testing";
import {
  closeAll,
  httpListener,
  httpsListener,
  jsonAnswer,
  type Listener,
  silentListener,
} from "../helpers/net-fixtures";
import { makeNetTlsMaterial, NAME_IDENTITY, type NetTlsMaterial } from "../helpers/tls-material";

/** The caller's own refusal class, which no module of the SDK names. */
class CallerRefusal extends Error {}

/** The caller's own failure class: the kind, and the detail the SDK handed it. */
class CallerFailure extends Error {
  constructor(
    readonly kind: TransportFailureKind,
    message: string,
    readonly detail?: TransportFailureDetail,
  ) {
    super(message);
  }
}

/** What `failures.unreachable` was handed, kept on the error it built. */
class CallerUnreachable extends Error {
  constructor(
    readonly endpoint: string,
    readonly waitedMs: number,
  ) {
    super(`unreachable ${endpoint}`);
  }
}

const failures: TransportFailures = {
  refusal: (message) => new CallerRefusal(message),
  failure: (kind, message, detail) => new CallerFailure(kind, message, detail),
  unreachable: (endpoint, waitedMs) => new CallerUnreachable(endpoint, waitedMs),
};

/** The name every origin here dials; the stated lookup answers it with 127.0.0.1, so no resolver is asked. */
const HOST = "db.test";

/** A lookup that answers every name with 127.0.0.1 and records each name it was asked. */
function loopbackLookup(asked: string[]): LookupFunction {
  return ((hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
    asked.push(hostname);
    if (options.all === true) callback(null, [{ address: "127.0.0.1", family: 4 }]);
    else callback(null, "127.0.0.1", 4);
  }) as unknown as LookupFunction;
}

/** A lookup source handing out `lookup`, recording each host it was asked for. */
function sourceOf(lookup: LookupFunction | null, hosts: string[] = []): LookupSource {
  return (host) => {
    hosts.push(host);
    return lookup;
  };
}

function originOf(listener: Listener, scheme: "http" | "https" = "http", host = HOST): HttpOrigin {
  return httpOrigin(scheme, host, listener.port, failures.refusal);
}

function options(origin: HttpOrigin, overrides: Partial<TextTransportOptions> = {}): TextTransportOptions {
  return {
    origin,
    tls: null,
    maxSockets: 4,
    headers: {},
    lookup: sourceOf(loopbackLookup([])),
    failures,
    ...overrides,
  };
}

function get(origin: HttpOrigin, pathname = "/", overrides: Partial<TextRequest> = {}): TextRequest {
  return {
    method: "GET",
    url: endpointUrl(origin, pathname, failures.refusal),
    signal: AbortSignal.timeout(5000),
    maxResponseBytes: 1024 * 1024,
    ...overrides,
  };
}

/** What `run` threw, or a failure of this test when it threw nothing. */
function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw");
}

/** What `pending` rejected with, awaited plainly. */
async function rejection(pending: Promise<unknown>): Promise<unknown> {
  try {
    await pending;
  } catch (error) {
    return error;
  }
  throw new Error("expected the request to fail");
}

/** A listener whose handler never answers, and a promise per request that resolves when it reaches the handler. */
async function holdingListener(): Promise<{ listener: Listener; arrived: (index: number) => Promise<void> }> {
  const arrivals: Array<() => void> = [];
  const promises: Array<Promise<void>> = [];
  const slot = (index: number): Promise<void> => {
    while (promises.length <= index) {
      promises.push(new Promise<void>((resolve) => arrivals.push(resolve)));
    }
    return promises[index];
  };
  let count = 0;
  const listener = await httpListener(() => {
    slot(count);
    arrivals[count]();
    count += 1;
  });
  return { listener, arrived: slot };
}

let material: NetTlsMaterial;
beforeAll(() => {
  material = makeNetTlsMaterial();
}, 30_000);

afterEach(async () => {
  await closeAll();
});

const CLOSED = "The connection was closed, so the request did not complete";

describe("the caller's failure factory", () => {
  test("every refusal and every failure is the error the caller's factory builds, by kind, and a failure read from the runtime carries it as its cause", async () => {
    const answering = await httpListener((request, response) => {
      if (request.url === "/redirect") {
        response.writeHead(302, { location: "http://elsewhere.test/" });
        response.end();
      } else if (request.url === "/gzip") {
        response.writeHead(200, { "content-encoding": "gzip" });
        response.end("x");
      } else {
        jsonAnswer(200, "x".repeat(100))(request, response, "");
      }
    });
    const origin = originOf(answering);
    const transport = createTextTransport(options(origin));
    const holding = await holdingListener();
    const held = createTextTransport(options(originOf(holding.listener)));
    const secure = await httpsListener(material.byName, jsonAnswer(200, "{}"));
    const untrusted = createTextTransport(
      options(originOf(secure, "https"), {
        tls: { rejectUnauthorized: true, ca: Buffer.from(material.otherCa), identity: NAME_IDENTITY },
      }),
    );
    const refusedOrigin = httpOrigin("http", HOST, REFUSED_LOOPBACK_PORT, failures.refusal);
    const refused = createTextTransport(options(refusedOrigin));
    const unanswered = createTextTransport(
      options(origin, {
        reportsUnreachable: true,
        // A lookup that never calls back: the socket stays connecting until the deadline.
        lookup: sourceOf((() => {}) as unknown as LookupFunction),
      }),
    );
    const cancel = new AbortController();
    const cancelled = rejection(held.request(get(originOf(holding.listener), "/", { signal: cancel.signal })));
    await holding.arrived(0);
    cancel.abort();

    const outcomes = {
      refusal: thrown(() => createTextTransport(options(origin, { maxSockets: 0 }))),
      requestRefusal: await rejection(transport.request({ ...get(origin), method: "PUT" as "GET" })),
      timeout: await rejection(held.request(get(originOf(holding.listener), "/", { signal: AbortSignal.timeout(50) }))),
      aborted: await cancelled,
      unreachable: await rejection(unanswered.request(get(origin, "/", { signal: AbortSignal.timeout(50) }))),
      tooLarge: await rejection(transport.request(get(origin, "/", { maxResponseBytes: 10 }))),
      redirect: await rejection(transport.request(get(origin, "/redirect"))),
      encoding: await rejection(transport.request(get(origin, "/gzip"))),
      tls: await rejection(untrusted.request(get(originOf(secure, "https")))),
      network: await rejection(refused.request(get(refusedOrigin))),
    };
    for (const t of [transport, held, untrusted, refused, unanswered]) t.close();

    expect(outcomes.refusal).toBeInstanceOf(CallerRefusal);
    expect((outcomes.refusal as Error).message).toBe("Invalid maxSockets: expected a positive integer");
    expect(outcomes.requestRefusal).toBeInstanceOf(CallerRefusal);
    expect((outcomes.requestRefusal as Error).message).toBe(
      "Invalid method: this transport sends GET, POST and DELETE only",
    );
    const kinds = Object.fromEntries(
      Object.entries(outcomes)
        .filter(([, error]) => error instanceof CallerFailure)
        .map(([name, error]) => [name, (error as CallerFailure).kind]),
    );
    expect(kinds).toEqual({
      timeout: "timeout",
      aborted: "aborted",
      tooLarge: "too-large",
      redirect: "redirect",
      encoding: "encoding",
      tls: "tls",
      network: "network",
    });
    expect(outcomes.unreachable).toBeInstanceOf(CallerUnreachable);
    expect((outcomes.unreachable as CallerUnreachable).endpoint).toBe(`${HOST}:${answering.port}`);
    expect((outcomes.unreachable as CallerUnreachable).waitedMs).toBeGreaterThanOrEqual(40);
    const tls = outcomes.tls as CallerFailure;
    expect(tls.message).toMatch(/^The TLS connection failed \([A-Z][A-Z0-9_]*\)$/);
    expect(typeof tls.detail?.cause).toBe("object");
    const network = outcomes.network as CallerFailure;
    expect(network.message).toMatch(/^The request failed before a complete response arrived \(ECONNREFUSED\)$/);
    expect((network.detail?.cause as { code?: unknown } | undefined)?.code).toBe("ECONNREFUSED");
    for (const name of ["timeout", "aborted", "tooLarge", "redirect", "encoding"] as const) {
      expect({ name, cause: (outcomes[name] as CallerFailure).detail?.cause }).toEqual({ name, cause: undefined });
    }
  });

  test("a transport built without a failure factory is refused by the member it lacks", () => {
    const origin: HttpOrigin = { scheme: "http", host: HOST, port: 8080 };
    const without = Object.fromEntries(Object.entries(options(origin)).filter(([name]) => name !== "failures"));
    const missing = thrown(() => createTextTransport(without as unknown as TextTransportOptions));
    expect(missing).toBeInstanceOf(TypeError);
    expect((missing as Error).message).toBe("Invalid failures: expected a function under refusal");
    for (const member of ["refusal", "failure", "unreachable"] as const) {
      const partial = { ...failures, [member]: undefined } as unknown as TransportFailures;
      const error = thrown(() => createTextTransport(options(origin, { failures: partial })));
      expect({ member, type: error instanceof TypeError, message: (error as Error).message }).toEqual({
        member,
        type: true,
        message: `Invalid failures: expected a function under ${member}`,
      });
    }
  });
});

describe("the stated lookup", () => {
  test("every socket is dialled through the lookup the call hands it, and a pooled socket is only one this session dialled", async () => {
    const listener = await httpListener(jsonAnswer(200, "{}"));
    const origin = originOf(listener);
    const asked: string[] = [];
    const hosts: string[] = [];
    const addRequests = [0, 0];
    const httpGlobal = http.globalAgent as http.Agent & { addRequest(...args: unknown[]): void };
    const httpsGlobal = https.globalAgent as https.Agent & { addRequest(...args: unknown[]): void };
    const originals = [httpGlobal.addRequest, httpsGlobal.addRequest];
    httpGlobal.addRequest = function (...args: unknown[]) {
      addRequests[0] += 1;
      return originals[0].apply(this, args);
    };
    httpsGlobal.addRequest = function (...args: unknown[]) {
      addRequests[1] += 1;
      return originals[1].apply(this, args);
    };
    try {
      const transport = createTextTransport(options(origin, { lookup: sourceOf(loopbackLookup(asked), hosts) }));
      for (let index = 0; index < 5; index += 1) {
        expect((await transport.request(get(origin))).status).toBe(200);
      }
      expect({ hosts, asked, accepted: listener.accepted() }).toEqual({ hosts: [HOST], asked: [HOST], accepted: 1 });
      transport.close();

      const slow = await httpListener((request, response, body) => {
        setTimeout(() => jsonAnswer(200, "{}")(request, response, body), 30);
      });
      const slowOrigin = originOf(slow);
      const slowAsked: string[] = [];
      const bounded = createTextTransport(
        options(slowOrigin, { maxSockets: 2, lookup: sourceOf(loopbackLookup(slowAsked)) }),
      );
      await Promise.all([0, 1, 2].map(() => bounded.request(get(slowOrigin))));
      expect({ asked: slowAsked.length, accepted: slow.accepted() }).toEqual({ asked: 2, accepted: 2 });
      bounded.close();

      const firstAsked: string[] = [];
      const secondAsked: string[] = [];
      const first = createTextTransport(options(origin, { lookup: sourceOf(loopbackLookup(firstAsked)) }));
      const second = createTextTransport(options(origin, { lookup: sourceOf(loopbackLookup(secondAsked)) }));
      await first.request(get(origin));
      await second.request(get(origin));
      await first.request(get(origin));
      expect({ first: firstAsked.length, second: secondAsked.length, accepted: listener.accepted() }).toEqual({
        first: 1,
        second: 1,
        accepted: 3,
      });
      first.close();
      second.close();
      expect(addRequests).toEqual([0, 0]);
    } finally {
      httpGlobal.addRequest = originals[0];
      httpsGlobal.addRequest = originals[1];
    }

    // A refusal the source throws for a literal leaves the factory as thrown, and no request is made.
    const literalRefusal = new Error("the caller's refusal of a literal");
    const error = thrown(() =>
      createTextTransport(
        options(origin, {
          lookup: () => {
            throw literalRefusal;
          },
        }),
      ),
    );
    expect(error).toBe(literalRefusal);
  });

  test("a transport built with no lookup source, or one that answers neither a lookup nor null, is refused by name", async () => {
    const listener = await httpListener(jsonAnswer(200, "{}"));
    const origin = originOf(listener);
    const without = Object.fromEntries(Object.entries(options(origin)).filter(([name]) => name !== "lookup"));
    const missing = thrown(() => createTextTransport(without as unknown as TextTransportOptions));
    expect(missing).toBeInstanceOf(CallerRefusal);
    expect((missing as Error).message).toBe(
      "Invalid lookup: expected the source of the lookup this connection's sockets dial through",
    );
    for (const answer of [undefined, "lookup", {}]) {
      const error = thrown(() =>
        createTextTransport(options(origin, { lookup: (() => answer) as unknown as LookupSource })),
      );
      expect({ answer, caller: error instanceof CallerRefusal, message: (error as Error).message }).toEqual({
        answer,
        caller: true,
        message: "Invalid lookup: the source answered neither a lookup nor null",
      });
    }
    // null states the runtime's own resolver, which a literal never reaches.
    const literal = originOf(listener, "http", "127.0.0.1");
    const resolver = createTextTransport(options(literal, { lookup: () => null }));
    expect((await resolver.request(get(literal))).status).toBe(200);
    resolver.close();
  });

  test("a refusal the lookup calls back with is the request's error by reference, and a resolver's failure is told apart", async () => {
    const listener = await httpListener(jsonAnswer(200, "{}"));
    const origin = originOf(listener);
    class Refused extends Error {}
    const refusal = new Refused("the egress service refused this destination");
    const refusing = createTextTransport(
      options(origin, {
        lookup: sourceOf(((_hostname: string, _options: unknown, callback: (error: Error) => void) =>
          callback(refusal)) as unknown as LookupFunction),
      }),
    );
    expect(await rejection(refusing.request(get(origin)))).toBe(refusal);
    expect(await rejection(refusing.request(get(origin)))).toBe(refusal);
    refusing.close();

    const resolverError = Object.assign(new Error(`getaddrinfo ENOTFOUND ${HOST}`), {
      code: "ENOTFOUND",
      syscall: "getaddrinfo",
      hostname: HOST,
    });
    const unresolved = createTextTransport(
      options(origin, {
        lookup: sourceOf(((_hostname: string, _options: unknown, callback: (error: Error) => void) =>
          callback(resolverError)) as unknown as LookupFunction),
      }),
    );
    const failure = await rejection(unresolved.request(get(origin)));
    unresolved.close();
    expect(failure).toBeInstanceOf(CallerFailure);
    expect({
      kind: (failure as CallerFailure).kind,
      message: (failure as CallerFailure).message,
      cause: (failure as CallerFailure).detail?.cause === resolverError,
    }).toEqual({
      kind: "network",
      message: "The request failed before a complete response arrived (ENOTFOUND)",
      cause: true,
    });
    expect(listener.accepted()).toBe(0);
  });

  test("a lookup that calls back undefined for no error, at once or later, completes the request, and a non-object error is a network failure", async () => {
    const listener = await httpListener(jsonAnswer(200, "{}"));
    const origin = originOf(listener);
    // Anything thrown inside the lookup's callback, where no request can catch it, is collected here.
    const uncaught: unknown[] = [];
    const collect = (error: unknown): void => {
      uncaught.push(error);
    };
    process.on("uncaughtException", collect);
    const answering = (later: boolean, error: unknown): LookupFunction =>
      ((_hostname: string, lookupOptions: { all?: boolean }, callback: (...args: unknown[]) => void) => {
        const answer = (): void =>
          lookupOptions.all === true
            ? callback(error, [{ address: "127.0.0.1", family: 4 }])
            : callback(error, "127.0.0.1", 4);
        if (later) setImmediate(answer);
        else answer();
      }) as unknown as LookupFunction;
    const transports: Array<{ close(): void }> = [];
    const transportOf = (later: boolean, error: unknown) => {
      const transport = createTextTransport(options(origin, { lookup: sourceOf(answering(later, error)) }));
      transports.push(transport);
      return transport;
    };
    const short = () => get(origin, "/", { signal: AbortSignal.timeout(2000) });
    // Two requests: the second rides the socket the first opened, or opens one through the same lookup.
    const statuses = async (later: boolean): Promise<number[]> => {
      const transport = transportOf(later, undefined);
      const first = (await transport.request(short())).status;
      return [first, (await transport.request(short())).status];
    };
    const refusedBy = async (later: boolean): Promise<Record<string, unknown>> => {
      const failure = await rejection(transportOf(later, "refused").request(short()));
      return {
        caller: failure instanceof CallerFailure,
        kind: (failure as CallerFailure).kind,
        message: (failure as Error).message,
      };
    };
    try {
      const outcomes = {
        "at once": await statuses(false),
        later: await statuses(true),
        "string at once": await refusedBy(false),
        "string later": await refusedBy(true),
      };
      const network = {
        caller: true,
        kind: "network",
        message: "The request failed before a complete response arrived",
      };
      expect({ outcomes, uncaught }).toEqual({
        outcomes: { "at once": [200, 200], later: [200, 200], "string at once": network, "string later": network },
        uncaught: [],
      });
    } finally {
      for (const transport of transports) transport.close();
      process.off("uncaughtException", collect);
    }
  }, 10_000);
});

describe("TLS", () => {
  test("an https origin whose caller states no verification is refused", async () => {
    const secure = await httpsListener(material.byName, jsonAnswer(200, "{}"));
    const origin = originOf(secure, "https");
    const hosts: string[] = [];
    const lookup = sourceOf(loopbackLookup([]), hosts);
    const mismatch = "Invalid TLS settings: an https origin needs TLS material, and an http origin takes none";
    const unstated =
      "Invalid TLS settings: an https origin states whether the server's certificate is verified and the identity it is checked against";
    const cases: [label: string, tls: unknown, origin: HttpOrigin, sentence: string][] = [
      ["no material on https", null, origin, mismatch],
      [
        "material on http",
        { rejectUnauthorized: true, identity: NAME_IDENTITY },
        { ...origin, scheme: "http" },
        mismatch,
      ],
      ["no verification stated", { identity: NAME_IDENTITY }, origin, unstated],
      ["a verification that is no boolean", { rejectUnauthorized: "yes", identity: NAME_IDENTITY }, origin, unstated],
      ["no identity stated", { rejectUnauthorized: true }, origin, unstated],
      ["an empty identity", { rejectUnauthorized: true, identity: "" }, origin, unstated],
    ];
    for (const [label, tls, caseOrigin, sentence] of cases) {
      const error = thrown(() => createTextTransport(options(caseOrigin, { tls: tls as TlsMaterial | null, lookup })));
      expect({ label, caller: error instanceof CallerRefusal, message: (error as Error).message }).toEqual({
        label,
        caller: true,
        message: sentence,
      });
    }
    // Every refusal came before the lookup source was asked, so no Agent and no socket exist.
    expect({ hosts, accepted: secure.accepted() }).toEqual({ hosts: [], accepted: 0 });
  });
});

describe("the measured rules", () => {
  test("a redirect, a 101 and a body past its cap are refused", async () => {
    const secret = crypto.randomUUID();
    const target = await httpListener(jsonAnswer(200, "{}"));
    // The close of the socket the capped body was written on, matched to that socket: the upgrade case's socket may
    // still be closing when the capped request starts, so the listener's next close could be that one.
    let bigClosed: Promise<void> | undefined;
    const listener = await httpListener((request, response) => {
      if (request.url === "/redirect") {
        response.writeHead(307, { location: `http://127.0.0.1:${target.port}/next?token=${secret}` });
        response.end("moved");
      } else if (request.url === "/upgrade") {
        // Written below the server's own response, which is never sent, with the socket kept open.
        request.socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: h2c\r\n\r\n");
      } else {
        const socket = request.socket;
        bigClosed = socket.destroyed ? Promise.resolve() : new Promise<void>((done) => socket.once("close", done));
        jsonAnswer(200, "y".repeat(4096))(request, response, "");
      }
    });
    const origin = originOf(listener);
    const transport = createTextTransport(options(origin));
    const redirect = (await rejection(transport.request(get(origin, "/redirect")))) as CallerFailure;
    expect({ kind: redirect.kind, message: redirect.message }).toEqual({
      kind: "redirect",
      message: `The server answered HTTP 307, a redirect to http://127.0.0.1:${target.port}, and redirects are not followed`,
    });
    const upgrade = (await rejection(transport.request(get(origin, "/upgrade")))) as CallerFailure;
    expect({ kind: upgrade.kind, message: upgrade.message }).toEqual({
      kind: "network",
      message:
        "The server switched the connection to another protocol, and this transport reads HTTP only, so the response was not read",
    });
    const tooLarge = (await rejection(
      transport.request(get(origin, "/big", { maxResponseBytes: 100 })),
    )) as CallerFailure;
    expect({ kind: tooLarge.kind, message: tooLarge.message }).toEqual({
      kind: "too-large",
      message: "The response exceeded the 100-byte limit for one response, so it was not read to the end",
    });
    expect(bigClosed).toBeDefined();
    await bigClosed;
    transport.close();
    expect(target.accepted()).toBe(0);
  });

  test("an idle socket is closed before a server's keep-alive timeout can close it under a request", async () => {
    // The server would keep an idle socket for a minute; the transport closes its own after 100 ms.
    const listener = await httpListener(jsonAnswer(200, "{}"), 60_000);
    const origin = originOf(listener);
    const transport = createTextTransport(options(origin, { idleSocketMs: 100 }));
    expect((await transport.request(get(origin))).status).toBe(200);
    const closed = listener.nextClose();
    await closed;
    expect({ accepted: listener.accepted(), open: listener.open() }).toEqual({ accepted: 1, open: 0 });
    expect((await transport.request(get(origin))).status).toBe(200);
    expect(listener.accepted()).toBe(2);
    transport.close();
  });

  test("every request asks for identity, and an answer in any other content-encoding is refused before its body is read", async () => {
    const listener = await httpListener((request, response) => {
      if (request.url === "/gzip") {
        response.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" });
        response.end("not read");
      } else {
        jsonAnswer(200, "{}")(request, response, "");
      }
    });
    const origin = originOf(listener);
    const transport = createTextTransport(options(origin));
    await transport.request(get(origin));
    await transport.request({ ...get(origin, "/post"), method: "POST", body: "{}" });
    const refused = (await rejection(transport.request(get(origin, "/gzip")))) as CallerFailure;
    transport.close();
    expect(listener.seen.map(({ headers }) => headers["accept-encoding"])).toEqual([
      "identity",
      "identity",
      "identity",
    ]);
    expect({ kind: refused.kind, message: refused.message }).toEqual({
      kind: "encoding",
      message:
        "The server answered with content-encoding gzip, and this transport reads identity only, so the response was not read",
    });
  });

  test("a deadline or a cancel destroys the socket, the signal's reason tells them apart, and nothing is sent again", async () => {
    const { listener, arrived } = await holdingListener();
    const origin = originOf(listener);
    const transport = createTextTransport(options(origin));
    const firstClose = listener.nextClose();
    const deadline = (await rejection(
      transport.request(get(origin, "/deadline", { signal: AbortSignal.timeout(100) })),
    )) as CallerFailure;
    await firstClose;
    const cancel = new AbortController();
    const cancelled = transport.request(get(origin, "/cancel", { signal: cancel.signal }));
    await arrived(1);
    const secondClose = listener.nextClose();
    cancel.abort();
    const stopped = (await rejection(cancelled)) as CallerFailure;
    await secondClose;
    transport.close();
    expect({ kind: deadline.kind, message: deadline.message }).toEqual({
      kind: "timeout",
      message: "The request did not finish within its time limit",
    });
    expect({ kind: stopped.kind, message: stopped.message }).toEqual({
      kind: "aborted",
      message: "The request was cancelled",
    });
    expect(listener.seen.map(({ url }) => url)).toEqual(["/deadline", "/cancel"]);
    expect({ accepted: listener.accepted(), open: listener.open() }).toEqual({ accepted: 2, open: 0 });
  });

  test("no failure sentence carries a header value, a URL's query string or a body", async () => {
    const header = crypto.randomUUID();
    const query = crypto.randomUUID();
    const body = crypto.randomUUID();
    const location = crypto.randomUUID();
    const answering = await httpListener((request, response) => {
      if (request.url?.startsWith("/redirect")) {
        response.writeHead(302, { location: `http://elsewhere.test/${location}?k=${location}` });
        response.end(body);
      } else {
        jsonAnswer(200, `{"echo":"${body}"}`)(request, response, "");
      }
    });
    const origin = originOf(answering);
    const transport = createTextTransport(
      options(origin, { headers: { "x-api-key": header }, requestHeaderNames: ["x-request"] }),
    );
    const url = (pathname: string) =>
      endpointUrl(origin, pathname, failures.refusal, new URLSearchParams({ q: query }));
    const post = (pathname: string, overrides: Partial<TextRequest> = {}): TextRequest => ({
      ...get(origin),
      method: "POST",
      url: url(pathname),
      body: JSON.stringify({ body }),
      ...overrides,
    });
    const refusedOrigin = httpOrigin("http", HOST, REFUSED_LOOPBACK_PORT, failures.refusal);
    const refused = createTextTransport(options(refusedOrigin, { headers: { "x-api-key": header } }));
    const errors = [
      await rejection(transport.request(post("/redirect"))),
      await rejection(transport.request(post("/big", { maxResponseBytes: 8 }))),
      await rejection(transport.request(post("/x", { headers: { "x-other": header } }))),
      await rejection(transport.request(post("/x", { headers: { "x-request": `${header}\n` } }))),
      await rejection(transport.request(post("/x", { form: { body } }))),
      await rejection(refused.request({ ...post("/x"), url: endpointUrl(refusedOrigin, "/x", failures.refusal) })),
    ];
    transport.close();
    refused.close();
    expect(errors.every((error) => error instanceof CallerFailure || error instanceof CallerRefusal)).toBe(true);
    for (const error of errors) {
      const text = `${(error as Error).message} ${JSON.stringify(error)}`;
      for (const marker of [header, query, body, location]) expect(text).not.toContain(marker);
    }
  });

  test("the entry's source calls no fetch and imports no node:zlib", () => {
    const directory = path.resolve(import.meta.dir, "../../src/net");
    const files = readdirSync(directory).filter((name) => name.endsWith(".ts"));
    expect(files).toContain("text-transport.ts");
    const found: string[] = [];
    for (const name of files) {
      const source = ts.createSourceFile(
        name,
        readFileSync(path.join(directory, name), "utf8"),
        ts.ScriptTarget.Latest,
        true,
      );
      const visit = (node: ts.Node): void => {
        if (ts.isIdentifier(node) && node.text === "fetch") found.push(`${name}: fetch`);
        if (
          (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
          node.moduleSpecifier !== undefined &&
          ts.isStringLiteral(node.moduleSpecifier) &&
          ["zlib", "node:zlib"].includes(node.moduleSpecifier.text)
        ) {
          found.push(`${name}: zlib`);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(found).toEqual([]);
  });

  test("close stops every request in flight and waiting, and a later request is refused with no socket", async () => {
    const listener = await silentListener();
    const origin = originOf(listener);
    const transport = createTextTransport(options(origin, { maxSockets: 1 }));
    const inFlight = transport.request(get(origin));
    const waiting = transport.request(get(origin));
    transport.close();
    const outcomes = [
      await rejection(inFlight),
      await rejection(waiting),
      await rejection(transport.request(get(origin))),
    ];
    expect(
      outcomes.map((error) => ({ kind: (error as CallerFailure).kind, message: (error as Error).message })),
    ).toEqual([
      { kind: "aborted", message: CLOSED },
      { kind: "aborted", message: CLOSED },
      { kind: "aborted", message: CLOSED },
    ]);
    expect(listener.accepted()).toBeLessThanOrEqual(1);
  });
});
