/**
 * The served record, every call made through the SDK's `serve` as Studio's host makes it, over the fake db2-node
 * driver of tests/helpers/served.ts: the open under an editor's and the agent's policies, with the insecure-auth and
 * the tunnel refusals; execute with its page, its parameters and its read-only mode; the transaction with the session
 * state each call answers; the tree, the source, health, the two panels and maintenance.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { AGENT_PRINCIPAL_STATEMENTS, boundAgentStatement, describeAgentStatement } from "../../src/agent-read";
import { CODE_PAGE_SQL, CONTAINERS_SQL, VIEW_SOURCE } from "../../src/catalog";
import { MAINTENANCE_TARGET_TYPE_SQL } from "../../src/maintenance";
import { OBJECT_COUNTS_SQL, TABLE_STATS_SQL, VERSION_SQL } from "../../src/monitoring";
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
  result,
  resultsOf,
  served,
} from "../helpers/served";

beforeEach(() => {
  resetFake();
});

const hex = (text: string): string => Buffer.from(text, "utf8").toString("hex").toUpperCase();
const PAGE = { limit: 51, offset: 0 } as const;
const STATEMENT = "SELECT ID, NAME FROM APP.CUSTOMERS";
const ROWS = result(
  [
    ["ID", "Integer"],
    ["NAME", "VarChar(20)"],
  ],
  [
    [1, "Ada"],
    [2, "Grace"],
  ],
);

describe("open", () => {
  test("an editor's open connects one shared client and names the engine user", async () => {
    const { answer } = await opened(EDITOR);
    expect(answer.engineUser).toBe("studio");
    expect(fake.built).toHaveLength(1);
    expect(fake.built[0]).toMatchObject({
      host: "db2.example.test",
      port: 50001,
      ssl: true,
      rejectUnauthorized: false,
    });
    expect(fake.sent).toEqual([]);
  });

  test("a connection with no TLS and no consent is refused as configuration before any client is built", async () => {
    const { tls: _none, ...plain } = openContext(EDITOR);
    const refused = refusalOf(await rejection(served().open(plain)));
    expect(refused.kind).toBe("config");
    expect(refused.message).toContain("has no TLS");
    expect(fake.built).toEqual([]);
  });

  test("through a tunnel, a mode that checks the server's name is refused, naming the far end", async () => {
    const context = openContext(
      EDITOR,
      { host: "127.0.0.1", port: 41234 },
      {
        tls: { mode: "verify-full", caCert: "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n" },
        tunnelFarEnd: { host: "db2.remote.example", port: 50001 },
      },
    );
    const refused = refusalOf(await rejection(served().open(context)));
    expect(refused.kind).toBe("config");
    expect(refused.message).toContain("rather than db2.remote.example");
    expect(fake.built).toEqual([]);
  });
});

/** A server that admits the agent user, every check answering no finding, and answers the statement's rows. */
function agentServer(sql: string) {
  if (sql === AGENT_PRINCIPAL_STATEMENTS.user) return result([["USERNAME", "VarChar(8)"]], [["AGENT_RO"]]);
  if ((Object.values(AGENT_PRINCIPAL_STATEMENTS) as string[]).includes(sql)) return result([], []);
  return ROWS;
}

