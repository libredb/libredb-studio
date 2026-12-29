/**
 * The query events of the routes that run statements (src/lib/query-events/route-events.ts): what a route hands
 * `recordQueryEvent()` for a unit that ran and for a request refused before it ran. The sink is replaced, so each test
 * reads the input a route would record; the routes themselves are tested in tests/api/db/query.test.ts and
 * multi-query.test.ts.
 */
import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { EngineConnection } from "@/lib/db/server-catalog";
import type { QueryEventInput } from "@/lib/query-events/types";

const recorded: QueryEventInput[] = [];
mock.module("@/lib/query-events/sink", () => ({
  recordQueryEvent: (input: QueryEventInput) => {
    recorded.push(input);
  },
}));

const { queryEventRequest, recordExecutedUnit, recordGateRefusal, recordRefusedRequest, requestedConnectionId } =
  await import("@/lib/query-events/route-events");
const { ApiErrorCode } = await import("@/lib/api/error-codes");
const { QueryCancelledError, QueryError } = await import("@/lib/db/errors");
const { withheldErrorMessage } = await import("@/lib/db/operations/provider-text");
const { queryEventStart } = await import("@/lib/query-events/build");

const session = { role: "user" as const, username: "alice@example.com", idpSubject: "subject-1" };
const request = queryEventRequest("editor", session, { headers: new Headers() });
const connection = { id: "seed:orders", name: "Orders", type: "postgres" as const, createdAt: new Date(0) };

beforeEach(() => {
  recorded.length = 0;
});

describe("queryEventRequest", () => {
  test("names the session's subject, username and role, and the client address", () => {
    expect(request).toEqual({
      source: "editor",
      principal: { subject: "subject-1", username: "alice@example.com", role: "user" },
      clientIp: "unknown",
    });
  });

  test("a session without a subject is named by an empty one, which the builder refuses", () => {
    const { principal } = queryEventRequest("editor", { role: "admin", username: "root" }, { headers: new Headers() });
    expect(principal.subject).toBe("");
  });
});

describe("requestedConnectionId", () => {
  test("reads connectionId first, then the id an inline record claims", () => {
    expect(requestedConnectionId({ connectionId: "seed:a", connection: { id: "seed:b" } })).toBe("seed:a");
    expect(requestedConnectionId({ connection: { id: "seed:b" } })).toBe("seed:b");
  });

  test("answers undefined for a body that names no id", () => {
    expect(requestedConnectionId(null)).toBeUndefined();
    expect(requestedConnectionId("seed:a")).toBeUndefined();
    expect(requestedConnectionId({})).toBeUndefined();
    expect(requestedConnectionId({ connection: null })).toBeUndefined();
    expect(requestedConnectionId({ connection: { id: 7 } })).toBeUndefined();
  });
});

describe("recordExecutedUnit", () => {
  test("a success keeps a whole count and drops a count the driver did not report", () => {
    const started = queryEventStart();
    for (const rowCount of [4, 0, -1, 1.5, undefined]) {
      recordExecutedUnit(request, { connection, statement: "SELECT 1", started, ended: { rowCount } });
    }
    expect(recorded.map((input) => input.rowCount)).toEqual([4, 0, undefined, undefined, undefined]);
    expect(recorded[0]).toMatchObject({
      source: "editor",
      status: "success",
      statement: "SELECT 1",
      connection: { id: "seed:orders", name: "Orders", engine: "postgres", accessLevel: null },
    });
  });

  test("a governed record names the level of its credential", () => {
    recordExecutedUnit(request, {
      connection: { ...connection, grantLevel: "read" } as typeof connection,
      statement: "SELECT 1",
      started: queryEventStart(),
      ended: { rowCount: 1 },
    });
    expect(recorded[0].connection.accessLevel).toBe("read");
  });

  test("a failure records the driver's SQLSTATE, else the error's own code, else none", () => {
    const started = queryEventStart();
    const fail = (error: unknown) =>
      recordExecutedUnit(request, { connection, statement: "SELECT x", started, ended: { error } });
    fail(Object.assign(new QueryError("column x does not exist", "libredb"), { sqlstate: "42703" }));
    fail(new QueryError("column x does not exist", "libredb"));
    fail(Object.assign(new Error("refused"), { code: "SOME_CODE" }));
    fail("a thrown string");
    expect(recorded.map(({ status, errorCode, errorMessage }) => [status, errorCode, errorMessage])).toEqual([
      ["error", "42703", "column x does not exist"],
      ["error", "QUERY_ERROR", "column x does not exist"],
      ["error", "SOME_CODE", "refused"],
      ["error", undefined, "a thrown string"],
    ]);
  });

  test("a cancel records status cancelled", () => {
    recordExecutedUnit(request, {
      connection,
      statement: "SELECT pg_sleep(9)",
      started: queryEventStart(),
      ended: { error: new QueryCancelledError("The query was cancelled.") },
    });
    expect(recorded[0].status).toBe("cancelled");
  });
});

