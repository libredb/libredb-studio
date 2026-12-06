/**
 * The byte request of `@libredb/provider-sdk/net`, `createByteTransport`, called as a provider package calls it: with a
 * lookup source standing for its call's socket egress service and a failure factory of its own, against listeners on
 * 127.0.0.1.
 *
 * Each measured rule holds under a test of its own name: GET and HEAD to an exact request target, a Range among the
 * named request headers, the answer counted as it streams and its socket destroyed past the cap, a cut by `truncateAt`
 * reported and its socket never reused, no redirect followed and a refused one carrying its status and selected
 * headers, a 101 refused, every socket dialled through the caller's lookup, the signer called once per request at send
 * time with the Host sent, an https origin's verification and identity stated, and every refusal and failure the
 * caller's own error with no header value or query string in its sentence. A test waits on a signal a listener gives
 * (a request reaching it, a socket closing) or settles a promise with a plain await, never on a timer.
 */
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { ServerResponse } from "node:http";
import type { LookupFunction } from "node:net";
import {
  type ByteRequest,
  type ByteTransportOptions,
  createByteTransport,
  type HttpOrigin,
  httpOrigin,
  type LookupSource,
  type SigningInput,
  type TlsMaterial,
  type TransportFailureDetail,
  type TransportFailureKind,
  type TransportFailures,
} from "@libredb/provider-sdk/net";
import { closeAll, httpListener, httpsListener, jsonAnswer, type Listener, rawListener } from "../helpers/net-fixtures";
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

const failures: TransportFailures = {
  refusal: (message) => new CallerRefusal(message),
  failure: (kind, message, detail) => new CallerFailure(kind, message, detail),
  unreachable: (endpoint) => new Error(`unreachable ${endpoint}`),
};

/** The name every origin here dials; the stated lookup answers it with 127.0.0.1, so no resolver is asked. */
const HOST = "db.test";
const CLOSED = "The connection was closed, so the request did not complete";
const SWITCHED_PROTOCOLS =
  "The server switched the connection to another protocol, and this transport reads HTTP only, so the response was not read";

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

function originOf(listener: Listener, scheme: "http" | "https" = "http"): HttpOrigin {
  return httpOrigin(scheme, HOST, listener.port, failures.refusal);
}

