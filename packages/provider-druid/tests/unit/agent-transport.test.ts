/**
 * The Druid HTTP transport's agent path: the one request an agent statement goes out on, its byte cap, and the cancel
 * of its query id. Every request is pinned in full, body text included, because the context it carries is the
 * boundary: the native engine, the query id and the timeout are written here and nowhere else, and nothing one request
 * names reaches the next. The answers replayed are those `tests/fixtures/druid/37.0.0/agent-boundary/` records.
 *
 * Ported by title from Studio's tests/unit/db/druid/agent-transport.test.ts at the parent of the move (0ebdf19d0). The
 * legacy suite replaced `fetch`; the package's request never reads it, so every request here reaches a loopback HTTP
 * listener (tests/helpers/http-server.ts) whose fetch-shaped route is the legacy suite's own. A legacy case that held a
 * `fetch` option (`redirect: "manual"`, the request's signal) holds the behaviour that option bought instead.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { REFUSED_LOOPBACK_PORT } from "@libredb/provider-sdk/testing";
import { mapDruidError } from "../../src/errors";
import { openHttpTransport } from "../../src/http-transport";
import {
  DRUID_TRANSPORT_FAILURE,
  DruidAnswerTooLargeError,
  type DruidEndpoint,
  type DruidTransport,
  DruidTransportError,
} from "../../src/transport";
import {
  type FetchRoute,
  fetchHandlerServer,
  type HttpServer,
  LOOPBACK_LOOKUP,
  type ReceivedRequest,
} from "../helpers/http-server";

let server: HttpServer;
let calls: ReceivedRequest[] = [];
let handler: FetchRoute;
/** The password a connection with credentials is built with, made up at run time. */
let secret = "";
const opened: DruidTransport[] = [];

const ROWS_BODY = '[["n"],["LONG"],["BIGINT"],[1000000]]';

function respond(body: BodyInit | null, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": "application/json" } });
}

function makeTransport(overrides: Partial<DruidEndpoint> = {}): DruidTransport {
  const transport = openHttpTransport(
    { host: "127.0.0.1", port: server.port, secure: false, identity: "127.0.0.1", tunnelled: false, ...overrides },
    LOOPBACK_LOOKUP,
  );
  opened.push(transport);
  return transport;
}

function options(overrides: Partial<{ queryId: string; timeoutMs: number; maxResponseBytes: number }> = {}) {
  return {
    queryId: "11111111-2222-4333-8444-555555555555",
    timeoutMs: 30000,
    maxResponseBytes: 1024,
    signal: AbortSignal.timeout(10_000),
    ...overrides,
  };
}

function only(): ReceivedRequest {
  expect(calls).toHaveLength(1);
  return calls[0];
}

/** The headers a request carried that the endpoint reads: its content type and its credential, and no other. */
function sentHeaders(call: ReceivedRequest): Record<string, string> {
  const { "content-type": contentType, authorization } = call.init.headers;
  return {
    ...(contentType === undefined ? {} : { "content-type": contentType }),
    ...(authorization === undefined ? {} : { authorization }),
  };
}

/** The contract kind a failure is raised to Studio as, through the package's mapping. */
function kindOf(error: unknown): unknown {
  return (mapDruidError(error) as { kind?: unknown }).kind;
}

beforeAll(async () => {
  server = await fetchHandlerServer((url, init) => handler(url, init));
  calls = server.received;
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  calls.length = 0;
  handler = () => respond(ROWS_BODY);
  secret = randomUUID();
});

afterEach(async () => {
  await Promise.all(opened.splice(0).map((transport) => transport.close()));
});

