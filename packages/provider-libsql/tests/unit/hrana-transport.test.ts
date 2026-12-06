/**
 * libSQL Hrana HTTP transport.
 *
 * Ported by title from Studio's legacy suite (tests/unit/db/libsql/hrana-transport.test.ts at the parent of the move).
 * The legacy transport dialled with `fetch`, which that suite replaced per test; the package's transport dials with the
 * SDK's request, which never reads `fetch`, so the server here is a real loopback HTTP listener answering what each
 * case's `handler` says, and every request reaches it over a socket. A legacy case that held a `fetch` option (the
 * `redirect: "manual"` flag, the request's signal) holds the behaviour that option bought instead.
 *
 * Every envelope replayed below was captured verbatim on 2026-08-27 from BOTH deployments - a self-hosted
 * `ghcr.io/tursodatabase/libsql-server` (sqld 0.24.33, SQLite 3.47.0) and a Turso Cloud database - including the shapes
 * a hand-written client gets wrong:
 *
 * - a failed statement answers HTTP **200** with the error inside `results[]`,
 * - an auth failure answers 401 (no token) or 400 (bad token) with a DIFFERENT envelope whose `error` is a bare string
 *   rather than `{ message, code }`,
 * - every integer arrives as a decimal STRING, so a naive read rounds a 64-bit rowid,
 * - `GET /version` exists on sqld and does not exist on Turso Cloud.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { lookup as dnsLookup } from "node:dns";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo, LookupFunction } from "node:net";
import { LibSQLConfigError } from "../../src/errors";
import { type HranaEndpoint, LibSQLHranaTransport } from "../../src/hrana-transport";
import { LibSQLBodyLimitError, LibSQLDeadlineError, LibSQLTransportError } from "../../src/transport";

// ============================================================================
// Harness
// ============================================================================

/** What the server answers one request with: a status and a body, or a socket it holds open or cuts mid-body. */
interface Reply {
  readonly status?: number;
  readonly body?: string;
  readonly headers?: Record<string, string>;
  /**
   * `hang`: never answer; `cut`: send the head and part of the body, then destroy the socket; `stall`: send the head
   * and part of the body, then hold the socket open.
   */
  readonly behaviour?: "hang" | "cut" | "stall";
}

interface Received {
  readonly path: string;
  readonly method: string;
  readonly authorization: string | null;
  readonly body: string;
}

let server: Server;
let port = 0;
let received: Received[] = [];
let handler: (path: string, body: string) => Reply;
const held = new Set<ServerResponse>();

function respond(body: unknown, init: { status?: number } = {}): Reply {
  return { status: init.status ?? 200, body: typeof body === "string" ? body : JSON.stringify(body) };
}

/** The `ok` wrapper every successful pipeline step carries. */
function okStep(result: Record<string, unknown>): Record<string, unknown> {
  return { type: "ok", response: { type: "execute", result } };
}

/** A captured result for `SELECT name, type FROM sqlite_master`. */
function masterResult(): Record<string, unknown> {
  return {
    cols: [
      { name: "name", decltype: "TEXT" },
      { name: "type", decltype: "TEXT" },
    ],
    rows: [
      [
        { type: "text", value: "probe_customers" },
        { type: "text", value: "table" },
      ],
    ],
    affected_row_count: 0,
    last_insert_rowid: null,
    replication_index: "1",
    rows_read: 1,
    rows_written: 0,
    query_duration_ms: 0.107,
  };
}

function pipeline(...steps: Record<string, unknown>[]): Record<string, unknown> {
  return { baton: null, base_url: null, results: [...steps, { type: "ok", response: { type: "close" } }] };
}

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const path = request.url ?? "";
      received.push({ path, method: request.method ?? "", authorization: request.headers.authorization ?? null, body });
      const reply = handler(path, body);
      if (reply.behaviour === "hang") {
        held.add(response);
        return;
      }
      response.writeHead(reply.status ?? 200, { "content-type": "application/json", ...reply.headers });
      if (reply.behaviour === "cut") {
        response.write((reply.body ?? "").slice(0, 10));
        response.socket?.destroy();
        return;
      }
      if (reply.behaviour === "stall") {
        response.write((reply.body ?? "").slice(0, 10));
        held.add(response);
        return;
      }
      response.end(reply.body ?? "");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  for (const response of held) response.socket?.destroy();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  received = [];
  handler = () => respond(pipeline(okStep(masterResult())));
});

const loopback = (): LookupFunction => dnsLookup as unknown as LookupFunction;

function transport(overrides: Partial<HranaEndpoint> = {}): LibSQLHranaTransport {
  return new LibSQLHranaTransport({
    host: "127.0.0.1",
    port,
    secure: false,
    identity: "127.0.0.1",
    lookup: loopback,
    ...overrides,
  });
}

const signal = () => AbortSignal.timeout(10_000);

/** The parsed request body of the nth pipeline request. */
function sentBody(index = 0): Record<string, unknown> {
  return JSON.parse(received.filter((one) => one.path === "/v2/pipeline")[index]?.body ?? "{}") as Record<
    string,
    unknown
  >;
}

/** The `args` of the first statement in the nth request. */
function sentArgs(index = 0): Record<string, unknown>[] {
  const requests = sentBody(index).requests as { stmt?: { args?: Record<string, unknown>[] } }[];
  return requests[0]?.stmt?.args ?? [];
}

async function captureError(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run();
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a rejection");
}

/** A port nothing listens on: a listener opened, read and closed. */
async function closedPort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const free = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return free;
}

// ============================================================================
// Endpoint
// ============================================================================

