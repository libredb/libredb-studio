import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import {
  AgentComposedSqlError,
  attach,
  type CatalogRows,
  type ComposedKindResolver,
  emptyTable,
  equalsClause,
  type TableIndex,
} from "@libredb/provider-sdk/agent";
import { type ExecuteAnswer, type ExecuteRequest, rowsSource } from "@libredb/provider-sdk/calls";
import { providerError } from "@libredb/provider-sdk/errors";
import { agentEngineDeclarations } from "@/lib/agent/engine-view";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { clearProviderCache } from "@/lib/db/factory";
import { type EngineConnection, forgetServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { committedPackagesWithCode } from "../helpers/committed-package-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { type EditableEngine, kindWordsModel } from "../helpers/package-catalog";
import {
  admitSessionPackages,
  declaredGrammarSha256,
  type SessionPackage,
  setHooks,
} from "../helpers/package-session-fixture";
import { plantedSqlAgent } from "../helpers/planted-sql-agent";
import { removeScratch, scratchDirectory } from "../helpers/provider-artifacts";
import { driveArc, expectTheWholeArc, type Fixture, removeTempDirs, TIME } from "./fixtures/agent-e2e-arc";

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
 * (`tests/isolated/fixtures/agent-e2e-arc.ts`), and this file drives it twice:
 *
 *  - **PostgreSQL is the suite's engine fixture**: `mock.module("pg")` in front of a
 *    stateful in-process server double, so PostgreSQL's provider package
 *    (`packages/provider-postgres`, served with its code since #3177) runs unmodified,
 *    with its `BEGIN READ ONLY` envelope, its extended-protocol statement and its
 *    `ROLLBACK`/`DISCARD ALL`. The run opens the package's read-only sessions as a package
 *    engine's run does in production, so the package is opened under the agent read-only
 *    profile with its role verification, not constructed here with the right-looking
 *    arguments. The test
 *    jobs run no PostgreSQL service; the profile meets a real server only in
 *    `packages/provider-postgres/tests/live/postgres-read-only-live.ts`, which the functional-smoke job runs, and
 *    that is recorded rather than papered over. Be exact about the split: what is REAL on
 *    this side is the PROVIDER and its envelope; the catalog rows, the result rows AND
 *    the `relation "ordrs" does not exist` refusal are all scripted, written to
 *    PostgreSQL's own wording and SQLSTATE.
 *  - **A provider package's SQL engine** is written into a scratch providers directory
 *    and admitted through Studio's own boot admission, and the run reaches it through the
 *    engine's read-only metadata and statement sessions, as a package engine's run does
 *    in production. What is real is Studio's side of the package boundary: admission,
 *    the catalog its record composes, the sessions, the read-only execute and the
 *    composed catalog reads. The package's answers are the plant's, stated below.
 *  - **The model is the ratified provider package** over a scripted transport, as in
 *    the sibling suites: a stubbed model would prove the loop calls what it calls, not
 *    that the transcript it builds is one an SDK will send.
 *
 * No arc here carries a failure text an engine genuinely produced: such an arc needs an
 * engine running in the test process, a core test may open one only where the program
 * does not move it into a package, and none is left. The engine's half of SQLite's real database file arc lives in
 * its provider package (`packages/provider-sqlite/tests/integration/read-only-profile.test.ts`).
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
 * A PostgreSQL server double: enough of one to run the PostgreSQL provider package's
 * read-only profile unmodified, and no more.
 *
 * It is a second, smaller double rather than an import of the one in
 * `packages/provider-postgres/tests/integration/postgres-provider.test.ts`. That one is a security-model
 * simulator — it answers every SELECT with the same configured rows, because its job
 * is to prove what a read-only transaction does and does not stop. This one has to
 * answer three different catalog reads, a wrong identifier and a grouped aggregate
 * differently, which is a different question. It is also declared inside that file's
 * `describe` block, closed over its helpers and not exported, so sharing it would
 * mean refactoring a large reviewed suite for this test's convenience.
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

// ─── the provider package SQL engine ────────────────────────────────────────

/** The package engine's id, a fixture word no engine of Studio's uses. */
const PACKAGE_ENGINE = "acmearcsql";

/** The package's catalog tables, one per catalog read the SQL language composes. */
const PACKAGE_CATALOG = Object.freeze({
  columns: "acme_columns",
  relations: "acme_relations",
  indexes: "acme_indexes",
  statistics: "acme_statistics",
} as const);

/** The kinds the package's catalog capture reads, in the order it reads them: two catalog reads per capture. */
const PACKAGE_CAPTURE_KINDS = Object.freeze(["columns", "indexes"] as const);

/**
 * The package's words for its two relation kinds, as its catalog rows carry them. The view is here for the same reason
 * the PostgreSQL fixture has one: it is the object a kindless inventory hands over under the word table.
 */
const PACKAGE_KIND_WORDS = Object.freeze([
  { word: "table", kind: "table" },
  { word: "view", kind: "view" },
] as const);

/** The package's columns catalog: one row per column, each with the word of its relation's kind. */
const PACKAGE_COLUMN_ROWS: readonly Record<string, unknown>[] = Object.freeze([
  { table_name: "customers", column_name: "id", column_type: "integer", word: "table" },
  { table_name: "customers", column_name: "name", column_type: "text", word: "table" },
  { table_name: "orders", column_name: "id", column_type: "integer", word: "table" },
  { table_name: "orders", column_name: "customer_id", column_type: "integer", word: "table" },
  { table_name: "orders", column_name: "status", column_type: "text", word: "table" },
  { table_name: "orders", column_name: "total_cents", column_type: "integer", word: "table" },
  { table_name: "paid_orders", column_name: "id", column_type: "integer", word: "view" },
  { table_name: "paid_orders", column_name: "status", column_type: "text", word: "view" },
]);

const PACKAGE_INDEX_ROWS: readonly Record<string, unknown>[] = Object.freeze([
  { table_name: "orders", index_name: "orders_status_idx", column_name: "status" },
]);

/** What the repaired statement returns from the package. */
const PACKAGE_STATUS_ROWS: readonly Record<string, unknown>[] = Object.freeze([
  { status: "paid", order_count: 3 },
  { status: "pending", order_count: 1 },
]);

/** The package's own words for a relation that is not there. */
const PACKAGE_FAILURE = "acme: no relation named ordrs";

/** The manifest's edit: an object model of the two relation kinds, and the agent segment with its catalog capture. */
function declarePackage(engine: EditableEngine): void {
  const model = kindWordsModel(PACKAGE_KIND_WORDS) as { objectKinds: Record<string, unknown>[] };
  for (const kind of model.objectKinds) {
    kind.label = kind.id === "view" ? "View" : "Table";
    kind.labelPlural = kind.id === "view" ? "Views" : "Tables";
  }
  (engine as Record<string, unknown>).objects = model;
  engine.agent = plantedSqlAgent(null, "This engine records no per-column statistics.", {
    kinds: [...PACKAGE_CAPTURE_KINDS],
    kindWords: [...PACKAGE_KIND_WORDS],
  });
}

const PACKAGE: SessionPackage = {
  name: "acme-arc-sql",
  engine: PACKAGE_ENGINE,
  honours: ["readOnly"],
  edit: declarePackage,
};

/** A composer of one catalog read: narrows on a table, and refuses a schema selector, since the engine has none. */
function composer(table: string) {
  return (selector: { readonly table?: string; readonly schema?: string }, quoteLiteral: (value: string) => string) => {
    if (selector.schema !== undefined) {
      throw new AgentComposedSqlError("this engine has no schema to select", "SELECTOR_UNSUPPORTED_BY_DIALECT");
    }
    return `SELECT * FROM ${table} WHERE kind = 'object'${equalsClause("table_name", selector.table, "table", quoteLiteral)}`;
  };
}

/** The capture builder: a relation per columns row's table, of the kind its word names, then its indexes. */
function captureBuild(rows: CatalogRows, kindOf: ComposedKindResolver): TableIndex {
  const tables: TableIndex = new Map();
  for (const row of rows.get("columns") ?? []) {
    const name = String(row.table_name);
    const table = tables.get(name) ?? { ...emptyTable(name), kind: kindOf(row.word) };
    table.columns.push({
      name: String(row.column_name),
      type: String(row.column_type),
      nullable: false,
      isPrimary: false,
    });
    tables.set(name, table);
  }
  for (const row of rows.get("indexes") ?? []) {
    attach(tables, String(row.table_name), (table) => {
      table.indexes.push({ name: String(row.index_name), columns: [String(row.column_name)], unique: false });
    });
  }
  return tables;
}

/** Rows as the package's execute answers them: one rows source, in `fields` order. */
function packageAnswer(fields: readonly string[], rows: readonly Record<string, unknown>[]): ExecuteAnswer {
  return {
    results: [
      rowsSource(
        fields.map((name) => ({ name })),
        rows.map((row) => fields.map((field) => row[field])),
      ),
    ],
    warnings: [],
    executionTimeMs: 1,
    pageApplied: false,
  };
}

/** Applies the composed `AND table_name = '<name>'` narrowing, when the read carries one. */
function narrowPackageRows(rows: readonly Record<string, unknown>[], statement: string) {
  const selector = /table_name = '([^']+)'/.exec(statement);
  return selector === null ? rows : rows.filter((row) => row.table_name === selector[1]);
}

