/**
 * The request that carries a statement over ClickHouse's HTTP interface (src/http-transport.ts).
 *
 * Ported by title from Studio's tests/unit/db/clickhouse/http-transport.test.ts at the parent of the move (4ea90e7c0).
 * The legacy transport dialled with `fetch`, which that suite replaced per test; the package's transport dials with the
 * SDK's text transport, which never reads `fetch`, so the server here is a real loopback HTTP listener
 * (tests/helpers/http-server.ts) and every request reaches it over a socket. A legacy case that held a `fetch` option
 * (`redirect: "manual"`, the request's signal) holds the behaviour that option bought instead. The reading of an answer
 * once it arrived is results.ts's, held by tests/unit/results.test.ts; here it is reached only to show the four
 * response headers the request names arrive at the reader.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { lookup as dnsLookup } from "node:dns";
import type { LookupFunction } from "node:net";
import type { LookupSource } from "@libredb/provider-sdk/net";
import { REFUSED_LOOPBACK_PORT } from "@libredb/provider-sdk/testing";
import { ClickHouseConfigError, mapClickHouseError } from "../../src/errors";
import { openHttpTransport } from "../../src/http-transport";
import {
  CLICKHOUSE_UNKNOWN_ERROR_NAME,
  ClickHouseBodyLimitError,
  ClickHouseDeadlineError,
  type ClickHouseEndpoint,
  ClickHouseTransportError,
} from "../../src/transport";
import {
  type HttpReply,
  type HttpServer,
  LOOPBACK_LOOKUP,
  type ReceivedRequest,
  startHttpServer,
} from "../helpers/http-server";
import { writeReply } from "../helpers/scripted-server";

// ============================================================================
// Harness
// ============================================================================

/**
 * `SELECT id, big FROM tx_probe LIMIT 1` as the server returned it: UInt64 quoted because the request asks for it,
 * `statistics` in seconds, and the `rows_before_limit_at_least` a LIMIT adds.
 */
const SELECT_BODY = JSON.stringify({
  meta: [
    { name: "id", type: "Int32" },
    { name: "big", type: "UInt64" },
  ],
  data: [[1, "18446744073709551615"]],
  rows: 1,
  rows_before_limit_at_least: 2,
  statistics: { elapsed: 0.001164102, rows_read: 2, bytes_read: 12 },
});

const SELECT_REPLY: HttpReply = { body: SELECT_BODY };

let server: HttpServer;
/** The password each connection is built with, made up at run time. */
let secret = "";

beforeAll(async () => {
  server = await startHttpServer(() => SELECT_REPLY);
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  server.received.length = 0;
  server.replyFor = () => SELECT_REPLY;
  secret = randomUUID();
});

function endpoint(overrides: Partial<ClickHouseEndpoint> = {}): ClickHouseEndpoint {
  return {
    host: "127.0.0.1",
    port: server.port,
    secure: false,
    identity: "127.0.0.1",
    tunnelled: false,
    user: "libredb",
    password: secret,
    database: "demo",
    ...overrides,
  };
}

/** A transport over the loopback listener, its endpoint `overrides` apart; a member set to undefined is left out. */
function transport(overrides: Partial<ClickHouseEndpoint> = {}, lookup: LookupSource = LOOPBACK_LOOKUP) {
  const stated = Object.fromEntries(
    Object.entries(endpoint(overrides)).filter(([, value]) => value !== undefined),
  ) as unknown as ClickHouseEndpoint;
  return openHttpTransport(stated, lookup);
}

const signal = () => AbortSignal.timeout(10_000);

function lastRequest(): ReceivedRequest {
  const request = server.received.at(-1);
  if (request === undefined) throw new Error("no request reached the listener");
  return request;
}

function lastParam(name: string): string | null {
  return lastRequest().params.get(name);
}

/** The error a run rejected with, or a failed expectation if it resolved. */
async function captureError(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run();
  } catch (caught) {
    return caught as Error;
  }
  throw new Error("the transport resolved where it should have thrown");
}

/** The contract kind a failure is raised to Studio as, through the package's mapping. */
function kindOf(error: unknown): unknown {
  return (mapClickHouseError(error) as { kind?: unknown }).kind;
}