function options(origin: HttpOrigin, overrides: Partial<ByteTransportOptions> = {}): ByteTransportOptions {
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

function get(path: string, overrides: Partial<ByteRequest> = {}): ByteRequest {
  return {
    method: "GET",
    target: { path, query: "" },
    signal: AbortSignal.timeout(5000),
    maxResponseBytes: 1024,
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

/** A raw answer: the status line, the header lines and the body, written byte for byte. */
function raw(status: string, headers: readonly string[], body = ""): Buffer {
  return Buffer.from(`HTTP/1.1 ${status}\r\n${headers.map((line) => `${line}\r\n`).join("")}\r\n${body}`, "latin1");
}

let material: NetTlsMaterial;
beforeAll(() => {
  material = makeNetTlsMaterial();
}, 30_000);

afterEach(async () => {
  await closeAll();
});

describe("a byte request", () => {
  test("a ranged GET answers the server's bytes and stops at the cap", async () => {
    const ranged = await rawListener(() => ({
      bytes: raw("206 Partial Content", ["Content-Range: bytes 2-5/10", "Content-Length: 4"], "cdef"),
      end: true,
    }));
    const transport = createByteTransport(
      options(originOf(ranged), {
        requestHeaderNames: ["range"],
        responseHeaders: { names: ["content-range"] },
      }),
    );
    const answer = await transport.request(get("/b/k", { headers: { range: "bytes=2-5" } }));
    transport.close();
    expect({
      status: answer.status,
      bytes: answer.bytes.toString("latin1"),
      headers: answer.headers,
      truncated: answer.truncated,
    }).toEqual({ status: 206, bytes: "cdef", headers: [["content-range", "bytes 2-5/10"]], truncated: false });
    expect(ranged.requests[0]?.lines[0]).toBe("GET /b/k HTTP/1.1");
    expect(ranged.requests[0]?.lines.filter((line) => line.toLowerCase().startsWith("range:"))).toEqual([
      "range: bytes=2-5",
    ]);

    // One byte past the cap: refused as too large, and the socket the body was written on is destroyed.
    const over = await rawListener(() => ({ bytes: raw("200 OK", ["Content-Length: 5"], "abcde"), end: false }));
    const capped = createByteTransport(options(originOf(over)));
    const closed = over.nextClose();
    const failure = (await rejection(capped.request(get("/b/k", { maxResponseBytes: 4 })))) as CallerFailure;
    await closed;
    capped.close();
    expect({ caller: failure instanceof CallerFailure, kind: failure.kind, message: failure.message }).toEqual({
      caller: true,
      kind: "too-large",
      message: "The response exceeded the 4-byte limit for one response, so it was not read to the end",
    });
    expect(over.open()).toBe(0);
  });

  test("a HEAD answered with a content-length and no body resolves empty, and the next GET reuses its socket", async () => {
    const listener = await httpListener((request, response) => {
      response.writeHead(200, { "content-length": request.method === "HEAD" ? "1000" : "2" });
      response.end(request.method === "HEAD" ? undefined : "ok");
    });
    const transport = createByteTransport(options(originOf(listener), { maxSockets: 1 }));
    const head = await transport.request({ ...get("/b/k"), method: "HEAD" });
    const body = await transport.request(get("/b/k"));
    transport.close();
    expect({ status: head.status, length: head.bytes.length, truncated: head.truncated }).toEqual({
      status: 200,
      length: 0,
      truncated: false,
    });
    expect(body.bytes.toString("latin1")).toBe("ok");
    expect(listener.seen.map(({ method }) => method)).toEqual(["HEAD", "GET"]);
    expect(listener.accepted()).toBe(1);
  });

  test("a request header the transport was not built with, and a method other than GET and HEAD, are refused before any socket", async () => {
    const listener = await httpListener(jsonAnswer(200, "{}"));
    const transport = createByteTransport(options(originOf(listener), { requestHeaderNames: ["range"] }));
    const unnamed = await rejection(transport.request(get("/b/k", { headers: { "if-match": "x" } })));
    const put = await rejection(transport.request({ ...get("/b/k"), method: "PUT" } as unknown as ByteRequest));
    const post = await rejection(transport.request({ ...get("/b/k"), method: "POST" } as unknown as ByteRequest));
    transport.close();
    expect([unnamed, put, post].map((error) => error instanceof CallerRefusal)).toEqual([true, true, true]);
    expect((put as Error).message).toBe("Invalid method: this transport sends GET and HEAD only");
    expect(listener.accepted()).toBe(0);
  });
});

describe("the cap and the cut", () => {
  test("a body one byte past the cap fails as too large and its socket is destroyed", async () => {
    const listener = await rawListener(() => ({
      bytes: raw("200 OK", ["Content-Length: 9"], "123456789"),
      end: false,
    }));
    const transport = createByteTransport(options(originOf(listener)));
    const closed = listener.nextClose();
    const failure = (await rejection(transport.request(get("/b/k", { maxResponseBytes: 8 })))) as CallerFailure;
    await closed;
    const exact = await rawListener(() => ({ bytes: raw("200 OK", ["Content-Length: 8"], "12345678"), end: true }));
    const whole = createByteTransport(options(originOf(exact)));
    const answer = await whole.request(get("/b/k", { maxResponseBytes: 8 }));
    transport.close();
    whole.close();
    expect({ kind: failure.kind, open: listener.open() }).toEqual({ kind: "too-large", open: 0 });
    expect({ bytes: answer.bytes.toString("latin1"), truncated: answer.truncated }).toEqual({
      bytes: "12345678",
      truncated: false,
    });
  });

  test("truncateAt keeps the first bytes, reports the cut and never reuses the socket", async () => {
    const listener = await httpListener((_request, response) => {
      response.writeHead(200, { "content-length": "10" });
      response.end("0123456789");
    });
    const transport = createByteTransport(options(originOf(listener), { maxSockets: 1 }));
    const cut = await transport.request(get("/b/k", { truncateAt: 4 }));
    const next = await transport.request(get("/b/k"));
    transport.close();
    expect({ bytes: cut.bytes.toString("latin1"), truncated: cut.truncated }).toEqual({
      bytes: "0123",
      truncated: true,
    });
    expect({ bytes: next.bytes.toString("latin1"), truncated: next.truncated }).toEqual({
      bytes: "0123456789",
      truncated: false,
    });
    expect(listener.accepted()).toBe(2);
  });
});

describe("redirects and protocol switches", () => {
  test("a redirect is refused unread, never followed, and carries its status and selected headers", async () => {
    const elsewhere = await httpListener(jsonAnswer(200, "{}"));
    const token = crypto.randomUUID();
    const listener = await httpListener((_request, response: ServerResponse) => {
      response.writeHead(302, [
        ["location", `http://127.0.0.1:${elsewhere.port}/next?token=${token}`],
        ["set-cookie", `session=${token}`],
        ["x-amz-bucket-region", "eu-west-1"],
        ["x-amz-meta-a", "1"],
      ]);
      response.end("moved");
    });
    const transport = createByteTransport(
      options(originOf(listener), {
        responseHeaders: { names: ["x-amz-bucket-region"], prefixes: ["x-amz-meta-"] },
      }),
    );
    const failure = (await rejection(transport.request(get("/b/k")))) as CallerFailure;
    transport.close();
    expect({ caller: failure instanceof CallerFailure, kind: failure.kind, message: failure.message }).toEqual({
      caller: true,
      kind: "redirect",
      message: `The server answered HTTP 302, a redirect to http://127.0.0.1:${elsewhere.port}, and redirects are not followed`,
    });
    expect(failure.detail?.redirect).toEqual({
      status: 302,
      headers: [
        ["x-amz-bucket-region", "eu-west-1"],
        ["x-amz-meta-a", "1"],
      ],
      headersTruncated: false,
    });
    expect(JSON.stringify(failure.detail)).not.toContain(token);
    expect(elsewhere.accepted()).toBe(0);
  });

  test("a 101 is refused as a network failure with or without the upgrade headers", async () => {
    const outcomes: unknown[] = [];
    for (const lines of [[], ["Connection: Upgrade", "Upgrade: h2c"]]) {
      // oxlint-disable-next-line no-await-in-loop -- one listener at a time, so each close is its own.
      const listener = await rawListener(() => ({ bytes: raw("101 Switching Protocols", lines), end: false }));
      const transport = createByteTransport(options(originOf(listener)));
      const closed = listener.nextClose();
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const failure = (await rejection(transport.request(get("/b/k")))) as CallerFailure;
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await closed;
      transport.close();
      outcomes.push({ kind: failure.kind, message: failure.message, open: listener.open() });
    }
    expect(outcomes).toEqual([
      { kind: "network", message: SWITCHED_PROTOCOLS, open: 0 },
      { kind: "network", message: SWITCHED_PROTOCOLS, open: 0 },
    ]);
  });
});

describe("the lookup", () => {
  test("a lookup source that refuses the host builds nothing", () => {
    const refused = new Error("the egress service refused this destination");
    const error = thrown(() =>
      createByteTransport(
        options(httpOrigin("http", HOST, 9000, failures.refusal), {
          lookup: () => {
            throw refused;
          },
        }),
      ),
    );
    expect(error).toBe(refused);
  });

  test("a lookup that refuses the address it resolved rejects with that refusal and dials nothing", async () => {
    const listener = await httpListener(jsonAnswer(200, "{}"));
    const refused = new Error("the egress service refused a link-local answer");
    const transport = createByteTransport(
      options(originOf(listener), {
        lookup: () =>
          ((_hostname: string, _options: unknown, callback: (error: Error) => void) =>
            callback(refused)) as unknown as LookupFunction,
      }),
    );
    const error = await rejection(transport.request(get("/b/k")));
    transport.close();
    expect(error).toBe(refused);
    expect(listener.accepted()).toBe(0);

    // A source asked once with the origin's host, and a lookup asked once per socket, not once per request.
    const hosts: string[] = [];
    const asked: string[] = [];
    const pooled = createByteTransport(
      options(originOf(listener), { maxSockets: 1, lookup: sourceOf(loopbackLookup(asked), hosts) }),
    );
    await pooled.request(get("/one"));
    await pooled.request(get("/two"));
    pooled.close();
    expect({ hosts, asked, accepted: listener.accepted() }).toEqual({ hosts: [HOST], asked: [HOST], accepted: 1 });
  });

  test("a missing lookup source is refused by name", () => {
    const origin = httpOrigin("http", HOST, 9000, failures.refusal);
    const missing = thrown(() =>
      createByteTransport({ ...options(origin), lookup: undefined } as unknown as ByteTransportOptions),
    );
    const unanswered = thrown(() =>
      createByteTransport(options(origin, { lookup: (() => 42) as unknown as LookupSource })),
    );
    expect([missing, unanswered].map((error) => [error instanceof CallerRefusal, (error as Error).message])).toEqual([
      [true, "Invalid lookup: expected the source of the lookup this connection's sockets dial through"],
      [true, "Invalid lookup: the source answered neither a lookup nor null"],
    ]);
  });
});

describe("the signer", () => {
  test("the signer is called once per request with the Host the request is sent with", async () => {
    const credential = crypto.randomUUID();
    const listener = await rawListener(() => ({ bytes: raw("200 OK", ["Content-Length: 2"], "ok"), end: true }));
    const inputs: SigningInput[] = [];
    const transport = createByteTransport(
      options(originOf(listener), {
        headers: { "x-connection": "c" },
        requestHeaderNames: ["range"],
        signer: {
          headerNames: ["authorization"],
          sign: (input) => {
            inputs.push(input);
            return { authorization: credential };
          },
        },
      }),
    );
    await transport.request(
      get("/b/k", { target: { path: "/b/k", query: "x-id=GetObject" }, headers: { range: "bytes=0-1" } }),
    );
    transport.close();
    const lines = listener.requests[0]?.lines ?? [];
    const hostLines = lines.filter((line) => line.toLowerCase().startsWith("host:"));
    expect(hostLines.length).toBe(1);
    expect(inputs.length).toBe(1);
    const input = inputs[0];
    expect({
      method: input.method,
      host: input.host,
      path: input.path,
      query: input.query,
      body: input.body,
      frozen: Object.isFrozen(input.headers),
      headers: input.headers,
    }).toEqual({
      method: "GET",
      host: hostLines[0].slice("host:".length).trim(),
      path: "/b/k",
      query: "x-id=GetObject",
      body: "",
      frozen: true,
      headers: {
        "x-connection": "c",
        range: "bytes=0-1",
        host: `${HOST}:${listener.port}`,
        "accept-encoding": "identity",
      },
    });
    expect(lines[0]).toBe("GET /b/k?x-id=GetObject HTTP/1.1");
    const authorization = lines.findIndex((line) => line.toLowerCase().startsWith("authorization:"));
    const encoding = lines.findIndex((line) => line.toLowerCase().startsWith("accept-encoding:"));
    expect(lines[authorization]).toBe(`authorization: ${credential}`);
    expect(authorization).toBeGreaterThan(encoding);
  });

  test("a queued request is signed only at send time, and a cancelled one never", async () => {
    // One promise per request reaching the listener, resolved with its response, which the test answers.
    const reach: Array<(response: ServerResponse) => void> = [];
    const reached = [0, 1].map(() => new Promise<ServerResponse>((resolve) => reach.push(resolve)));
    let count = 0;
    const listener = await httpListener((_request, response) => {
      reach[count]?.(response);
      count += 1;
    });
    const signed: string[] = [];
    const transport = createByteTransport(
      options(originOf(listener), {
        maxSockets: 1,
        signer: {
          headerNames: ["authorization"],
          sign: (input) => {
            signed.push(input.path);
            return { authorization: "signed" };
          },
        },
      }),
    );
    const one = transport.request(get("/one"));
    const cancel = new AbortController();
    const cancelled = transport.request(get("/cancelled", { signal: cancel.signal }));
    const two = transport.request(get("/two"));
    const first = await reached[0];
    expect(signed).toEqual(["/one"]);
    cancel.abort();
    const stopped = (await rejection(cancelled)) as CallerFailure;
    first.writeHead(200, { "content-length": "0" });
    first.end();
    await one;
    // The second request reaches the listener only once it is signed and sent.
    const second = await reached[1];
    second.writeHead(200, { "content-length": "0" });
    second.end();
    await two;
    transport.close();
    expect({ kind: stopped.kind, signed, seen: listener.seen.map(({ url }) => url) }).toEqual({
      kind: "aborted",
      signed: ["/one", "/two"],
      seen: ["/one", "/two"],
    });
  });

  test("a signer that throws rejects with its error and frees its slot", async () => {
    const listener = await httpListener(jsonAnswer(200, "{}"));
    const thrownBySigner = new Error("the signer could not sign");
    let calls = 0;
    const transport = createByteTransport(
      options(originOf(listener), {
        maxSockets: 1,
        signer: {
          headerNames: ["authorization"],
          sign: () => {
            calls += 1;
            if (calls === 1) throw thrownBySigner;
            return { authorization: "signed" };
          },
        },
      }),
    );
    const error = await rejection(transport.request(get("/first")));
    expect({ same: error === thrownBySigner, accepted: listener.accepted() }).toEqual({ same: true, accepted: 0 });
    const next = await transport.request(get("/second"));
    transport.close();
    expect({ status: next.status, seen: listener.seen.map(({ url }) => url) }).toEqual({
      status: 200,
      seen: ["/second"],
    });

    // Connection headers never carry Authorization, and a signer returning a name it did not list is refused.
    const origin = originOf(listener);
    const credentialHeader = thrown(() =>
      createByteTransport(options(origin, { headers: { authorization: crypto.randomUUID() } })),
    );
    const unlisted = createByteTransport(
      options(origin, { signer: { headerNames: ["authorization"], sign: () => ({ "x-other": "v" }) } }),
    );
    const refused = await rejection(unlisted.request(get("/unlisted")));
    unlisted.close();
    expect([credentialHeader instanceof CallerRefusal, refused instanceof CallerRefusal]).toEqual([true, true]);
    expect(listener.seen.map(({ url }) => url)).toEqual(["/second"]);
  });
});

describe("TLS", () => {
  test("an https origin states its verification and identity, and the certificate is checked against the stated identity", async () => {
    const secure = await httpsListener(material.byName, (_request, response) => {
      response.writeHead(200, { "content-length": "2" });
      response.end("ok");
    });
    const origin = originOf(secure, "https");
    const unstated: unknown[] = [null, { identity: NAME_IDENTITY }, { rejectUnauthorized: true, identity: "" }];
    for (const tls of unstated) {
      const error = thrown(() => createByteTransport(options(origin, { tls: tls as TlsMaterial | null })));
      expect(error).toBeInstanceOf(CallerRefusal);
    }
    // The dialled host is db.test, which the certificate does not name: the stated identity is the tunnel's far end.
    const trusted = createByteTransport(
      options(origin, { tls: { rejectUnauthorized: true, ca: Buffer.from(material.ca), identity: NAME_IDENTITY } }),
    );
    const answer = await trusted.request(get("/b/k"));
    trusted.close();
    const other = createByteTransport(
      options(origin, { tls: { rejectUnauthorized: true, ca: Buffer.from(material.ca), identity: "other.test" } }),
    );
    const failure = (await rejection(other.request(get("/b/k")))) as CallerFailure;
    other.close();
    expect(answer.bytes.toString("latin1")).toBe("ok");
    expect({ caller: failure instanceof CallerFailure, kind: failure.kind }).toEqual({ caller: true, kind: "tls" });
    expect(secure.seen.map(({ servername }) => servername)).toEqual([NAME_IDENTITY]);
  });
});

describe("the caller's errors", () => {
  test("every refusal and failure is the caller's own error", async () => {
    const origin = httpOrigin("http", HOST, 9000, failures.refusal);
    const refusals = [
      thrown(() => createByteTransport(options(origin, { maxSockets: 0 }))),
      thrown(() => createByteTransport(options(origin, { responseHeaders: { names: ["set-cookie"] } }))),
      thrown(() => createByteTransport(options(origin, { requestHeaderNames: ["host"] }))),
    ];
    expect(refusals.map((error) => error instanceof CallerRefusal)).toEqual([true, true, true]);
    for (const member of ["refusal", "failure", "unreachable"] as const) {
      const partial = { ...failures, [member]: undefined };
      const error = thrown(() =>
        createByteTransport({ ...options(origin), failures: partial } as unknown as ByteTransportOptions),
      );
      expect({ type: error instanceof TypeError, message: (error as Error).message }).toEqual({
        type: true,
        message: `Invalid failures: expected a function under ${member}`,
      });
    }
    const listener = await httpListener(jsonAnswer(200, "{}"));
    const transport = createByteTransport(options(originOf(listener)));
    const badTarget = await rejection(transport.request(get("/b/../k?")));
    const badTruncate = await rejection(transport.request(get("/b/k", { maxResponseBytes: 4, truncateAt: 5 })));
    transport.close();
    const closed = (await rejection(transport.request(get("/b/k")))) as CallerFailure;
    expect([badTarget instanceof CallerRefusal, badTruncate instanceof CallerRefusal]).toEqual([true, true]);
    expect({ caller: closed instanceof CallerFailure, kind: closed.kind, message: closed.message }).toEqual({
      caller: true,
      kind: "aborted",
      message: CLOSED,
    });
  });

  test("no failure sentence carries a header value or a query string", async () => {
    const query = crypto.randomUUID();
    const signature = crypto.randomUUID();
    const connection = crypto.randomUUID();
    const listener = await httpListener((request, response) => {
      if (request.url?.startsWith("/moved")) {
        response.writeHead(301, { location: `http://elsewhere.test/${query}?q=${query}` });
        response.end();
      } else if (request.url?.startsWith("/cut")) {
        response.writeHead(200, { "content-length": "100" });
        response.write("partial");
        request.socket.destroy();
      } else {
        response.writeHead(200, { "content-length": "100" });
        response.end("x".repeat(100));
      }
    });
    const transport = createByteTransport(
      options(originOf(listener), {
        headers: { "x-connection": connection },
        signer: { headerNames: ["authorization"], sign: () => ({ authorization: signature }) },
      }),
    );
    const target = (path: string) => ({ path, query: `q=${query}` });
    const errors = [
      await rejection(transport.request(get("/moved", { target: target("/moved") }))),
      await rejection(transport.request(get("/big", { target: target("/big"), maxResponseBytes: 8 }))),
      await rejection(transport.request(get("/cut", { target: target("/cut") }))),
    ];
    transport.close();
    expect(errors.map((error) => (error as CallerFailure).kind)).toEqual(["redirect", "too-large", "network"]);
    for (const error of errors) {
      const text = `${(error as Error).message} ${JSON.stringify((error as CallerFailure).detail ?? null)}`;
      for (const marker of [query, signature, connection]) expect(text).not.toContain(marker);
    }
  });
});