/** Every execute request the package received in the current case, in order. */
let packageExecutes: ExecuteRequest[] = [];

/**
 * Sets the package's hooks for one drive, after closing the sessions an earlier drive opened, so the drive opens the
 * package afresh. Its execute answers the columns and index reads, refuses the wrong identifier in the package's own
 * words, answers the grouped read, and refuses any other statement by name as a test defect.
 */
async function installPackageHooks(): Promise<void> {
  await clearProviderCache();
  packageExecutes = [];
  setHooks(PACKAGE_ENGINE, {
    catalogColumns: composer(PACKAGE_CATALOG.columns),
    catalogRelations: composer(PACKAGE_CATALOG.relations),
    catalogIndexes: composer(PACKAGE_CATALOG.indexes),
    catalogStatistics: composer(PACKAGE_CATALOG.statistics),
    declaredSchema: (schema: string) => schema,
    emailShapeTest: (quoted: string, likePattern: string) => `${quoted} LIKE '${likePattern}'`,
    digitRunShapeTest: (quoted: string, runLength: number) => `${quoted} LIKE '%${"_".repeat(runLength)}%'`,
    statisticsBuild: () => new Map(),
    captureBuild,
    open: async () => ({ handle: { session: PACKAGE_ENGINE } }),
    close: async () => undefined,
    health: async () => ({ ok: true }),
    execute: async (_handle: unknown, request: unknown) => {
      const sent = request as ExecuteRequest;
      packageExecutes.push(sent);
      const statement = sent.statement;
      if (statement.includes(PACKAGE_CATALOG.columns)) {
        return packageAnswer(
          ["table_name", "column_name", "column_type", "word"],
          narrowPackageRows(PACKAGE_COLUMN_ROWS, statement),
        );
      }
      if (statement.includes(PACKAGE_CATALOG.indexes)) {
        return packageAnswer(["table_name", "index_name", "column_name"], PACKAGE_INDEX_ROWS);
      }
      if (/\bordrs\b/.test(statement)) throw providerError("query", { message: PACKAGE_FAILURE });
      if (/\bFROM orders\b/i.test(statement)) return packageAnswer(["status", "order_count"], PACKAGE_STATUS_ROWS);
      throw new Error(`the package fixture has no answer for: ${statement}`);
    },
  } as never);
}

