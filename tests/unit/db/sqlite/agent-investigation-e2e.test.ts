/**
 * SQLite's real database file arc of the agent's end-to-end suite: one whole investigation (#329 T14) against a real
 * temporary SQLite file, moved out of the core suite (tests/isolated/agent-investigation-e2e.test.ts) by title, with
 * its inputs and assertions, and driven through the arc the core suite shares (tests/isolated/fixtures/agent-e2e-arc.ts).
 *
 * The file is seeded through a WRITABLE provider and then read through a second, profiled one, acquired through the
 * production seam (`acquireExecutionProfileProvider`) under the agent read-only profile with its `PRAGMA query_only`,
 * the way tests/integration/db/sqlite-provider.test.ts does it. Its catalog rows are whatever `sqlite_master` holds,
 * and its failure text is whatever the engine says: this is the arc whose every answer an engine genuinely produced.
 *
 * SQLite's switch to its provider package removes this file with tests/unit/db/sqlite/, and the switch's case table
 * names its two titles for the port, which keeps a real file arc through the package's sessions.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import path from "node:path";
import { editorExecutionContext } from "@/lib/api/execution-context";
import { acquireExecutionProfileProvider, clearProviderCache } from "@/lib/db/factory";
import type { DatabaseProvider } from "@/lib/db/types";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import type { DatabaseConnection } from "@/lib/types";
import { TABLE_LABELS } from "../../../fixtures/provider-labels";
import {
  ACTOR,
  driveArc,
  expectTheWholeArc,
  type Fixture,
  freshTempDir,
  removeTempDirs,
  TIME,
} from "../../../isolated/fixtures/agent-e2e-arc";

// The agent's statements run through the host core's read-only execute, so this file installs one for its runs.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

const SQLITE_DDL = [
  "CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL)",
  "CREATE TABLE orders (" +
    "id INTEGER PRIMARY KEY, " +
    "customer_id INTEGER NOT NULL REFERENCES customers(id), " +
    "status TEXT NOT NULL, " +
    "total_cents INTEGER NOT NULL)",
  "CREATE INDEX orders_status_idx ON orders (status)",
  // The view is here for the same reason the PostgreSQL fixture has one: it is the
  // object a kindless inventory hands over under the word table.
  "CREATE VIEW paid_orders AS SELECT id, status FROM orders WHERE status = 'paid'",
  "INSERT INTO customers (id, name) VALUES (1, 'Ada'), (2, 'Grace')",
  "INSERT INTO orders (id, customer_id, status, total_cents) VALUES " +
    "(1, 1, 'paid', 1200), (2, 1, 'paid', 900), (3, 2, 'paid', 4500), (4, 2, 'pending', 700)",
];

/** What the repaired statement really returns from the seeded file. */
const SQLITE_STATUS_ROWS: Record<string, unknown>[] = [
  { status: "paid", order_count: 3 },
  { status: "pending", order_count: 1 },
];

/** Seeds a real database file through a WRITABLE provider, then closes it. */
async function seedSqliteFile(): Promise<string> {
  const dbPath = path.join(freshTempDir("agent-e2e-sqlite-"), "orders.db");
  const { SQLiteProvider } = await import("@/lib/db/providers/sql/sqlite");
  const { admittedFileConnection } = await import("@/lib/db/provider-files");
  const writer = new SQLiteProvider(
    admittedFileConnection({ id: "seed", name: "seed", type: "sqlite", database: dbPath, createdAt: TIME }),
  );
  await writer.connect();
  try {
    for (const statement of SQLITE_DDL) await writer.query(statement);
  } finally {
    await writer.disconnect();
  }
  return dbPath;
}

let consoleSpy: ReturnType<typeof spyOn<Console, "log">>;

beforeEach(() => {
  consoleSpy = spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  await clearProviderCache();
  consoleSpy.mockRestore();
  removeTempDirs();
});

describe("the whole investigation, against a real SQLite database file", () => {
  async function sqliteFixture(): Promise<Fixture & { readonly connection: DatabaseConnection }> {
    const database = await seedSqliteFile();
    const connection: DatabaseConnection = {
      id: "conn_sqlite_e2e",
      name: "Orders (SQLite)",
      type: "sqlite",
      database,
      createdAt: TIME,
    };
    // Read from the provider the run itself will use, rather than declaring a
    // capability set by hand that could drift from the one the engine has.
    const provider: DatabaseProvider = await acquireExecutionProfileProvider(
      connection,
      "agent-read-only",
      {},
      editorExecutionContext(ACTOR, connection),
    );
    return {
      connection,
      capabilities: provider.getCapabilities(),
      labels: TABLE_LABELS,
      arm: { kind: "legacy" },
      failingSql: "SELECT status, COUNT(*) AS order_count FROM ordrs GROUP BY status ORDER BY status",
      repairedSql: "SELECT status, COUNT(*) AS order_count FROM orders GROUP BY status ORDER BY status",
    };
  }

  test("drafts, fails on a wrong identifier, repairs from the catalog, and reports with evidence", async () => {
    const arc = await driveArc(await sqliteFixture());

    expectTheWholeArc(arc, {
      // SQLite's own words for a table that is not there.
      failureText: "no such table: ordrs",
      columnNames: ["status", "order_count"],
      rowCount: 2,
      rowValue: "paid",
      // `sqlite_master` returns each object's DDL text, which is what the SQLite
      // catalog read yields (`composed-sql.ts` explains why there is no structured
      // column list on this path).
      catalogText: "CREATE TABLE orders",
      // One object row: `sqlite_master` holds one entry per table, narrowed to `orders`.
      catalogRowCount: 1,
      rows: SQLITE_STATUS_ROWS,
      // Read out of a real `sqlite_master`: its own `type` column, mapped onto the ids
      // `sqlite.ts` declares.
      groundedAs: [
        ["customers", "table"],
        ["orders", "table"],
        ["paid_orders", "view"],
      ],
    });
  });

  test("the rows the report rests on are the ones the engine really holds", async () => {
    // The scripted model can claim anything; what it cannot do is invent the engine's
    // answer. This pins the aggregate against the seeded file, so a fixture that
    // silently stopped seeding, or a read that reached a different database, fails
    // here rather than passing with an empty result.
    const fixture = await sqliteFixture();
    const provider = await acquireExecutionProfileProvider(
      fixture.connection,
      "agent-read-only",
      {},
      editorExecutionContext(ACTOR, fixture.connection),
    );
    // The profile seam guarantees this method exists, since it refuses a provider without
    // one, so its absence here is a wiring fault worth failing loudly on.
    if (typeof provider.queryReadOnly !== "function") throw new Error("the profiled provider has no read-only path");
    const result = await provider.queryReadOnly(fixture.repairedSql, {
      statementTimeoutMs: 5_000,
      maxResultRows: 100,
      maxResultBytes: 1_000_000,
    });

    expect(result.rows).toEqual(SQLITE_STATUS_ROWS);
  });
});
