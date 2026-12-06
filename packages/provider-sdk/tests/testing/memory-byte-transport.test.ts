/**
 * The memory byte transport of `@libredb/provider-sdk/testing`, `memoryByteTransport`: a byte transport with no socket,
 * whose answers a test states, built from the wire transport's own request-side and answer-side rules.
 *
 * What the wire transport refuses is refused here before the answerer is called; the answerer is handed every header
 * the wire transport would write, the signer's among them; the cap, the cut, a redirect and a 101 fail as on the wire;
 * a signal or close() ends a request the answerer never answers. One table of requests and answers is run through
 * `createByteTransport` against a raw listener on 127.0.0.1 and through the memory transport, and the two answer
 * alike. A test waits on the rejection itself or on a signal the answerer gives, never on a timer.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { LookupFunction } from "node:net";
import {
  type ByteRequest,
  type ByteResponse,
  type ByteTransport,
  type ByteTransportOptions,
  createByteTransport,
  httpOrigin,
  type SigningInput,
  type TransportFailureDetail,
  type TransportFailureKind,
  type TransportFailures,
} from "@libredb/provider-sdk/net";
import { type MemoryByteAnswer, type MemoryByteSent, memoryByteTransport } from "@libredb/provider-sdk/testing";
import { closeAll, rawListener } from "../helpers/net-fixtures";

class CallerRefusal extends Error {}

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

const HOST = "db.test";
const CLOSED = "The connection was closed, so the request did not complete";
const SWITCHED_PROTOCOLS =
  "The server switched the connection to another protocol, and this transport reads HTTP only, so the response was not read";

const loopback = ((_hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
  if (options.all === true) callback(null, [{ address: "127.0.0.1", family: 4 }]);
  else callback(null, "127.0.0.1", 4);
}) as unknown as LookupFunction;

function options(port: number, overrides: Partial<ByteTransportOptions> = {}): ByteTransportOptions {
  return {
    origin: httpOrigin("http", HOST, port, failures.refusal),
    tls: null,
    maxSockets: 2,
    headers: { "x-connection": "c" },
    requestHeaderNames: ["range"],
    responseHeaders: { names: ["content-range", "x-amz-bucket-region"], prefixes: ["x-amz-meta-"] },
    lookup: () => loopback,
    failures,
    ...overrides,
  };
}

function get(path: string, overrides: Partial<ByteRequest> = {}): ByteRequest {
  return {
    method: "GET",
    target: { path, query: "" },
    signal: AbortSignal.timeout(5000),
    maxResponseBytes: 64,
    ...overrides,
  };
}

async function rejection(pending: Promise<unknown>): Promise<unknown> {
  try {
    await pending;
  } catch (error) {
    return error;
  }
  throw new Error("expected the request to fail");
}

function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw");
}

afterEach(async () => {
  await closeAll();
});

describe("answered from memory", () => {
  test("a HEAD and a ranged GET are answered from memory with the headers the wire transport would send", async () => {
    const sent: MemoryByteSent[] = [];
    const transport = memoryByteTransport(options(9000), (request) => {
      sent.push(request);
      return request.method === "HEAD"
        ? { status: 200, headers: [["Content-Length", "1000"]], body: Buffer.from("never read") }
        : { status: 206, headers: [["Content-Range", "bytes 2-5/10"]], body: Buffer.from("cdef") };
    });
    const head = await transport.request({ ...get("/b/k"), method: "HEAD" });
    const ranged = await transport.request(get("/b/k", { headers: { range: "bytes=2-5" } }));
    transport.close();
    expect({ status: head.status, bytes: head.bytes.length, truncated: head.truncated }).toEqual({
      status: 200,
      bytes: 0,
      truncated: false,
    });
    expect({ status: ranged.status, bytes: ranged.bytes.toString("latin1"), headers: ranged.headers }).toEqual({
      status: 206,
      bytes: "cdef",
      headers: [["content-range", "bytes 2-5/10"]],
    });
    expect(sent.map(({ method, target, headers }) => ({ method, target, headers }))).toEqual([
      {
        method: "HEAD",
        target: { path: "/b/k", query: "" },
        headers: { "x-connection": "c", host: `${HOST}:9000`, "accept-encoding": "identity" },
      },
      {
        method: "GET",
        target: { path: "/b/k", query: "" },
        headers: { "x-connection": "c", range: "bytes=2-5", host: `${HOST}:9000`, "accept-encoding": "identity" },
      },
    ]);
    expect(Object.isFrozen(sent[0]?.headers)).toBe(true);
  });

  test("the signer is called once with the Host sent", async () => {
    const credential = crypto.randomUUID();
    const inputs: SigningInput[] = [];
    const sent: MemoryByteSent[] = [];
    const transport = memoryByteTransport(
      options(9000, {
        signer: {
          headerNames: ["authorization"],
          sign: (input) => {
            inputs.push(input);
            return { authorization: credential };
          },
        },
      }),
      (request) => {
        sent.push(request);
        return { status: 200 };
      },
    );
    await transport.request(get("/b/k", { target: { path: "/b/k", query: "x-id=GetObject" } }));
    transport.close();
    expect(inputs.length).toBe(1);
    expect({
      host: inputs[0]?.host,
      path: inputs[0]?.path,
      query: inputs[0]?.query,
      body: inputs[0]?.body,
      signed: inputs[0]?.headers,
    }).toEqual({
      host: sent[0]?.headers.host,
      path: "/b/k",
      query: "x-id=GetObject",
      body: "",
      signed: { "x-connection": "c", host: `${HOST}:9000`, "accept-encoding": "identity" },
    });
    expect(sent[0]?.headers.authorization).toBe(credential);
  });

  test("what the wire transport refuses is refused before the answerer is called", async () => {
    let called = 0;
    const answer = (): MemoryByteAnswer => {
      called += 1;
      return { status: 200 };
    };
    const refusedAtBuild = [
      thrown(() => memoryByteTransport(options(9000, { responseHeaders: { names: ["set-cookie"] } }), answer)),
      thrown(() => memoryByteTransport(options(9000, { maxSockets: 0 }), answer)),
      thrown(() => memoryByteTransport(options(9000, { headers: { authorization: crypto.randomUUID() } }), answer)),
    ];
    const lookupRefusal = new Error("the egress service refused this destination");
    const refusedLookup = thrown(() =>
      memoryByteTransport(
        options(9000, {
          lookup: () => {
            throw lookupRefusal;
          },
        }),
        answer,
      ),
    );
    const transport = memoryByteTransport(options(9000), answer);
    const refusedRequests = [
      await rejection(transport.request({ ...get("/b/k"), method: "PUT" } as unknown as ByteRequest)),
      await rejection(transport.request(get("/b/../k?x"))),
      await rejection(transport.request(get("/b/k", { headers: { "if-match": "x" } }))),
      await rejection(transport.request(get("/b/k", { truncateAt: 65 }))),
      await rejection(transport.request(get("/b/k", { maxResponseBytes: 0 }))),
    ];
    transport.close();
    expect(refusedAtBuild.map((error) => error instanceof CallerRefusal)).toEqual([true, true, true]);
    expect(refusedLookup).toBe(lookupRefusal);
    expect(refusedRequests.map((error) => error instanceof CallerRefusal)).toEqual([true, true, true, true, true]);
    expect((refusedRequests[0] as Error).message).toBe("Invalid method: this transport sends GET and HEAD only");
    expect(called).toBe(0);
  });

  test("a body past the cap, a redirect and a 101 fail as on the wire", async () => {
    const transport = memoryByteTransport(options(9000), (request) => {
      if (request.target.path === "/big") return { status: 200, body: Buffer.alloc(9) };
      if (request.target.path === "/cut") return { status: 200, body: Buffer.from("0123456789") };
      if (request.target.path === "/moved") {
        return {
          status: 301,
          headers: [
            ["Location", "http://elsewhere.test/next"],
            ["x-amz-bucket-region", "eu-west-1"],
          ],
        };
      }
      return { status: 101 };
    });
    const big = (await rejection(transport.request(get("/big", { maxResponseBytes: 8 })))) as CallerFailure;
    const cut = await transport.request(get("/cut", { truncateAt: 4 }));
    const moved = (await rejection(transport.request(get("/moved")))) as CallerFailure;
    const switched = (await rejection(transport.request(get("/switch")))) as CallerFailure;
    transport.close();
    expect([big, moved, switched].map((error) => [error instanceof CallerFailure, error.kind])).toEqual([
      [true, "too-large"],
      [true, "redirect"],
      [true, "network"],
    ]);
    expect({ bytes: cut.bytes.toString("latin1"), truncated: cut.truncated }).toEqual({
      bytes: "0123",
      truncated: true,
    });
    expect(moved.message).toBe(
      "The server answered HTTP 301, a redirect to http://elsewhere.test, and redirects are not followed",
    );
    expect(moved.detail?.redirect).toEqual({
      status: 301,
      headers: [["x-amz-bucket-region", "eu-west-1"]],
      headersTruncated: false,
    });
    expect(switched.message).toBe(SWITCHED_PROTOCOLS);
  });

  test("a signal or close() ends a request the answerer never answers", async () => {
    let reached: () => void = () => {};
    let arrival = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const thrownByAnswerer = new Error("the answerer failed");
    const transport = memoryByteTransport(options(9000), (request) => {
      reached();
      if (request.target.path === "/throws") throw thrownByAnswerer;
      return new Promise<MemoryByteAnswer>(() => {});
    });
    const cancel = new AbortController();
    const cancelled = transport.request(get("/held", { signal: cancel.signal }));
    await arrival;
    cancel.abort();
    const stopped = (await rejection(cancelled)) as CallerFailure;
    const deadline = (await rejection(
      transport.request(get("/held", { signal: AbortSignal.timeout(20) })),
    )) as CallerFailure;
    const throwing = await rejection(transport.request(get("/throws")));
    arrival = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const held = transport.request(get("/held"));
    await arrival;
    transport.close();
    const closed = (await rejection(held)) as CallerFailure;
    const later = (await rejection(transport.request(get("/held")))) as CallerFailure;
    expect(
      [stopped, deadline, closed, later].map((error) => ({
        caller: error instanceof CallerFailure,
        kind: error.kind,
        message: error.message,
      })),
    ).toEqual([
      { caller: true, kind: "aborted", message: "The request was cancelled" },
      { caller: true, kind: "timeout", message: "The request did not finish within its time limit" },
      { caller: true, kind: "aborted", message: CLOSED },
      { caller: true, kind: "aborted", message: CLOSED },
    ]);
    expect(throwing).toBe(thrownByAnswerer);
  });

  test("an answer the transport cannot read rejects the request with what reading it threw", async () => {
    const transport = memoryByteTransport(options(9000), (request) =>
      request.target.path === "/nothing"
        ? (undefined as unknown as MemoryByteAnswer)
        : ({ status: 200, body: 5 } as unknown as MemoryByteAnswer),
    );
    const nothing = await rejection(transport.request(get("/nothing")));
    const numberBody = await rejection(transport.request(get("/number")));
    expect([nothing, numberBody].map((error) => error instanceof TypeError)).toEqual([true, true]);
  });
});

/** One row of the equivalence table: a request, and the answer a server writes for it. */
interface Row {
  readonly label: string;
  readonly request: ByteRequest;
  readonly status: number;
  readonly reason: string;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: string;
}

