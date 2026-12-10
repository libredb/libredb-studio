/**
 * The session reads what the legacy provider's base classes gave it from the open's context (src/session.ts): the
 * connection's fields, the TLS mode, the SSH tunnel's far end, the pool settings and the agent read-only profile, and it
 * pages a statement under the grammar it is handed. What the legacy provider logged or timed is gone: no log line, no
 * transaction timer, and a rollback the record's close runs raises its failure.
 *
 * `oracledb.createPool` is replaced for the whole file by a recording stand-in (one file per process, tests/run-tests.ts),
 * so no socket is opened: each case hands it the pool it answers with.
 *
 * A transaction this session opens has no timeout of its own, so Studio's transaction ownership releases a session
 * whose owner left it open.
 *
 * Oracle readings the SDK's grammar type and span reader were shaped by, moved here from their comments. A PL/SQL unit
 * (an anonymous block, or a stored unit with a procedural body) needs the `;` after its closing `END`: without it
 * Oracle refuses the unit with `PLS-00103` ("end-of-file"), which is why the manifest's script blocks are `pl-sql`. On
 * the E2E pass of 2026-10-03/04 (#1312), before the script grammar existed, a procedure cut at its inner `;` was stored
 * INVALID while the multi-statement route reported its first fragment `success`. `/` is SQL*Plus's "run the buffer"
 * line. In the alternate quoting form Oracle refuses a whitespace delimiter, and its lexer reads a name greedily, so
 * `freq'x'` is a name followed by an ordinary string; node-oracledb's tokenizer has no such check and parses a q-string
 * at any `'` that a `q` or `Q` precedes. A routine's call spec needs its terminating `;` as well: measured on 26ai Free
 * 23.26.3, a Java call spec sent without it is stored INVALID with `PLS-00103`. SQL*Plus allows `OR`, `REPLACE`,
 * `EDITIONABLE`, `NONEDITIONABLE` and `EDITIONING` between `CREATE` and the kind of unit being created.
 */
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { OpenContext } from "@libredb/provider-sdk/calls";
import oracledb from "oracledb";
import { ConnectionError, DatabaseConfigError, QueryError } from "../../src/errors";
import { ORACLE_OBJECT_MODEL, OracleSession } from "../../src/session";
import { ORACLE_TEST_GRAMMAR } from "../helpers/grammar";
import { openContext } from "../helpers/open-context";

const DB_HOST = "db.example.test";

/** One connection of the stand-in pool: every statement it is sent, and how its rollback and close answer. */
interface FakeConnection {
  readonly sent: string[];
  rollback(): Promise<void>;
  commit(): Promise<void>;
  close(): Promise<void>;
  closed: number;
  execute(sql: string): Promise<{ rows?: Record<string, unknown>[]; metaData?: { name: string }[] }>;
}

function fakeConnection(overrides: Partial<Pick<FakeConnection, "rollback">> = {}): FakeConnection {
  const connection: FakeConnection = {
    sent: [],
    closed: 0,
    rollback: async () => {},
    commit: async () => {},
    close: async () => {
      connection.closed += 1;
    },
    execute: async (sql) => {
      connection.sent.push(sql);
      return { rows: [{ ONE: 1 }], metaData: [{ name: "ONE" }] };
    },
    ...overrides,
  };
  return connection;
}

/** A stand-in pool handing out `connection`, its close calls recorded. */
function fakePool(connection: FakeConnection, getConnection?: () => Promise<FakeConnection>) {
  const closes: unknown[] = [];
  return {
    closes,
    pool: {
      getConnection: getConnection ?? (async () => connection),
      close: async (drainTime: unknown) => {
        closes.push(drainTime);
      },
      connectionsOpen: 0,
      connectionsInUse: 0,
    },
  };
}

