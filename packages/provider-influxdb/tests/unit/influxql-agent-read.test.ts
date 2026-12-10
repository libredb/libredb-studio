/**
 * The `influxdb` agent read-only profile's own rules (`influxql-agent-read.ts`): the proof that the principal reads
 * only, replayed from what 1.13.1 and 2.9.1 answered each principal (the package's
 * tests/fixtures/influxdb/<version>/agent-boundary/), the response cap taken from the byte budget, the strict shaping
 * of an answer, and the budget refusals a failed request becomes. A refusal is the package's class of its contract
 * kind, which `errorKind` reads as Studio reads it, and carries no statement: Studio holds the one it sent.
 */
import { describe, expect, test } from "bun:test";
import type { InfluxAnswer, InfluxRequest } from "../../src/client";
import {
  INFLUXQL_AGENT_ENVELOPE_ALLOWANCE_BYTES,
  INFLUXQL_AGENT_PROBED_DATABASES,
  INFLUXQL_AGENT_QUERY_TEXT_SENTENCE,
  INFLUXQL_AGENT_WIRE_EXPANSION,
  influxqlAgentReadFailure,
  influxqlAgentResponseCap,
  proveInfluxqlAgentPrincipal,
  shapeInfluxqlAgentAnswer,
  writeProbeStatement,
} from "../../src/influxql-agent-read";
import { ExecutionProfileError, InfluxFailure, QueryCancelledError, QueryError, TimeoutError } from "../../src/kinds";
import type { InfluxAgentBudget as ReadOnlyStatementBudget } from "../../src/read-only-budget";
import type { InfluxqlRouteId } from "../../src/routes";
import { InfluxTransportFailure } from "../../src/transport-failures";
import type { InfluxGeneration } from "../../src/versions";
import { type InfluxCapture, type InfluxFixtureVersion, loadInfluxCapture } from "../helpers/fixtures";

/** The contract kind a failure carries, as Studio reads it; anything that is not the package's failure has none. */
const errorKind = (error: unknown): string => (error instanceof InfluxFailure ? error.kind : "none");

const BUDGET: ReadOnlyStatementBudget = { statementTimeoutMs: 5_000, maxResultRows: 3, maxResultBytes: 1_000 };
const NONCE = "0123456789abcdef";
const PROBE = 'DELETE FROM "libredb_agent_probe_0123456789abcdef" WHERE time < 0';

const at = (version: InfluxFixtureVersion, name: string): InfluxCapture =>
  loadInfluxCapture(version, `agent-boundary/${name}`);

function answer(status: number, body: string): InfluxAnswer {
  return { status, contentType: "application/json", text: body };
}

const asAnswer = (capture: InfluxCapture): InfluxAnswer => answer(capture.status, capture.body);

/** A proof over scripted answers, with every request it sent. */
async function prove(
  generation: InfluxGeneration,
  script: readonly (InfluxCapture | InfluxAnswer | Error)[],
  options: { database?: string | undefined; hasUser?: boolean } = {},
): Promise<{ error: Error | undefined; sent: InfluxRequest<InfluxqlRouteId>[] }> {
  const sent: InfluxRequest<InfluxqlRouteId>[] = [];
  let next = 0;
  const signal = new AbortController().signal;
  try {
    await proveInfluxqlAgentPrincipal({
      send: async (request, given) => {
        expect(given).toBe(signal);
        sent.push(request);
        const scripted = script[next++];
        if (scripted === undefined) throw new Error(`nothing scripted for ${request.values.q}`);
        if (scripted instanceof Error) throw scripted;
        return "version" in scripted ? asAnswer(scripted) : scripted;
      },
      signal,
      generation,
      database: "database" in options ? options.database : "home",
      hasUser: options.hasUser ?? true,
      nonce: NONCE,
    });
    expect(next).toBe(script.length);
    return { error: undefined, sent };
  } catch (error) {
    return { error: error as Error, sent };
  }
}

