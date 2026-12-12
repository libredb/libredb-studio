import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type ExecuteAnswer, type ExecuteRequest, rowsSource } from "@libredb/provider-sdk/calls";
import { composeCatalogRead } from "@/lib/agent/composed-sql";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import {
  AGENT_STATISTICS_PACK_MAX_CHARS,
  type AgentSchemaStatistics,
  type AgentStatisticsUnavailableCode,
  packSchemaStatistics,
  readSchemaStatistics,
} from "@/lib/agent/schema-stats";
import { readStatisticsForGrounding } from "@/lib/agent/tools";
import type { AgentInventory, AgentInventoryObject } from "@/lib/agent/types";
import { UNTRUSTED_CONTENT_BEGIN, UNTRUSTED_CONTENT_END } from "@/lib/agent/untrusted-content";
import { QueryError } from "@/lib/db/errors";
import type { QueryResult } from "@/lib/types";
import { createHostCore, type HostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, hostCore, installHostCore } from "@/lib/provider-host/instance";
import { withCatalog } from "../../../helpers/package-catalog";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";
import {
  packageEngineRun,
  plantedAnswer,
  plantedOverlayRun,
  type PlantedSqlOverlay,
  plantedSqlOverlay,
} from "../../../helpers/planted-sql-overlay";
import { frozenClock, type Harness, harness, result } from "../../../helpers/schema-stats-harness";
import {
  servingCommittedPackages,
  servingCommittedPackagesWithFunctions,
  withCatalogInPlaceOf,
} from "../../../helpers/committed-package-catalog";
import type { AgentRunMode } from "@/lib/agent/types";
import {
  forgetServerCatalog,
  installServerCatalog,
  type ServerCatalog,
  serverCatalogInstalled,
} from "@/lib/db/server-catalog";

// The agent's statements run through the host core's read-only execute, and plan mode's statistics read through its
// console execute, so this file installs one for its runs.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

/**
 * The run's estimated statistics: reading them, and saying honestly what they are
 * (the plan-mode grounding design of 2026-08-15, work item 2).
 *
 * Three properties carry this module and each is asserted rather than described:
 *
 *  1. **Every read goes through the same audited catalog path as the inventory.**
 *     The harness is the spy pair the snapshot suite uses, so a statement that
 *     skipped the pipeline would show up here as a call this suite did not expect.
 *  2. **Absence is modelled, never defaulted.** A table the engine holds no
 *     statistics for is LISTED as having none. The whole point of the design item is
 *     that a model must not read silence as "empty table", so the tests below assert
 *     on the presence of the absent table's own line.
 *  3. **Nothing is stated more precisely than the engine stated it.** Every number
 *     reaches the model labelled an estimate, a `n_distinct` ratio is converted and
 *     labelled derived, and PostgreSQL's two "I do not know" spellings — `reltuples`
 *     of -1 and `n_distinct` of 0 — become absence rather than a number.
 */

/** What a PostgreSQL server answers the composed statistics read. */
const PG_STATISTICS = [
  {
    table_schema: "public",
    table_name: "orders",
    estimated_rows: 1000,
    column_name: "id",
    n_distinct: -1,
    null_frac: 0,
  },
  {
    table_schema: "public",
    table_name: "orders",
    estimated_rows: 1000,
    column_name: "status",
    n_distinct: 4,
    null_frac: 0.25,
  },
  // Never analysed: `pg_stats` has no row for it, so the LEFT JOIN carries the row
  // estimate with every statistics column NULL. -1 is PostgreSQL 14+'s "never
  // counted", which is not a row count of minus one and is not zero either.
  {
    table_schema: "public",
    table_name: "audit_log",
    estimated_rows: -1,
    column_name: null,
    n_distinct: null,
    null_frac: null,
  },
];

const answerPostgres = async (): Promise<QueryResult> => result(PG_STATISTICS);

/** The inventory the statistics are packed against. Order is the inventory's own. */
const TABLE_OBJECTS: readonly AgentInventoryObject[] = [
  {
    name: "public.orders",
    columns: [
      { name: "id", type: "integer", nullable: false, isPrimary: true },
      { name: "status", type: "text", nullable: true, isPrimary: false },
    ],
    indexes: [],
    foreignKeys: [],
  },
  {
    name: "public.audit_log",
    columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
    indexes: [],
    foreignKeys: [],
  },
  // In the inventory and absent from the reading altogether — the other shape
  // absence takes, and the one a naive packing would simply not print.
  {
    name: "public.staging",
    columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
    indexes: [],
    foreignKeys: [],
  },
];

/** The same inventory, with the kinds a PostgreSQL capture really carries. */
const TABLES: AgentInventory = {
  objects: TABLE_OBJECTS.map((object) => ({ ...object, kind: "table" })),
  kinds: [
    { id: "table", role: "relation", label: "Table", labelPlural: "Tables" },
    { id: "function", role: "routine", label: "Function", labelPlural: "Functions" },
  ],
};

