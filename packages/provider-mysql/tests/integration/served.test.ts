/**
 * The served record, every call made through the SDK's `serve` as Studio's host makes it, over the fake `mysql2`
 * driver of tests/helpers/served.ts: the open under an editor's and the agent's policies with the maintenance the
 * server accepts, execute with its parameters, its result sets and its read-only mode, the cancel by run id, the
 * transaction with the session state each call answers, a statement that commits implicitly, the tree, the source,
 * health, the panels and maintenance.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import {
  AGENT_METADATA,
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

/** The page the host sends: Studio writes the bound into the statement itself, so the package sends it as written. */
const PAGE = { limit: 51, offset: 0 } as const;

/** A driver error as mysql2 raises it: the server's errno, code and SQLSTATE beside its sentence. */
function driverError(message: string, errno: number, code: string, sqlState: string): Error {
  return Object.assign(new Error(message), { errno, code, sqlState });
}

describe("open", () => {
  test("an editor's open probes the server on one connection, sends no SHOW GRANTS and names the engine user", async () => {
    const { answer } = await opened(EDITOR);
    expect(answer.engineUser).toBe("studio");
    expect(fake.pools.map((pool) => pool.kind)).toEqual(["main"]);
    expect(fake.sent.map((sent) => sent.sql)).toContain("SELECT VERSION() AS version");
    expect(fake.sent.some((sent) => sent.sql === "SHOW GRANTS")).toBe(false);
    expect(new Set(fake.sent.map((sent) => sent.thread)).size).toBe(1);
  });

  test("an open handed no egress service dials nothing and is refused as configuration", async () => {
    const provider = served();
    const refused = refusalOf(await rejection(provider.open(openContext(EDITOR, {}, { socketEgress: undefined }))));
    expect(refused.kind).toBe("config");
    expect(fake.pools).toEqual([]);
  });

  test("a connection with no database is refused in the legacy provider's words before any pool is built", async () => {
    const ctx = openContext(EDITOR);
    const connection = Object.fromEntries(Object.entries(ctx.connection).filter(([field]) => field !== "database"));
    const refused = refusalOf(await rejection(served().open({ ...ctx, connection })));
    expect(refused).toMatchObject({ kind: "config", message: "Database name is required for MySQL" });
    expect(fake.pools).toEqual([]);
  });

  test("the maintenance the server refuses at connect is withdrawn from the session, and a run of it is refused", async () => {
    const missing = driverError("Table 'app.x' doesn't exist", 1146, "ER_NO_SUCH_TABLE", "42S02");
    fake.answer = (sql) => {
      if (!sql.includes("libredb_maintenance_probe_")) return { columns: [], rows: [] };
      if (sql.startsWith("SELECT 1 FROM") || sql.startsWith("ANALYZE")) return { fails: missing };
      if (sql.startsWith("OPTIMIZE")) {
        return { fails: driverError("OPTIMIZE TABLE is not supported", 8200, "ER_UNKNOWN", "HY000") };
      }
      return { fails: driverError("You have an error in your SQL syntax", 1064, "ER_PARSE_ERROR", "42000") };
    };
    const { provider, handle, answer } = await opened(EDITOR);
    expect(answer.refine?.maintenance).toEqual([
      { operation: "analyze", perEntity: true, global: true },
      { operation: "optimize", perEntity: false, global: false },
      { operation: "check", perEntity: false, global: false },
    ]);
    const refused = await rejection(
      provider.maintenance?.run?.(handle, { operation: "check", target: "orders" }, callContext()),
    );
    expect(refused).toBeInstanceOf(Error);
    expect(statementsSent().some((sent) => sent.sql.startsWith("CHECK TABLE `orders`"))).toBe(false);
  });

  test("a server that answers every maintenance verb keeps the declared maintenance, and the open narrows nothing but states its explain grammar", async () => {
    const { answer } = await opened(EDITOR);
    expect(answer.refine).toEqual({ explain: "mysql-json" });
  });
});