/** The attributes of every pool the session asked the driver for. */
const poolAttributes: oracledb.PoolAttributes[] = [];
let nextPool: unknown;
const createPool = spyOn(oracledb, "createPool").mockImplementation((async (attributes: oracledb.PoolAttributes) => {
  poolAttributes.push(attributes);
  return nextPool;
}) as unknown as typeof oracledb.createPool);

afterEach(() => {
  poolAttributes.length = 0;
});

afterAll(() => {
  createPool.mockRestore();
});

function session(connection: OpenContext["connection"], overrides: Partial<Omit<OpenContext, "connection">> = {}) {
  return new OracleSession(openContext(connection, overrides), ORACLE_TEST_GRAMMAR);
}

describe("the session's construction", () => {
  test("a connection that names neither a host nor a connection string is refused in the legacy provider's words", () => {
    expect(() => session({ serviceName: "FREEPDB1" })).toThrow(new DatabaseConfigError("Host is required for Oracle"));
  });

  test("a connection string alone is accepted", () => {
    expect(() => session({ connectionString: "localhost:1521/ORCL" })).not.toThrow();
  });

  test("a call before connect is refused in the legacy base provider's words", async () => {
    await expect(session({ host: DB_HOST }).listContainers()).rejects.toThrow(
      "Provider is not connected. Call connect() first.",
    );
  });

  test("the object model is the legacy provider's one schema level and nine kinds", () => {
    expect(ORACLE_OBJECT_MODEL.containerLevels).toEqual([{ id: "schema", label: "Schema", labelPlural: "Schemas" }]);
    expect(ORACLE_OBJECT_MODEL.containerPathShapes).toBe("exact");
    expect(ORACLE_OBJECT_MODEL.objectKinds.map((kind) => kind.id)).toEqual([
      "table",
      "view",
      "materialized_view",
      "synonym",
      "sequence",
      "package",
      "procedure",
      "function",
      "trigger",
    ]);
  });
});

describe("the connect", () => {
  test("hands the driver the connect string, the credential, the TLS attributes and the open's pool settings", async () => {
    const password = randomUUID();
    const connection = fakeConnection();
    nextPool = fakePool(connection).pool;
    const opened = session(
      { host: DB_HOST, port: 1522, user: "reader", password, serviceName: "FREEPDB1" },
      { tls: { mode: "verify-full" }, pool: { min: 1, max: 3, idleTimeout: 9_000, acquireTimeout: 5_000 } },
    );

    await opened.connect();

    expect(poolAttributes).toEqual([
      {
        user: "reader",
        password,
        connectString: `tcps://${DB_HOST}:1522/FREEPDB1`,
        sslServerDNMatch: true,
        poolMin: 1,
        poolMax: 3,
        poolTimeout: 9,
      },
    ]);
    // The test borrow is handed back at once.
    expect(connection.closed).toBe(1);
    await opened.disconnect();
  });

  test("through an SSH tunnel, verify-full is refused before the driver is asked for a pool", async () => {
    const opened = session(
      { host: "127.0.0.1", port: 40_001 },
      { tunnelFarEnd: { host: "db.far.example.test", port: 1521 }, tls: { mode: "verify-full" } },
    );

    await expect(opened.connect()).rejects.toBeInstanceOf(DatabaseConfigError);
    expect(poolAttributes).toEqual([]);
  });

  test("a failed test borrow closes the pool it just created and answers the legacy sentence", async () => {
    const connection = fakeConnection();
    const { pool, closes } = fakePool(connection, async () => {
      throw new Error("NJS-503: connection to host 127.0.0.1 port 1521 could not be established");
    });
    nextPool = pool;
    const opened = session({ host: DB_HOST });

    const failure = await opened.connect().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ConnectionError);
    expect((failure as Error).message).toBe(
      "Failed to connect to Oracle: NJS-503: connection to host 127.0.0.1 port 1521 could not be established",
    );
    expect(closes).toEqual([0]);
  });
});