/** How a planted package engine's statistics read answers: its session's execute, its rows, and the run's deadline. */
interface PlantedReadOptions {
  readonly answer?: (request: ExecuteRequest) => Promise<ExecuteAnswer>;
  readonly estimates?: number;
  /** The estimates read's rows, each a table name and its estimate, in place of the plant's own. */
  readonly estimateRows?: readonly (readonly unknown[])[];
  readonly deadline?: AgentRunDeadline;
}

/** The answer `options` give `request` on `planted`'s engine: its own rows for the estimates read, else the plant's. */
function plantedReadAnswer(planted: PlantedSqlOverlay, options: PlantedReadOptions) {
  const { estimateRows } = options;
  if (options.answer !== undefined) return options.answer;
  if (estimateRows === undefined) return undefined;
  return async (request: ExecuteRequest): Promise<ExecuteAnswer> =>
    request.statement === planted.probe
      ? plantedAnswer(planted, request, 1)
      : {
          results: [
            rowsSource(
              [
                { name: "table_name", type: "text" },
                { name: "estimated_rows", type: "int8" },
              ],
              Array.from(estimateRows, (row) => Array.from(row)),
            ),
          ],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
        };
}

/** A plan run's statistics read on a planted package engine, which grounds under the operations profile. */
async function plantedRead(options: PlantedReadOptions): Promise<AgentSchemaStatistics> {
  const planted = plantedSqlOverlay();
  return withCatalog(planted.catalog, async () => {
    const answer = plantedReadAnswer(planted, options);
    const run = plantedOverlayRun(planted, {
      ...(answer === undefined ? {} : { answer }),
      ...(options.estimates === undefined ? {} : { estimates: options.estimates }),
    });
    const context = options.deadline === undefined ? run.context : { ...run.context, deadline: options.deadline };
    return readSchemaStatistics(context);
  });
}

/** One statement of a plan run's statistics read on a planted package engine. */
async function plantedGrounding(statement: "availability" | "estimates", options: PlantedReadOptions) {
  const planted = plantedSqlOverlay();
  return withCatalog(planted.catalog, async () => {
    const answer = plantedReadAnswer(planted, options);
    const run = plantedOverlayRun(planted, answer === undefined ? {} : { answer });
    const context = options.deadline === undefined ? run.context : { ...run.context, deadline: options.deadline };
    return readStatisticsForGrounding(context, statement);
  });
}

/**
 * A plan run's statistics read on PostgreSQL, served from its provider package (#3177) with its function table, so its
 * overlay's composer and statistics builder are the package's own: its session's execute answers each statement with
 * what `answer` answers for it, as a server would, and records the statement. The read runs with the catalog installed.
 */
interface ServedHarness {
  readonly catalog: ServerCatalog;
  readonly context: Harness["context"];
  readonly artifacts: Harness["artifacts"];
  readonly statements: () => string[];
}

let SERVED_POSTGRES: ServerCatalog;
beforeAll(async () => {
  SERVED_POSTGRES = await servingCommittedPackagesWithFunctions("provider-postgres");
});

function servedPostgres(answer: (sql: string) => Promise<QueryResult>, mode: AgentRunMode = "planning"): ServedHarness {
  const catalog = SERVED_POSTGRES;
  const record = catalog.engines.get("postgres");
  if (record === undefined) throw new Error("the catalog serving PostgreSQL's package holds no record of postgres");
  const run = packageEngineRun(record, {
    mode,
    ...(mode === "agent" ? { statementLanguage: "sql" } : {}),
    answer: async (request) => {
      const read = await answer(request.statement);
      return {
        results: [
          rowsSource(
            read.fields.map((name) => ({ name, type: "text" })),
            read.rows.map((row) => read.fields.map((field) => row[field])),
          ),
        ],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
      };
    },
  });
  return {
    catalog,
    context: run.context,
    artifacts: run.context.artifacts,
    statements: () => run.requests.map((request) => request.statement),
  };
}

async function readOf(h: Pick<Harness, "context"> | ServedHarness): Promise<AgentSchemaStatistics> {
  // A served run's read installs its catalog, unless a describe that packs its reading installed it for every case.
  return "catalog" in h && !serverCatalogInstalled()
    ? withCatalog(h.catalog, () => readSchemaStatistics(h.context))
    : readSchemaStatistics(h.context);
}