describe("execute", () => {
  test("a statement is sent as the host wrote it, its rows positional under their declared types, and no page is applied", async () => {
    const { provider, handle } = await opened();
    fake.answer = (sql) =>
      sql === "SELECT id, name FROM t LIMIT 51"
        ? {
            columns: [{ name: "id", columnType: 3 }, "name"],
            rows: [
              [1, "a"],
              [2, "b"],
            ],
          }
        : { columns: [], rows: [] };
    const answer = await provider.console.execute(
      handle,
      { statement: "SELECT id, name FROM t LIMIT 51", page: PAGE },
      callContext(),
    );
    expect(statementsSent().map((sent) => [sent.sql, sent.via])).toEqual([
      ["SELECT id, name FROM t LIMIT 51", "query"],
    ]);
    expect(answer.pageApplied).toBe(false);
    const [result] = await resultsOf(answer);
    expect(result?.columns).toEqual([{ name: "id", type: "int" }, { name: "name" }]);
    expect(result?.rows).toEqual([
      { id: 1, name: "a" },
      { id: 2, name: "b" },
    ]);
    expect(result?.rowCount).toBe(2);
  });

  test("bound parameters reach the driver through execute, in their order", async () => {
    const { provider, handle } = await opened();
    await provider.console.execute(
      handle,
      { statement: "UPDATE t SET name = ? WHERE id = ?", params: ["x", 7], page: PAGE },
      callContext(),
    );
    expect(statementsSent().map((sent) => [sent.sql, sent.via, sent.params])).toEqual([
      ["UPDATE t SET name = ? WHERE id = ?", "execute", ["x", 7]],
    ]);
  });

  test("a write answers the rows it changed", async () => {
    const { provider, handle } = await opened();
    fake.answer = () => ({ header: { affectedRows: 3 } });
    const answer = await provider.console.execute(handle, { statement: "DELETE FROM t", page: PAGE }, callContext());
    const [result] = await resultsOf(answer);
    expect(result?.rowCount).toBe(3);
    expect(result?.rows).toEqual([]);
  });

  test("a CALL answers each of its result sets, in the engine's order", async () => {
    const { provider, handle } = await opened();
    fake.answer = () => ({
      sets: [
        { columns: ["a"], rows: [[1]] },
        { columns: ["b"], rows: [[2], [3]] },
      ],
    });
    const answer = await provider.console.execute(handle, { statement: "CALL two_sets()", page: PAGE }, callContext());
    const results = await resultsOf(answer);
    expect(results.map((result) => result.rows)).toEqual([[{ a: 1 }], [{ b: 2 }, { b: 3 }]]);
    expect(results.map((result) => result.rowCount)).toEqual([1, undefined]);
  });

  test("a driver failure reaches the host as its kind, in the engine's words, with its SQLSTATE", async () => {
    const { provider, handle } = await opened();
    fake.answer = () => ({
      fails: driverError("Table 'app.nope' doesn't exist", 1146, "ER_NO_SUCH_TABLE", "42S02"),
    });
    const refused = refusalOf(
      await rejection(provider.console.execute(handle, { statement: "SELECT * FROM nope", page: PAGE }, callContext())),
    );
    expect(refused.message).toBe("Table 'app.nope' doesn't exist");
    expect(refused.kind).toBe("query");
  });
});