// ============================================================================
// The request
// ============================================================================

describe("ClickHouseHttpTransport request", () => {
  test("posts the statement verbatim as the body of a request to /", async () => {
    await transport().query("SELECT id, big FROM tx_probe LIMIT 1", { signal: signal() });

    expect(lastRequest().method).toBe("POST");
    expect(lastRequest().body).toBe("SELECT id, big FROM tx_probe LIMIT 1");
    expect(lastRequest().path).toBe("/");
    // A text body under the content type the legacy fetch wrote for a string body, never a JSON content type.
    expect(lastRequest().headers["content-type"]).toBe("text/plain; charset=UTF-8");
  });

  test("asks the server for the envelope the reader parses, after the caller's settings", async () => {
    await transport().query("SELECT 1", { signal: signal() });

    expect(lastParam("default_format")).toBe("JSONCompact");
    expect(lastParam("output_format_json_quote_64bit_integers")).toBe("1");
    expect(lastParam("output_format_json_quote_decimals")).toBe("1");
    expect(lastParam("output_format_json_quote_denormals")).toBe("1");
  });

  test("sends the connection's database as a URL parameter", async () => {
    await transport().query("SELECT 1", { signal: signal() });

    expect(lastParam("database")).toBe("demo");
  });

  test("lets one statement target another database without rewriting its SQL", async () => {
    await transport().query("SELECT 1", { database: "system", signal: signal() });

    expect(lastParam("database")).toBe("system");
    expect(lastRequest().body).toBe("SELECT 1");
  });

  test("omits the database parameter when the connection pins none", async () => {
    await transport({ database: undefined }).query("SELECT 1", { signal: signal() });

    expect(lastParam("database")).toBeNull();
  });

  test("passes per-statement settings through as URL parameters", async () => {
    await transport().query("SELECT 1", {
      settings: { max_execution_time: 5, allow_experimental_analyzer: true, log_comment: "probe" },
      signal: signal(),
    });

    expect(lastParam("max_execution_time")).toBe("5");
    expect(lastParam("allow_experimental_analyzer")).toBe("true");
    expect(lastParam("log_comment")).toBe("probe");
  });

  // The reader assumes the envelope the request asked for. A caller that could set the format through settings would
  // turn every result into raw text.
  test("does not let a setting hijack the response format", async () => {
    await transport().query("SELECT 1", {
      settings: {
        default_format: "TSV",
        output_format_json_quote_64bit_integers: 0,
        output_format_json_quote_decimals: 0,
        output_format_json_quote_denormals: 0,
        database: "other",
      },
      signal: signal(),
    });

    expect(lastParam("default_format")).toBe("JSONCompact");
    expect(lastParam("output_format_json_quote_64bit_integers")).toBe("1");
    expect(lastParam("output_format_json_quote_decimals")).toBe("1");
    expect(lastParam("output_format_json_quote_denormals")).toBe("1");
    expect(lastParam("database")).toBe("demo");
  });

  test("sends the query id the statement runs under, and none when the caller names none", async () => {
    const queryId = randomUUID();

    await transport().query("SELECT 1", { queryId, signal: signal() });
    expect(lastParam("query_id")).toBe(queryId);

    await transport().query("SELECT 1", { signal: signal() });
    expect(lastParam("query_id")).toBeNull();
  });

  test("authenticates with HTTP Basic", async () => {
    await transport().query("SELECT 1", { signal: signal() });

    expect(lastRequest().headers.authorization).toBe(`Basic ${Buffer.from(`libredb:${secret}`).toString("base64")}`);
  });

  test("sends an empty password rather than dropping the header", async () => {
    await transport({ password: undefined }).query("SELECT 1", { signal: signal() });

    expect(lastRequest().headers.authorization).toBe(`Basic ${Buffer.from("libredb:").toString("base64")}`);
  });

  // Measured: an empty Basic username is a hard failure - "Code: 516 ... Got an empty user name from Authorization HTTP
  // header" - whereas sending no header at all resolves to the `default` user, which is what a stock local install
  // expects. So a connection without a user must send no header.
  test("sends no authorization header when the connection names no user", async () => {
    await transport({ user: undefined }).query("SELECT 1", { signal: signal() });

    expect(lastRequest().headers.authorization).toBeUndefined();
  });

  test("answers the four headers the reader reads: a write's count, the format, the exception code and the fence", async () => {
    server.replyFor = () => writeReply("2");
    expect((await transport().query("INSERT INTO t VALUES (1), (2)", { signal: signal() })).mutationCount).toBe(2);

    server.replyFor = () => ({ body: "1\n", format: "TSV" });
    expect((await transport().query("SELECT 1 FORMAT TSV", { signal: signal() })).rawText).toBe("1\n");

    // A body with no `Code:` prefix to read the code from, so the code comes from the header the request named.
    server.replyFor = () => ({ status: 404, exceptionCode: 60, body: "Table demo.nope does not exist" });
    const failed = await captureError(() => transport().query("SELECT * FROM nope", { signal: signal() }));
    expect((failed as ClickHouseTransportError).code).toBe(60);

    const tag = randomUUID().replaceAll("-", "");
    server.replyFor = () => ({
      headers: { "x-clickhouse-exception-tag": tag },
      body: `{"meta":[{"name":"n","type":"UInt8"}],"data":[[1],\n__exception__\n${tag}\nCode: 395. DB::Exception: boom. (FUNCTION_THROW_IF_VALUE_IS_NON_ZERO)\n61 ${tag}\n__exception__\n`,
    });
    const aborted = await captureError(() => transport().query("SELECT throwIf(1)", { signal: signal() }));
    expect((aborted as ClickHouseTransportError).code).toBe(395);
  });

  // A header value past the SDK's bound refuses the whole answer unread: it is never cut to the bound and read.
  test("a response header value past its bound is refused, never cut", async () => {
    const marker = randomUUID();
    server.replyFor = () => ({
      headers: { "x-clickhouse-exception-tag": marker.repeat(300) },
      body: SELECT_BODY,
    });

    const error = await captureError(() => transport().query("SELECT 1", { signal: signal() }));

    expect(error).toBeInstanceOf(ClickHouseBodyLimitError);
    expect(error.message).toContain("x-clickhouse-exception-tag");
    expect(error.message).not.toContain(marker);
  });
});