const ROWS: readonly Row[] = [
  {
    label: "a GET with repeated headers in mixed case",
    request: get("/plain"),
    status: 200,
    reason: "OK",
    headers: [
      ["Content-Type", "application/octet-stream"],
      ["content-type", "text/plain"],
      ["Content-Encoding", "gzip"],
      ["content-encoding", "br"],
      ["Retry-After", "5"],
      ["retry-after", "9"],
      ["X-Amz-Meta-A", "1"],
      ["x-amz-meta-a", "2"],
      ["Set-Cookie", "session=x"],
    ],
    body: "hello",
  },
  {
    label: "a HEAD",
    request: { ...get("/head"), method: "HEAD" },
    status: 200,
    reason: "OK",
    headers: [["Content-Type", "application/xml"]],
    body: "never read",
  },
  {
    label: "a ranged GET",
    request: get("/range", { headers: { range: "bytes=2-5" } }),
    status: 206,
    reason: "Partial Content",
    headers: [["Content-Range", "bytes 2-5/10"]],
    body: "cdef",
  },
  {
    label: "a body past the cap",
    request: get("/big", { maxResponseBytes: 4 }),
    status: 200,
    reason: "OK",
    headers: [],
    body: "12345",
  },
  {
    label: "a cut",
    request: get("/cut", { truncateAt: 3 }),
    status: 200,
    reason: "OK",
    headers: [],
    body: "0123456789",
  },
  {
    label: "a redirect",
    request: get("/moved"),
    status: 302,
    reason: "Found",
    headers: [
      ["Location", "http://elsewhere.test/next?k=v"],
      ["X-Amz-Bucket-Region", "eu-west-1"],
    ],
    body: "",
  },
  { label: "a 101", request: get("/switch"), status: 101, reason: "Switching Protocols", headers: [], body: "" },
  {
    label: "a 404 with a body",
    request: get("/missing"),
    status: 404,
    reason: "Not Found",
    headers: [["Content-Type", "application/xml"]],
    body: "<Error/>",
  },
];