function profileError(error: Error | undefined, code: string): ExecutionProfileError {
  expect(error).toBeInstanceOf(ExecutionProfileError);
  expect((error as ExecutionProfileError).reasonCode).toBe(code as ExecutionProfileError["reasonCode"]);
  return error as ExecutionProfileError;
}

const USERS: InfluxRequest<InfluxqlRouteId> = { route: "query-unchunked", values: { q: "SHOW USERS" } };
const LISTING: InfluxRequest<InfluxqlRouteId> = { route: "query-unchunked", values: { q: "SHOW DATABASES" } };
const probeOn = (db: string): InfluxRequest<InfluxqlRouteId> => ({
  route: "query-unchunked",
  values: { db, q: PROBE },
});

describe("writeProbeStatement", () => {
  test("deletes from a measurement named for this probe alone, before any point there can be", () => {
    expect(writeProbeStatement(NONCE)).toBe(PROBE);
  });

  test("refuses a nonce that is not lower-case hex, so no text reaches the statement", () => {
    expect(() => writeProbeStatement('x" WHERE true; DROP')).toThrow("hex");
  });
});

describe("proveInfluxqlAgentPrincipal on 1.13.1", () => {
  test("admits a user with READ on the bound database only: SHOW USERS refused, the no-op DELETE refused", async () => {
    const { error, sent } = await prove("v1", [
      at("1.13.1", "admin-read-reader"),
      at("1.13.1", "listing-reader"),
      at("1.13.1", "write-probe-reader-home"),
    ]);
    expect(error).toBeUndefined();
    expect(sent).toEqual([USERS, LISTING, probeOn("home")]);
  });

  test("refuses a user that also holds WRITE on a second database, the one 1.13.1 lets SELECT ... INTO write", async () => {
    const { error, sent } = await prove("v1", [
      at("1.13.1", "admin-read-rw"),
      at("1.13.1", "listing-rw"),
      at("1.13.1", "write-probe-rw-home"),
      at("1.13.1", "write-probe-rw-other"),
    ]);
    expect(sent).toEqual([USERS, LISTING, probeOn("home"), probeOn("other")]);
    expect(profileError(error, "PROFILE_PRIVILEGES_TOO_BROAD").message).toBe(
      'The agent read-only profile needs a principal that writes nothing, and this one can write the database "other": InfluxDB 1.x answered a no-op DELETE there. Use a user granted READ only. Nothing else was sent.',
    );
    // What it would write: the same user's SELECT ... INTO that database was answered, and wrote.
    expect(at("1.13.1", "into-second-rw").body).toContain('"written"');
    expect(at("1.13.1", "into-state-other-after-rw").body).toContain("libredb_into");
  });

  test("admits a user with READ on two databases, each probe refused as needing WRITE on that database", async () => {
    // The second database's refusal is the measured one with its own name, as 1.13.1 words each database it checks.
    const home = at("1.13.1", "write-probe-reader-home");
    const other = answer(home.status, home.body.replace("requires WRITE on home", "requires WRITE on other"));
    const listing = answer(
      200,
      '{"results":[{"statement_id":0,"series":[{"name":"databases","columns":["name"],"values":[["home"],["other"]]}]}]}',
    );
    const { error, sent } = await prove("v1", [at("1.13.1", "admin-read-reader"), listing, home, other]);
    expect(error).toBeUndefined();
    expect(sent).toEqual([USERS, LISTING, probeOn("home"), probeOn("other")]);
    // A refusal naming another database than the one probed is not that database's refusal.
    const crossed = await prove("v1", [at("1.13.1", "admin-read-reader"), listing, home, home]);
    expect(profileError(crossed.error, "PROFILE_UNSUPPORTED_TARGET").message).toContain(
      'a no-op DELETE on the database "other"',
    );
  });

  test("refuses a 200 whose body is the server's top-level error, as unread rather than run", async () => {
    const { error, sent } = await prove("v1", [answer(200, '{"error":"boom"}')]);
    expect(sent).toEqual([USERS]);
    profileError(error, "PROFILE_UNSUPPORTED_TARGET");
  });

  test("refuses an admin by its SHOW USERS answer, before anything else is sent", async () => {
    const { error, sent } = await prove("v1", [at("1.13.1", "admin-read-admin")]);
    expect(sent).toEqual([USERS]);
    expect(profileError(error, "PROFILE_PRIVILEGES_TOO_BROAD").message).toBe(
      "The agent read-only profile needs a principal that is not an administrator, and InfluxDB 1.x answered this one SHOW USERS. Use a user granted READ only. Nothing else was sent.",
    );
  });

  test("refuses a server with authentication off, which answers SHOW USERS to no credential", async () => {
    const { error } = await prove("v1", [at("1.13.1", "admin-read-auth-off")], { hasUser: false });
    expect(profileError(error, "PROFILE_SERVER_UNENFORCED").message).toBe(
      "The agent read-only profile needs a server that checks who asks, and InfluxDB 1.x answered SHOW USERS to a connection with no credential: its authentication is off. Turn on [http] auth-enabled and connect as a user granted READ only. Nothing else was sent.",
    );
    // The same server ran the no-op DELETE for no one.
    expect(at("1.13.1", "write-probe-auth-off-home").status).toBe(200);
  });

  test("refuses an admin read answered in any other way, fail closed", async () => {
    for (const body of ['{"error":"error authorizing query: reader not authorized"}', "not json"]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is proved on its own scripted proof, one after another.
      const { error } = await prove("v1", [answer(403, body)]);
      expect(profileError(error, "PROFILE_UNSUPPORTED_TARGET").message).toBe(
        "The agent read-only profile could not read InfluxDB 1.x's answer to SHOW USERS, so this principal is not proved read-only and is refused. Nothing else was sent.",
      );
    }
    const { error } = await prove("v1", [answer(500, '{"error":"boom"}')]);
    profileError(error, "PROFILE_UNSUPPORTED_TARGET");
    // The measured wording whole: a refusal that only ends like the server's is not the server's.
    const lookalike = await prove("v1", [answer(403, '{"error":"proxy: denied, requires admin privilege"}')]);
    profileError(lookalike.error, "PROFILE_UNSUPPORTED_TARGET");
  });

  test("refuses a write probe answered in any other way, fail closed", async () => {
    for (const reply of [
      answer(
        403,
        '{"error":"error authorizing query: reader not authorized to execute statement, requires WRITE on edge"}',
      ),
      answer(200, '{"results":[{"statement_id":0,"error":"database not found: home"}]}'),
      answer(500, "boom"),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is proved on its own scripted proof, one after another.
      const { error } = await prove("v1", [at("1.13.1", "admin-read-reader"), at("1.13.1", "listing-reader"), reply]);
      expect(profileError(error, "PROFILE_UNSUPPORTED_TARGET").message).toBe(
        'The agent read-only profile could not read InfluxDB 1.x\'s answer to a no-op DELETE on the database "home", so this principal is not proved read-only and is refused. Nothing else was sent.',
      );
    }
  });
});

describe("proveInfluxqlAgentPrincipal on 2.9.1", () => {
  test("admits a token that reads the bound bucket only: no admin statement exists, the no-op DELETE is refused", async () => {
    // SHOW USERS proves nothing on this line: every token is answered "not implemented", the operator's included.
    expect(at("2.9.1", "admin-read-operator").body).toContain("not implemented: SHOW USERS");
    const { error, sent } = await prove("v2", [at("2.9.1", "listing-ro"), at("2.9.1", "write-probe-ro-home")]);
    expect(error).toBeUndefined();
    expect(sent).toEqual([LISTING, probeOn("home")]);
  });

  test("refuses the operator token by the system buckets it lists, before any probe", async () => {
    const { error, sent } = await prove("v2", [at("2.9.1", "listing-operator")]);
    expect(sent).toEqual([LISTING]);
    expect(profileError(error, "PROFILE_PRIVILEGES_TOO_BROAD").message).toBe(
      "The agent read-only profile needs a token scoped to the buckets it reads, and this one lists InfluxDB 2.x's system buckets, which a token scoped to its buckets does not list. Use a token with read permission on the connection's bucket. Nothing else was sent.",
    );
  });

  test("refuses a probe answered with a second result beside the refusal, fail closed", async () => {
    const two = answer(200, '{"results":[{"statement_id":0,"error":"insufficient permissions"},{"statement_id":1}]}');
    const { error } = await prove("v2", [at("2.9.1", "listing-ro"), two]);
    profileError(error, "PROFILE_UNSUPPORTED_TARGET");
  });

  test("refuses a token that writes the bound bucket", async () => {
    const { error } = await prove("v2", [at("2.9.1", "listing-ro"), at("2.9.1", "write-probe-rwhome-home")]);
    expect(profileError(error, "PROFILE_PRIVILEGES_TOO_BROAD").message).toContain(
      'this one can write the database "home": InfluxDB 2.x answered a no-op DELETE there',
    );
  });

  test("refuses a token that writes a second bucket it lists", async () => {
    const { error, sent } = await prove("v2", [
      at("2.9.1", "listing-readother"),
      at("2.9.1", "write-probe-rwother-home"),
      at("2.9.1", "write-probe-readother-other"),
    ]);
    expect(sent).toEqual([LISTING, probeOn("home"), probeOn("other")]);
    expect(profileError(error, "PROFILE_PRIVILEGES_TOO_BROAD").message).toContain('can write the database "other"');
  });

  test("a token's write on a bucket it does not list is out of InfluxQL's reach: no DELETE and no INTO lands there", () => {
    expect(at("2.9.1", "listing-rwother").body).not.toContain('"other"');
    expect(at("2.9.1", "write-probe-rwother-other").body).toContain("no dbrp mappings found");
    for (const principal of ["ro", "rwother", "readother", "operator"]) {
      expect(at("2.9.1", `into-bound-${principal}`).body).toContain("not implemented: SELECT INTO");
      const second = at("2.9.1", `into-second-${principal}`).body;
      expect(second.includes("not implemented: SELECT INTO") || second.includes("database not found: other")).toBe(
        true,
      );
    }
    expect(at("2.9.1", "into-state-other-after").body).not.toContain("libredb_into");
  });
});

describe("proveInfluxqlAgentPrincipal on every line", () => {
  test.each(["v3", "unknown"] as const)("refuses %s before anything is sent", async (generation) => {
    const { error, sent } = await prove(generation, []);
    expect(sent).toEqual([]);
    expect(profileError(error, "PROFILE_UNSUPPORTED_TARGET").message).toBe(
      generation === "v3"
        ? "The agent read-only profile reads InfluxQL on InfluxDB 1.x and 2.x, where a principal can be proved read-only, and this server is InfluxDB 3: connect it as InfluxDB 3 (SQL), whose agent path is measured on its own."
        : "The agent read-only profile reads InfluxQL on InfluxDB 1.x and 2.x, where a principal can be proved read-only, and this server names no version Studio can place, so it is refused.",
    );
  });

  test("refuses a connection that names no database, before anything is sent", async () => {
    const { error, sent } = await prove("v1", [], { database: undefined });
    expect(sent).toEqual([]);
    expect(profileError(error, "PROFILE_UNSUPPORTED_TARGET").message).toBe(
      "The agent read-only profile reads the connection's database, and this connection names none: set Database on the connection.",
    );
  });

  test("refuses a connection whose database is empty, before anything is sent", async () => {
    const { error, sent } = await prove("v1", [], { database: "" });
    expect(sent).toEqual([]);
    expect(profileError(error, "PROFILE_UNSUPPORTED_TARGET").message).toContain("this connection names none");
  });

  test("refuses a principal that does not list the bound database", async () => {
    const { error } = await prove("v1", [at("1.13.1", "admin-read-reader"), at("1.13.1", "listing-reader")], {
      database: "edge",
    });
    expect(profileError(error, "PROFILE_PRIVILEGES_TOO_NARROW").message).toBe(
      'The agent read-only profile reads the connection\'s database "edge", and InfluxDB 1.x does not list it for this principal: grant it READ there. Nothing else was sent.',
    );
  });

  test("refuses a principal that lists more databases than the proof probes", async () => {
    const names = Array.from({ length: INFLUXQL_AGENT_PROBED_DATABASES + 1 }, (_, index) => [`db${index}`]);
    const listing = answer(
      200,
      JSON.stringify({
        results: [{ statement_id: 0, series: [{ name: "databases", columns: ["name"], values: names }] }],
      }),
    );
    const { error } = await prove("v2", [listing], { database: "db0" });
    expect(profileError(error, "PROFILE_PRIVILEGES_TOO_BROAD").message).toBe(
      `The agent read-only profile proves a principal read-only on every database it lists, at most ${INFLUXQL_AGENT_PROBED_DATABASES}, and InfluxDB 2.x lists more for this one: scope it to fewer databases. Nothing else was sent.`,
    );
  });

  test("refuses a listing it cannot read, fail closed", async () => {
    for (const reply of [answer(200, "not json"), answer(401, '{"code":"unauthorized"}')]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is proved on its own scripted proof, one after another.
      const { error } = await prove("v2", [reply]);
      expect(profileError(error, "PROFILE_UNSUPPORTED_TARGET").message).toBe(
        "The agent read-only profile could not read InfluxDB 2.x's answer to SHOW DATABASES, so this principal is not proved read-only and is refused. Nothing else was sent.",
      );
    }
  });

  test("a failure to reach the server leaves as it came", async () => {
    const failure = new InfluxTransportFailure("timeout", "The request did not finish within its time limit");
    const { error } = await prove("v1", [failure]);
    expect(error).toBe(failure);
  });
});

describe("the response cap and the budget refusals", () => {
  test("the cap is the byte budget times the wire's widest escape, plus room for an error", () => {
    expect(INFLUXQL_AGENT_WIRE_EXPANSION).toBe(6);
    expect(INFLUXQL_AGENT_ENVELOPE_ALLOWANCE_BYTES).toBe(64 * 1024);
    expect(influxqlAgentResponseCap(BUDGET)).toBe(6_000 + 64 * 1024);
  });

  test("an answer past the cap and a request past its deadline are the shared refusals; anything else is not", () => {
    const tooLarge = influxqlAgentReadFailure(new InfluxTransportFailure("too-large", "x"), BUDGET);
    expect(tooLarge).toBeInstanceOf(QueryError);
    expect(tooLarge?.message).toBe(
      `Read-only execution exceeded the byte budget: ${influxqlAgentResponseCap(BUDGET) + 1} bytes > 1000 allowed`,
    );
    expect(errorKind(tooLarge)).toBe("byte-budget-refusal");
    const late = influxqlAgentReadFailure(new InfluxTransportFailure("timeout", "x"), BUDGET);
    expect(late?.message).toBe("Read-only execution exceeded the time budget: no answer within 5000ms");
    expect(errorKind(late)).toBe("time-budget-refusal");
    expect(influxqlAgentReadFailure(new InfluxTransportFailure("network", "x"), BUDGET)).toBeUndefined();
    expect(influxqlAgentReadFailure(new Error("x"), BUDGET)).toBeUndefined();
  });

  test("a request the error table worded as the deadline's timeout is the time refusal; a cancel is not", () => {
    // A stop at the call's deadline that the transport read as a cancel reaches the agent as the table's timeout.
    const late = influxqlAgentReadFailure(new TimeoutError("InfluxDB did not answer within 5000 ms"), BUDGET);
    expect(late?.message).toBe("Read-only execution exceeded the time budget: no answer within 5000ms");
    expect(errorKind(late)).toBe("time-budget-refusal");
    expect(influxqlAgentReadFailure(new QueryCancelledError("The query was cancelled."), BUDGET)).toBeUndefined();
  });
});

/** The kind of the error `run` throws. */
function kindOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return errorKind(error);
  }
  throw new Error("expected a refusal");
}