describe("the agent statement's request", () => {
  test("is one POST to the SQL endpoint whose body pins the native engine, the query id and the timeout, in that order and nothing else", async () => {
    const transport = makeTransport();
    const result = await transport.agentQuery('SELECT COUNT(*) AS n FROM "libredb_agent_data"', options());
    const call = only();
    expect(call.url).toBe(`http://127.0.0.1:${server.port}/druid/v2/sql`);
    expect(call.init.method).toBe("POST");
    expect(sentHeaders(call)).toEqual({ "content-type": "application/json" });
    expect(String(call.init.body)).toBe(
      '{"query":"SELECT COUNT(*) AS n FROM \\"libredb_agent_data\\"","resultFormat":"array","header":true,"typesHeader":true,"sqlTypesHeader":true,"context":{"engine":"native","sqlQueryId":"11111111-2222-4333-8444-555555555555","timeout":30000}}',
    );
    expect(result.rows).toEqual([{ n: 1000000 }]);
    expect(result.fieldNames).toEqual(["n"]);
  });

  // The caller's signal is held by what it buys: ending it ends the request.
  test("carries the connection's credential, and the caller's signal", async () => {
    await makeTransport({ user: "agent_ro", password: secret }).agentQuery("SELECT 1", options());
    expect(sentHeaders(only())).toEqual({
      "content-type": "application/json",
      authorization: `Basic ${Buffer.from(`agent_ro:${secret}`).toString("base64")}`,
    });

    handler = () => new Promise<Response>(() => undefined);
    const cancel = new AbortController();
    const sent = server.arrival("SELECT 2");
    const run = makeTransport().agentQuery("SELECT 2", { ...options(), signal: cancel.signal });
    await sent;
    cancel.abort();
    const error = await run.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DruidTransportError);
    expect((error as DruidTransportError).message).toBe("Druid request failed: The request was cancelled");
  });

  test("each request names only its own query id and timeout: nothing from the one before", async () => {
    const transport = makeTransport();
    await transport.agentQuery("SELECT 1", options({ queryId: "first-id", timeoutMs: 1000 }));
    await transport.agentQuery("SELECT 2", options({ queryId: "second-id", timeoutMs: 2000 }));
    expect(calls.map((call) => JSON.parse(String(call.init.body)).context)).toEqual([
      { engine: "native", sqlQueryId: "first-id", timeout: 1000 },
      { engine: "native", sqlQueryId: "second-id", timeout: 2000 },
    ]);
  });

  test("the server's refusal leaves as the classified error", async () => {
    handler = () =>
      respond(
        '{"error":"druidException","errorCode":"invalidInput","persona":"USER","category":"INVALID_INPUT","errorMessage":"INSERT operations are not supported by requested SQL engine [native], consider using MSQ.","context":{"sourceType":"sql"}}',
        400,
      );
    const error = await makeTransport()
      .agentQuery("INSERT INTO t SELECT 1", options())
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DruidTransportError);
    expect((error as DruidTransportError).category).toBe("INVALID_INPUT");
    expect((error as DruidTransportError).message).toBe(
      "INSERT operations are not supported by requested SQL engine [native], consider using MSQ.",
    );
  });

  test("a 403 with no envelope, the authorizer's refusal of what the statement names, leaves as FORBIDDEN", async () => {
    handler = () => respond('{"Access-Check-Result":"Unauthorized"}', 403);
    const error = await makeTransport()
      .agentQuery('SELECT COUNT(*) AS n FROM "other"', options())
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DruidTransportError);
    expect((error as DruidTransportError).category).toBe("FORBIDDEN");
    expect((error as DruidTransportError).message).toBe("Druid refused the statement with HTTP 403: Unauthorized");
  });

  test("a 403 whose body says nothing still leaves as FORBIDDEN", async () => {
    handler = () => respond("", 403);
    const error = await makeTransport()
      .agentQuery("SELECT 1", options())
      .catch((caught: unknown) => caught);
    expect((error as DruidTransportError).category).toBe("FORBIDDEN");
    expect((error as DruidTransportError).message).toBe("Druid refused the statement with HTTP 403");
  });

  test("a failure to reach the server leaves as the stand-in category", async () => {
    const error = await makeTransport({ port: REFUSED_LOOPBACK_PORT })
      .agentQuery("SELECT 1", options())
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DruidTransportError);
    expect((error as DruidTransportError).category).toBe(DRUID_TRANSPORT_FAILURE);
  });

  test("a redirect is refused, not followed", async () => {
    handler = () => new Response(null, { status: 307, headers: { location: "http://elsewhere/" } });
    const error = await makeTransport()
      .agentQuery("SELECT 1", options())
      .catch((caught: unknown) => caught);
    expect((error as DruidTransportError).failure).toBe("redirect");
    expect(kindOf(error)).toBe("connection");
  });
});