describe("readSchemaStatistics — PostgreSQL", () => {
  test("sends exactly one statement, the server-composed statistics read", async () => {
    const h = servedPostgres(answerPostgres);

    await readOf(h);

    // One and only one: PostgreSQL needs no availability probe, because absence
    // there is per-table and already expressed as NULL statistics columns.
    expect(h.statements()).toHaveLength(1);
    expect(h.statements()[0]).toContain("pg_stats");
    expect(h.statements()[0]).toContain("reltuples");
  });

  test("keys the estimates by the qualified name the inventory uses", async () => {
    const statistics = await readOf(servedPostgres(answerPostgres));

    if (statistics.kind !== "read") throw new Error(`expected a reading, got ${statistics.reasonCode}`);
    expect([...statistics.byTable.keys()].sort()).toEqual(["public.audit_log", "public.orders"]);
    expect(statistics.byTable.get("public.orders")?.estimatedRows).toBe(1000);
  });

  test("reltuples of -1 is the engine saying it has never counted, so it is absence and not a count", async () => {
    const statistics = await readOf(servedPostgres(answerPostgres));

    if (statistics.kind !== "read") throw new Error("expected a reading");
    expect(statistics.byTable.get("public.audit_log")?.estimatedRows).toBeNull();
    // And the table is still present: an unanalysed table must be listable AS
    // unanalysed, which is impossible if the reading drops it.
    expect(statistics.byTable.has("public.audit_log")).toBe(true);
  });

  test("carries n_distinct and null_frac per column, raw, and keeps the ratio's sign", async () => {
    const statistics = await readOf(servedPostgres(answerPostgres));

    if (statistics.kind !== "read") throw new Error("expected a reading");
    expect(statistics.byTable.get("public.orders")?.columns).toEqual([
      { column: "id", distinct: -1, nullFraction: 0 },
      { column: "status", distinct: 4, nullFraction: 0.25 },
    ]);
    // A row with no `pg_stats` match carries no column at all, rather than a column
    // named "" with nothing known about it.
    expect(statistics.byTable.get("public.audit_log")?.columns).toEqual([]);
  });

  test("n_distinct of 0 is PostgreSQL's unknown, and is read as unknown rather than as no distinct values", async () => {
    const h = servedPostgres(async () =>
      result([
        { table_schema: "public", table_name: "t", estimated_rows: 5, column_name: "c", n_distinct: 0, null_frac: 0 },
      ]),
    );

    const statistics = await readOf(h);

    if (statistics.kind !== "read") throw new Error("expected a reading");
    expect(statistics.byTable.get("public.t")?.columns[0]).toEqual({ column: "c", distinct: null, nullFraction: 0 });
  });

  test("numbers an engine returned as text are read as numbers, and unreadable ones as absent", async () => {
    const h = servedPostgres(async () =>
      result([
        {
          table_schema: "public",
          table_name: "t",
          estimated_rows: "1200",
          column_name: "c",
          n_distinct: "-0.5",
          null_frac: "not a number",
        },
      ]),
    );

    const statistics = await readOf(h);

    if (statistics.kind !== "read") throw new Error("expected a reading");
    expect(statistics.byTable.get("public.t")?.estimatedRows).toBe(1200);
    expect(statistics.byTable.get("public.t")?.columns[0]).toEqual({
      column: "c",
      distinct: -0.5,
      nullFraction: null,
    });
  });

  test("a refused read leaves the run without statistics, and says which", async () => {
    const h = servedPostgres(async () => {
      throw new QueryError("permission denied for relation pg_statistic", "postgres");
    });

    const statistics = await readOf(h);

    expect(statistics).toEqual({ kind: "unavailable", reasonCode: "STATISTICS_READ_REFUSED" });
  });

  test("a reading whose rows the run no longer holds is not reconstructed from the model text", async () => {
    const h = servedPostgres(answerPostgres);
    const original = h.artifacts.put.bind(h.artifacts);
    h.artifacts.put = ((artifact: Parameters<typeof original>[0], nowMs: number) => {
      original(artifact, nowMs);
      h.artifacts.releaseRun(h.context.runId);
    }) as typeof original;

    const statistics = await readOf(h);

    expect(statistics).toEqual({ kind: "unavailable", reasonCode: "STATISTICS_RESULT_UNAVAILABLE" });
  });
});

/**
 * A dialect that states a statistics availability probe (a provider package's, here a planted one whose probe and
 * answers the test states): the probe is sent first, and only what it answers decides whether the read is sent.
 */
describe("readSchemaStatistics: a dialect's availability probe", () => {
  /** What the planted session answers its probe with: no row, as a database whose statistics table is absent. */
  const probeAnswersNoRow =
    (planted: PlantedSqlOverlay) =>
    async (request: ExecuteRequest): Promise<ExecuteAnswer> =>
      request.statement === planted.probe
        ? {
            results: [rowsSource([{ name: "name", type: "text" }], [])],
            warnings: [],
            executionTimeMs: 1,
            pageApplied: false,
          }
        : plantedAnswer(planted, request, 1);

  test("a dialect's probe that answers no row is reported as having no statistics, not as a failure", async () => {
    const planted = plantedSqlOverlay();
    await withCatalog(planted.catalog, async () => {
      const run = plantedOverlayRun(planted, { answer: probeAnswersNoRow(planted) });

      const statistics = await readOf(run);

      expect(statistics).toEqual({ kind: "unavailable", reasonCode: "STATISTICS_NEVER_COLLECTED" });
      // And the read that would have failed to PREPARE was never sent: this is the
      // whole reason the probe is a separate statement.
      expect(run.requests.map((request) => request.statement)).toEqual([String(planted.probe)]);
    });
  });

  test("a refused probe is a refusal, not an absence: the two are different facts", async () => {
    const planted = plantedSqlOverlay();
    await withCatalog(planted.catalog, async () => {
      const run = plantedOverlayRun(planted, {
        answer: async () => {
          throw new QueryError("database is locked");
        },
      });

      expect(await readOf(run)).toEqual({ kind: "unavailable", reasonCode: "STATISTICS_READ_REFUSED" });
      expect(run.requests.map((request) => request.statement)).toEqual([String(planted.probe)]);
    });
  });

  test("a probe whose rows the run no longer holds is not read as an absent statistics table", async () => {
    const planted = plantedSqlOverlay();
    await withCatalog(planted.catalog, async () => {
      const run = plantedOverlayRun(planted);
      const artifacts = run.context.artifacts;
      const original = artifacts.put.bind(artifacts);
      artifacts.put = ((artifact: Parameters<typeof original>[0], nowMs: number) => {
        original(artifact, nowMs);
        artifacts.releaseRun(run.context.runId);
      }) as typeof original;

      expect(await readOf(run)).toEqual({ kind: "unavailable", reasonCode: "STATISTICS_RESULT_UNAVAILABLE" });
      expect(run.requests.map((request) => request.statement)).toEqual([String(planted.probe)]);
    });
  });
});

