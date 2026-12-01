/**
 * The package's record, served as Studio's host serves it (the SDK's `serve`), over the request that carries each
 * statement over ClickHouse's HTTP interface to a stand-in on a real loopback socket (tests/helpers/http-server.ts).
 *
 * tests/integration/clickhouse-provider.test.ts drives the calls over a scripted transport; the cases here need the
 * request itself: a value the server quotes only because the request asked it to, an answer the request stops reading
 * at its cap, a deadline the call's signal enforces, a socket that never opens, and a KILL whose request the call's
 * signal aborts. Ported by title from Studio's tests/integration/db/clickhouse-provider.test.ts at the parent of the
 * move (4ea90e7c0) where the legacy title names one of them.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { lookup as dnsLookup } from "node:dns";
import type { LookupFunction } from "node:net";
import {
  type CallContext,
  encodedRowBytes,
  type ExecuteAnswer,
  type ExecuteRequest,
  type OpenContext,
  type OpenPolicy,
  type ProviderImpl,
  type SocketEgress,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY, type ProviderErrorRecord } from "@libredb/provider-sdk/errors";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { type HttpReply, type HttpServer, type ReceivedRequest, startHttpServer } from "../helpers/http-server";
import { agentReply, jsonReply } from "../helpers/scripted-server";

const EDITOR: OpenPolicy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

const AGENT: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: true };

/** A stand-in for the egress service whose lookup is the runtime's own, for the loopback listener. */
const LOOPBACK_EGRESS: SocketEgress = { lookup: () => dnsLookup as unknown as LookupFunction };

let server: HttpServer;
let provider: ProviderImpl<ServedHandle>;

/** Every statement answered as the agent proof's stand-in answers it, then `SELECT_ANSWER`. */
const SELECT_ANSWER = () => jsonReply([{ id: "1" }], [{ name: "id", type: "UInt64" }]);
const DEFAULT_REPLY = (request: ReceivedRequest): HttpReply => agentReply(SELECT_ANSWER)(request.body);

beforeAll(async () => {
  server = await startHttpServer(DEFAULT_REPLY);
  provider = serve(record);
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  server.received.length = 0;
  server.replyFor = DEFAULT_REPLY;
});

function callContext(signal: AbortSignal = AbortSignal.timeout(10_000), egress = LOOPBACK_EGRESS): CallContext {
  return { deadline: Date.now() + 10_000, signal, env: { get: () => undefined }, socketEgress: egress };
}

function openContext(policy: OpenPolicy, ctx: CallContext = callContext(), host = "127.0.0.1"): OpenContext {
  return {
    ...ctx,
    engine: "clickhouse",
    connectionId: "ch-http",
    connection: { host, port: server.port, user: "agent_ro", password: randomUUID(), database: "demo" },
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy,
  };
}

async function opened(policy: OpenPolicy = EDITOR): Promise<ServedHandle> {
  return (await provider.open(openContext(policy))).handle;
}

function request(statement: string, extra: Partial<ExecuteRequest> = {}): ExecuteRequest {
  return { statement, page: { limit: 100_000, offset: 0 }, ...extra };
}

/** The rows of an execute answer's one result, keyed by column. */
async function rowsOf(answer: ExecuteAnswer): Promise<Record<string, unknown>[]> {
  const [result] = answer.results;
  const fields = result?.columns.map((column) => column.name) ?? [];
  const batch = await result?.next({ maxRows: 1_000, maxBytes: 1024 * 1024, measure: encodedRowBytes });
  return (batch?.rows ?? []).map((row) => Object.fromEntries(fields.map((name, i) => [name, row[i]])));
}