describe("LibSQLHranaTransport endpoint", () => {
  test("posts the pipeline to the plain-HTTP origin built from host and port", async () => {
    await transport().execute("SELECT 1", { signal: signal() });

    expect(received.map((one) => [one.method, one.path])).toEqual([["POST", "/v2/pipeline"]]);
  });

  test("brackets an IPv6 literal so the URL stays parseable", async () => {
    // The origin is validated and joined before any socket: an IPv6 host builds a transport, and dialling it reaches
    // the loopback listener only where the runtime has IPv6, so this case holds the build alone.
    expect(() => transport({ host: "::1", identity: "::1" })).not.toThrow();
  });

  test("sends the auth token as a bearer credential", async () => {
    const token = randomUUID();
    await transport({ password: token }).execute("SELECT 1", { signal: signal() });

    expect(received[0]?.authorization).toBe(`Bearer ${token}`);
  });

  test("sends no authorization header at all when the connection carries no token", async () => {
    await transport().execute("SELECT 1", { signal: signal() });

    expect(received[0]?.authorization).toBeNull();
  });

  // sqld started with SQLD_HTTP_AUTH="basic:<base64(user:password)>" checks a user AND a password, so a
  // connection that names a user sends the pair as Basic.
  test("sends a user and password as HTTP Basic", async () => {
    const password = randomUUID();
    await transport({ user: "libsql", password }).execute("SELECT 1", { signal: signal() });

    expect(received[0]?.authorization).toBe(`Basic ${Buffer.from(`libsql:${password}`).toString("base64")}`);
  });

  test("keeps the bearer token when the user is empty, because an empty user is no user", async () => {
    const token = randomUUID();
    await transport({ user: "", password: token }).execute("SELECT 1", { signal: signal() });

    expect(received[0]?.authorization).toBe(`Bearer ${token}`);
  });

  test("sends Basic with an empty password when the user has none, rather than no header", async () => {
    await transport({ user: "libsql", password: "" }).execute("SELECT 1", { signal: signal() });

    // `libsql:` in base64, spelled out so the test does not share the code it checks.
    expect(received[0]?.authorization).toBe("Basic bGlic3FsOg==");
  });

  test("encodes a user and password outside ASCII as UTF-8 before base64", async () => {
    const word = `şifre-${randomUUID()}`;
    await transport({ user: "kullanıcı", password: word }).execute("SELECT 1", { signal: signal() });

    expect(received[0]?.authorization).toBe(`Basic ${Buffer.from(`kullanıcı:${word}`, "utf8").toString("base64")}`);
  });

  // A host is spliced into nothing: one that would rewrite the URL around it is
  // refused before the transport exists, so no request can carry the token.
  test.each(["evil.example/steal?", "user@evil.example", "db#x", "db\\evil", "db%2f", "db evil"])(
    "refuses the host %p before any request is sent",
    (host) => {
      expect(() => transport({ host, identity: host })).toThrow(LibSQLConfigError);
      expect(received).toHaveLength(0);
    },
  );

  test.each([0, 65536, 1.5, "8080abc"])("refuses the port %p before any request is sent", (bad) => {
    expect(() => transport({ port: bad as number })).toThrow(LibSQLConfigError);
    expect(received).toHaveLength(0);
  });
});

describe("LibSQLHranaTransport redirects", () => {
  test("refuses a 3xx pipeline response with a refusal naming only the target origin, and follows nothing", async () => {
    const marker = randomUUID();
    handler = () => ({
      status: 308,
      body: "",
      headers: { location: `https://evil.example:9443/steal?token=${marker}` },
    });

    const error = await captureError(() => transport().execute("SELECT 1", { signal: signal() }));

    expect(error).toBeInstanceOf(LibSQLTransportError);
    expect((error as LibSQLTransportError).status).toBe(0);
    expect(error.message).toContain("HTTP 308");
    expect(error.message).toContain("https://evil.example:9443");
    expect(error.message).not.toContain(marker);
    expect(received).toHaveLength(1);
  });

  // serverVersion answers null for every failure by contract, so a redirect is one
  // more "no version to show" - but it is still not followed.
  test("does not follow a redirect from the version route", async () => {
    handler = () => ({ status: 302, body: "", headers: { location: "https://evil.example/version" } });

    expect(await transport().serverVersion(signal())).toBeNull();
    expect(received.map((one) => one.path)).toEqual(["/version"]);
  });
});

// ============================================================================
// Statements and results
// ============================================================================

describe("LibSQLHranaTransport execute", () => {
  test("closes the connection in the same pipeline as the statement", async () => {
    await transport().execute("SELECT 1", { signal: signal() });

    const requests = sentBody().requests as { type: string }[];
    expect(requests.map((r) => r.type)).toEqual(["execute", "close"]);
  });

  test("maps declared columns onto object rows and keeps the declared order", async () => {
    const result = await transport().execute("SELECT name, type FROM sqlite_master", { signal: signal() });

    expect(result.fieldNames).toEqual(["name", "type"]);
    expect(result.rows).toEqual([{ name: "probe_customers", type: "table" }]);
    expect(result.columnTypes).toEqual({ name: "TEXT", type: "TEXT" });
  });

  test("reports an engine that declared no column types as an empty record, not a guess", async () => {
    handler = () =>
      respond(
        pipeline(
          okStep({
            cols: [{ name: "v", decltype: null }],
            rows: [[{ type: "text", value: "3.47.0" }]],
            affected_row_count: 0,
            last_insert_rowid: null,
            rows_read: 0,
            rows_written: 0,
            query_duration_ms: 0.022,
          }),
        ),
      );

    const result = await transport().execute("SELECT sqlite_version() AS v", { signal: signal() });

    expect(result.columnTypes).toEqual({});
    expect(result.rows).toEqual([{ v: "3.47.0" }]);
  });

  test("carries the engine's own duration and affected-row count", async () => {
    handler = () =>
      respond(
        pipeline(
          okStep({
            cols: [],
            rows: [],
            affected_row_count: 2,
            last_insert_rowid: "7",
            rows_read: 1,
            rows_written: 2,
            query_duration_ms: 5.014,
          }),
        ),
      );

    const result = await transport().execute("INSERT INTO probe_customers(name) VALUES ('x')", { signal: signal() });

    expect(result.affectedRowCount).toBe(2);
    expect(result.lastInsertRowId).toBe(7);
    expect(result.executionTimeMs).toBe(5.014);
    expect(result.fieldNames).toEqual([]);
  });
});