describe("readSchemaStatistics: the profile it reads under", () => {
  /**
   * A plan run reads its statistics under the profile its inventory was read under. On an engine whose inventory comes
   * from its provider, that is the operations profile, and the read-only profile is never acquired: acquiring it runs
   * the engine's own read-only open, which refuses a login that can write and may run a write probe to find out. No
   * engine Studio bundles reads its statistics there since SQL Server moved into its provider package, so the engine
   * of these cases is a planted package engine (tests/helpers/planted-sql-overlay.ts).
   */
  test("a package engine in agent mode grounds under its execution profile, so its statistics do too", async () => {
    const planted = plantedSqlOverlay();
    await withCatalog(planted.catalog, async () => {
      const run = plantedOverlayRun(planted, { mode: "agent", statementLanguage: "sql" });

      expect((await readOf(run)).kind).toBe("read");
      expect(run.opened.composedStatements).toBe(0);
      expect(run.opened.readOnlyStatements).toBeGreaterThan(0);
    });
  });

  // A legacy engine that reads its composed catalog under the read-only profile was PostgreSQL: it moved into its
  // provider package (#3177), whose runs read it on package sessions, and no legacy engine free to stand in composes a
  // statistics read.

  test("a read that fails under the operations profile is a refused read, said as one", async () => {
    expect(
      await plantedRead({
        answer: async () => {
          throw new QueryError("The SELECT permission was denied on the object 'statistics'", "postgres");
        },
      }),
    ).toEqual({ kind: "unavailable", reasonCode: "STATISTICS_READ_REFUSED" });
  });

  test("a driver failure that is no database error is still a refused read rather than a crash", async () => {
    expect(
      await plantedRead({
        answer: async () => {
          throw new TypeError("the driver could not read the answer");
        },
      }),
    ).toEqual({ kind: "unavailable", reasonCode: "STATISTICS_READ_REFUSED" });
  });

  test("more rows than the run's budget is refused, never cut, as the read-only path refuses it", async () => {
    const estimates = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets.maxResultRows + 1;

    expect(await plantedRead({ estimates })).toEqual({ kind: "unavailable", reasonCode: "STATISTICS_READ_REFUSED" });
  });

  test("more bytes than the run's budget is refused as well", async () => {
    const wide = "x".repeat(AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets.maxResultBytes);

    expect(await plantedRead({ estimateRows: [[wide, BigInt(1)]] })).toEqual({
      kind: "unavailable",
      reasonCode: "STATISTICS_READ_REFUSED",
    });
  });

  test("a read that outlasts the time the call was granted is refused, and the run stops waiting for it", async () => {
    // 250ms is `AGENT_MINIMUM_CALL_MS`, the smallest call this deadline will admit, so the granted timeout is the
    // whole of what the run has left.
    expect(
      await plantedRead({
        answer: () => new Promise<ExecuteAnswer>(() => {}),
        deadline: new AgentRunDeadline(250, frozenClock),
      }),
    ).toEqual({ kind: "unavailable", reasonCode: "STATISTICS_READ_REFUSED" });
  });

  test("a read refused at the time it was granted counts against the run's concurrency until its provider call settles, and the run's next call waits for it", async () => {
    let settle: () => void = () => {};
    const late = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const planted = plantedSqlOverlay();
    await withCatalog(planted.catalog, async () => {
      let first = true;
      const run = plantedOverlayRun(planted, {
        answer: async (request) => {
          if (first) {
            first = false;
            await late;
          }
          return plantedAnswer(planted, request, 1);
        },
      });
      const context = { ...run.context, deadline: new AgentRunDeadline(250, frozenClock) };

      const probe = await readStatisticsForGrounding(context, "availability");
      expect(probe.kind).toBe("refused");
      expect(context.tracker.usage(context.runId)).toMatchObject({ activeExecutions: 1, executedStatements: 1 });

      // maxConcurrentExecutions is 1 and the probe's session call is still running, so the next read waits for it.
      const next = readStatisticsForGrounding(context, "estimates");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(run.requests).toHaveLength(1);

      settle();
      expect(await next).toMatchObject({ kind: "completed" });
      expect(run.requests).toHaveLength(2);
      expect(context.tracker.usage(context.runId)).toMatchObject({ activeExecutions: 0, executedStatements: 2 });
    });
  });
});