describe("execute", () => {
  test("the first page is FETCH FIRST n ROWS ONLY, the session says it applied it, and the result reads positionally", async () => {
    const { provider, handle } = await opened();
    fake.answer = () => ROWS;
    const answer = await provider.console?.execute?.(handle, { statement: STATEMENT, page: PAGE }, callContext());
    if (answer === undefined) throw new Error("execute is not served");

    expect(fake.sent.at(-1)?.sql).toBe(`${STATEMENT} FETCH FIRST 51 ROWS ONLY`);
    expect(answer.pageApplied).toBe(true);
    const [first] = await resultsOf(answer);
    expect(first?.columns).toEqual([
      { name: "ID", type: "INTEGER" },
      { name: "NAME", type: "VARCHAR(20)" },
    ]);
    expect(first?.rows).toEqual([
      { ID: 1, NAME: "Ada" },
      { ID: 2, NAME: "Grace" },
    ]);
  });

  test("a later page is OFFSET m ROWS FETCH NEXT n ROWS ONLY, and the parameters reach the driver", async () => {
    const { provider, handle } = await opened();
    await provider.console?.execute?.(
      handle,
      { statement: "SELECT * FROM APP.ORDERS WHERE ID > ?", params: [5], page: { limit: 50, offset: 100 } },
      callContext(),
    );
    expect(fake.sent.at(-1)).toMatchObject({
      sql: "SELECT * FROM APP.ORDERS WHERE ID > ? OFFSET 100 ROWS FETCH NEXT 50 ROWS ONLY",
      params: [5],
    });
  });

  test("a statement that is not a SELECT is sent as written, and the page is not applied", async () => {
    const { provider, handle } = await opened();
    const answer = await provider.console?.execute?.(
      handle,
      { statement: "DELETE FROM APP.ORDERS", page: PAGE },
      callContext(),
    );
    expect(fake.sent.at(-1)?.sql).toBe("DELETE FROM APP.ORDERS");
    expect(answer?.pageApplied).toBe(false);
  });

  test("a non-zero offset on a statement the session cannot page is refused before anything is sent", async () => {
    const { provider, handle } = await opened();
    const refused = refusalOf(
      await rejection(
        provider.console?.execute?.(
          handle,
          { statement: "DELETE FROM APP.ORDERS", page: { limit: 50, offset: 50 } },
          callContext(),
        ),
      ),
    );
    expect(refused.kind).toBe("query");
    expect(fake.sent).toEqual([]);
  });

  test("an array parameter is refused as the statement's before anything is sent", async () => {
    const { provider, handle } = await opened();
    const refused = refusalOf(
      await rejection(
        provider.console?.execute?.(handle, { statement: "SELECT ?", params: [[1, 2]], page: PAGE }, callContext()),
      ),
    );
    expect(refused.kind).toBe("query");
    expect(fake.sent).toEqual([]);
  });

  test("a read-only execute checks the agent user and sends the statement in the derived table on a connection of its own, then rolls back", async () => {
    const { provider, handle } = await opened(AGENT_STATEMENTS);
    fake.answer = agentServer;
    const answer = await provider.console?.execute?.(
      handle,
      { statement: STATEMENT, page: PAGE, readOnly: { mode: "execute", budget: { maxRows: 10, maxBytes: 1_000_000 } } },
      callContext(),
    );
    const bounded = boundAgentStatement(`${STATEMENT} FETCH FIRST 51 ROWS ONLY`, 10);
    const sentInWork = fake.sent.filter((sent) => sent.inTransaction);
    expect(sentInWork.every((sent) => sent.client === 1)).toBe(true);
    expect(sentInWork.map((sent) => sent.sql).slice(-2)).toEqual([
      describeAgentStatement(`${STATEMENT} FETCH FIRST 51 ROWS ONLY`),
      bounded,
    ]);
    expect(fake.ended).toEqual([{ client: 1, word: "ROLLBACK" }]);
    expect(fake.closed).toEqual([1]);
    expect(answer?.pageApplied).toBe(true);
    expect((await resultsOf(answer as never))[0]?.rows).toHaveLength(2);
  });

  test("a read-only execute past its row budget is refused, never cut, and the estimating plan is refused before a connection opens", async () => {
    const { provider, handle } = await opened(AGENT_STATEMENTS);
    fake.answer = agentServer;
    const overRows = refusalOf(
      await rejection(
        provider.console?.execute?.(
          handle,
          {
            statement: STATEMENT,
            page: PAGE,
            readOnly: { mode: "execute", budget: { maxRows: 1, maxBytes: 1_000_000 } },
          },
          callContext(),
        ),
      ),
    );
    expect(overRows.kind).toBe("row-budget-refusal");

    const built = fake.built.length;
    const plan = refusalOf(
      await rejection(
        provider.console?.execute?.(
          handle,
          {
            statement: STATEMENT,
            page: PAGE,
            readOnly: { mode: "estimate-plan", budget: { maxRows: 1, maxBytes: 1_000_000 } },
          },
          callContext(),
        ),
      ),
    );
    expect(plan).toMatchObject({ kind: "query", message: "Db2 composes no estimating plan for the agent" });
    expect(fake.built).toHaveLength(built);
  });
});

describe("transaction", () => {
  test("begin opens a client of its own, a statement runs on it, and commit and rollback end it, each call answering the state", async () => {
    const { provider, handle } = await opened();
    const tx = provider.console?.transaction;
    if (tx === undefined) throw new Error("the transaction is not served");

    expect(await tx(handle, { action: "begin" }, callContext())).toEqual({ sessionState: "in-transaction" });
    expect(fake.built).toHaveLength(2);
    const inWork = await provider.console?.execute?.(
      handle,
      { statement: "UPDATE APP.ORDERS SET QTY = 1", page: PAGE, transaction: true },
      callContext(),
    );
    expect(inWork?.sessionState).toBe("in-transaction");
    expect(fake.sent.at(-1)).toMatchObject({ sql: "UPDATE APP.ORDERS SET QTY = 1", client: 1, inTransaction: true });
    expect(await tx(handle, { action: "commit" }, callContext())).toEqual({ sessionState: "not-in-transaction" });
    expect(fake.ended).toEqual([{ client: 1, word: "COMMIT" }]);
    expect(fake.closed).toEqual([1]);

    await tx(handle, { action: "begin" }, callContext());
    expect(await tx(handle, { action: "state" }, callContext())).toEqual({ sessionState: "in-transaction" });
    expect(await tx(handle, { action: "rollback" }, callContext())).toEqual({ sessionState: "not-in-transaction" });
    expect(fake.ended.at(-1)).toEqual({ client: 2, word: "ROLLBACK" });

    const none = refusalOf(await rejection(tx(handle, { action: "commit" }, callContext())));
    expect(none).toMatchObject({ kind: "query", message: "No active transaction" });
  });

  test("the record offers no cancel and no end of a scope", async () => {
    const provider = served();
    expect(provider.console?.cancel).toBeUndefined();
    expect(provider.console?.endScope).toBeUndefined();
  });
});

