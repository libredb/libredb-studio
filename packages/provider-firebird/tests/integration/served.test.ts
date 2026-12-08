/**
 * The record as Studio's host reaches it: every call made through the SDK's `serve`, so each request and answer crosses
 * as a frame and is read back against the contract's closed shapes, over the stand-in driver of
 * ../helpers/fake-driver.ts: the object tree and the source (the count, a listing, one relation's detail, every
 * relation of a kind under a bound, and a view's stored definition, each read from the `RDB$` tables), the monitoring
 * panels read from the `MON$` tables, the pool's counts, and maintenance's `analyze` and `kill`, each answered in the
 * SDK's shapes.
 */
import { beforeAll, describe, expect, mock, test } from "bun:test";
import type { CallContext, MaintenanceRunRequest, TreeRequest } from "@libredb/provider-sdk/calls";
import { envReader } from "@libredb/provider-sdk/calls";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import { COUNTS_STATEMENT, detailStatements, listingStatement, sourceStatement } from "../../src/catalog";
import type { FirebirdColumn } from "../../src/driver";
import {
  ATTACHMENT_STATEMENT,
  END_ATTACHMENT_STATEMENT,
  setStatisticsStatement,
  TABLE_INDEXES_STATEMENT,
} from "../../src/maintenance";
import { ACTIVE_SESSIONS_STATEMENT, OVERVIEW_STATEMENT } from "../../src/monitoring";
import { SQL_TYPE_CODES as T } from "../../src/values";
import {
  blob,
  described,
  type FakeLog,
  type FakePoolCounts,
  type FakeResult,
  fakeDriver,
} from "../helpers/fake-driver";
import { openContext } from "../helpers/open-context";

/** A name as the catalog holds it: a CHAR(63), padded with spaces. */
function padded(name: string): string {
  return name.padEnd(63, " ");
}

/** A cursor's result over the columns `columns`, each a name and its description's type, and `rows`. */
function cursor(
  columns: readonly (readonly [string, number, Partial<FirebirdColumn>?])[],
  rows: unknown[][],
): FakeResult {
  return { type: 1, output: columns.map(([name, type, fields]) => described(name, type, fields)), rows };
}

const NAME = T.SQL_TEXT;
const SHORT = T.SQL_SHORT;

const TABLE_ONE = detailStatements("table", "one");
const TABLE_BOUNDED = detailStatements("table", "bounded");

/** The four answers of a detail read of `targets`, each with one key column. */
function detail(statements: ReturnType<typeof detailStatements>, targets: readonly string[]): [string, FakeResult][] {
  return [
    [
      statements.target,
      cursor(
        [["OBJECT_NAME", NAME]],
        targets.map((name) => [padded(name)]),
      ),
    ],
    [
      statements.columns,
      cursor(
        [
          ["OBJECT_NAME", NAME],
          ["COLUMN_NAME", NAME],
          ["FIELD_TYPE", SHORT],
          ["FIELD_SUB_TYPE", SHORT],
          ["FIELD_PRECISION", SHORT],
          ["FIELD_SCALE", SHORT],
          ["CHARACTER_LENGTH", SHORT],
          ["NOT_NULL", T.SQL_LONG],
          ["IS_PRIMARY", T.SQL_LONG],
          ["DEFAULT_SOURCE", T.SQL_VARYING],
        ],
        targets.map((name) => [padded(name), padded("ID"), 8, 0, 0, 0, null, 1, 1, null]),
      ),
    ],
    [
      statements.indexes,
      cursor(
        [
          ["OBJECT_NAME", NAME],
          ["INDEX_NAME", NAME],
          ["UNIQUE_FLAG", SHORT],
          ["COLUMN_NAME", NAME],
        ],
        targets.map((name) => [padded(name), padded(`PK_${name}`), 1, padded("ID")]),
      ),
    ],
    [
      statements.foreignKeys,
      cursor(
        [
          ["OBJECT_NAME", NAME],
          ["COLUMN_NAME", NAME],
          ["REFERENCED_TABLE", NAME],
          ["REFERENCED_COLUMN", NAME],
        ],
        [],
      ),
    ],
  ];
}

const VIEW_TEXT = "SELECT ID FROM ORDERS";

const SESSION_STARTED = new Date("2026-12-08T04:00:00.000Z");

/** A statement that changes something and answers no row: a DELETE (type 5) or a DDL statement (type 4). */
function changes(type: number): FakeResult {
  return { type, output: [], rows: [] };
}