describe("control 3.43: recordExecutedUnit with a failure that holds the connection's credential", () => {
  const password = crypto.randomUUID();
  const held = { ...connection, password };

  test("a failure whose text holds the connection's credential records the withheld sentence and its API code, never its SQLSTATE", () => {
    const started = queryEventStart();
    const inMessage = new QueryError(`syntax error near ${password}`, "postgres");
    inMessage.sqlstate = "42601";
    recordExecutedUnit(request, { connection: held, statement: "SELECT 1", started, ended: { error: inMessage } });
    expect(recorded[0]).toMatchObject({
      status: "error",
      errorCode: "QUERY_ERROR",
      errorMessage: withheldErrorMessage("QueryError"),
    });
    recordExecutedUnit(request, {
      connection: held,
      statement: "SELECT 1",
      started,
      ended: { error: `failed for ${password}` },
    });
    expect(recorded[1]).toMatchObject({ status: "error", errorMessage: withheldErrorMessage("thrown string") });
    expect(JSON.stringify(recorded)).not.toContain(password);
  });

  test("a cancel whose text holds the credential still records status cancelled", () => {
    recordExecutedUnit(request, {
      connection: held,
      statement: "SELECT 1",
      started: queryEventStart(),
      ended: { error: new QueryCancelledError(`cancelled ${password}`, "postgres") },
    });
    expect(recorded[0]).toMatchObject({
      status: "cancelled",
      errorCode: "QUERY_CANCELLED",
      errorMessage: withheldErrorMessage("QueryCancelledError"),
    });
    expect(JSON.stringify(recorded)).not.toContain(password);
  });
});

describe("control 3.43: recordExecutedUnit on a connection of any engine the server serves", () => {
  test("an executed unit on a package engine's connection names its engine by its id, and a failure whose text holds that connection's credential records the withheld sentence", () => {
    const password = crypto.randomUUID();
    const keys: EngineConnection = {
      id: "seed:keys",
      name: "Keys",
      type: "acmeevents",
      password,
      createdAt: new Date(0),
    };
    const started = queryEventStart();
    recordExecutedUnit(request, { connection: keys, statement: "MAIN", started, ended: { rowCount: 1 } });
    recordExecutedUnit(request, {
      connection: keys,
      statement: "MAIN",
      started,
      ended: { error: new Error(`the package failed for ${password}`) },
    });

    expect(recorded[0]).toMatchObject({
      status: "success",
      statement: "MAIN",
      connection: { id: "seed:keys", name: "Keys", engine: "acmeevents", accessLevel: null },
    });
    expect(recorded[1]).toMatchObject({
      status: "error",
      errorCode: "INTERNAL_ERROR",
      errorMessage: withheldErrorMessage("Error"),
      connection: { engine: "acmeevents" },
    });
    expect(JSON.stringify(recorded)).not.toContain(password);
  });
});

describe("recordRefusedRequest", () => {
  const refusal = Object.assign(new Error("refused"), { code: "CONNECTION_NOT_FOUND" });

  test("an unresolved connection is named by the requested id, without engine or level", () => {
    recordRefusedRequest(request, {
      requestedId: "seed:payroll",
      connection: undefined,
      statement: "SELECT 1",
      started: queryEventStart(),
      error: refusal,
    });
    expect(recorded[0]).toMatchObject({
      status: "refused",
      connection: { id: "seed:payroll", name: null, engine: null, accessLevel: null },
      errorCode: "CONNECTION_NOT_FOUND",
    });
  });

  test("a request that names no well-formed seed: id records nothing", () => {
    for (const requestedId of [undefined, "custom-1", "seed:Not_Valid"]) {
      recordRefusedRequest(request, {
        requestedId,
        connection: undefined,
        statement: "SELECT 1",
        started: queryEventStart(),
        error: refusal,
      });
    }
    expect(recorded).toEqual([]);
  });
});

describe("recordGateRefusal", () => {
  const answered = { connection: { ...connection, grantLevel: "read" as const }, statement: "aws s3 rm s3://b/k" };

  test("a statement the run gate refuses is recorded with its connection's engine and level and the gate's code, not its sentence", () => {
    const started = queryEventStart();
    recordGateRefusal(request, {
      ...answered,
      started,
      body: { error: "Writes are not allowed.", code: ApiErrorCode.STATEMENT_REFUSED },
    });
    expect(recorded).toEqual([
      {
        ...request,
        connection: { id: "seed:orders", name: "Orders", engine: "postgres", accessLevel: "read" },
        statement: "aws s3 rm s3://b/k",
        started,
        status: "refused",
        errorCode: "STATEMENT_REFUSED",
      },
    ]);
  });

  test("an answer that asks for a confirmation, or names why the one sent does not hold, records nothing", () => {
    const offer = {
      token: "t",
      expiresAt: "2026-01-01T00:00:00.000Z",
      unreadable: false,
      typedConfirmation: null,
      classificationFailed: false,
    };
    for (const body of [
      { error: "Confirm it.", code: ApiErrorCode.CONFIRMATION_REQUIRED, confirmation: offer },
      { outcome: "confirmation-required" as const, message: "Confirm it.", confirmation: offer },
      { error: "The token expired.", code: ApiErrorCode.CONFIRMATION_INVALID },
      { error: "confirmation must be a token" },
    ]) {
      recordGateRefusal(request, { ...answered, started: queryEventStart(), body });
    }
    expect(recorded).toEqual([]);
  });
});
