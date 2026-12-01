import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import { editorExecutionContext } from "@/lib/api/execution-context";
import { acquireExecutionProfileProvider, clearProviderCache } from "@/lib/db/factory";
import type { DatabaseProvider } from "@/lib/db/types";
import { TABLE_LABELS } from "../fixtures/provider-labels";
import type { DatabaseConnection } from "@/lib/types";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { ACTOR, driveArc, expectTheWholeArc, type Fixture, removeTempDirs, TIME } from "./fixtures/agent-e2e-arc";

// The agent's statements run through the host core's read-only execute, so this file installs one for its runs.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

/**
 * The capstone (#329 T14, epic #325): one whole investigation, driven against engines
 * whose answers reach the run through the production path.
 *
 * Every other agent suite substitutes something for the database. `tools.ts`'s unit
 * tests hand the tool layer a spy `queryReadOnly`; `agent-investigation.test.ts` does
 * the same so it can assert what the loop DECIDES without an engine's opinions in the
 * way. Both are the right shape for what they prove, and neither can prove the thing
 * this file exists for: that the arc works when the answers come back through the
 * provider the run really opens: an error text, a catalog, rows and column names, each
 * in the engine's own shape.
 *
 * The arc itself, its drive and its assertions, is shared with SQLite's own suite
 * (`tests/isolated/fixtures/agent-e2e-arc.ts`), and this file drives it on:
 *
 *  - **PostgreSQL is the suite's engine fixture**, meaning the technique
 *    `tests/integration/db/postgres-provider.test.ts` established: `mock.module("pg")`
 *    in front of a stateful in-process server double, so `PostgresProvider` runs
 *    unmodified, with its `BEGIN READ ONLY` envelope, its extended-protocol statement and
 *    its `ROLLBACK`/`DISCARD ALL`. The provider is acquired through the production seam,
 *    `acquireExecutionProfileProvider` (`src/lib/db/factory.ts`), the same function T9's
 *    routes hand the loop, so it is opened under the agent read-only profile with its
 *    role verification, not constructed here with the right-looking arguments. The test
 *    jobs run no PostgreSQL service; the profile meets a real server only in
 *    `tests/live/postgres-read-only-live.ts`, which the functional-smoke job runs, and
 *    that is recorded rather than papered over. Be exact about the split: what is REAL on
 *    this side is the PROVIDER and its envelope; the catalog rows, the result rows AND
 *    the `relation "ordrs" does not exist` refusal are all scripted, written to
 *    PostgreSQL's own wording and SQLSTATE.
 *  - **The model is the ratified provider package** over a scripted transport, as in
 *    the sibling suites: a stubbed model would prove the loop calls what it calls, not
 *    that the transcript it builds is one an SDK will send.
 *
 * No arc here carries a failure text an engine genuinely produced: such an arc needs an
 * engine running in the test process, a core test may open one only where the program
 * does not move it into a package, and none is left. SQLite's real database file arc lives in SQLite's own suite
 * (`tests/unit/db/sqlite/agent-investigation-e2e.test.ts`) until its package holds it.
 *
 * The arc is the acceptance bar's, beat for beat: a drafted statement, a failure on a
 * wrong identifier, a repair informed by the schema tool, a verified statement, stored
 * artifacts, and a report whose claims cite them.
 *
 * One honest limit on how far "end to end" reaches: the tool resources are composed by
 * hand, in parallel with `src/lib/agent/runtime.ts`, because that module exports no
 * composer to reuse. So a production wiring change that stays type-compatible (a
 * differently clocked deadline, another tracker) would not surface here. What this file
 * pins is the RUN, not the composition root; `runtime.ts` has its own suite for that.
 *
 * Own test group, not part of Group 0f: this file mocks `pg`, and `mock.module` is
 * process-wide.
 */

// ─── the PostgreSQL engine double ───────────────────────────────────────────

/** An error shaped the way `pg` surfaces one the server raised. */
function pgServerError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

interface EngineAnswer {
  readonly rows: Record<string, unknown>[] | unknown[][];
  readonly fields: { name: string }[];
  readonly rowCount: number;
}

/**
 * `fields` is derived from the first row, which is faithful only while a read returns
 * one — a real server reports the SELECT list even for an empty result. No read in
 * this arc comes back empty, so the shortcut is stated rather than fixed.
 */
function engineRows(data: Record<string, unknown>[]): EngineAnswer {
  return { rows: data, fields: Object.keys(data[0] ?? {}).map((name) => ({ name })), rowCount: data.length };
}

/**
 * The column inventory `information_schema.columns` answers for this fixture's two
 * tables — one row per table, which is the projection `composed-sql.ts` composes.
 */