const RESULTS = new Map<string, FakeResult>([
  [
    COUNTS_STATEMENT,
    cursor(
      [
        ["KIND", NAME],
        ["N", T.SQL_INT64],
      ],
      [
        [padded("table").slice(0, 9), "2"],
        [padded("view").slice(0, 9), "1"],
      ],
    ),
  ],
  [listingStatement("table"), cursor([["NAME", NAME]], [[padded("PAYMENTS")], [padded("ORDERS")]])],
  ...detail(TABLE_ONE, ["ORDERS"]),
  ...detail(TABLE_BOUNDED, ["ORDERS", "PAYMENTS"]),
  [
    sourceStatement("view"),
    cursor(
      [
        ["TEXT_LENGTH", T.SQL_INT64],
        ["TEXT", T.SQL_BLOB, { subType: 1 }],
      ],
      [[String(VIEW_TEXT.length), blob(VIEW_TEXT)]],
    ),
  ],
  [
    OVERVIEW_STATEMENT,
    cursor(
      [
        ["VERSION", T.SQL_VARYING],
        ["SIZE_BYTES", T.SQL_INT64],
        ["TABLE_COUNT", T.SQL_INT64],
        ["INDEX_COUNT", T.SQL_INT64],
      ],
      [["5.0.4", "2097152", "2", "3"]],
    ),
  ],
  [
    ACTIVE_SESSIONS_STATEMENT,
    cursor(
      [
        ["ID", T.SQL_INT64],
        ["USER_NAME", NAME],
        ["DATABASE_NAME", T.SQL_VARYING],
        ["PROCESS", T.SQL_VARYING],
        ["ADDRESS", T.SQL_VARYING],
        ["STATE", SHORT],
        ["SYSTEM_FLAG", SHORT],
        ["OWN", T.SQL_LONG],
        ["QUERY", T.SQL_BLOB, { subType: 1 }],
        ["QUERY_START", T.SQL_TIMESTAMP_TZ],
        ["DURATION_MS", T.SQL_INT64],
      ],
      [
        [
          "41",
          padded("APP"),
          "employee",
          "/usr/bin/node",
          "10.0.0.7/50412",
          1,
          0,
          0,
          blob("SELECT * FROM ORDERS"),
          SESSION_STARTED,
          "2500",
        ],
      ],
    ),
  ],
  [
    TABLE_INDEXES_STATEMENT,
    cursor(
      [
        ["TABLE_NAME", NAME],
        ["INDEX_NAME", NAME],
      ],
      [[padded("ORDERS"), padded("PK_ORDERS")]],
    ),
  ],
  [setStatisticsStatement("PK_ORDERS"), changes(4)],
  [
    ATTACHMENT_STATEMENT,
    cursor(
      [
        ["SYSTEM_FLAG", SHORT],
        ["OWN", T.SQL_LONG],
      ],
      [[0, 0]],
    ),
  ],
  [END_ATTACHMENT_STATEMENT, changes(5)],
]);

let log: FakeLog;
let counts: FakePoolCounts;
let provider: ReturnType<typeof serve>;

beforeAll(async () => {
  const fake = fakeDriver(RESULTS);
  log = fake.log;
  counts = fake.counts;
  mock.module("node-firebird", () => fake.module);
  provider = serve((await import("../../src/index")).default);
});

function callContext(): CallContext {
  return { deadline: Date.now() + 60_000, signal: AbortSignal.timeout(60_000), env: envReader([], () => undefined) };
}

async function opened(): Promise<ServedHandle> {
  const answer = await provider.open(
    openContext({
      host: "db.example.invalid",
      database: "employee",
      user: "SYSDBA",
      password: crypto.randomUUID(),
    }),
  );
  return answer.handle;
}

async function tree(handle: ServedHandle, request: TreeRequest) {
  const objects = provider.objects;
  if (objects?.tree === undefined) throw new Error("The tree is not served.");
  return objects.tree(handle, request, callContext());
}