/**
 * Runs `body` with a core that counts every execute call around the real one installed, then puts the real one back.
 */
async function withExecuteCalls<T>(body: (calls: () => number) => Promise<T>): Promise<T> {
  const real = hostCore();
  let calls = 0;
  const counting: HostCore = {
    ...real,
    executeCall: (...args) => {
      calls += 1;
      return real.executeCall(...args);
    },
  };
  forgetHostCore();
  installHostCore(counting, "test");
  try {
    return await body(() => calls);
  } finally {
    forgetHostCore();
    installHostCore(real, "test");
  }
}

describe("the operations-profile statistics read on the host core", () => {
  test("the operations-profile statistics read runs through the host core's console execute on a composed statement session, its statement exactly as composed", async () => {
    const planted = plantedSqlOverlay();
    await withCatalog(planted.catalog, async () => {
      const packaged = plantedOverlayRun(planted);

      const { read, executes } = await withExecuteCalls(async (calls) => {
        const read = await readOf(packaged);
        return { read, executes: calls() };
      });

      expect(read.kind).toBe("read");
      expect(packaged.opened.composedStatements).toBe(2);
      expect(packaged.requests).toEqual([
        { statement: String(planted.probe), page: { unlimited: true } },
        { statement: composeCatalogRead(planted.id, { kind: "statistics" }), page: { unlimited: true } },
      ]);
      expect(executes).toBe(2);
    });
  });

  test("a statistics reading past the byte budget in UTF-8 bytes is refused, though its text is shorter than the budget", async () => {
    const { maxResultBytes } = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets;
    // Each name is CJK text: one UTF-16 code unit and three UTF-8 bytes per character.
    const rows = Array.from({ length: 100 }, (_, i): unknown[] => [`${i}${"表".repeat(1_000)}`, BigInt(i)]);
    expect(JSON.stringify(rows.map(([name]) => ({ table_name: name, estimated_rows: 0 }))).length).toBeLessThan(
      maxResultBytes,
    );

    const outcome = await plantedGrounding("estimates", { estimateRows: rows });

    if (outcome.kind !== "refused") throw new Error(`expected a refusal, got ${outcome.kind}`);
    expect(outcome.refusal).toMatchObject({ class: "reading-refused", reasonCode: "READING_OVER_BUDGET" });
  });

  test("a bigint cell in a statistics reading is measured as its decimal text", async () => {
    const outcome = await plantedGrounding("estimates", { estimateRows: [["orders", BigInt("9007199254740993")]] });

    expect(outcome.kind).toBe("completed");
  });
});

describe("readStatisticsForGrounding", () => {
  test("a probe asked of a dialect that has none is the server's own defect, and nothing is acquired", async () => {
    const planted = plantedSqlOverlay({ probe: null });
    await withCatalog(planted.catalog, async () => {
      const run = plantedOverlayRun(planted);

      await expect(readStatisticsForGrounding(run.context, "availability")).rejects.toThrow(
        `agent tool layer: ${planted.id} has no statistics availability probe to send`,
      );
      expect(run.opened).toEqual({ metadataTree: 0, monitoring: 0, readOnlyStatements: 0, composedStatements: 0 });
    });
  });

  test("the operations-profile read carries the same label as the read-only one, so the model reads it the same way", async () => {
    const labelOf = async (h: Pick<Harness, "context">): Promise<string | undefined> => {
      const outcome = await readStatisticsForGrounding(h.context, "estimates");
      if (outcome.kind !== "completed") throw new Error(`expected a completed read, got ${outcome.kind}`);
      return /CONTENT: (.+), \d+ row\(s\); relayed by /.exec(outcome.modelText)?.[1];
    };
    const planted = plantedSqlOverlay();
    await withCatalog(planted.catalog, async () => {
      const operations = plantedOverlayRun(planted);
      const readOnly = plantedOverlayRun(planted, { mode: "agent", statementLanguage: "sql" });

      const operationsLabel = await labelOf(operations);

      expect(operations.opened.composedStatements).toBe(1);
      expect(readOnly.opened.readOnlyStatements).toBe(0);
      expect(operationsLabel).toBe("estimated statistics inventory");
      expect(operationsLabel).toBe(await labelOf(readOnly));
      expect(readOnly.opened).toMatchObject({ readOnlyStatements: 1, composedStatements: 0 });
    });
  });

  test("the operations-profile availability probe carries the same label as the read-only one", async () => {
    const labelOf = async (h: Pick<Harness, "context">): Promise<string | undefined> => {
      const outcome = await readStatisticsForGrounding(h.context, "availability");
      if (outcome.kind !== "completed") throw new Error(`expected a completed read, got ${outcome.kind}`);
      return /CONTENT: (.+), \d+ row\(s\); relayed by /.exec(outcome.modelText)?.[1];
    };
    const planted = plantedSqlOverlay();
    await withCatalog(planted.catalog, async () => {
      const operations = plantedOverlayRun(planted);
      const readOnly = plantedOverlayRun(planted, { mode: "agent", statementLanguage: "sql" });

      const operationsLabel = await labelOf(operations);

      expect(operations.opened.composedStatements).toBe(1);
      expect(operations.requests).toEqual([{ statement: String(planted.probe), page: { unlimited: true } }]);
      expect(operationsLabel).toBe("statistics availability");
      expect(operationsLabel).toBe(await labelOf(readOnly));
      expect(readOnly.opened).toMatchObject({ readOnlyStatements: 1, composedStatements: 0 });
      expect(readOnly.requests[0]?.readOnly).toBeDefined();
    });
  });
});