const PG_COLUMN_ROWS: Record<string, unknown>[] = [
  {
    table_schema: "public",
    table_name: "customers",
    relkind: "r",
    columns: [
      { name: "id", type: "integer", nullable: "NO" },
      { name: "name", type: "text", nullable: "NO" },
    ],
  },
  {
    table_schema: "public",
    table_name: "orders",
    relkind: "r",
    columns: [
      { name: "id", type: "integer", nullable: "NO" },
      { name: "customer_id", type: "integer", nullable: "NO" },
      { name: "status", type: "text", nullable: "NO" },
      { name: "total_cents", type: "integer", nullable: "NO" },
    ],
  },
  // A VIEW, and the reason this fixture has one: `information_schema.columns` answers a
  // view's columns beside a table's with nothing to tell them apart, so a run was handed
  // one under the word table (#414). The `relkind` the composed statement joins from
  // `pg_class` is what tells them apart, and this row is where that is end-to-end visible.
  {
    table_schema: "public",
    table_name: "paid_orders",
    relkind: "v",
    columns: [
      { name: "id", type: "integer", nullable: "NO" },
      { name: "status", type: "text", nullable: "NO" },
    ],
  },
];

const PG_RELATION_ROWS: Record<string, unknown>[] = [
  {
    table_schema: "public",
    table_name: "orders",
    column_name: "customer_id",
    referenced_schema: "public",
    referenced_table: "customers",
    referenced_column: "id",
  },
];

const PG_INDEX_ROWS: Record<string, unknown>[] = [
  {
    table_schema: "public",
    table_name: "orders",
    index_name: "orders_pkey",
    is_unique: true,
    is_primary: true,
    column_name: "id",
  },
  {
    table_schema: "public",
    table_name: "orders",
    index_name: "orders_status_idx",
    is_unique: false,
    is_primary: false,
    column_name: "status",
  },
];

/** What the repaired statement returns. The same shape every arc's status rows have. */
const PG_STATUS_ROWS: Record<string, unknown>[] = [
  { status: "paid", order_count: 3 },
  { status: "pending", order_count: 1 },
];

/** Applies the composed `AND table_name = '<name>'` narrowing, when the read carries one. */
function narrowByTable(rows: Record<string, unknown>[], sql: string): Record<string, unknown>[] {
  const selector = /table_name = '([^']+)'/.exec(sql);
  return selector === null ? rows : rows.filter((row) => row.table_name === selector[1]);
}

/**
 * A PostgreSQL server double: enough of one to run `PostgresProvider`'s read-only
 * profile unmodified, and no more.
 *
 * It is a second, smaller double rather than an import of the one in
 * `tests/integration/db/postgres-provider.test.ts`. That one is a security-model
 * simulator — it answers every SELECT with the same configured rows, because its job
 * is to prove what a read-only transaction does and does not stop. This one has to
 * answer three different catalog reads, a wrong identifier and a grouped aggregate
 * differently, which is a different question. It is also declared inside that file's
 * `describe` block, closed over its helpers and not exported, so sharing it would
 * mean refactoring a 2495-line reviewed suite for this test's convenience.
 */
class PostgresEngineDouble {
  /** Every statement the provider sent, envelope included, in order. */
  readonly statements: string[] = [];
  /** Set while a `BEGIN READ ONLY` is open, so a read can prove it arrived inside one. */
  private inReadOnlyTransaction = false;
  /** Statements that arrived OUTSIDE the read-only envelope. Must stay empty. */
  readonly unenveloped: string[] = [];

  /**
   * `pg` under `rowMode: "array"`, which the provider asks for on the user's statement: each row
   * its values in the order `fields` declares.
   */
  async query(arg: unknown): Promise<EngineAnswer> {
    const answer = await this.answer(arg);
    if (typeof arg === "string" || (arg as { rowMode?: string }).rowMode !== "array") return answer;
    const rows = answer.rows as Record<string, unknown>[];
    return { ...answer, rows: rows.map((row) => answer.fields.map((field) => row[field.name])) };
  }