async function rejection(run: Promise<unknown>): Promise<Error> {
  try {
    await run;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a refusal");
}

function recordOf(error: unknown): ProviderErrorRecord {
  const found = Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value as ProviderErrorRecord | undefined;
  if (found === undefined) throw new Error(`expected a provider error, got ${String(error)}`);
  return found;
}

describe("the record over ClickHouse's HTTP interface", () => {
  test("the record serves ClickHouse's manifest, its calls and its function table, and a statement reaches the server", async () => {
    expect(record.manifest).toEqual(manifest);
    expect(Object.keys(record.functions ?? {})).toEqual(["clickhouse"]);
    const handle = await opened();

    const answer = await provider.console.execute(handle, request("SELECT id FROM demo.orders"), callContext());

    expect(await rowsOf(answer)).toEqual([{ id: "1" }]);
    expect(server.received.map((received) => received.body)).toEqual(["SELECT 1", "SELECT id FROM demo.orders"]);
    await provider.close(handle, callContext());
  });

  test("keeps a Decimal past double precision exact, as the digits the server printed", async () => {
    // Measured on 26.9.9.28: without `output_format_json_quote_decimals` a Decimal(38,10) arrives as the UNQUOTED
    // number below and JSON.parse rounds it to 12345678901234567000 with no error. The stand-in answers the way the
    // server does, quoting only when the request asked it to, so a request that stopped asking would put the rounded
    // value back in the grid.
    const handle = await opened();
    server.replyFor = (received) => {
      const quoted = received.params.get("output_format_json_quote_decimals") === "1";
      const amount = quoted ? '"12345678901234567890.1234567891"' : "12345678901234567890.1234567891";
      const small = quoted ? '"12.34"' : "12.34";
      return {
        body:
          '{"meta":[{"name":"id","type":"UInt32"},{"name":"amount","type":"Decimal(38, 10)"},' +
          '{"name":"small","type":"Decimal(10, 2)"},{"name":"f","type":"Float64"}],' +
          `"data":[[1,${amount},${small},1.5]],"rows":1,"statistics":{"elapsed":0.001}}`,
      };
    };

    const answer = await provider.console.execute(
      handle,
      request("SELECT id, amount, small, f FROM t1"),
      callContext(),
    );

    // A small Decimal is a string as well, the way the `pg` driver hands over NUMERIC; UInt32 and Float64 stay numbers.
    expect(await rowsOf(answer)).toEqual([
      { id: 1, amount: "12345678901234567890.1234567891", small: "12.34", f: 1.5 },
    ]);
  });

  test("shows a Float's inf, -inf and nan as their words, by the declared type, nested ones included (SF-045)", async () => {
    // Measured on 26.9.18.11: without `output_format_json_quote_denormals` the server writes each of them as `null`,
    // so a non-Nullable Float64 holding inf showed NULL and replayed as 0. The stand-in answers the way the server
    // does, quoting only when asked.
    const handle = await opened();
    server.replyFor = (received) => {
      const quoted = received.params.get("output_format_json_quote_denormals") === "1";
      const word = (text: string) => (quoted ? `"${text}"` : "null");
      return {
        body:
          '{"meta":[{"name":"f","type":"Float64"},{"name":"n","type":"Nullable(Float32)"},' +
          '{"name":"b","type":"BFloat16"},{"name":"a","type":"Array(Array(Nullable(Float64)))"},' +
          '{"name":"t","type":"Tuple(x Float32, y Float64, z String)"},{"name":"u","type":"Tuple(Float64, String)"},' +
          '{"name":"m","type":"Map(String, Float64)"},{"name":"lc","type":"LowCardinality(Nullable(Float64))"},' +
          '{"name":"s","type":"String"},{"name":"v","type":"Variant(Float64, String)"}],' +
          `"data":[[${word("inf")},${word("-inf")},${word("nan")},[[${word("inf")},1.5,null]],` +
          `{"x":${word("-inf")},"y":2.5,"z":"inf"},[${word("nan")},"nan"],{"k":${word("inf")},"__proto__":${word("nan")}},` +
          `null,"inf","inf"]],"rows":1,"statistics":{"elapsed":0.001}}`,
      };
    };

    const rows = await rowsOf(await provider.console.execute(handle, request("SELECT * FROM t1"), callContext()));

    expect(rows).toHaveLength(1);
    const row = rows[0] as Record<string, unknown>;

    expect(row.f).toBe("Infinity");
    expect(row.n).toBe("-Infinity");
    expect(row.b).toBe("NaN");
    expect(row.a).toEqual([["Infinity", 1.5, null]]);
    expect(row.t).toEqual({ x: "-Infinity", y: 2.5, z: "inf" });
    expect(row.u).toEqual(["NaN", "nan"]);
    expect(Object.keys(row.m as object)).toEqual(["k", "__proto__"]);
    expect((row.m as Record<string, unknown>).k).toBe("Infinity");
    expect(Object.getOwnPropertyDescriptor(row.m, "__proto__")?.value).toBe("NaN");
    expect(row.lc).toBeNull();
    // A String, and a Variant that declares no single element type, keep the text as sent.
    expect(row.s).toBe("inf");
    expect(row.v).toBe("inf");
  });

  test("an answer past the body cap is the shared byte refusal", async () => {
    const budget = { maxRows: 3, maxBytes: 500 };
    const cap = budget.maxBytes + 1024 * 1024;
    const handle = await opened(AGENT);
    server.replyFor = (received) =>
      received.body === "SELECT s FROM demo.wide" ? jsonReply([{ s: "x".repeat(cap + 1) }]) : DEFAULT_REPLY(received);

    const error = await rejection(
      provider.console.execute(handle, request("SELECT s FROM demo.wide", { readOnly: { budget } }), callContext()),
    );

    expect(error.message).toBe(
      `Read-only execution exceeded the byte budget: ${cap} bytes > 500 allowed; the server's answer passed that many bytes and was not read further`,
    );
    expect(recordOf(error).kind).toBe("byte-budget-refusal");
  });

  test("a client-side deadline stays a TimeoutError", async () => {
    const handle = await opened();
    server.replyFor = (received) =>
      received.body === "SELECT sleep(3)" ? { behaviour: "hang" } : DEFAULT_REPLY(received);

    const error = await rejection(
      provider.console.execute(handle, request("SELECT sleep(3)"), callContext(AbortSignal.timeout(100))),
    );

    expect(recordOf(error).kind).toBe("timeout");
  });

  test("connect reports a connection that never opened without query advice (#1431)", async () => {
    // A lookup that never answers holds the socket in its connect, as a host that never answers the SYN does.
    const silent: SocketEgress = { lookup: () => (() => undefined) as unknown as LookupFunction };

    const error = await rejection(
      provider.open(openContext(EDITOR, callContext(AbortSignal.timeout(100), silent), "ch.example.test")),
    );

    expect(recordOf(error).kind).toBe("connection");
    expect(error.message).toContain(`ch.example.test:${server.port}`);
    expect(error.message).not.toMatch(/query timeout/i);
    expect(server.received).toEqual([]);
  });

  // The cancel answers false when its KILL never completed: a KILL whose request the call's signal aborted is the
  // transport's failure, so the run was not stopped, which is the whole answer the caller asked for.
  test("a KILL aborted through ctx.signal still answers not stopped", async () => {
    const handle = await opened();
    server.replyFor = (received) =>
      received.body === "SELECT sleep(30)" || received.body.startsWith("KILL QUERY")
        ? { behaviour: "hang" }
        : DEFAULT_REPLY(received);
    const runCancel = new AbortController();
    const running = provider.console.execute(
      handle,
      request("SELECT sleep(30)", { runId: "q-1" }),
      callContext(runCancel.signal),
    );
    const settled = running.then(
      () => "answered",
      () => "failed",
    );
    await server.arrival("SELECT sleep(30)");
    const killCancel = new AbortController();
    const killSent = server.arrival("KILL QUERY");

    const cancelling = provider.console.cancel?.(handle, { runId: "q-1" }, callContext(killCancel.signal));
    await killSent;
    killCancel.abort();

    expect(await cancelling).toEqual({ cancelled: false });
    runCancel.abort();
    expect(await settled).toBe("failed");
  });
});