// ─── the run ────────────────────────────────────────────────────────────────

let providers = "";

// The package is admitted once, beside PostgreSQL's committed provider package with its code, whose driver is the
// double above: the loader's registry keeps every package a process admitted, and this file runs in its own process.
// The planted package's register row grants it the SQL language, agent execution and `ownWords: "scrubbed"`, without
// which the package's own failure words would reach the model only as Studio's sentence that the server's log holds
// them (src/lib/api/package-errors.ts), and the repair would have no engine words to read.
beforeAll(async () => {
  providers = scratchDirectory("studio-e2e-package-");
  await admitSessionPackages(
    providers,
    [PACKAGE],
    {
      [PACKAGE_ENGINE]: {
        deniedFileAccessRefusal: null,
        statementLanguage: "sql",
        grammarSha256: declaredGrammarSha256(PACKAGE),
        agentExecution: true,
        readRootsRequired: false,
        ownWords: "scrubbed",
      },
    },
    await committedPackagesWithCode("provider-postgres"),
  );
});

afterAll(() => {
  forgetServerCatalog();
  removeScratch(providers);
});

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
    const connection = {
      id: "conn_pg_e2e",
      name: "Orders (PostgreSQL)",
      type: "postgres",
      host: "localhost",
      port: 5432,
      database: "orders",
      user: "agent",
      password: "secret",
      createdAt: TIME,
    } as EngineConnection;
    // PostgreSQL is served from its provider package (#3177): its record and its declared facts are read as a drive
    // reads a package engine's, and the run opens the package's own sessions over the double.
    const record = servedEngineRecord("postgres");
    const { capabilities, labels } = await agentEngineDeclarations(record, connection, {});
    return {
      connection,
      capabilities,
      labels,
      arm: { kind: "package", engine: record },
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

describe("the whole investigation, against a provider package's SQL engine", () => {
  let fixture: Fixture | undefined;

  beforeAll(async () => {
    const record = servedEngineRecord(PACKAGE_ENGINE);
    const connection: EngineConnection = {
      id: "conn_package_e2e",
      name: "Orders (provider package)",
      type: PACKAGE_ENGINE,
      createdAt: TIME,
    };
    // Read as a drive reads a package engine's facts: from its declared object model, not by hand.
    const { capabilities, labels } = await agentEngineDeclarations(record, connection, {});
    fixture = {
      connection,
      capabilities,
      labels,
      arm: { kind: "package", engine: record },
      failingSql: "SELECT status, COUNT(*) AS order_count FROM ordrs GROUP BY status ORDER BY status",
      repairedSql: "SELECT status, COUNT(*) AS order_count FROM orders GROUP BY status ORDER BY status",
    };
  });

  function packageFixture(): Fixture {
    if (fixture === undefined) throw new Error("the package engine is not admitted: its beforeAll did not run");
    return fixture;
  }

  test("drafts, fails on a wrong identifier, repairs from the catalog, and reports with evidence", async () => {
    await installPackageHooks();
    const arc = await driveArc(packageFixture());

    expectTheWholeArc(arc, {
      failureText: PACKAGE_FAILURE,
      columnNames: ["status", "order_count"],
      rowCount: 2,
      rowValue: "paid",
      // The package's catalog read is a column inventory, one row per column, so a column
      // of the table the selector narrowed to is what the model sees.
      catalogText: "customer_id",
      // One row per column of `orders`: the selector narrowed the read to that table.
      catalogRowCount: PACKAGE_COLUMN_ROWS.filter((row) => row.table_name === "orders").length,
      rows: PACKAGE_STATUS_ROWS,
      // Read out of the package's catalog rows: each row's word, mapped onto the kinds its
      // object model declares.
      groundedAs: [
        ["customers", "table"],
        ["orders", "table"],
        ["paid_orders", "view"],
      ],
    });
    // Every statement reached the package as a read-only execute, within the run's read budget.
    const { maxResultRows, maxResultBytes } = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets;
    expect(packageExecutes.map((request) => request.readOnly?.budget)).toEqual(
      packageExecutes.map(() => ({ maxRows: maxResultRows, maxBytes: maxResultBytes })),
    );
  });

  test("every statement of the package run reached its read-only statement session once", async () => {
    await installPackageHooks();
    await driveArc(packageFixture());

    // The capture's catalog reads, one per kind it reads, then the model's three calls, the
    // first of which failed at the package: each one execute, and each one read-only.
    expect(packageExecutes).toHaveLength(PACKAGE_CAPTURE_KINDS.length + 3);
    expect(packageExecutes.every((request) => request.readOnly !== undefined)).toBe(true);
    // Every one is a DISTINCT statement: nothing was sent twice, the failed one included.
    expect(new Set(packageExecutes.map((request) => request.statement)).size).toBe(packageExecutes.length);
  });
});