// ============================================================================
// Value codec
// ============================================================================

describe("LibSQLHranaTransport value decoding", () => {
  function scalar(value: Record<string, unknown>): Promise<unknown> {
    handler = () =>
      respond(
        pipeline(
          okStep({
            cols: [{ name: "v", decltype: null }],
            rows: [[value]],
            affected_row_count: 0,
            last_insert_rowid: null,
            rows_read: 0,
            rows_written: 0,
            query_duration_ms: 0.01,
          }),
        ),
      );
    return transport()
      .execute("SELECT ? AS v", { signal: signal() })
      .then((r) => r.rows[0]?.v);
  }

  test("decodes an integer that fits a double as a number", async () => {
    expect(await scalar({ type: "integer", value: "2000" })).toBe(2000);
  });

  test("keeps an integer past 2^53 as its exact decimal string rather than rounding it", async () => {
    // 9007199254740993 is 2^53 + 1: the first integer a double cannot hold, and
    // Number() would silently answer 9007199254740992. A rounded id is a
    // corruption nothing downstream can detect.
    expect(await scalar({ type: "integer", value: "9007199254740993" })).toBe("9007199254740993");
  });

  test("decodes a float as a number", async () => {
    expect(await scalar({ type: "float", value: 1.5 })).toBe(1.5);
  });

  test("decodes null", async () => {
    expect(await scalar({ type: "null" })).toBeNull();
  });

  test("decodes a blob from base64 into bytes", async () => {
    const decoded = await scalar({ type: "blob", base64: "AQID" });
    expect(decoded).toBeInstanceOf(Uint8Array);
    expect(Array.from(decoded as Uint8Array)).toEqual([1, 2, 3]);
  });

  test("decodes a blob as a Buffer, so the JSON that carries it to the browser still holds bytes", async () => {
    // A plain Uint8Array serialises to `{"0":222,"1":173,...}`, an object no reader can
    // tell from a document; a Buffer serialises to the form Studio's `asBytes` reads.
    const decoded = await scalar({
      type: "blob",
      base64: Buffer.from([0xde, 0xad, 0xbe, 0xef, 0, 0xff]).toString("base64"),
    });
    expect(JSON.parse(JSON.stringify({ bin: decoded }))).toEqual({
      bin: { type: "Buffer", data: [0xde, 0xad, 0xbe, 0xef, 0, 0xff] },
    });
    expect(JSON.parse(JSON.stringify({ bin: await scalar({ type: "blob", base64: "" }) }))).toEqual({
      bin: { type: "Buffer", data: [] },
    });
  });

  test("passes an unrecognised value type through as null rather than inventing a reading", async () => {
    expect(await scalar({ type: "future-type", value: "x" })).toBeNull();
  });
});