describe("objects, health, panels and maintenance", () => {
  test("the tree lists the schemas with the session's own marked, and a view's source reads its definition", async () => {
    const { provider, handle } = await opened();
    const definition = "CREATE VIEW APP.V AS SELECT 1 AS C FROM SYSIBM.SYSDUMMY1";
    fake.answer = (sql) => {
      if (sql === CODE_PAGE_SQL) return result([["CODEPAGE", "Integer"]], [[1208]]);
      if (sql === CONTAINERS_SQL) {
        return result(
          [
            ["NAME_HEX", "VarChar(256)"],
            ["IS_SESSION_DEFAULT", "Integer"],
          ],
          [
            [hex("APP"), 0],
            [hex("STUDIO"), 1],
          ],
        );
      }
      if (sql === VIEW_SOURCE.head) {
        const bytes = Buffer.from(definition, "utf8");
        const chunk = Buffer.concat([bytes, Buffer.alloc(16336 - bytes.length, 0x20)]).toString("hex");
        return result(
          [
            ["TEXT_BYTES", "VarChar(32672)"],
            ["TEXT_LENGTH", "Integer"],
          ],
          [[chunk, bytes.length]],
        );
      }
      return result([], []);
    };

    const containers = await provider.objects?.tree?.(handle, { action: "containers" }, callContext());
    expect(containers).toEqual({
      containers: [
        { path: ["APP"], name: "APP", level: 0, isSessionDefault: false },
        { path: ["STUDIO"], name: "STUDIO", level: 0, isSessionDefault: true },
      ],
    });
    const source = await provider.objects?.source?.(handle, { path: ["APP", "V"], kind: "view" }, callContext());
    expect(source?.parts[0]).toMatchObject({ text: definition, form: "complete" });
  });

  test("health reads nothing, and the overview and tables panels read the catalog", async () => {
    const { provider, handle } = await opened();
    fake.answer = (sql) => {
      if (sql === CODE_PAGE_SQL) return result([["CODEPAGE", "Integer"]], [[1208]]);
      if (sql === VERSION_SQL) return result([["SERVICE_LEVEL", "VarChar(20)"]], [["DB2 v12.1.0.0"]]);
      if (sql === OBJECT_COUNTS_SQL) {
        return result(
          [
            ["TABLE_COUNT", "Integer"],
            ["INDEX_COUNT", "Integer"],
          ],
          [[3, 4]],
        );
      }
      if (sql === TABLE_STATS_SQL) {
        return result(
          [
            ["SCHEMA_HEX", "VarChar(256)"],
            ["NAME_HEX", "VarChar(256)"],
            ["CARD", "BigInt"],
          ],
          [[hex("APP"), hex("ORDERS"), 2]],
        );
      }
      return result([], []);
    };

    expect(await provider.health(handle, callContext())).toEqual({
      databaseSize: "N/A",
      cacheHitRatio: "N/A",
      slowQueries: [],
      activeSessions: [],
    });
    expect(fake.sent).toEqual([]);
    const overview = await provider.monitoring?.panel?.(handle, { panel: "overview" }, callContext());
    expect(overview).toMatchObject({ overview: { version: "DB2 v12.1.0.0", tableCount: 3, indexCount: 4 } });
    const tables = await provider.monitoring?.panel?.(handle, { panel: "tables" }, callContext());
    expect(tables).toMatchObject({ tables: [{ schemaName: "APP", tableName: "ORDERS", rowCount: 2 }] });
    expect(provider.monitoring?.poolStats).toBeUndefined();
  });

  test("a maintenance run sends RUNSTATS through ADMIN_CMD on a table, and a view is refused before the command", async () => {
    const { provider, handle } = await opened();
    let type = "T";
    fake.answer = (sql) => {
      if (sql === CODE_PAGE_SQL) return result([["CODEPAGE", "Integer"]], [[1208]]);
      if (sql === MAINTENANCE_TARGET_TYPE_SQL) return result([["TYPE", "Char(1)"]], [[type]]);
      return result([], []);
    };
    const run = await provider.maintenance?.run?.(
      handle,
      { operation: "analyze", target: "ORDERS", container: "APP" },
      callContext(),
    );
    expect(run).toMatchObject({ success: true, message: "RUNSTATS completed on APP.ORDERS" });
    expect(fake.sent.at(-1)?.sql).toBe(
      `CALL SYSPROC.ADMIN_CMD('RUNSTATS ON TABLE "APP"."ORDERS" WITH DISTRIBUTION AND DETAILED INDEXES ALL')`,
    );

    type = "V";
    const before = fake.sent.length;
    const refused = refusalOf(
      await rejection(
        provider.maintenance?.run?.(handle, { operation: "optimize", target: "V", container: "APP" }, callContext()),
      ),
    );
    expect(refused.kind).toBe("config");
    expect(fake.sent.slice(before).map((sent) => sent.sql)).toEqual([MAINTENANCE_TARGET_TYPE_SQL]);
  });

  test("close closes the shared client", async () => {
    const { provider, handle } = await opened();
    await provider.close(handle, callContext());
    expect(fake.closed).toEqual([0]);
  });
});