describe("the agent statement's byte cap", () => {
  function streamOf(chunks: string[]): {
    stream: ReadableStream<Uint8Array>;
    cancelled: () => boolean;
    pulled: () => number;
  } {
    let index = 0;
    let wasCancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        // One chunk at a time, each after the one before has reached the socket, so the reader stops between them.
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (index < chunks.length) controller.enqueue(new TextEncoder().encode(chunks[index++]));
        else controller.close();
      },
      cancel() {
        wasCancelled = true;
      },
    });
    return { stream, cancelled: () => wasCancelled, pulled: () => index };
  }

  test("reads an answer of exactly the cap", async () => {
    const body = '[["n"],["LONG"],["BIGINT"],[1]]';
    handler = () => respond(body);
    const result = await makeTransport().agentQuery("SELECT 1", options({ maxResponseBytes: body.length }));
    expect(result.rows).toEqual([{ n: 1 }]);
  });

  test("stops reading the moment the answer passes the cap, and says how many bytes it allowed", async () => {
    const body = streamOf(['[["n"],["LONG"],["BIGINT"]', ",[1],[2]", ",[3]]", ",never read"]);
    handler = () => respond(body.stream);
    const error = await makeTransport()
      .agentQuery("SELECT 1", options({ maxResponseBytes: 30 }))
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DruidAnswerTooLargeError);
    expect((error as DruidAnswerTooLargeError).message).toBe(
      "Druid request failed: The response exceeded the 30-byte limit for one response, so it was not read to the end",
    );
    // The socket destroyed at the cap ends the listener's copy of the body, which cancels the route's stream before
    // its last chunk.
    await new Promise<void>((resolve) => {
      const poll = (): void => {
        if (body.cancelled()) resolve();
        else setTimeout(poll, 10);
      };
      poll();
    });
    expect(body.pulled()).toBeLessThan(4);
  });

  test("counts bytes, not characters", async () => {
    const body = '[["s"],["STRING"],["VARCHAR"],["éé"]]';
    handler = () => respond(body);
    expect(
      await makeTransport()
        .agentQuery("SELECT 1", options({ maxResponseBytes: body.length }))
        .catch((caught: unknown) => caught),
    ).toBeInstanceOf(DruidAnswerTooLargeError);
    const result = await makeTransport().agentQuery("SELECT 1", options({ maxResponseBytes: Buffer.byteLength(body) }));
    expect(result.rows).toEqual([{ s: "éé" }]);
  });

  test("a body cut off mid-value is an incomplete result, not a short one", async () => {
    handler = () => respond('[["n"],["LONG"],["BIGINT"],[1],[2');
    const error = await makeTransport()
      .agentQuery("SELECT 1", options())
      .catch((caught: unknown) => caught);
    expect((error as Error).message).toBe(
      "Druid ended the response before it was complete, so the result is incomplete",
    );
  });

  test("an answer with no body reads as an incomplete result", async () => {
    handler = () => respond(null);
    const error = await makeTransport()
      .agentQuery("SELECT 1", options())
      .catch((caught: unknown) => caught);
    expect((error as Error).message).toBe(
      "Druid ended the response before it was complete, so the result is incomplete",
    );
  });
});

describe("the cancel of an agent statement", () => {
  test("is one DELETE of the query id on the SQL endpoint, answered 202 as cancelled", async () => {
    handler = () => respond(null, 202);
    const outcome = await makeTransport({ user: "agent_ro", password: secret }).cancel(
      "11111111-2222-4333-8444-555555555555",
      AbortSignal.timeout(10_000),
    );
    expect(outcome).toBe("cancelled");
    const call = only();
    expect(call.url).toBe(`http://127.0.0.1:${server.port}/druid/v2/sql/11111111-2222-4333-8444-555555555555`);
    expect(call.init.method).toBe("DELETE");
    expect(call.init.body).toBeUndefined();
    expect(sentHeaders(call)).toEqual({
      authorization: `Basic ${Buffer.from(`agent_ro:${secret}`).toString("base64")}`,
    });
  });

  test("answers not-found for 404, an id no statement holds any longer", async () => {
    handler = () => respond(null, 404);
    expect(await makeTransport().cancel("gone", AbortSignal.timeout(10_000))).toBe("not-found");
  });

  test("escapes the id into one path segment", async () => {
    handler = () => respond(null, 202);
    await makeTransport().cancel("a/b?c", AbortSignal.timeout(10_000));
    expect(only().url).toBe(`http://127.0.0.1:${server.port}/druid/v2/sql/a%2Fb%3Fc`);
  });

  test("any other answer is the server's refusal, its own words carried", async () => {
    handler = () => respond('{"Access-Check-Result":"Unauthorized"}', 403);
    const error = await makeTransport()
      .cancel("id", AbortSignal.timeout(10_000))
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DruidTransportError);
    expect((error as DruidTransportError).message).toBe("Druid refused the cancel with HTTP 403");
  });

  test("a failure to reach the server leaves as the stand-in category", async () => {
    handler = () => new Promise<Response>(() => undefined);
    const error = await makeTransport()
      .cancel("id", AbortSignal.timeout(50))
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DruidTransportError);
    expect((error as DruidTransportError).category).toBe(DRUID_TRANSPORT_FAILURE);
  });

  test("a redirect is refused, not followed", async () => {
    handler = () => new Response(null, { status: 302, headers: { location: "http://elsewhere/" } });
    const error = await makeTransport()
      .cancel("id", AbortSignal.timeout(10_000))
      .catch((caught: unknown) => caught);
    expect((error as DruidTransportError).failure).toBe("redirect");
    expect(kindOf(error)).toBe("connection");
  });
});