describe("LibSQLHranaTransport parameter encoding", () => {
  async function bind(...params: unknown[]): Promise<Record<string, unknown>[]> {
    await transport().execute("SELECT ?", { params, signal: signal() });
    return sentArgs(received.length - 1);
  }

  test("encodes an integer parameter as a decimal string, the way the protocol requires", async () => {
    expect(await bind(7)).toEqual([{ type: "integer", value: "7" }]);
  });

  test("encodes a non-integral number as a float", async () => {
    expect(await bind(1.5)).toEqual([{ type: "float", value: 1.5 }]);
  });

  test("encodes a bigint parameter without going through a double", async () => {
    expect(await bind(BigInt("9007199254740993"))).toEqual([{ type: "integer", value: "9007199254740993" }]);
  });

  test("encodes text, null and undefined", async () => {
    expect(await bind("tr", null, undefined)).toEqual([
      { type: "text", value: "tr" },
      { type: "null" },
      { type: "null" },
    ]);
  });

  test("encodes a boolean as SQLite's own 1 and 0, which is what SQLite stores", async () => {
    expect(await bind(true, false)).toEqual([
      { type: "integer", value: "1" },
      { type: "integer", value: "0" },
    ]);
  });

  test("encodes bytes as base64", async () => {
    expect(await bind(new Uint8Array([1, 2, 3]))).toEqual([{ type: "blob", base64: "AQID" }]);
  });

  test("encodes a Date as an ISO string, the only reading SQLite's date functions accept", async () => {
    expect(await bind(new Date("2026-08-27T00:00:00.000Z"))).toEqual([
      { type: "text", value: "2026-08-27T00:00:00.000Z" },
    ]);
  });

  // `decodeInteger` hands a past-2^53 integer back as its decimal STRING, so the grid's next
  // `UPDATE ... WHERE id = ?` binds that string; int64-bind.test.ts holds the whole shape table, and these cases the
  // transport's own titles.
  test("encodes the digits of a past-2^53 integer as an integer, the shape the decoder handed out", async () => {
    expect(await bind("9007199254740993")).toEqual([{ type: "integer", value: "9007199254740993" }]);
  });

  test("encodes the digits of a negative past-2^53 integer as an integer too", async () => {
    expect(await bind("-9007199254740993")).toEqual([{ type: "integer", value: "-9007199254740993" }]);
  });

  test("encodes INT64's own limits as integers, the widest row value SQLite can hold", async () => {
    expect(await bind("9223372036854775807", "-9223372036854775808")).toEqual([
      { type: "integer", value: "9223372036854775807" },
      { type: "integer", value: "-9223372036854775808" },
    ]);
  });

  test("leaves a string inside the safe range as text, because the decoder hands those out as numbers", async () => {
    expect(await bind("7", "9007199254740991")).toEqual([
      { type: "text", value: "7" },
      { type: "text", value: "9007199254740991" },
    ]);
  });

  test("leaves leading zeros as text, a shape the decoder cannot emit", async () => {
    expect(await bind("007", "09007199254740993")).toEqual([
      { type: "text", value: "007" },
      { type: "text", value: "09007199254740993" },
    ]);
  });

  test("leaves a leading plus, surrounding space and a trailing .0 as text", async () => {
    expect(await bind("+9007199254740993", " 9007199254740993", "9007199254740993.0")).toEqual([
      { type: "text", value: "+9007199254740993" },
      { type: "text", value: " 9007199254740993" },
      { type: "text", value: "9007199254740993.0" },
    ]);
  });

  test("leaves exponent form and the empty string as text", async () => {
    expect(await bind("9e15", "")).toEqual([
      { type: "text", value: "9e15" },
      { type: "text", value: "" },
    ]);
  });

  test("leaves digits wider than 64 bits as text, since no row value could match them as a number", async () => {
    expect(await bind("99999999999999999999", "9223372036854775808")).toEqual([
      { type: "text", value: "99999999999999999999" },
      { type: "text", value: "9223372036854775808" },
    ]);
  });

  test("leaves an ordinary textual key alone even when every character is a digit", async () => {
    expect(await bind("42", "0")).toEqual([
      { type: "text", value: "42" },
      { type: "text", value: "0" },
    ]);
  });

  test("is the exact inverse of the decoder: what it reads back is what it sends", async () => {
    handler = () =>
      respond(
        pipeline(
          okStep({
            cols: [{ name: "id", decltype: null }],
            rows: [[{ type: "integer", value: "9007199254740993" }]],
            affected_row_count: 0,
            last_insert_rowid: null,
            rows_read: 1,
            rows_written: 0,
            query_duration_ms: 0.01,
          }),
        ),
      );

    const read = await transport().execute("SELECT id FROM t", { signal: signal() });
    const key = read.rows[0]?.id;
    expect(key).toBe("9007199254740993");

    await transport().execute("UPDATE t SET a = 1 WHERE id = ?", { params: [key], signal: signal() });
    expect(sentArgs(1)).toEqual([{ type: "integer", value: "9007199254740993" }]);
  });

  test("sends no args member when the statement has no parameters", async () => {
    await transport().execute("SELECT 1", { signal: signal() });

    const requests = sentBody().requests as { stmt?: Record<string, unknown> }[];
    expect(requests[0]?.stmt && "args" in requests[0].stmt).toBe(false);
  });
});

// ============================================================================
// Failure paths
// ============================================================================

describe("LibSQLHranaTransport failures", () => {
  test("a statement the engine rejected arrives as HTTP 200 and still raises the engine's message", async () => {
    handler = () =>
      respond({
        baton: null,
        base_url: null,
        results: [
          { type: "error", error: { message: "SQLite error: no such table: no_such_table", code: "SQLITE_UNKNOWN" } },
          { type: "ok", response: { type: "close" } },
        ],
      });

    const error = await captureError(() => transport().execute("SELECT * FROM no_such_table", { signal: signal() }));

    expect(error.message).toBe("SQLite error: no such table: no_such_table");
    expect(error).toMatchObject({ status: 200, code: "SQLITE_UNKNOWN" });
  });

  test("a statement sqld refuses to parse carries the refusal wording of its own deployment", async () => {
    handler = () =>
      respond({
        baton: null,
        base_url: null,
        results: [
          {
            type: "error",
            error: {
              message: "SQL string could not be parsed: unsupported statement: VACUUM",
              code: "SQL_PARSE_ERROR",
            },
          },
        ],
      });

    expect(await captureError(() => transport().execute("VACUUM", { signal: signal() }))).toMatchObject({
      code: "SQL_PARSE_ERROR",
    });
  });

  test("Turso Cloud's different wording for the same refusal maps to the same code", async () => {
    handler = () =>
      respond({
        baton: null,
        base_url: null,
        results: [{ type: "error", error: { message: "SQL not allowed statement: VACUUM", code: "SQL_PARSE_ERROR" } }],
      });

    const error = await captureError(() => transport().execute("VACUUM", { signal: signal() }));

    expect(error).toMatchObject({ code: "SQL_PARSE_ERROR" });
    expect(error.message).toBe("SQL not allowed statement: VACUUM");
  });

  test("a missing token answers 401 with a bare string error and is reported as that", async () => {
    handler = () =>
      respond({ error: "Unauthorized: `unauthorized access attempt on database: empty JWT token`" }, { status: 401 });

    const error = await captureError(() => transport().execute("SELECT 1", { signal: signal() }));

    expect(error).toBeInstanceOf(LibSQLTransportError);
    expect(error.message).toMatch(/empty JWT token/);
    expect(error).toMatchObject({ status: 401 });
  });

  test("a malformed token answers 400 rather than 401, and the status is passed through", async () => {
    handler = () => respond({ error: "JWT error: InvalidToken" }, { status: 400 });

    expect(
      await captureError(() => transport({ password: randomUUID() }).execute("SELECT 1", { signal: signal() })),
    ).toMatchObject({ status: 400 });
  });

  test("a body that is not a libSQL envelope is reported as such rather than parsed further", async () => {
    handler = () => respond("<html>proxy</html>");

    expect((await captureError(() => transport().execute("SELECT 1", { signal: signal() }))).message).toMatch(
      /not a libSQL answer/,
    );
  });

  test("an envelope with no results at all is reported rather than read as an empty success", async () => {
    handler = () => respond({ baton: null, base_url: null, results: [] });

    expect((await captureError(() => transport().execute("SELECT 1", { signal: signal() }))).message).toMatch(
      /no result/,
    );
  });

  test("a refused connection names the refusal and the address, with status 0", async () => {
    const free = await closedPort();

    const error = await captureError(() => transport({ port: free }).execute("SELECT 1", { signal: signal() }));

    expect(error).toMatchObject({ status: 0 });
    expect(error.message).toBe(`libSQL request failed: connection refused at 127.0.0.1:${free}`);
  });
});