describe("shapeInfluxqlAgentAnswer", () => {
  const rows = (count: number, columns = ["time", "v"]) =>
    JSON.stringify({
      results: [
        {
          statement_id: 0,
          series: [{ name: "m", columns, values: Array.from({ length: count }, (_, index) => [index, index]) }],
        },
      ],
    });

  test("answers the rows within the budget, with the server's notices", () => {
    expect(shapeInfluxqlAgentAnswer(rows(3), BUDGET, [])).toEqual({
      fields: ["time", "v"],
      rows: [
        { time: 0, v: 0 },
        { time: 1, v: 1 },
        { time: 2, v: 2 },
      ],
      warnings: [],
    });
  });

  test("refuses a result past the row budget rather than cut it", () => {
    const error = (() => {
      try {
        shapeInfluxqlAgentAnswer(rows(4), BUDGET, []);
      } catch (thrown) {
        return thrown as Error;
      }
    })();
    expect(error).toBeInstanceOf(QueryError);
    expect(error?.message).toBe("Read-only execution exceeded the row budget: 4 rows > 3 allowed");
    expect(errorKind(error)).toBe("row-budget-refusal");
  });

  test("refuses rows past the byte budget", () => {
    const wide = JSON.stringify({
      results: [{ statement_id: 0, series: [{ name: "m", columns: ["s"], values: [["x".repeat(2_000)]] }] }],
    });
    expect(() => shapeInfluxqlAgentAnswer(wide, BUDGET, [])).toThrow(
      /^Read-only execution exceeded the byte budget: \d+ bytes > 1000 allowed$/,
    );
    expect(kindOf(() => shapeInfluxqlAgentAnswer(wide, BUDGET, []))).toBe("byte-budget-refusal");
  });

  test("refuses rows the cell budget cuts, as past the rows the budget allows", () => {
    const columns = Array.from({ length: 100_000 }, (_, index) => `c${index}`);
    const body = JSON.stringify({
      results: [
        {
          statement_id: 0,
          series: [{ name: "m", columns, values: [columns.map(() => 0), columns.map(() => 0), columns.map(() => 0)] }],
        },
      ],
    });
    expect(() => shapeInfluxqlAgentAnswer(body, { ...BUDGET, maxResultBytes: 100_000_000 }, [])).toThrow(
      "Read-only execution exceeded the row budget: 3 rows > 2 allowed",
    );
    expect(kindOf(() => shapeInfluxqlAgentAnswer(body, { ...BUDGET, maxResultBytes: 100_000_000 }, []))).toBe(
      "row-budget-refusal",
    );
  });

  test("refuses a result the server marked partial, which it cut at its max-row-limit, rather than answer it cut", () => {
    const partial = JSON.stringify({
      results: [{ statement_id: 0, series: [{ name: "m", columns: ["time", "v"], values: [[0, 0]] }], partial: true }],
    });
    expect(() => shapeInfluxqlAgentAnswer(partial, BUDGET, [])).toThrow(
      new QueryError(
        "Read-only execution was refused: InfluxDB marked this result partial, so the server cut it at its max-row-limit",
      ),
    );
  });

  test("an answer the server words as an error stays the shaper's error", () => {
    const refused = '{"results":[{"statement_id":0,"error":"insufficient permissions"}]}';
    expect(() => shapeInfluxqlAgentAnswer(refused, BUDGET, [])).toThrow();
  });
});

