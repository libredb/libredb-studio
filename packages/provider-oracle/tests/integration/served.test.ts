/**
 * The served record, every call made through the SDK's `serve` as Studio's host makes it, over the fake `oracledb`
 * driver of tests/helpers/served.ts: the open under an editor's and the agent's policies, execute with its page, its
 * parameters and its read-only mode, the cancel by run id, the transaction with the session state each call answers,
 * the tree, the source, health, the panels, the pool statistics and maintenance.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import {
  AGENT_STATEMENTS,
  callContext,
  EDITOR,
  fake,
  openContext,
  opened,
  rejection,
  refusalOf,
  resetFake,
  resultsOf,
  served,
  statementsSent,
} from "../helpers/served";

beforeEach(() => {
  resetFake();
});

const PAGE = { limit: 51, offset: 0 } as const;

describe("open", () => {
  test("an editor's open builds the pool, proves it with one connection taken and closed, and names the engine user", async () => {
    const { answer } = await opened(EDITOR);
    expect(answer.engineUser).toBe("studio");
    expect(fake.poolAttributes).toHaveLength(1);
    expect(fake.poolAttributes[0]).toMatchObject({ user: "studio", connectString: "ora.example.test:1521/FREEPDB1" });
    expect(fake.pools[0]?.connections.map((connection) => connection.events)).toEqual([["close"]]);
    expect(fake.sent).toEqual([]);
  });

  test("an open naming no host is refused as configuration before any pool is built", async () => {
    const refused = refusalOf(await rejection(served().open(openContext(EDITOR, { host: "" }))));
    expect(refused).toMatchObject({ kind: "config", message: "Host is required for Oracle" });
    expect(fake.pools).toEqual([]);
  });

  test("the agent's statement session proves nothing at open: the user is proven before each statement", async () => {
    await opened(AGENT_STATEMENTS);
    expect(fake.sent).toEqual([]);
    expect(fake.standalone).toEqual([]);
  });
});

describe("execute", () => {
  test("the first page is FETCH FIRST at the tail and the session says it applied it", async () => {
    const { provider, handle } = await opened();
    fake.answer = (sql) =>
      sql === "SELECT id, name FROM t FETCH FIRST 51 ROWS ONLY"
        ? {
            table: {
              columns: [{ name: "ID", dbTypeName: "NUMBER" }, "NAME"],
              rows: [
                [1, "a"],
                [2, "b"],
              ],
            },
          }
        : { table: { columns: [], rows: [] } };
    const answer = await provider.console.execute(
      handle,
      { statement: "SELECT id, name FROM t", page: PAGE },
      callContext(),
    );
    expect(statementsSent().map((sent) => sent.sql)).toEqual(["SELECT id, name FROM t FETCH FIRST 51 ROWS ONLY"]);
    expect(statementsSent()[0]?.options).toMatchObject({ autoCommit: true });
    expect(answer.pageApplied).toBe(true);
    const [result] = await resultsOf(answer);
    expect(result?.columns.map((column) => column.name)).toEqual(["ID", "NAME"]);
    expect(result?.rows).toEqual([
      { ID: 1, NAME: "a" },
      { ID: 2, NAME: "b" },
    ]);
    expect(result?.rowCount).toBe(2);
  });

  test("a page past the first is OFFSET and FETCH NEXT", async () => {
    const { provider, handle } = await opened();
    const answer = await provider.console.execute(
      handle,
      { statement: "SELECT id FROM t", page: { limit: 51, offset: 50 } },
      callContext(),
    );
    expect(statementsSent().map((sent) => sent.sql)).toEqual([
      "SELECT id FROM t OFFSET 50 ROWS FETCH NEXT 51 ROWS ONLY",
    ]);
    expect(answer.pageApplied).toBe(true);
  });

  test("a statement the session cannot page runs as written, the page not applied, and an offset on it is refused before it is sent", async () => {
    const { provider, handle } = await opened();
    const block = "BEGIN NULL; END;";
    const answer = await provider.console.execute(handle, { statement: block, page: PAGE }, callContext());
    expect(answer.pageApplied).toBe(false);
    expect(statementsSent().map((sent) => sent.sql)).toEqual([block]);

    const refused = refusalOf(
      await rejection(
        provider.console.execute(handle, { statement: block, page: { limit: 51, offset: 50 } }, callContext()),
      ),
    );
    expect(refused.kind).toBe("offset-unsupported");
    expect(statementsSent()).toHaveLength(1);
  });

  test("an every-row page sends the statement as written", async () => {
    const { provider, handle } = await opened();
    const answer = await provider.console.execute(
      handle,
      { statement: "SELECT id FROM t", page: { unlimited: true } },
      callContext(),
    );
    expect(answer.pageApplied).toBe(false);
    expect(statementsSent().map((sent) => sent.sql)).toEqual(["SELECT id FROM t"]);
  });

  test("a statement that changed rows answers the driver's count of them and an empty grid", async () => {
    const { provider, handle } = await opened();
    fake.answer = () => ({ rowsAffected: 3 });
    const answer = await provider.console.execute(
      handle,
      { statement: "UPDATE t SET a = 1", page: PAGE },
      callContext(),
    );
    const [result] = await resultsOf(answer);
    expect(result?.columns).toEqual([]);
    expect(result?.rowCount).toBe(3);
  });

  test("bound parameters reach the driver positionally, for the :1 and :2 the statement names", async () => {
    const { provider, handle } = await opened();
    await provider.console.execute(
      handle,
      { statement: "UPDATE t SET name = :1 WHERE id = :2", params: ["x", 7], page: PAGE },
      callContext(),
    );
    expect(statementsSent().map((sent) => sent.binds)).toEqual([["x", 7]]);
  });

  test("a driver failure reaches the host as its kind, in the engine's words", async () => {
    const { provider, handle } = await opened();
    fake.answer = () => ({
      fails: Object.assign(new Error("ORA-00942: table or view does not exist"), { errorNum: 942 }),
    });
    const refused = refusalOf(
      await rejection(provider.console.execute(handle, { statement: "SELECT * FROM nope", page: PAGE }, callContext())),
    );
    expect(refused.message).toBe("ORA-00942: table or view does not exist");
    expect(refused.kind).toBe("query");
  });
});

describe("the agent's read-only execute", () => {
  test("a read runs on a standalone session in a READ ONLY transaction, the user proven first, one row past the budget fetched, and rolled back", async () => {
    const { provider, handle } = await opened(AGENT_STATEMENTS);
    fake.answer = () => ({ table: { columns: ["ID"], rows: [[1], [2]] } });
    const answer = await provider.console.execute(
      handle,
      { statement: "SELECT id FROM t", page: PAGE, readOnly: { budget: { maxRows: 10, maxBytes: 10_000 } } },
      callContext(),
    );
    const [result] = await resultsOf(answer);
    expect(result?.rows).toEqual([{ ID: 1 }, { ID: 2 }]);
    expect(answer.pageApplied).toBe(true);
    const [session] = fake.standalone;
    const onSession = fake.sent.filter((sent) => sent.connection === session).map((sent) => sent.sql);
    expect(onSession[0]).toBe("SET TRANSACTION READ ONLY");
    expect(onSession[1]).toBe("SELECT USERNAME, READ_ONLY FROM SYS.USER_USERS");
    expect(onSession.at(-1)).toBe("SELECT id FROM t FETCH FIRST 51 ROWS ONLY");
    expect(statementsSent().at(-1)?.options).toMatchObject({ autoCommit: false, resultSet: true });
    expect(session?.events).toEqual(["resultSet.close", "rollback", "close"]);
    expect(session?.callTimeout).toBeGreaterThan(0);
  });

  test("a user not set READ ONLY is refused with its deny code, and the statement is never sent", async () => {
    const { provider, handle } = await opened(AGENT_STATEMENTS);
    fake.readOnly = "NO";
    const refused = refusalOf(
      await rejection(
        provider.console.execute(
          handle,
          { statement: "SELECT id FROM t", page: PAGE, readOnly: { budget: { maxRows: 10, maxBytes: 10_000 } } },
          callContext(),
        ),
      ),
    );
    expect(refused.kind).toBe("execution-profile");
    expect(refused.reasonCode).toBe("PROFILE_PRIVILEGES_TOO_BROAD");
    expect(refused.message).toContain('ALTER USER "AGENT" READ ONLY');
    expect(statementsSent()).toEqual([]);
  });

  test("a result past the row budget is refused, never cut", async () => {
    const { provider, handle } = await opened(AGENT_STATEMENTS);
    fake.answer = () => ({ table: { columns: ["ID"], rows: [[1], [2], [3]] } });
    const refused = refusalOf(
      await rejection(
        provider.console.execute(
          handle,
          {
            statement: "SELECT id FROM t",
            page: { unlimited: true },
            readOnly: { budget: { maxRows: 2, maxBytes: 10_000 } },
          },
          callContext(),
        ),
      ),
    );
    expect(refused.kind).toBe("row-budget-refusal");
  });

  test("a mode other than execute is refused before any session is opened: Oracle composes no estimating plan for the agent", async () => {
    const { provider, handle } = await opened(AGENT_STATEMENTS);
    const refused = refusalOf(
      await rejection(
        provider.console.execute(
          handle,
          {
            statement: "SELECT id FROM t",
            page: { unlimited: true },
            readOnly: { budget: { maxRows: 10, maxBytes: 10_000 }, mode: "estimate-plan" },
          },
          callContext(),
        ),
      ),
    );
    expect(refused).toMatchObject({ kind: "query", message: "Oracle composes no estimating plan for the agent" });
    expect(fake.standalone).toEqual([]);
  });

  test("a read-only execute on an editor's session is refused by the host before it reaches the session", async () => {
    // The session refuses it too ("Read-only execution requires a provider opened under the agent read-only
    // profile"), but the host's read-only policy check answers first, so no session is opened and nothing is sent.
    const { provider, handle } = await opened(EDITOR);
    const refused = await rejection(
      provider.console.execute(
        handle,
        { statement: "SELECT id FROM t", page: PAGE, readOnly: { budget: { maxRows: 10, maxBytes: 10_000 } } },
        callContext(),
      ),
    );
    expect((refused as Error).name).toBe("CallRefusalError");
    expect(fake.standalone).toEqual([]);
    expect(fake.sent).toEqual([]);
  });
});

describe("cancel", () => {
  test("a cancel by run id breaks the running statement, which answers Oracle's cancel", async () => {
    const { provider, handle } = await opened();
    fake.answer = (sql) => (sql === "BEGIN slow; END;" ? "hold" : { table: { columns: [], rows: [] } });
    const running = rejection(
      provider.console.execute(handle, { statement: "BEGIN slow; END;", runId: "run-1", page: PAGE }, callContext()),
    );
    expect(await fake.held).toBe("BEGIN slow; END;");
    expect(await provider.console.cancel?.(handle, { runId: "run-1" }, callContext())).toEqual({ cancelled: true });
    expect(refusalOf(await running).message).toContain("ORA-01013");
    expect(statementsSent()[0]?.connection.events).toEqual(["break", "close"]);
    expect(await provider.console.cancel?.(handle, { runId: "run-1" }, callContext())).toEqual({ cancelled: false });
  });
});

describe("transactions", () => {
  test("a begin, a statement inside it and a commit each answer the session state read after the call", async () => {
    const { provider, handle } = await opened();
    const transaction = provider.console.transaction;
    if (transaction === undefined) throw new Error("the transaction facet is not served");
    expect(await transaction(handle, { action: "state" }, callContext())).toEqual({
      sessionState: "not-in-transaction",
    });
    expect(await transaction(handle, { action: "begin" }, callContext())).toEqual({ sessionState: "in-transaction" });

    const answer = await provider.console.execute(
      handle,
      { statement: "UPDATE t SET a = :1", params: [1], page: PAGE, transaction: true },
      callContext(),
    );
    expect(answer.sessionState).toBe("in-transaction");
    const [inside] = statementsSent();
    const held = fake.pools[0]?.connections.at(-1);
    if (held === undefined) throw new Error("the begin held no pool connection");
    expect(inside?.connection).toBe(held);
    expect(inside?.options).toMatchObject({ autoCommit: false });

    expect(await transaction(handle, { action: "commit" }, callContext())).toEqual({
      sessionState: "not-in-transaction",
    });
    expect(held?.events).toEqual(["commit", "close"]);
  });

  test("a rollback ends the transaction, and a commit with none open is refused in Studio's words", async () => {
    const { provider, handle } = await opened();
    const transaction = provider.console.transaction;
    if (transaction === undefined) throw new Error("the transaction facet is not served");
    await transaction(handle, { action: "begin" }, callContext());
    expect(await transaction(handle, { action: "rollback" }, callContext())).toEqual({
      sessionState: "not-in-transaction",
    });
    const refused = refusalOf(await rejection(transaction(handle, { action: "commit" }, callContext())));
    expect(refused).toMatchObject({ kind: "query", message: "No active transaction" });
  });

  test("close rolls back a transaction still open and ends the pool", async () => {
    const { provider, handle } = await opened();
    await provider.console.transaction?.(handle, { action: "begin" }, callContext());
    const held = fake.pools[0]?.connections.at(-1);
    await provider.close(handle, callContext());
    expect(held?.events).toEqual(["rollback", "close"]);
    expect(fake.pools[0]?.closes).toEqual([0]);
  });
});

describe("the tree and the source", () => {
  test("the containers are the owners, the counts and the listing come from ALL_OBJECTS, and a table is described", async () => {
    const { provider, handle } = await opened();
    const tree = provider.objects?.tree;
    if (tree === undefined) throw new Error("the tree is not served");
    fake.answer = (sql) => {
      if (sql.includes("FROM ALL_USERS"))
        return { table: { columns: ["NAME", "IS_SESSION_DEFAULT"], rows: [["APP", 1]] } };
      if (sql.includes("GROUP BY KIND")) return { table: { columns: ["KIND", "N"], rows: [["TABLE", 2]] } };
      if (sql.includes("AND NOT EXISTS"))
        return { table: { columns: ["NAME", "STATUS"], rows: [["ORDERS", "VALID"]] } };
      if (sql.includes("FROM ALL_TAB_COLUMNS"))
        return {
          table: {
            columns: [
              "COLUMN_NAME",
              "DATA_TYPE",
              "DATA_LENGTH",
              "DATA_PRECISION",
              "DATA_SCALE",
              "CHAR_LENGTH",
              "CHAR_USED",
              "VECTOR_INFO",
              "NULLABLE",
              "DATA_DEFAULT",
            ],
            rows: [["ID", "NUMBER", 22, 10, 0, 0, null, null, "N", null]],
          },
        };
      return { table: { columns: [], rows: [] } };
    };
    expect(await tree(handle, { action: "containers" }, callContext())).toEqual({
      containers: [{ path: ["APP"], name: "APP", level: 0, isSessionDefault: true }],
    });
    const counted = (await tree(handle, { action: "count", container: ["APP"] }, callContext())) as {
      counts: Record<string, unknown>;
    };
    expect(counted.counts.table).toEqual({ count: 2 });
    expect(counted.counts.view).toEqual({ count: 0 });
    const listed = (await tree(
      handle,
      { action: "list", container: ["APP"], kind: "table" },
      callContext(),
    )) as unknown as { objects: { path: string[]; name: string }[] };
    expect(listed.objects.map((object) => object.path)).toEqual([["APP", "ORDERS"]]);
    const described = (await tree(
      handle,
      { action: "describe", path: ["APP", "ORDERS"], kind: "table" },
      callContext(),
    )) as unknown as { detail: { columns: { name: string; type: string }[] } };
    // A column with no default leaves `defaultValue` out, which the value codec requires of an absent member.
    expect(described.detail.columns.map((column) => [column.name, column.type])).toEqual([["ID", "NUMBER(10)"]]);
    expect(described.detail.columns[0]).not.toHaveProperty("defaultValue");
    const many = (await tree(
      handle,
      { action: "describeMany", container: ["APP"], kind: "sequence" },
      callContext(),
    )) as unknown as { details: unknown[] };
    expect(many.details).toEqual([]);
  });

  test("a view's source is its GET_DDL text", async () => {
    const { provider, handle } = await opened();
    fake.answer = (sql) =>
      sql.includes("DBMS_METADATA.GET_DDL")
        ? { table: { columns: ["DDL"], rows: [['CREATE OR REPLACE VIEW "APP"."V" AS SELECT 1 AS one FROM dual']] } }
        : { table: { columns: [], rows: [] } };
    const document = await provider.objects?.source?.(handle, { path: ["APP", "V"], kind: "view" }, callContext());
    expect(JSON.stringify(document)).toContain('CREATE OR REPLACE VIEW \\"APP\\".\\"V\\" AS SELECT 1 AS one FROM dual');
  });
});

describe("health, the panels, the pool and maintenance", () => {
  test("health answers without a fabricated connection count where V$SESSION answered nothing", async () => {
    const { provider, handle } = await opened();
    const health = await provider.health(handle, callContext());
    expect(health).not.toHaveProperty("activeConnections");
    expect(health.slowQueries).toEqual([]);
  });

  test("every panel the manifest offers is answered under its own key, a figure the server did not answer left out rather than undefined", async () => {
    const { provider, handle } = await opened();
    const panel = provider.monitoring?.panel;
    if (panel === undefined) throw new Error("the panels are not served");
    // A session with no logon time, wait class or event, and a table never analysed: each absent figure must cross the
    // value codec, which refuses an undefined member, and so must an overview whose startup time read answered nothing.
    fake.answer = (sql) => {
      if (sql.includes("FROM V$SESSION s"))
        return {
          table: {
            columns: [
              "SID",
              "SERIAL#",
              "USERNAME",
              "SCHEMANAME",
              "PROGRAM",
              "MACHINE",
              "STATUS",
              "SQL_ID",
              "QUERY",
              "LOGON_TIME",
              "DURATION_SECS",
              "STATE",
              "WAIT_CLASS",
              "EVENT",
            ],
            rows: [[51, 7, "APP", "APP", null, null, "INACTIVE", null, null, null, 0, null, null, null]],
          },
        };
      if (sql.includes("t.LAST_ANALYZED"))
        return {
          table: {
            columns: ["OWNER", "TABLE_NAME", "ROW_COUNT", "TABLE_SIZE_BYTES", "INDEX_SIZE_BYTES", "LAST_ANALYZED"],
            rows: [["APP", "ORDERS", 5, 8192, 0, null]],
          },
        };
      return { table: { columns: [], rows: [] } };
    };
    const requests = [
      { panel: "overview" },
      { panel: "performance" },
      { panel: "slowQueries", limit: 10 },
      { panel: "activeSessions", limit: 10 },
      { panel: "tables" },
      { panel: "indexes" },
      { panel: "storage" },
    ] as const;
    const answers = await Promise.all(requests.map((request) => panel(handle, request, callContext())));
    expect(answers.map((answer) => Object.keys(answer))).toEqual(requests.map((request) => [request.panel]));
    const sessions = (await panel(handle, { panel: "activeSessions", limit: 10 }, callContext())) as unknown as {
      activeSessions: Record<string, unknown>[];
    };
    expect(sessions.activeSessions.map((session) => [session.pid, session.activity])).toEqual([["51,7", "idle"]]);
    expect(sessions.activeSessions[0]).not.toHaveProperty("queryStart");
    expect(sessions.activeSessions[0]).not.toHaveProperty("waitEvent");
    const tables = (await panel(handle, { panel: "tables" }, callContext())) as unknown as {
      tables: Record<string, unknown>[];
    };
    expect(tables.tables.map((table) => table.tableName)).toEqual(["ORDERS"]);
    expect(tables.tables[0]).not.toHaveProperty("lastAnalyze");
    const overview = (await panel(handle, { panel: "overview" }, callContext())) as unknown as {
      overview: Record<string, unknown>;
    };
    expect(overview.overview).not.toHaveProperty("startTime");
  });

  test("the pool statistics are the pool's own counts", async () => {
    const { provider, handle } = await opened();
    expect(await provider.monitoring?.poolStats?.(handle, callContext())).toEqual({
      total: 4,
      idle: 3,
      active: 1,
      waiting: 0,
    });
  });

  test("a maintenance run sends the operation's statement on the named table and answers the legacy sentence", async () => {
    const { provider, handle } = await opened();
    const answer = await provider.maintenance?.run?.(
      handle,
      { operation: "analyze", target: "ORDERS", container: "APP" },
      callContext(),
    );
    expect(statementsSent().map((sent) => sent.sql)).toEqual([
      "BEGIN DBMS_STATS.GATHER_TABLE_STATS('APP', 'ORDERS'); END;",
    ]);
    expect(answer).toMatchObject({ success: true, message: "ANALYZE completed successfully" });
  });

  test("a kill the credential may not run reaches the host as a permission refusal, as 1.3 answered 403 PERMISSION_DENIED", async () => {
    const { provider, handle } = await opened();
    const denied = "ORA-01031: insufficient privileges\nHelp: https://docs.oracle.com/error-help/db/ora-01031/";
    fake.answer = () => ({ fails: Object.assign(new Error(denied), { errorNum: 1031 }) });
    const refused = refusalOf(
      await rejection(
        Promise.resolve(provider.maintenance?.run?.(handle, { operation: "kill", target: "1,1" }, callContext())),
      ),
    );
    expect(statementsSent().map((sent) => sent.sql)).toEqual(["ALTER SYSTEM KILL SESSION '1,1'"]);
    expect(refused.kind).toBe("permission");
    expect(refused.message).toBe(`Permission denied: ${denied}`);
  });

  test("any other failure of a maintenance statement reaches the host as its kind, in the engine's words", async () => {
    const { provider, handle } = await opened();
    fake.answer = () => ({
      fails: Object.assign(new Error("ORA-00030: User session ID does not exist."), { errorNum: 30 }),
    });
    const refused = refusalOf(
      await rejection(
        Promise.resolve(provider.maintenance?.run?.(handle, { operation: "kill", target: "1,1" }, callContext())),
      ),
    );
    expect(refused.kind).toBe("database");
    expect(refused.message).toBe("ORA-00030: User session ID does not exist.");
  });
});