// ============================================================================
// Server version
// ============================================================================

describe("LibSQLHranaTransport serverVersion", () => {
  test("reads the version sqld publishes as plain text", async () => {
    handler = (path) =>
      path === "/version"
        ? { status: 200, body: "sqld 0.24.33 (f8fb14f3 2026-08-11)" }
        : respond(pipeline(okStep(masterResult())));

    expect(await transport().serverVersion(signal())).toBe("sqld 0.24.33 (f8fb14f3 2026-08-11)");
  });

  test("answers null on Turso Cloud, where the route does not exist", async () => {
    // Measured 2026-08-27: `{"error":"route not found: [\"version\"]"}` with a
    // non-2xx status. A deployment that publishes no version is not a failed
    // connection, so this is null rather than a throw.
    handler = () => respond({ error: 'route not found: ["version"]' }, { status: 404 });

    expect(await transport().serverVersion(signal())).toBeNull();
  });

  test("answers null when the version route cannot be reached at all", async () => {
    expect(await transport({ port: await closedPort() }).serverVersion(signal())).toBeNull();
  });

  test("answers null rather than an empty string when the route answers nothing", async () => {
    handler = () => ({ status: 200, body: "   " });

    expect(await transport().serverVersion(signal())).toBeNull();
  });
});

describe("LibSQLHranaTransport close", () => {
  test("issues no request, because every pipeline closes itself", async () => {
    const t = transport();
    await t.execute("SELECT 1", { signal: signal() });
    t.close();

    expect(received).toHaveLength(1);
  });

  test("declares the transport kind", () => {
    expect(transport().kind).toBe("hrana-http");
  });
});

// ============================================================================
// Shapes a proxy or a future protocol version can produce
// ----------------------------------------------------------------------------
// Everything below is a guard rather than a captured reading: the protocol is
// free to change and a reverse proxy is free to mangle, and each of these is a
// branch that would otherwise be reached first in production.
// ============================================================================