describe("the statistics read's own time limit", () => {
  test("the statistics read that outlasts its time is recorded as Studio's refusal", async () => {
    // A run with 300ms left grants the read 300ms; the double never answers.
    const outcome = await plantedGrounding("estimates", {
      answer: () => new Promise<ExecuteAnswer>(() => {}),
      deadline: new AgentRunDeadline(300, frozenClock),
    });

    if (outcome.kind !== "refused" || outcome.refusal.class !== "database-error") {
      throw new Error(`expected a database error, got ${JSON.stringify(outcome)}`);
    }
    expect(outcome.refusal.message).toBe("the statistics read did not answer in time");
    expect(outcome.refusal.refusedBy).toBe("studio");
    expect(outcome.modelText).not.toContain(UNTRUSTED_CONTENT_BEGIN);
  });
});

describe("readSchemaStatistics — what it will not do", () => {
  test("an engine with no verified statistics composition is refused, and no statement is sent", async () => {
    // A planted SQL package engine with no dialect: LibreDB's legacy engine was this subject until its move (#3182).
    const planted = plantedSqlEngine();
    await withCatalog(planted.server, async () => {
      const h = harness(planted.record.id);

      expect(await readOf(h)).toEqual({ kind: "unavailable", reasonCode: "DIALECT_HAS_NO_STATISTICS" });
    });
  });

  // LibreDB is not composed for at all, and arrives at the same answer before a statement is sent, on the record its
  // provider package serves since #3182. Db2 and DuckDB are served by their provider packages now.
  test.each(["libredb"] as const)("%s has no statistics this run reads, and no statement is sent", async (type) => {
    await withCatalog(servingCommittedPackages("provider-libredb"), async () => {
      const h = harness(type);

      expect(await readOf(h)).toEqual({ kind: "unavailable", reasonCode: "DIALECT_HAS_NO_STATISTICS" });
    });
  });

  test("it is the SERVER's grounding read, so it works in planning mode — where the MODEL still has no tools", async () => {
    // The mode gate in `tools.ts` refuses a model-driven call outside agent mode.
    // This read is not one: it is the server establishing the run's context before
    // the first turn, exactly as it does in agent mode.
    const planning = await readOf(servedPostgres(answerPostgres, "planning"));
    const agent = await readOf(servedPostgres(answerPostgres, "agent"));

    expect(planning.kind).toBe("read");
    expect(agent.kind).toBe("read");
  });
});

// ============================================================================
// Packing
// ============================================================================

async function statisticsOf(h: Harness | ServedHarness): Promise<AgentSchemaStatistics> {
  return readOf(h);
}