  private async answer(arg: unknown): Promise<EngineAnswer> {
    const text = (typeof arg === "string" ? arg : (arg as { text: string }).text).trim();

    // The role-privilege probe the profile runs at open, before any transaction.
    // Not recorded as a statement: the assertions below read `statements` as "what
    // the agent path sent".
    if (/is_superuser/i.test(text)) {
      return engineRows([
        { is_superuser: false, reads_server_files: false, writes_server_files: false, executes_programs: false },
      ]);
    }

    this.statements.push(text);

    if (/^BEGIN READ ONLY$/i.test(text)) {
      this.inReadOnlyTransaction = true;
      return engineRows([]);
    }
    if (/^SET LOCAL statement_timeout = \d+$/i.test(text)) return engineRows([]);
    if (/^ROLLBACK$/i.test(text)) {
      this.inReadOnlyTransaction = false;
      return engineRows([]);
    }
    if (/^DISCARD ALL$/i.test(text)) return engineRows([]);

    if (!this.inReadOnlyTransaction) this.unenveloped.push(text);

    // The narrowing is HONOURED rather than ignored: `inspect_schema({table})` composes
    // `AND table_name = '…'`, and a double that answered the whole inventory either way
    // would let a regression that dropped the clause pass unnoticed here. Only the
    // COLUMN read is narrowed: the relation and index reads are answered whole because
    // nothing in this arc narrows them, so a later test that does would need this to
    // grow their selectors (`rel.relname`, `t.relname`) too.
    if (/information_schema\.columns/.test(text)) return engineRows(narrowByTable(PG_COLUMN_ROWS, text));
    if (/\bpg_constraint\b/.test(text)) return engineRows(PG_RELATION_ROWS);
    if (/\bpg_index\b/.test(text)) return engineRows(PG_INDEX_ROWS);
    // The wrong identifier, refused by the engine in the engine's own words.
    if (/\bordrs\b/.test(text)) throw pgServerError('relation "ordrs" does not exist', "42P01");
    if (/\bFROM orders\b/i.test(text)) return engineRows(PG_STATUS_ROWS);

    // A statement the fixture has no answer for is a test defect, and it says so
    // rather than answering an empty result that an assertion might accept.
    throw pgServerError(`the PostgreSQL fixture has no answer for: ${text}`, "42601");
  }
}

/** The engine the mocked `pg` pool currently serves. Re-pointed per test. */
let engine = new PostgresEngineDouble();

class MockPool extends EventEmitter {
  totalCount = 1;
  idleCount = 1;
  waitingCount = 0;

  async connect() {
    return { query: (arg: unknown) => engine.query(arg), release: (_destroy?: Error) => {} };
  }

  async end() {}
}

// The provider imports `types` from pg for its per-pool parsers, so the mock has to export
// it. These rows never reach a parser, and the real registry is passed rather than a stub.
// `Client` likewise: the provider subclasses it to keep server notices (#1401), and the
// mocked pool never builds one.
const { types: realPgTypes, Client: realPgClient } = await import("pg");

mock.module("pg", () => ({
  Pool: function () {
    return new MockPool();
  },
  Client: realPgClient,
  types: realPgTypes,
}));

// ─── the run ────────────────────────────────────────────────────────────────

let consoleSpy: ReturnType<typeof spyOn<Console, "log">>;

beforeEach(() => {
  engine = new PostgresEngineDouble();
  consoleSpy = spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  await clearProviderCache();
  consoleSpy.mockRestore();
  removeTempDirs();
});

describe("the whole investigation, against the PostgreSQL suite's engine fixture", () => {
  async function postgresFixture(): Promise<Fixture> {
    const connection: DatabaseConnection = {
      id: "conn_pg_e2e",
      name: "Orders (PostgreSQL)",
      type: "postgres",
      host: "localhost",
      port: 5432,
      database: "orders",
      user: "agent",
      password: "secret",
      createdAt: TIME,
    };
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
    const arc = await driveArc(await postgresFixture());

    expectTheWholeArc(arc, {
      failureText: 'relation "ordrs" does not exist',
      columnNames: ["status", "order_count"],
      rowCount: 2,
      rowValue: "paid",
      // The PostgreSQL catalog read is a structured column inventory, aggregated per
      // table (B52), so a column of the table the selector narrowed to is what the
      // model sees.
      catalogText: "customer_id",
      // One row per TABLE: the selector narrowed to `orders`, so exactly one.
      catalogRowCount: 1,
      rows: PG_STATUS_ROWS,
      groundedAs: [
        ["public.customers", "table"],
        ["public.orders", "table"],
        ["public.paid_orders", "view"],
      ],
    });
  });

  test("every statement of the run arrived inside the read-only envelope", async () => {
    await driveArc(await postgresFixture());

    // The provider's envelope, not this test's: nothing here writes it, and a
    // provider that stopped opening one would leave the reads bare.
    expect(engine.unenveloped).toEqual([]);
    // Three catalog reads for the snapshot, then the model's three calls, the first
    // of which failed at the engine — six statements, each in its own transaction.
    expect(engine.statements.filter((text) => /^BEGIN READ ONLY$/i.test(text))).toHaveLength(6);
    expect(engine.statements.filter((text) => /^DISCARD ALL$/i.test(text))).toHaveLength(6);
    // Every one of the six is a DISTINCT statement — nothing was sent twice, and in
    // particular the failed one was not. Note what this does NOT prove: this script
    // never asks for it again, so the repair ledger's refusal of a fingerprint it has
    // already failed on is not what makes the count six here. That refusal is T6's
    // claim and `tests/unit/lib/agent/tools.test.ts` is where it is asserted.
    const reads = engine.statements.filter(
      (text) => !/^(BEGIN READ ONLY|SET LOCAL statement_timeout = \d+|ROLLBACK|DISCARD ALL)$/i.test(text),
    );
    expect(reads).toHaveLength(6);
    expect(new Set(reads).size).toBe(6);
  });
});