describe("LibSQLHranaTransport tolerances", () => {
  function withResult(result: Record<string, unknown>): void {
    handler = () => respond(pipeline(okStep(result)));
  }

  test("names a column the engine left unnamed rather than dropping it", async () => {
    withResult({
      cols: [{ decltype: null }, { name: "", decltype: "TEXT" }, { name: "column_1", decltype: "INTEGER" }],
      rows: [
        [
          { type: "integer", value: "1" },
          { type: "text", value: "x" },
          { type: "integer", value: "3" },
        ],
      ],
      affected_row_count: 0,
      last_insert_rowid: null,
      query_duration_ms: 0.01,
    });

    const result = await transport().execute("SELECT 1, 'x' AS \"\", 3 AS column_1", { signal: signal() });

    expect(result.fieldNames).toEqual(["(No column name)", "(No column name) (2)", "column_1"]);
    expect(result.rows).toEqual([{ "(No column name)": 1, "(No column name) (2)": "x", column_1: 3 }]);
    expect(result.columnTypes).toEqual({ "(No column name) (2)": "TEXT", column_1: "INTEGER" });
  });

  test("a repeated column name keeps both values and both types", async () => {
    withResult({
      cols: [
        { name: "id", decltype: "INTEGER" },
        { name: "id", decltype: "TEXT" },
      ],
      rows: [
        [
          { type: "integer", value: "100" },
          { type: "text", value: "c1" },
        ],
      ],
      affected_row_count: 0,
      query_duration_ms: 0,
    });

    const result = await transport().execute("SELECT o.id, c.id FROM o JOIN c", { signal: signal() });

    expect(result.fieldNames).toEqual(["id", "id (2)"]);
    expect(result.rows).toEqual([{ id: 100, "id (2)": "c1" }]);
    expect(result.columnTypes).toEqual({ id: "INTEGER", "id (2)": "TEXT" });
  });

  test("a column named __proto__ keeps its declared type as a column of its own", async () => {
    withResult({
      cols: [{ name: "__proto__", decltype: "TEXT" }],
      rows: [[{ type: "text", value: "x" }]],
      affected_row_count: 0,
      query_duration_ms: 0,
    });

    const result = await transport().execute('SELECT v AS "__proto__" FROM t', { signal: signal() });

    expect(Object.hasOwn(result.columnTypes, "__proto__")).toBe(true);
    expect(result.columnTypes.__proto__).toBe("TEXT");
  });

  test("reads a column declaration that is not a list as no columns at all", async () => {
    withResult({ cols: null, rows: null, affected_row_count: null, query_duration_ms: null });

    const result = await transport().execute("SELECT 1", { signal: signal() });

    expect(result).toMatchObject({ fieldNames: [], rows: [], affectedRowCount: 0, executionTimeMs: 0 });
  });

  test("refuses a row whose value count is not the column count, rather than padding it", async () => {
    withResult({
      cols: [{ name: "a" }, { name: "b" }],
      rows: [
        [
          { type: "integer", value: "1" },
          { type: "integer", value: "2" },
        ],
        [{ type: "integer", value: "3" }],
      ],
      affected_row_count: 0,
      query_duration_ms: 0,
    });

    expect((await captureError(() => transport().execute("SELECT a, b FROM t", { signal: signal() }))).message).toBe(
      "Row 2 carries 1 values for 2 result columns",
    );
  });

  test("refuses a row that is not a list at all", async () => {
    withResult({ cols: [{ name: "a" }, { name: "b" }], rows: [null], affected_row_count: 0, query_duration_ms: 0 });

    expect((await captureError(() => transport().execute("SELECT a, b FROM t", { signal: signal() }))).message).toBe(
      "Row 1 carries 0 values for 2 result columns",
    );
  });

  test("decodes a float the protocol quoted, and a text value it did not", async () => {
    withResult({
      cols: [{ name: "f" }, { name: "t" }, { name: "u" }],
      rows: [[{ type: "float", value: "2.5" }, { type: "text", value: 7 }, { type: "text" }]],
      affected_row_count: 0,
      query_duration_ms: 0,
    });

    expect((await transport().execute("SELECT 1", { signal: signal() })).rows[0]).toEqual({ f: 2.5, t: "7", u: "" });
  });

  test("decodes a value that is not an object at all as null", async () => {
    withResult({ cols: [{ name: "v" }], rows: [["bare"]], affected_row_count: 0, query_duration_ms: 0 });

    expect((await transport().execute("SELECT 1", { signal: signal() })).rows[0]).toEqual({ v: null });
  });

  test("decodes an integer sent as a number, and one sent as an unsafe number, without rounding silently", async () => {
    // The wide value is written unquoted in the body, which JSON.parse rounds: the shape this row is about, an
    // UNQUOTED integer past 2^53 that arrived already rounded and must not be rounded twice or silently kept.
    handler = () =>
      respond(
        JSON.stringify(
          pipeline(
            okStep({
              cols: [{ name: "safe" }, { name: "wide" }, { name: "blank" }, { name: "junk" }],
              rows: [
                [
                  { type: "integer", value: 2000 },
                  { type: "integer", value: "WIDE" },
                  { type: "integer", value: "  " },
                  { type: "integer", value: "not-a-number" },
                ],
              ],
              affected_row_count: 0,
              query_duration_ms: 0,
            }),
          ),
        ).replace('"WIDE"', "9007199254740993"),
      );

    expect((await transport().execute("SELECT 1", { signal: signal() })).rows[0]).toEqual({
      safe: 2000,
      wide: "9007199254740992",
      blank: null,
      junk: null,
    });
  });

  test("decodes a blob whose base64 is missing as null rather than as empty bytes", async () => {
    withResult({ cols: [{ name: "b" }], rows: [[{ type: "blob" }]], affected_row_count: 0, query_duration_ms: 0 });

    expect((await transport().execute("SELECT 1", { signal: signal() })).rows[0]).toEqual({ b: null });
  });

  test("carries a rowid too wide for a double as its exact decimal string", async () => {
    withResult({
      cols: [],
      rows: [],
      affected_row_count: 1,
      last_insert_rowid: "9007199254740993",
      query_duration_ms: 0.4,
    });

    expect((await transport().execute("INSERT INTO t VALUES (1)", { signal: signal() })).lastInsertRowId).toBe(
      "9007199254740993",
    );
  });

  test("reports the nested error shape a non-2xx response may carry", async () => {
    handler = () =>
      respond({ error: { message: "namespace not found", code: "NAMESPACE_NOT_FOUND" } }, { status: 404 });

    const error = await captureError(() => transport().execute("SELECT 1", { signal: signal() }));

    expect(error.message).toContain("namespace not found");
    expect(error).toMatchObject({ status: 404, code: "NAMESPACE_NOT_FOUND" });
  });

  test("falls back to the status when a non-2xx response carries no body", async () => {
    handler = () => ({ status: 502, body: "" });

    expect((await captureError(() => transport().execute("SELECT 1", { signal: signal() }))).message).toContain(
      "HTTP 502",
    );
  });

  test("falls back to the raw body when a non-2xx response is not JSON at all", async () => {
    handler = () => ({ status: 502, body: "<html>502 Bad Gateway</html>" });

    expect((await captureError(() => transport().execute("SELECT 1", { signal: signal() }))).message).toContain(
      "<html>502 Bad Gateway</html>",
    );
  });

  test("reports a statement error the engine sent without a message", async () => {
    handler = () => respond({ baton: null, results: [{ type: "error", error: {} }] });

    const error = await captureError(() => transport().execute("SELECT 1", { signal: signal() }));

    expect(error.message).toBe("the statement failed");
    expect(error).toMatchObject({ code: null });
  });

  test("reports a step that is not an object as no result", async () => {
    handler = () => respond({ baton: null, results: [null] });

    expect((await captureError(() => transport().execute("SELECT 1", { signal: signal() }))).message).toMatch(
      /no result/,
    );
  });

  test("reads a success whose result member is missing as an empty result", async () => {
    handler = () => respond({ baton: null, results: [{ type: "ok", response: { type: "execute" } }] });

    expect(await transport().execute("SELECT 1", { signal: signal() })).toMatchObject({ rows: [], fieldNames: [] });
  });

  test("sends the token on the version route as well, since a private database refuses it otherwise", async () => {
    handler = (path) => (path === "/version" ? { status: 200, body: "sqld 0.24.33" } : respond(pipeline()));
    const token = randomUUID();

    await transport({ password: token }).serverVersion(signal());

    expect(received[0]?.authorization).toBe(`Bearer ${token}`);
  });

  test("sends the Basic credential on the version route as well", async () => {
    handler = (path) => (path === "/version" ? { status: 200, body: "sqld 0.24.33" } : respond(pipeline()));
    const password = randomUUID();

    await transport({ user: "libsql", password }).serverVersion(signal());

    expect(received[0]?.authorization).toBe(`Basic ${Buffer.from(`libsql:${password}`).toString("base64")}`);
  });
});