// ============================================================================
// The endpoint
// ============================================================================

describe("ClickHouseHttpTransport endpoint", () => {
  /** A lookup source that records the host it is asked for and answers the runtime's own resolver. */
  function recordingLookup(asked: string[]): LookupSource {
    return (host) => {
      asked.push(host);
      return dnsLookup as unknown as LookupFunction;
    };
  }

  // A bare IPv6 literal is not a legal URL authority, so it has to be bracketed or the request never leaves the
  // process. The origin is built before any socket, and the lookup source is asked for its host then.
  test("brackets a bare IPv6 host", () => {
    const asked: string[] = [];

    transport({ host: "::1", identity: "::1" }, recordingLookup(asked)).close();

    expect(asked).toEqual(["[::1]"]);
  });

  test("leaves an already-bracketed IPv6 host alone", () => {
    const asked: string[] = [];

    transport({ host: "[::1]", identity: "::1" }, recordingLookup(asked)).close();

    expect(asked).toEqual(["[::1]"]);
  });

  // A host is spliced into nothing: one that would rewrite the URL around it is refused before the transport exists,
  // so no request can carry the credential.
  test.each(["evil.example/steal?", "user@evil.example", "db#x", "db\\evil", "db%2f", "db evil"])(
    "refuses the host %p before any request is sent",
    (host) => {
      expect(() => transport({ host })).toThrow(ClickHouseConfigError);
      expect(server.received).toHaveLength(0);
    },
  );

  test.each([0, 65536, 1.5, "8123abc"])("refuses the port %p before any request is sent", (port) => {
    expect(() => transport({ port: port as number })).toThrow(ClickHouseConfigError);
    expect(server.received).toHaveLength(0);
  });

  test("builds the URL without the query parameters reaching the path", async () => {
    await transport().query("SELECT 1", { database: "a/b?c#d", signal: signal() });

    expect(lastRequest().path).toBe("/");
    expect(lastParam("database")).toBe("a/b?c#d");
  });
});