describe("the agent's read-only execute", () => {
  test("the agent's open proves nothing yet: the principal is read by SHOW GRANTS on the first read, once", async () => {
    const { provider, handle } = await opened(AGENT_STATEMENTS);
    expect(fake.sent.some((sent) => sent.sql === "SHOW GRANTS")).toBe(false);
    fake.answer = (sql) =>
      sql === "SELECT id FROM t" ? { columns: ["id"], rows: [[1], [2]] } : { columns: [], rows: [] };
    const request = {
      statement: "SELECT id FROM t",
      page: PAGE,
      readOnly: { budget: { maxRows: 10, maxBytes: 10_000 } },
    } as const;
    const answer = await provider.console.execute(handle, request, callContext());
    await provider.console.execute(handle, request, callContext());
    const [result] = await resultsOf(answer);
    expect(result?.rows).toEqual([{ id: 1 }, { id: 2 }]);
    expect(answer.pageApplied).toBe(false);
    expect(fake.sent.filter((sent) => sent.sql === "SHOW GRANTS")).toHaveLength(1);
  });

  test("a read runs on the read-only pool inside a read-only transaction, its rows bounded one past the budget, and its connection is closed", async () => {
    const { provider, handle } = await opened(AGENT_STATEMENTS);
    await provider.console.execute(
      handle,
      { statement: "SELECT id FROM t", page: PAGE, readOnly: { budget: { maxRows: 10, maxBytes: 10_000 } } },
      callContext(),
    );
    const readOnly = fake.sent.filter((sent) => sent.pool === "read-only");
    expect(readOnly.map((sent) => sent.sql)).toEqual([
      "START TRANSACTION READ ONLY",
      "SET SESSION sql_select_limit = 11",
      expect.stringMatching(/^SET SESSION max_execution_time = \d+$/),
      "SET SESSION group_concat_max_len = 4194304",
      "SELECT id FROM t",
    ]);
    expect(readOnly.at(-1)?.via).toBe("stream");
    expect(fake.pools.find((pool) => pool.kind === "read-only")?.config.multipleStatements).toBe(false);
    expect(fake.readOnlyConnections.map((connection) => [connection.destroyed, connection.released])).toEqual([
      [true, 0],
    ]);
  });

  test("a result past the row budget is refused, never cut, and the statement is killed from the main pool", async () => {
    const { provider, handle } = await opened(AGENT_STATEMENTS);
    fake.answer = (sql) =>
      sql === "SELECT id FROM t" ? { columns: ["id"], rows: [[1], [2], [3]] } : { columns: [], rows: [] };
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
    const [reader] = fake.readOnlyConnections;
    expect(fake.sent.some((sent) => sent.pool === "main" && sent.sql === `KILL QUERY ${reader?.threadId}`)).toBe(true);
  });

  test("a principal that may write is refused on the first read with its deny code, and nothing of the model's is sent", async () => {
    fake.grants = ["GRANT ALL PRIVILEGES ON *.* TO `agent`@`%`"];
    const { provider, handle } = await opened(AGENT_STATEMENTS);
    const refused = refusalOf(
      await rejection(
        provider.console.execute(
          handle,
          { statement: "SELECT 1", page: PAGE, readOnly: { budget: { maxRows: 10, maxBytes: 10_000 } } },
          callContext(),
        ),
      ),
    );
    expect(refused.kind).toBe("execution-profile");
    expect(refused.reasonCode).toBe("PROFILE_PRIVILEGES_TOO_BROAD");
    expect(fake.pools.some((pool) => pool.kind === "read-only")).toBe(false);
  });

  test("the estimate-plan mode asks for the JSON plan, never running the statement", async () => {
    const { provider, handle } = await opened(AGENT_STATEMENTS);
    fake.answer = (sql) =>
      sql === "EXPLAIN FORMAT=JSON SELECT id FROM t"
        ? { columns: ["EXPLAIN"], rows: [['{"query_block":{}}']] }
        : { columns: [], rows: [] };
    const answer = await provider.console.execute(
      handle,
      {
        statement: "SELECT id FROM t",
        page: { unlimited: true },
        readOnly: { budget: { maxRows: 10, maxBytes: 100_000 }, mode: "estimate-plan" },
      },
      callContext(),
    );
    const [result] = await resultsOf(answer);
    expect(result?.rows).toEqual([{ EXPLAIN: '{"query_block":{}}' }]);
    expect(fake.sent.some((sent) => sent.sql === "SELECT id FROM t")).toBe(false);
  });

  test("the agent's metadata session opens without a statement session's verification and reads the tree", async () => {
    const { provider, handle } = await opened(AGENT_METADATA);
    const containers = await provider.objects?.tree?.(handle, { action: "containers" }, callContext());
    expect(containers).toEqual({ containers: [] });
    expect(fake.sent.some((sent) => sent.sql === "SHOW GRANTS")).toBe(false);
  });
});