describe("packSchemaStatistics", () => {
  // The pack names the provider that relayed the reading from its served record, so PostgreSQL's catalog is installed
  // for every case here; a planted engine's case reads in its place.
  beforeAll(() => installServerCatalog(SERVED_POSTGRES));
  afterAll(forgetServerCatalog);

  test("the statistics block is fenced naming the provider of the connection that read them", async () => {
    const statistics = await statisticsOf(servedPostgres(answerPostgres));

    const packed = packSchemaStatistics(TABLES, statistics);

    expect(packed).toContain(
      // The package's version is the one the test catalog admits it under (tests/helpers/package-catalog.ts).
      "[UNTRUSTED DATABASE CONTENT: estimated table statistics; relayed by the PostgreSQL provider, from the provider package @libredb/provider-postgres 1.0.0; operation agent/schema-stats; reference postgres engine estimates]",
    );
  });

  test("lists a table the engine holds no statistics for AS holding none", async () => {
    const statistics = await statisticsOf(servedPostgres(answerPostgres));

    const packed = packSchemaStatistics(TABLES, statistics);

    // The design's emphatic requirement: silence must not be readable as zero. So
    // both shapes of absence are named, with what is not known about them.
    expect(packed).toContain("public.audit_log: no row estimate recorded; its size is unknown");
    expect(packed).toContain("public.staging: no statistics recorded for this table; its size is unknown");
    expect(packed).not.toContain("roughly 0 row(s)");
  });

  test("labels every number an estimate, and says so in the server's own voice as well", async () => {
    const statistics = await statisticsOf(servedPostgres(answerPostgres));

    const packed = packSchemaStatistics(TABLES, statistics);

    expect(packed).toContain("roughly 1000 row(s), estimated");
    expect(packed).toContain("4 distinct value(s), estimated");
    expect(packed).toContain("25.0% null, estimated");
    // The preface is the SERVER speaking, so it sits ahead of the fence.
    expect(packed.indexOf("never an exact count")).toBeLessThan(packed.indexOf(UNTRUSTED_CONTENT_BEGIN));
    expect(packed).toContain("is not an empty table");
  });

  test("converts a negative n_distinct, and says the number is derived rather than reported", async () => {
    const statistics = await statisticsOf(servedPostgres(answerPostgres));

    const packed = packSchemaStatistics(TABLES, statistics);

    // -1 is "distinct in every row": 1000 rows means about 1000 distinct values,
    // and the model must be able to tell that from a number the engine stated.
    expect(packed).toContain("id: about 1000 distinct value(s), derived");
  });

  test("a ratio with no row estimate to apply it to stays a ratio, and is not invented into a count", async () => {
    const h = servedPostgres(async () =>
      result([
        {
          table_schema: "public",
          table_name: "orders",
          estimated_rows: -1,
          column_name: "id",
          n_distinct: -0.5,
          null_frac: null,
        },
      ]),
    );

    const packed = packSchemaStatistics(TABLES, await readOf(h));

    expect(packed).toContain("id: about 50.0% of the row count distinct");
    expect(packed).toContain("which this engine has not estimated");
  });

  test("names the engine's own limits where they are absolute, rather than leaving a gap to be guessed at", async () => {
    const planted = plantedSqlOverlay();
    await withCatalogInPlaceOf(
      () => SERVED_POSTGRES,
      planted.catalog,
      async () => {
        const statistics = await readOf(plantedOverlayRun(planted));

        const packed = packSchemaStatistics(
          { objects: [{ name: "orders", columns: [], indexes: [], foreignKeys: [] }] },
          statistics,
        );

        expect(packed).toContain("orders: roughly 42 row(s), estimated");
        expect(packed).toContain(planted.limitNote);
      },
    );
  });

  test("database-derived text is fenced, because a table name is writable by whoever can write to the database", async () => {
    const statistics = await statisticsOf(servedPostgres(answerPostgres));

    const packed = packSchemaStatistics(TABLES, statistics);

    expect(packed).toContain(UNTRUSTED_CONTENT_BEGIN);
    expect(packed).toContain(UNTRUSTED_CONTENT_END);
  });

  test("statistics that could not be read leave the model told that no size is known, not that sizes are small", async () => {
    const packed = packSchemaStatistics(TABLES, { kind: "unavailable", reasonCode: "STATISTICS_NEVER_COLLECTED" });

    expect(packed).toContain("has never been analysed");
    expect(packed).toContain("treat every table's size as unknown");
    // Nothing database-derived is in it, so there is nothing for a fence to mark.
    expect(packed).not.toContain(UNTRUSTED_CONTENT_BEGIN);
  });

  test("each reason for having no statistics is said in its own words", async () => {
    const codes: readonly AgentStatisticsUnavailableCode[] = [
      "DIALECT_HAS_NO_STATISTICS",
      "STATISTICS_READ_REFUSED",
      "STATISTICS_RESULT_UNAVAILABLE",
      "ENGINE_NOT_REVIEWED",
    ];
    const reasons = codes
      .map((reasonCode) => packSchemaStatistics(TABLES, { kind: "unavailable", reasonCode }))
      .map((text) => text.split("\n")[0] ?? "");

    expect(new Set(reasons).size).toBe(4);
    expect(reasons[0]).toContain("does not hold");
    expect(reasons[3]).toBe(
      "No estimated table statistics are available to this run: Studio has not reviewed this engine for agent statements, so no statistics read was sent to it.",
    );
  });

  /*
    The inventory carries the engine's functions and sequences too (#789), and this pack
    speaks about every entry it is given in the words "no statistics recorded for this
    table; its size is unknown". Said about a function that is a category error handed to
    a model as a fact, so the pack reads only what the declared role says has rows.
  */
  test("a FUNCTION in the inventory gets no line, because a routine has no rows and no size", async () => {
    const statistics = await statisticsOf(servedPostgres(answerPostgres));
    const withRoutine: AgentInventory = {
      ...TABLES,
      objects: [
        ...TABLES.objects,
        { name: "public.order_total(integer)", kind: "function", label: "order_total", columns: [], indexes: [] },
      ],
    };

    const packed = packSchemaStatistics(withRoutine, statistics);

    expect(packed).not.toContain("order_total");
    expect(packed).toContain("public.orders: roughly 1000 row(s), estimated");
  });

  test("an inventory of nothing but routines packs the same sentence an empty one does", async () => {
    const statistics = await statisticsOf(servedPostgres(answerPostgres));
    const routinesOnly: AgentInventory = {
      kinds: TABLES.kinds,
      objects: [{ name: "public.order_total(integer)", kind: "function", columns: [], indexes: [] }],
    };

    expect(packSchemaStatistics(routinesOnly, statistics)).toContain("no tables");
  });

  test("an empty inventory packs to the reason it is empty rather than to a bare fence", async () => {
    const statistics = await statisticsOf(servedPostgres(answerPostgres));

    const packed = packSchemaStatistics({ objects: [] }, statistics);

    expect(packed).toContain("no tables");
    expect(packed).not.toContain(UNTRUSTED_CONTENT_BEGIN);
  });

  test("stays inside its bound, and names what it left out instead of truncating silently", async () => {
    const rows = Array.from({ length: 200 }, (_, index) => ({
      table_schema: "public",
      table_name: `table_${index}`,
      estimated_rows: 1000 + index,
      column_name: "id",
      n_distinct: 5,
      null_frac: 0.5,
    }));
    const statistics = await readOf(servedPostgres(async () => result(rows)));
    const tables = rows.map((row) => ({
      name: `public.${row.table_name}`,
      columns: [],
      indexes: [],
      foreignKeys: [],
    })) as AgentInventoryObject[];

    const packed = packSchemaStatistics({ objects: tables }, statistics);

    expect(packed.length).toBeLessThanOrEqual(AGENT_STATISTICS_PACK_MAX_CHARS);
    expect(packed).toContain("further table(s) omitted");
  });

  test("one wide table cannot spend the whole block on itself, and says how much it did not show", async () => {
    const rows = Array.from({ length: 40 }, (_, index) => ({
      table_schema: "public",
      table_name: "orders",
      estimated_rows: 10,
      column_name: `column_${index}`,
      n_distinct: 3,
      null_frac: 0,
    }));
    const statistics = await readOf(servedPostgres(async () => result(rows)));

    const packed = packSchemaStatistics(
      { objects: [{ name: "public.orders", columns: [], indexes: [], foreignKeys: [] }] },
      statistics,
    );

    expect(packed).toContain("more column(s) with statistics not shown");
  });

  /*
    `detail: "rows"`, which exists for the one workflow whose whole context is table
    names and index names (#411).

    That run is told in the server's own unfenced voice that it has been shown no column,
    and the default rendering names a column beside every table it has an estimate for —
    so the block under that sentence made it false, and a column name left the process on
    a run whose documented egress is identifiers of two kinds. What it needs from the
    estimates is which table is worth a reading, which is the one thing this rendering
    keeps. Found by review on #411.
  */
  test("row estimates alone, for a reader that has been shown no columns", async () => {
    const statistics = await statisticsOf(servedPostgres(answerPostgres));

    const packed = packSchemaStatistics(TABLES, statistics, { detail: "rows" });

    expect(packed).toContain("roughly 1000 row(s), estimated");
    // Absence still says what is unknown, because that is the sentence about SIZE.
    expect(packed).toContain("public.audit_log: no row estimate recorded; its size is unknown");
    expect(packed).not.toContain("distinct value(s)");
    expect(packed).not.toContain("null, estimated");
  });

  test("not even the count of the columns it withheld", async () => {
    // "+3 more column(s) with statistics not shown" is a statement about columns, and
    // this rendering exists so a run told it has been shown none is not shown one.
    const rows = Array.from({ length: 40 }, (_unused, index) => ({
      table_schema: "public",
      table_name: "orders",
      estimated_rows: 10,
      column_name: `column_${index}`,
      n_distinct: 3,
      null_frac: 0,
    }));
    const statistics = await readOf(servedPostgres(async () => result(rows)));

    const packed = packSchemaStatistics(
      { objects: [{ name: "public.orders", columns: [], indexes: [], foreignKeys: [] }] },
      statistics,
      { detail: "rows" },
    );

    expect(packed).toContain("public.orders: roughly 10 row(s), estimated");
    expect(packed).not.toContain("column(s)");
  });

  test("an engine's per-column gap is not mentioned to a reader that gets no column either way", async () => {
    const planted = plantedSqlOverlay();
    await withCatalogInPlaceOf(
      () => SERVED_POSTGRES,
      planted.catalog,
      async () => {
        const statistics = await readOf(plantedOverlayRun(planted));

        expect(packSchemaStatistics(TABLES, statistics)).toContain(planted.limitNote);
        expect(packSchemaStatistics(TABLES, statistics, { detail: "rows" })).not.toContain(planted.limitNote);
      },
    );
  });

  test("with no statistics at all, a prose reader is not told what not to rest a STATEMENT on", async () => {
    // The same #350 shape: a rule about an artifact the run cannot produce is a rule it
    // has to guess at. This workflow writes no statement.
    // A planted SQL package engine with no dialect: LibreDB's legacy engine was this subject until its move (#3182).
    const planted = plantedSqlEngine();
    const statistics = await withCatalogInPlaceOf(
      () => SERVED_POSTGRES,
      planted.server,
      () => statisticsOf(harness(planted.record.id)),
    );

    expect(packSchemaStatistics(TABLES, statistics, { detail: "rows" })).toContain(
      "rest nothing on how large a table is",
    );
    expect(packSchemaStatistics(TABLES, statistics)).toContain("do not write a statement whose correctness depends");
  });
});