// ============================================================================
// Redirects
// ============================================================================

describe("ClickHouseHttpTransport redirects", () => {
  test("refuses a 3xx response with a ConnectionError naming only the target origin", async () => {
    server.replyFor = () => ({
      status: 302,
      body: "",
      format: null,
      summary: null,
      headers: { location: `https://evil.example:9443/steal?token=${secret}` },
    });

    const error = await captureError(() => transport().query("SELECT 1", { signal: signal() }));

    expect(kindOf(error)).toBe("connection");
    expect(error.message).toContain("HTTP 302");
    expect(error.message).toContain("https://evil.example:9443");
    expect(error.message).not.toContain(secret);
    expect(server.received).toHaveLength(1);
  });

  // Two real sockets: the redirect target must never see a request, and above all never the Authorization header.
  test("does not follow a real redirect to another server", async () => {
    const target = await startHttpServer(() => SELECT_REPLY);
    server.replyFor = () => ({
      status: 307,
      body: "",
      format: null,
      summary: null,
      headers: { location: `http://127.0.0.1:${target.port}/` },
    });

    try {
      const error = await captureError(() => transport().query("SELECT 1", { signal: signal() }));

      expect(kindOf(error)).toBe("connection");
      expect(target.received).toEqual([]);
    } finally {
      await target.close();
    }
  });
});

// ============================================================================
// Failures that are not the server's
// ============================================================================

describe("ClickHouseHttpTransport transport failures", () => {
  test("reports a client-side timeout as a timeout, so the shared mapping classifies it", async () => {
    server.replyFor = () => ({ behaviour: "hang" });

    const error = await captureError(() => transport().query("SELECT 1", { signal: AbortSignal.timeout(50) }));

    expect(error).toBeInstanceOf(ClickHouseDeadlineError);
    expect((error as ClickHouseTransportError).code).toBe(0);
    expect(kindOf(error)).toBe("timeout");
  });

  test("aborts the in-flight request once the deadline passes", async () => {
    server.replyFor = () => ({ behaviour: "stall", body: SELECT_BODY });

    const error = await captureError(() => transport().query("SELECT 1", { signal: AbortSignal.timeout(50) }));

    expect(error).toBeInstanceOf(ClickHouseDeadlineError);
    expect(error.message).toBe("ClickHouse request failed: The request did not finish within its time limit");
  });

  // Every throw out of the seam has to be a ClickHouseTransportError, or the provider's `instanceof` branches fall
  // through to a generic message.
  test("normalizes a refused connection", async () => {
    const error = await captureError(async () =>
      transport({ port: REFUSED_LOOPBACK_PORT }).query("SELECT 1", { signal: signal() }),
    );

    expect(error).toBeInstanceOf(ClickHouseTransportError);
    expect((error as ClickHouseTransportError).code).toBe(0);
    expect(error.name).toBe(CLICKHOUSE_UNKNOWN_ERROR_NAME);
    expect((error as ClickHouseTransportError).failure).toBe("refused");
    expect(kindOf(error)).toBe("connection");
  });

  test("a refused connection names the refusal and the address, on Node and on Bun", async () => {
    const error = await captureError(() =>
      transport({ port: REFUSED_LOOPBACK_PORT }).query("SELECT 1", { signal: signal() }),
    );

    expect(error.message).toBe(`ClickHouse request failed: connection refused at 127.0.0.1:${REFUSED_LOOPBACK_PORT}`);
  });

  test("normalizes an aborted request", async () => {
    server.replyFor = () => ({ behaviour: "hang" });
    const cancel = new AbortController();
    const sent = server.arrival("SELECT sleep(3)");
    const run = transport().query("SELECT sleep(3)", { signal: cancel.signal });
    await sent;

    cancel.abort();
    const error = await captureError(() => run);

    expect(error).toBeInstanceOf(ClickHouseTransportError);
    expect(error).not.toBeInstanceOf(ClickHouseDeadlineError);
    expect(error.message).toBe("ClickHouse request failed: The request was cancelled");
  });

  // Through an SSH tunnel or to a host that never answers the SYN, the socket never opens: a deadline then is a
  // connection that never opened, naming where it was dialled, never a slow statement.
  test("a deadline while the socket is still connecting names the address, as a connection failure", async () => {
    const neverAnswers: LookupSource = () => (() => undefined) as unknown as LookupFunction;

    const error = await captureError(() =>
      transport({ host: "ch.example.test", identity: "ch.example.test" }, neverAnswers).query("SELECT 1", {
        signal: AbortSignal.timeout(50),
      }),
    );

    expect(error).toBeInstanceOf(ClickHouseTransportError);
    expect(error).not.toBeInstanceOf(ClickHouseDeadlineError);
    expect(error.message).toMatch(
      new RegExp(`^ClickHouse request failed: ch\\.example\\.test:${server.port} could not be reached within \\d+ms$`),
    );
    expect(kindOf(error)).toBe("connection");
  });

  test("a stream that fails part-way leaves as the seam's own error", async () => {
    server.replyFor = () => ({ behaviour: "cut", body: SELECT_BODY });

    const error = await captureError(() => transport().query("SELECT 1", { signal: signal() }));

    expect(error).toBeInstanceOf(ClickHouseTransportError);
    expect(error).not.toBeInstanceOf(ClickHouseBodyLimitError);
    expect(error.message).toBe("ClickHouse request failed: The server ended the response before it was complete");
  });
});