describe("cancel", () => {
  test("a cancel by run id sends KILL QUERY for the statement's thread from another connection, and the run answers as cancelled", async () => {
    const { provider, handle } = await opened();
    fake.answer = (sql) => (sql === "SELECT SLEEP(60)" ? "hold" : { columns: [], rows: [] });
    const running = rejection(
      provider.console.execute(handle, { statement: "SELECT SLEEP(60)", runId: "run-1", page: PAGE }, callContext()),
    );
    expect(await fake.held).toBe("SELECT SLEEP(60)");
    const thread = fake.sent.find((sent) => sent.sql === "SELECT SLEEP(60)")?.thread;
    expect(await provider.console.cancel?.(handle, { runId: "run-1" }, callContext())).toEqual({ cancelled: true });
    expect(refusalOf(await running).kind).toBe("cancelled");
    const kill = fake.sent.find((sent) => sent.sql === `KILL QUERY ${thread}`);
    expect(kill?.thread).not.toBe(thread);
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
    expect(await transaction(handle, { action: "begin" }, callContext())).toEqual({
      sessionState: "in-transaction",
      stateReported: true,
    });
    const answer = await provider.console.execute(
      handle,
      { statement: "UPDATE t SET a = ?", params: [1], page: PAGE, transaction: true },
      callContext(),
    );
    expect(answer.sessionState).toBe("in-transaction");
    const begin = fake.sent.find((sent) => sent.sql === "BEGIN");
    const inside = fake.sent.find((sent) => sent.sql === "UPDATE t SET a = ?");
    expect(inside?.thread).toBe(begin?.thread);
    expect(await transaction(handle, { action: "commit" }, callContext())).toEqual({
      sessionState: "not-in-transaction",
    });
    expect(fake.sent.at(-1)).toMatchObject({ sql: "COMMIT", thread: begin?.thread });
  });

  test("a statement the server commits implicitly ends the transaction, and the answer says so", async () => {
    const { provider, handle } = await opened();
    await provider.console.transaction?.(handle, { action: "begin" }, callContext());
    const answer = await provider.console.execute(
      handle,
      { statement: "CREATE TABLE t2 (a int)", page: PAGE, transaction: true },
      callContext(),
    );
    expect(answer.sessionState).toBe("not-in-transaction");
    expect(await provider.console.transaction?.(handle, { action: "state" }, callContext())).toEqual({
      sessionState: "not-in-transaction",
    });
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
    const begin = fake.sent.find((sent) => sent.sql === "BEGIN");
    await provider.close(handle, callContext());
    expect(fake.sent.at(-1)).toMatchObject({ sql: "ROLLBACK", thread: begin?.thread });
    expect(fake.pools.map((pool) => pool.ended)).toEqual([1]);
  });
});