/**
 * The second layer under the reader: an answer in the shape of SHOW QUERIES or SHOW CONTINUOUS QUERIES is refused
 * from its columns alone, whatever statement was sent, so other principals' statement text never leaves the provider
 * even if a spelling ever got past the reader. The captures record `<qid>` and `<client>` in place of values that
 * change per run; the qid is written back as a number so the body is the JSON the server sent.
 */
describe("shapeInfluxqlAgentAnswer refuses statement text by the answer's shape", () => {
  const WIDE: ReadOnlyStatementBudget = { statementTimeoutMs: 5_000, maxResultRows: 100, maxResultBytes: 100_000 };
  const body = (name: string) => at("1.13.1", name).body.replaceAll("<qid>", "7");
  const series = (list: readonly { name?: string; columns: readonly string[]; values: unknown[][] }[]) =>
    JSON.stringify({ results: [{ statement_id: 0, series: list }] });

  function refusal(text: string): QueryError {
    try {
      shapeInfluxqlAgentAnswer(text, WIDE, []);
    } catch (error) {
      expect(error).toBeInstanceOf(QueryError);
      return error as QueryError;
    }
    throw new Error("the answer was not refused");
  }

  test.each([
    ["show-queries-reader", "reader"],
    ["show-queries-during-admin-read-reader", "SELECT count(v) FROM big"],
    ["show-continuous-queries-reader", "CREATE CONTINUOUS QUERY cq_hourly"],
  ])("refuses the 1.13.1 capture %s and carries none of its text", (name, text) => {
    expect(body(name)).toContain(text);
    const error = refusal(body(name));
    expect(error.message).toBe(INFLUXQL_AGENT_QUERY_TEXT_SENTENCE);
    expect(error.message).not.toContain(text);
  });

  test.each([
    ["SHOW QUERIES before 1.8, with no host or user", ["qid", "query", "database", "duration", "status"]],
    ["SHOW QUERIES with no status", ["qid", "query", "database", "duration"]],
    ["SHOW CONTINUOUS QUERIES", ["name", "query"]],
  ])("refuses %s, with no row", (_shape, columns) => {
    expect(refusal(series([{ columns, values: [] }])).message).toBe(INFLUXQL_AGENT_QUERY_TEXT_SENTENCE);
  });

  test("refuses a query-text series behind an admitted one", () => {
    const text = series([
      { name: "home", columns: ["name"], values: [["home"]] },
      { name: "other", columns: ["name", "query"], values: [["cq", "CREATE CONTINUOUS QUERY cq ON other BEGIN END"]] },
    ]);
    expect(refusal(text).message).toBe(INFLUXQL_AGENT_QUERY_TEXT_SENTENCE);
  });

  test("refuses statement text before a row is counted: in a partial answer, and in one past the row budget", () => {
    const columns = ["qid", "query", "database", "duration"];
    const partial = JSON.stringify({
      results: [{ statement_id: 0, series: [{ columns, values: [[7, "SELECT 1", "home", "1s"]] }], partial: true }],
    });
    expect(refusal(partial).message).toBe(INFLUXQL_AGENT_QUERY_TEXT_SENTENCE);
    const rows = Array.from({ length: WIDE.maxResultRows + 5 }, (_, i) => [i, "SELECT 1", "home", "1s"]);
    expect(refusal(series([{ columns, values: rows }])).message).toBe(INFLUXQL_AGENT_QUERY_TEXT_SENTENCE);
  });

  test("answers a SELECT of a field named query, which the server leads with time", () => {
    const text = series([{ name: "log", columns: ["time", "query", "qid"], values: [[0, "q", 1]] }]);
    expect(shapeInfluxqlAgentAnswer(text, WIDE, []).rows).toEqual([{ time: 0, query: "q", qid: 1 }]);
  });

  test.each([
    "show-measurements-reader",
    "show-tag-values-reader",
    "show-field-keys-reader",
    "show-retention-policies-reader",
  ])("answers the admitted catalog read %s", (name) => {
    expect(shapeInfluxqlAgentAnswer(body(name), WIDE, []).rows.length).toBeGreaterThan(0);
  });
});

describe("the wire expansion bound", () => {
  test("the agent reader allows a wire expansion of six", () => {
    expect(INFLUXQL_AGENT_WIRE_EXPANSION).toBe(6);
  });
});