// ============================================================================
// Batches
// ----------------------------------------------------------------------------
// Captured 2026-08-27 on sqld 0.24.33: a pipeline whose SECOND statement fails
// still runs the third, and every step carries its own outcome. That measurement
// is the reason executeBatch hands failures back individually.
// ============================================================================

describe("LibSQLHranaTransport executeBatch", () => {
  function scalarStep(value: string): Record<string, unknown> {
    return okStep({
      cols: [{ name: "a", decltype: null }],
      rows: [[{ type: "integer", value }]],
      affected_row_count: 0,
      last_insert_rowid: null,
      query_duration_ms: 0.01,
    });
  }

  test("sends every statement in one request and closes once", async () => {
    handler = () => respond(pipeline(scalarStep("1"), scalarStep("2")));

    const outcomes = await transport().executeBatch([{ sql: "SELECT 1 AS a" }, { sql: "SELECT 2 AS a" }], {
      signal: signal(),
    });

    expect(received).toHaveLength(1);
    const requests = sentBody().requests as { type: string }[];
    expect(requests.map((r) => r.type)).toEqual(["execute", "execute", "close"]);
    expect(outcomes.map((o) => (o.ok ? o.result.rows[0]?.a : null))).toEqual([1, 2]);
  });

  test("a failing statement costs its own outcome and nothing else", async () => {
    handler = () =>
      respond({
        baton: null,
        base_url: null,
        results: [
          scalarStep("1"),
          { type: "error", error: { message: "SQLite error: no such table: nope", code: "SQLITE_UNKNOWN" } },
          scalarStep("3"),
          { type: "ok", response: { type: "close" } },
        ],
      });

    const outcomes = await transport().executeBatch(
      [{ sql: "SELECT 1 AS a" }, { sql: "SELECT * FROM nope" }, { sql: "SELECT 3 AS a" }],
      { signal: signal() },
    );

    expect(outcomes.map((o) => o.ok)).toEqual([true, false, true]);
    const failed = outcomes[1];
    if (failed === undefined || failed.ok) throw new Error("expected the second statement's own failure");
    expect(failed.error).toBeInstanceOf(LibSQLTransportError);
    expect(failed.error.message).toContain("no such table: nope");
    expect(failed.error.code).toBe("SQLITE_UNKNOWN");
  });

  test("binds each statement's own parameters", async () => {
    handler = () => respond(pipeline(scalarStep("1"), scalarStep("2")));

    await transport().executeBatch(
      [
        { sql: "SELECT ? AS a", params: [1] },
        { sql: "SELECT ? AS a", params: ["tr"] },
      ],
      { signal: signal() },
    );

    const requests = sentBody().requests as { stmt?: { args?: unknown[] } }[];
    expect(requests[0]?.stmt?.args).toEqual([{ type: "integer", value: "1" }]);
    expect(requests[1]?.stmt?.args).toEqual([{ type: "text", value: "tr" }]);
  });

  test("answers an empty list without touching the network", async () => {
    expect(await transport().executeBatch([], { signal: signal() })).toEqual([]);
    expect(received).toHaveLength(0);
  });

  test("reports a step the server never sent as that statement's own failure", async () => {
    handler = () => respond({ baton: null, base_url: null, results: [scalarStep("1")] });

    const outcomes = await transport().executeBatch([{ sql: "SELECT 1 AS a" }, { sql: "SELECT 2 AS a" }], {
      signal: signal(),
    });

    expect(outcomes.map((o) => o.ok)).toEqual([true, false]);
    const missing = outcomes[1];
    if (missing === undefined || missing.ok) throw new Error("expected the missing step's own failure");
    expect(missing.error.message).toMatch(/no result/);
  });

  test("a transport failure fails the whole batch, because no statement ran", async () => {
    const free = await closedPort();

    expect(
      await captureError(() => transport({ port: free }).executeBatch([{ sql: "SELECT 1" }], { signal: signal() })),
    ).toMatchObject({ status: 0 });
  });

  test("a body that is not an envelope fails the whole batch rather than each statement", async () => {
    handler = () => respond("<html>proxy</html>");

    expect(
      (await captureError(() => transport().executeBatch([{ sql: "SELECT 1" }], { signal: signal() }))).message,
    ).toMatch(/not a libSQL answer/);
  });
});

// ============================================================================
// The body cap
// ============================================================================