describe("the tree and the source", () => {
  test("the containers are the databases, the counts are the manifest's six kinds, the listing comes from the catalog, and a table is described", async () => {
    const { provider, handle } = await opened();
    const tree = provider.objects?.tree;
    if (tree === undefined) throw new Error("the tree is not served");
    fake.answer = (sql) => {
      if (sql === "SHOW DATABASES") return { columns: ["Database"], rows: [["app"], ["mysql"]] };
      if (sql.includes("AS name") && sql.includes("DATABASE()")) return { columns: ["name"], rows: [["app"]] };
      if (sql.includes("GROUP BY")) return { columns: ["kind", "n"], rows: [["table", 2]] };
      if (sql.includes("information_schema.TABLES") && sql.includes("row_count")) {
        return { columns: ["name", "row_count", "size_bytes"], rows: [["orders", 5, 16384]] };
      }
      return { columns: [], rows: [] };
    };
    const containers = (await tree(handle, { action: "containers" }, callContext())) as {
      containers: readonly { path: readonly string[] }[];
    };
    expect(containers.containers.map((container) => container.path)).toEqual([["app"]]);
    const counted = (await tree(handle, { action: "count", container: ["app"] }, callContext())) as {
      counts: Record<string, unknown>;
    };
    expect(Object.keys(counted.counts).sort()).toEqual(["event", "function", "procedure", "table", "trigger", "view"]);
    const listed = (await tree(handle, { action: "list", container: ["app"], kind: "table" }, callContext())) as {
      objects: readonly { path: readonly string[] }[];
    };
    expect(listed.objects.map((object) => object.path)).toEqual([["app", "orders"]]);
    const described = (await tree(
      handle,
      { action: "describe", path: ["app", "orders"], kind: "table" },
      callContext(),
    )) as { detail: { path: readonly string[]; columns: readonly unknown[] } };
    expect(described.detail.path).toEqual(["app", "orders"]);
  });

  test("a MariaDB server's session serves its packages and sequences, and a MySQL server's six kinds alone (HATA-021)", async () => {
    const answer = (sql: string) => {
      if (sql.includes("GROUP BY")) {
        return {
          columns: ["kind", "n"],
          rows: [
            ["table", 2],
            ["sequence", 1],
            ["package", 0],
          ],
        };
      }
      if (sql.includes("TABLE_TYPE = 'SEQUENCE'") || sql.includes("'SEQUENCE'")) {
        return { columns: ["name"], rows: [["seq_kontrol"]] };
      }
      return { columns: [], rows: [] };
    };
    fake.version = "12.3.2-MariaDB-ubu2404";
    const maria = await opened();
    expect(maria.answer.refine?.objectKinds).toEqual(["package", "sequence"]);
    fake.answer = answer;
    const counted = (await maria.provider.objects?.tree?.(
      maria.handle,
      { action: "count", container: ["probe"] },
      callContext(),
    )) as { counts: Record<string, unknown> };
    expect(Object.keys(counted.counts)).toContain("sequence");
    expect(Object.keys(counted.counts)).toContain("package");
    const listed = (await maria.provider.objects?.tree?.(
      maria.handle,
      { action: "list", container: ["probe"], kind: "sequence" },
      callContext(),
    )) as { objects: readonly { path: readonly string[] }[] };
    expect(Array.isArray(listed.objects)).toBe(true);

    resetFake();
    const mysql = await opened();
    expect(mysql.answer.refine?.objectKinds).toBeUndefined();
    const refused = await rejection(
      mysql.provider.objects?.tree?.(
        mysql.handle,
        { action: "list", container: ["app"], kind: "sequence" },
        callContext(),
      ),
    );
    expect(JSON.stringify((refused as { refusals?: unknown }).refusals)).toContain("request-kind-not-stated");
  });

  test("a view's source is its definition, read from the server", async () => {
    const { provider, handle } = await opened();
    fake.answer = (sql) =>
      sql.startsWith("SHOW CREATE VIEW")
        ? {
            columns: ["View", "Create View", "character_set_client", "collation_connection"],
            rows: [["v", "CREATE VIEW `v` AS select 1 AS `one`", "utf8mb4", "utf8mb4_0900_ai_ci"]],
          }
        : { columns: [], rows: [] };
    const document = await provider.objects?.source?.(handle, { path: ["app", "v"], kind: "view" }, callContext());
    expect(JSON.stringify(document)).toContain("CREATE VIEW `v` AS select 1 AS `one`");
  });
});

describe("health, the panels and maintenance", () => {
  test("health answers over a server that answered nothing", async () => {
    const { provider, handle } = await opened();
    const health = await provider.health(handle, callContext());
    expect(typeof health.activeConnections === "number" || health.activeConnections === undefined).toBe(true);
  });

  test("every panel the manifest offers is answered under its own key", async () => {
    const { provider, handle } = await opened();
    const panel = provider.monitoring?.panel;
    if (panel === undefined) throw new Error("the panels are not served");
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
  });

  test("the pool statistics are not served", async () => {
    const { provider } = await opened();
    expect(provider.monitoring?.poolStats).toBeUndefined();
  });

  test.each([
    ["analyze", "ANALYZE TABLE `orders`"],
    ["optimize", "OPTIMIZE TABLE `orders`"],
    ["check", "CHECK TABLE `orders`"],
  ] as const)("a %s run sends its statement on the named table", async (operation, statement) => {
    const { provider, handle } = await opened();
    fake.answer = (sql) =>
      sql === statement
        ? {
            columns: ["Table", "Op", "Msg_type", "Msg_text"],
            rows: [["app.orders", operation, "status", "OK"]],
          }
        : { columns: [], rows: [] };
    const answer = await provider.maintenance?.run?.(handle, { operation, target: "orders" }, callContext());
    expect(statementsSent().map((sent) => sent.sql)).toEqual([statement]);
    expect(answer).toMatchObject({ success: true });
  });

  test("a kill run ends the connection it names", async () => {
    const { provider, handle } = await opened();
    const answer = await provider.maintenance?.run?.(handle, { operation: "kill", target: "77" }, callContext());
    expect(statementsSent().map((sent) => sent.sql)).toEqual(["KILL 77"]);
    expect(answer).toMatchObject({ success: true });
  });
});