// ============================================================================
// The body cap
// ============================================================================

describe("ClickHouseHttpTransport body cap", () => {
  test("reads a body within the cap whole", async () => {
    const result = await transport().query("SELECT id, big FROM tx_probe LIMIT 1", {
      maxBodyBytes: 4096,
      signal: signal(),
    });

    expect(result.rows).toEqual([{ id: 1, big: "18446744073709551615" }]);
  });

  test("a body of exactly the cap is read", async () => {
    const result = await transport().query("SELECT 1", {
      maxBodyBytes: Buffer.byteLength(SELECT_BODY),
      signal: signal(),
    });

    expect(result.rows).toHaveLength(1);
  });

  test("stops reading past the cap, and names the cap rather than reading on to count", async () => {
    server.replyFor = () => ({ body: "a".repeat(2400) });

    const error = await captureError(() => transport().query("SELECT 1", { maxBodyBytes: 1000, signal: signal() }));

    expect(error).toBeInstanceOf(ClickHouseBodyLimitError);
    expect(error.message).toBe(
      "ClickHouse request failed: The response exceeded the 1000-byte limit for one response, so it was not read to the end",
    );
  });

  test("counts bytes, not characters", async () => {
    server.replyFor = () => ({ body: "ş".repeat(600), format: "TSV" });

    expect(
      await captureError(() => transport().query("SELECT 1", { maxBodyBytes: 1199, signal: signal() })),
    ).toBeInstanceOf(ClickHouseBodyLimitError);
    const result = await transport().query("SELECT 1", { maxBodyBytes: 1200, signal: signal() });
    expect(result.rawText).toBe("ş".repeat(600));
  });

  test("an empty body under a cap is a write's empty answer", async () => {
    server.replyFor = () => writeReply("2");

    const result = await transport().query("SELECT 1", { maxBodyBytes: 10, signal: signal() });

    expect(result.rows).toEqual([]);
  });

  test("a failure body is capped too", async () => {
    server.replyFor = () => ({ status: 500, exceptionCode: 62, body: "x".repeat(50) });

    expect(
      await captureError(() => transport().query("SELECT 1", { maxBodyBytes: 10, signal: signal() })),
    ).toBeInstanceOf(ClickHouseBodyLimitError);
  });
});

// ============================================================================
// The seam
// ============================================================================

describe("ClickHouseHttpTransport seam", () => {
  test("close destroys the session's sockets, and a statement after it is refused unsent", async () => {
    const session = transport();
    await session.query("SELECT 1", { signal: signal() });

    session.close();
    const error = await captureError(() => session.query("SELECT 2", { signal: signal() }));

    expect(error).toBeInstanceOf(Error);
    expect(server.received.map((request) => request.body)).toEqual(["SELECT 1"]);
  });
});