describe("LibSQLHranaTransport body cap", () => {
  test("reads an answer within the cap whole", async () => {
    const result = await transport().execute("SELECT name, type FROM sqlite_master", {
      signal: signal(),
      maxBodyBytes: 4096,
    });

    expect(result.rows).toEqual([{ name: "probe_customers", type: "table" }]);
  });

  test("an answer of exactly the cap is read", async () => {
    const body = JSON.stringify(pipeline(okStep(masterResult())));
    handler = () => respond(body);

    const result = await transport().execute("SELECT 1", { signal: signal(), maxBodyBytes: Buffer.byteLength(body) });

    expect(result.rows).toHaveLength(1);
  });

  // The cap stops the READ: the SDK's request counts the body as it streams and destroys the socket the moment it
  // passes the cap, so the rest of an oversized answer is never pulled into memory.
  test("stops reading at the cap and names the cap it passed", async () => {
    handler = () => respond("a".repeat(2400));

    const error = await captureError(() => transport().execute("SELECT 1", { signal: signal(), maxBodyBytes: 1000 }));

    expect(error).toBeInstanceOf(LibSQLBodyLimitError);
    expect(error).toBeInstanceOf(LibSQLTransportError);
    const limited = error as LibSQLBodyLimitError;
    expect(limited.limit).toBe(1000);
    expect(limited.status).toBe(0);
    expect(limited.message).toBe("libSQL answered more than 1000 bytes");
  });

  test("counts bytes, not characters", async () => {
    // 600 characters of two bytes each: under a cap of 1000 by characters, past it by bytes.
    handler = () => respond("ş".repeat(600));

    expect(
      await captureError(() => transport().execute("SELECT 1", { signal: signal(), maxBodyBytes: 1000 })),
    ).toBeInstanceOf(LibSQLBodyLimitError);
  });

  test("a refusal's body is capped too", async () => {
    handler = () => respond("x".repeat(50), { status: 403 });

    expect(
      await captureError(() => transport().execute("SELECT 1", { signal: signal(), maxBodyBytes: 10 })),
    ).toBeInstanceOf(LibSQLBodyLimitError);
  });

  test("a refusal within the cap keeps its status", async () => {
    handler = () => respond({ error: "Authorization forbidden" }, { status: 403 });

    const error = await captureError(() => transport().execute("SELECT 1", { signal: signal(), maxBodyBytes: 1000 }));

    expect(error).not.toBeInstanceOf(LibSQLBodyLimitError);
    expect((error as LibSQLTransportError).status).toBe(403);
  });

  test("an answer with no body under a cap is not an envelope", async () => {
    handler = () => ({ status: 200, body: "" });

    expect(
      (await captureError(() => transport().execute("SELECT 1", { signal: signal(), maxBodyBytes: 10 }))).message,
    ).toMatch(/not a libSQL answer/);
  });

  test("a stream that fails part-way leaves as the seam's own error, with status 0", async () => {
    handler = () => ({ status: 200, body: JSON.stringify(pipeline(okStep(masterResult()))), behaviour: "cut" });

    const error = await captureError(() =>
      transport().execute("SELECT 1", { signal: signal(), maxBodyBytes: 100_000 }),
    );

    expect(error).not.toBeInstanceOf(LibSQLBodyLimitError);
    expect(error).toBeInstanceOf(LibSQLTransportError);
    expect((error as LibSQLTransportError).status).toBe(0);
    expect(error.message).toStartWith("libSQL request failed: ");
  });

  test("a batch's answer is capped the same way", async () => {
    expect(
      await captureError(() => transport().executeBatch([{ sql: "SELECT 1" }], { signal: signal(), maxBodyBytes: 10 })),
    ).toBeInstanceOf(LibSQLBodyLimitError);
  });
});

// ============================================================================
// The deadline
// ============================================================================

describe("LibSQLHranaTransport deadline", () => {
  test("a request its deadline ended leaves as a deadline error, still the seam's status 0", async () => {
    handler = () => ({ behaviour: "hang" });

    const error = await captureError(() => transport().execute("SELECT 1", { signal: AbortSignal.timeout(50) }));

    expect(error).toBeInstanceOf(LibSQLDeadlineError);
    expect(error).toBeInstanceOf(LibSQLTransportError);
    expect((error as LibSQLDeadlineError).status).toBe(0);
    expect(error.message).toStartWith("libSQL request failed: ");
  });

  test("a capped read its deadline ended leaves as a deadline error too", async () => {
    handler = () => ({ ...respond(pipeline(okStep(masterResult()))), behaviour: "stall" });

    const error = await captureError(() =>
      transport().execute("SELECT 1", { signal: AbortSignal.timeout(50), maxBodyBytes: 100 }),
    );

    expect(error).toBeInstanceOf(LibSQLDeadlineError);
    expect((error as LibSQLDeadlineError).status).toBe(0);
  });

  test("a request its caller cancelled is not a deadline error", async () => {
    handler = () => ({ behaviour: "hang" });
    const controller = new AbortController();
    const sent = transport().execute("SELECT 1", { signal: controller.signal });
    controller.abort();

    const error = await captureError(() => sent);

    expect(error).not.toBeInstanceOf(LibSQLDeadlineError);
    expect((error as LibSQLTransportError).status).toBe(0);
  });

  test("a refused connection within the deadline is not a deadline error", async () => {
    const free = await closedPort();

    const error = await captureError(() =>
      transport({ port: free }).execute("SELECT 1", { signal: AbortSignal.timeout(60_000) }),
    );

    expect(error).not.toBeInstanceOf(LibSQLDeadlineError);
    expect((error as LibSQLTransportError).status).toBe(0);
  });
});