/** A response or a failure, as the two transports are compared. */
function outcomeOf(settled: { response?: ByteResponse; error?: unknown }): unknown {
  if (settled.response !== undefined) {
    return { ...settled.response, bytes: settled.response.bytes.toString("latin1") };
  }
  const error = settled.error as CallerFailure;
  return { caller: error instanceof CallerFailure, kind: error.kind, message: error.message, detail: error.detail };
}

async function settle(pending: Promise<ByteResponse>): Promise<{ response?: ByteResponse; error?: unknown }> {
  try {
    return { response: await pending };
  } catch (error) {
    return { error };
  }
}

describe("the same as the wire", () => {
  test("one table of requests answers the same over a socket and from memory", async () => {
    const rowOf = (path: string): Row => {
      const row = ROWS.find(({ request }) => request.target.path === path);
      if (row === undefined) throw new Error(`no row for ${path}`);
      return row;
    };
    const listener = await rawListener((request) => {
      const row = rowOf(request.lines[0]?.split(" ")[1] ?? "");
      const lines = row.headers.map(([name, value]) => `${name}: ${value}\r\n`).join("");
      const framing = row.status === 101 ? "" : `Content-Length: ${row.body.length}\r\nConnection: close\r\n`;
      const body = row.request.method === "HEAD" || row.status === 101 ? "" : row.body;
      return {
        bytes: Buffer.from(`HTTP/1.1 ${row.status} ${row.reason}\r\n${lines}${framing}\r\n${body}`, "latin1"),
        end: row.status !== 101,
      };
    });
    const signer = { headerNames: ["authorization"], sign: () => ({ authorization: "signed" }) };
    const wire: ByteTransport = createByteTransport(options(listener.port, { signer }));
    const sent: MemoryByteSent[] = [];
    const memory = memoryByteTransport(options(listener.port, { signer }), (request) => {
      sent.push(request);
      const row = rowOf(request.target.path);
      return { status: row.status, headers: row.headers, body: Buffer.from(row.body, "latin1") };
    });
    for (const row of ROWS) {
      // oxlint-disable-next-line no-await-in-loop -- one row at a time, so a mismatch names its row.
      const overWire = outcomeOf(await settle(wire.request(row.request)));
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const fromMemory = outcomeOf(await settle(memory.request(row.request)));
      expect({ label: row.label, outcome: fromMemory }).toEqual({ label: row.label, outcome: overWire });
    }
    wire.close();
    memory.close();
    // The headers the answerer was handed are the headers written on the wire, but Connection, which node:http adds.
    const written = listener.requests.map((request) =>
      Object.fromEntries(
        request.lines
          .slice(1)
          .map((line) => [line.slice(0, line.indexOf(":")).toLowerCase(), line.slice(line.indexOf(":") + 1).trim()])
          .filter(([name]) => name !== "connection"),
      ),
    );
    expect(sent.map(({ headers }) => headers)).toEqual(written);
  });
});