describe("the object tree, served", () => {
  test("the count and a listing answer each kind and each name in the SDK's shapes", async () => {
    const handle = await opened();
    const counts = await tree(handle, { action: "count", container: [] });
    expect(counts).toEqual({
      counts: {
        table: { count: 2 },
        view: { count: 1 },
        procedure: { count: 0 },
        function: { count: 0 },
        trigger: { count: 0 },
        sequence: { count: 0 },
      },
    });
    expect(await tree(handle, { action: "list", container: [], kind: "table" })).toEqual({
      objects: [
        { path: ["ORDERS"], name: "ORDERS", kind: "table" },
        { path: ["PAYMENTS"], name: "PAYMENTS", kind: "table" },
      ],
    });
  });

  test("one table's detail and every table's under a bound answer in the SDK's shapes", async () => {
    const handle = await opened();
    const key = { name: "ID", type: "INTEGER", nullable: false, isPrimary: true };
    expect(await tree(handle, { action: "describe", path: ["ORDERS"], kind: "table" })).toEqual({
      detail: {
        path: ["ORDERS"],
        columns: [key],
        indexes: [{ name: "PK_ORDERS", columns: ["ID"], unique: true }],
        foreignKeys: [],
      },
    });
    const batch = await tree(handle, { action: "describeMany", container: [], kind: "table", limit: 1 });
    expect(batch).toMatchObject({
      details: [{ path: ["ORDERS"], columns: [key] }],
      truncated: { limit: 1 },
    });
    // Each read ran in a transaction of its own that was committed, its statement dropped.
    expect(log.drops).toContain(TABLE_BOUNDED.foreignKeys);
  });

  test("a view's source reads its stored query through the BLOB's reader", async () => {
    const handle = await opened();
    const source = provider.objects?.source;
    if (source === undefined) throw new Error("The source is not served.");
    const document = await source(handle, { path: ["ORDERS_VIEW"], kind: "view" }, callContext());
    expect(document.parts).toEqual([
      { id: "definition", label: "Definition", text: VIEW_TEXT, language: "sql", form: "partial", origin: "stored" },
    ]);
    expect(log.params.at(-1)).toEqual(["ORDERS_VIEW"]);
  });
});

describe("monitoring, served", () => {
  test("the overview reads the database's size and the user's tables and indexes", async () => {
    const handle = await opened();
    const panel = provider.monitoring?.panel;
    if (panel === undefined) throw new Error("The panels are not served.");
    expect(await panel(handle, { panel: "overview" }, callContext())).toEqual({
      overview: {
        version: "5.0.4",
        uptime: "N/A",
        maxConnections: 0,
        databaseSize: "2 MB",
        databaseSizeBytes: 2_097_152,
        tableCount: 2,
        indexCount: 3,
      },
    });
  });

  test("the active sessions read each attachment and the statement it runs through the BLOB's reader", async () => {
    const handle = await opened();
    const panel = provider.monitoring?.panel;
    if (panel === undefined) throw new Error("The panels are not served.");
    expect(await panel(handle, { panel: "activeSessions", limit: 50 }, callContext())).toEqual({
      activeSessions: [
        {
          pid: "41",
          user: "APP",
          database: "employee",
          applicationName: "/usr/bin/node",
          clientAddr: "10.0.0.7/50412",
          state: "active",
          activity: "active",
          query: "SELECT * FROM ORDERS",
          queryStart: SESSION_STARTED,
          duration: "2.5s",
          durationMs: 2500,
          terminable: true,
        },
      ],
    });
    expect(log.params.at(-1)).toEqual([50]);
  });

  test("the pool's counts are its public counters, with the ceiling the session asked for", async () => {
    const handle = await opened();
    const poolStats = provider.monitoring?.poolStats;
    if (poolStats === undefined) throw new Error("The pool's counts are not served.");
    Object.assign(counts, { total: 3, idle: 1, active: 2, waiting: 1 });
    expect(await poolStats(handle, callContext())).toEqual({ total: 3, idle: 1, active: 2, waiting: 1, max: 4 });
  });
});

describe("maintenance, served", () => {
  async function run(request: MaintenanceRunRequest) {
    const handle = await opened();
    const maintenance = provider.maintenance?.run;
    if (maintenance === undefined) throw new Error("Maintenance is not served.");
    return maintenance(handle, request, callContext());
  }

  test("analyze sets the statistics of each index of the table, and the change is committed", async () => {
    const answer = await run({ operation: "analyze", target: "ORDERS" });
    expect(answer).toMatchObject({ success: true, message: "Set the statistics of 1 index of ORDERS." });
    const at = log.prepared.lastIndexOf(setStatisticsStatement("PK_ORDERS"));
    expect(at).toBeGreaterThan(log.prepared.lastIndexOf(TABLE_INDEXES_STATEMENT));
    expect(log.ends.at(-1)).toBe("commit");
  });

  test("kill checks the attachment, then deletes its row with the id bound", async () => {
    const answer = await run({ operation: "kill", target: "41" });
    expect(answer).toMatchObject({ success: true });
    expect(log.prepared.slice(-2)).toEqual([ATTACHMENT_STATEMENT, END_ATTACHMENT_STATEMENT]);
    expect(log.params.at(-1)).toEqual(["41"]);
    expect(log.ends.at(-1)).toBe("commit");
  });
});