describe("a statement's page, read under the grammar the session is handed", () => {
  const opened = session({ host: DB_HOST });

  test("page one is FETCH FIRST, a later page OFFSET and FETCH NEXT", () => {
    expect(opened.prepareQuery("SELECT * FROM t", { limit: 50 })).toEqual({
      query: "SELECT * FROM t FETCH FIRST 50 ROWS ONLY",
      wasLimited: true,
      limit: 50,
      offset: 0,
    });
    expect(opened.prepareQuery("SELECT * FROM t", { limit: 50, offset: 100 })).toEqual({
      query: "SELECT * FROM t OFFSET 100 ROWS FETCH NEXT 50 ROWS ONLY",
      wasLimited: true,
      limit: 50,
      offset: 100,
    });
  });

  test("the clause goes before a trailing line comment, and `#` in a name opens no comment (#280, #292)", () => {
    expect(opened.prepareQuery("SELECT ID# FROM t -- note", { limit: 10 }).query).toBe(
      "SELECT ID# FROM t FETCH FIRST 10 ROWS ONLY -- note",
    );
  });

  test("a statement that bounds itself, or is no SELECT, is sent as written", () => {
    expect(opened.prepareQuery("SELECT * FROM t FETCH FIRST 5 ROWS ONLY", { limit: 50 }).wasLimited).toBe(false);
    expect(opened.prepareQuery("DELETE FROM t", { limit: 50 })).toEqual({
      query: "DELETE FROM t",
      wasLimited: false,
      limit: 50,
      offset: 0,
    });
  });

  test("a row bound that is not a non-negative integer is refused", () => {
    expect(() => opened.prepareQuery("SELECT * FROM t", { limit: -1 })).toThrow(QueryError);
  });
});

describe("what the legacy provider logged or timed", () => {
  test("a session arms no timer at BEGIN, and the rollback the record's close runs raises its failure", async () => {
    const connection = fakeConnection({
      rollback: async () => {
        throw new Error("ORA-03113: end-of-file on communication channel");
      },
    });
    nextPool = fakePool(connection).pool;
    const opened = session({ host: DB_HOST });
    await opened.connect();
    const timers = spyOn(globalThis, "setTimeout");

    await opened.beginTransaction();
    expect(timers).not.toHaveBeenCalled();
    timers.mockRestore();

    const failure = await opened.expireTransaction().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain("ORA-03113");
    // The held connection is released all the same, and the session holds no transaction.
    expect(connection.closed).toBe(2);
    expect(opened.isInTransaction()).toBe(false);
    await opened.disconnect();
  });

  test("a break the driver refuses answers false, and nothing is logged", async () => {
    let reached!: () => void;
    const sent = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let answer!: (result: { rows: Record<string, unknown>[] }) => void;
    const connection = Object.assign(fakeConnection(), {
      execute: () =>
        new Promise<{ rows: Record<string, unknown>[] }>((resolve) => {
          answer = resolve;
          reached();
        }),
      break: async () => {
        throw new Error("NJS-500: connection to the Oracle Database was broken");
      },
    });
    nextPool = fakePool(connection).pool;
    const opened = session({ host: DB_HOST });
    await opened.connect();
    const errors = spyOn(console, "error");

    const running = opened.query("SELECT * FROM t", [], "run-1");
    await sent;
    expect(await opened.cancelQuery("run-1")).toBe(false);
    answer({ rows: [] });
    await running;

    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
    expect(await opened.cancelQuery("not-running")).toBe(false);
    await opened.disconnect();
  });

  test("outside the agent read-only profile, a read-only statement is refused", async () => {
    nextPool = fakePool(fakeConnection()).pool;
    const opened = session({ host: DB_HOST });
    await opened.connect();

    await expect(
      opened.queryReadOnly("SELECT 1 FROM DUAL", {
        maxResultRows: 10,
        maxResultBytes: 1_000,
        statementTimeoutMs: 1_000,
      }),
    ).rejects.toThrow("Read-only execution requires a provider opened under the agent read-only profile");
    await opened.disconnect();
  });
});
