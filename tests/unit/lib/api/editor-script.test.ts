/**
 * The editor's script facade (src/lib/api/editor-script.ts): every unit of a script of `POST /api/db/multi-query` runs
 * through one host core console execute on the unit form its console target states, a provider package's session
 * itself, under its own deadline and the request's signal, its answer built from the unit's result before its page
 * record is released, and the script's scope ended once after the last unit it ran.
 *
 * The real host core is installed for the file; a case that needs to see the call installs a core of its own around
 * the real one and restores it. A deadline case hands the facade a unit start that puts the deadline a few tens of
 * milliseconds out and settles the facade's outcome with a plain `await`, which never rejects for a stop.
 * A bounded Node child held a provider that never answers over the legacy bridge's target until LibreDB, the last legacy
 * engine, moved into its provider package (#3182); restating it on a package session's target is backlog PP398. A
 * `process.on("unhandledRejection")` counter must read zero after every abandoned call settled.
 */
import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type CallContext,
  CLEANUP_DEADLINE_MS,
  envReader,
  type EndScopeRequest,
  type ExecuteAnswer,
  type ExecuteRequest,
  PAGE_MAX_BYTES,
  type ResultSource,
  rowsSource,
  type SocketEgress,
} from "@libredb/provider-sdk/calls";
import { type EditorQueryBody, EXECUTE_SLACK_MS, executeViewsFor } from "@/lib/api/editor-query";
import {
  type EditorScript,
  type EditorScriptRun,
  openEditorScript,
  openTransactionScript,
  type ScriptUnitOutcome,
  type TransactionScriptRun,
  type TransactionUnitOutcome,
} from "@/lib/api/editor-script";
import { VALUE_ROWS } from "@/lib/api/page-rows";
import { type ConsoleTarget, entryConsoleTarget } from "@/lib/api/session-target";
import type { CachedSession } from "@/lib/db/factory";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import { errorOutcome } from "@/lib/db/error-record";
import {
  FacetNotOfferedError,
  QueryCancelledError,
  QueryError,
  StudioByteBudgetRefusal,
  StudioTimeoutRefusal,
} from "@/lib/db/errors";
import {
  DEFAULT_QUERY_TIMEOUT,
  type DatabaseProvider,
  type QueryPrepareOptions,
  type TransactionProvider,
} from "@/lib/db/types";
import { providerTextScrub } from "@/lib/db/operations/provider-text";
import { appendedBoundNote } from "@/lib/db/utils/query-limiter";
import { logger } from "@/lib/logger";
import type { ConsoleSession, ExecuteRecord } from "@/lib/provider-host/core/console";
import { createHostCore, type HostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, HostCoreBootOrderError, hostCore, installHostCore } from "@/lib/provider-host/instance";
import { splitExecutionUnits } from "@/lib/sql/statement-splitter";
import type { DatabaseConnection, QueryPagination, QueryResult } from "@/lib/types";
import { createMockProvider, mockProviderSessions, statementTimeoutOf } from "../../../helpers/mock-provider";
import { committedPackageGrammar } from "../../../helpers/committed-package-catalog";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { withHostPaging } from "../../../helpers/package-catalog";
import { batchScriptGrammar, withBatchScript } from "../../../helpers/planted-sql-grammar";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

/**
 * The sessions every case's double is served by: PostgreSQL's committed package, its session the double
 * (tests/helpers/mock-provider.ts `mockProviderSessions`), and its grammar the one a script is split by. The cases ran on
 * a legacy provider's script unit sessions of the bridge, split by LibreDB's legacy grammar row, before LibreDB, the
 * last legacy engine, moved into its provider package (#3182); the bridge goes with the legacy machinery in M18a
 * (backlog PP398).
 */
const sessions = await mockProviderSessions();
beforeAll(() => installServerCatalog(sessions.catalog));
afterAll(forgetServerCatalog);
const POSTGRES_GRAMMAR = committedPackageGrammar("provider-postgres", "postgres");

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown): void => {
  unhandled.push(reason);
};
beforeAll(() => {
  process.on("unhandledRejection", onUnhandled);
});
afterAll(() => {
  process.off("unhandledRejection", onUnhandled);
  expect(unhandled).toEqual([]);
});

const ROUTE = "api/db/multi-query";
const MIB = 1024 * 1024;
const marker = (): string => randomUUID();

const resultOf = (rows: Record<string, unknown>[]): QueryResult => ({
  rows,
  fields: Object.keys(rows[0] ?? { n: 1 }),
  rowCount: rows.length,
  executionTime: 2,
});

/** `result` as a script's unit answers it: with the page its rows are, of at most `limit` rows, 50 unless a case says so. */
const pageOf = (result: QueryResult, pagination: Partial<QueryPagination> = {}): EditorQueryBody => ({
  ...result,
  pagination: {
    limit: 50,
    offset: 0,
    hasMore: false,
    totalReturned: result.rows.length,
    wasLimited: false,
    ...pagination,
  },
});

/** The limiter's rule as a SQL provider applies it: a bound of ours on a read. */
const limiter = (sql: string, options: { limit?: number } = {}) => ({
  query: `${sql} LIMIT ${options.limit ?? 500}`,
  wasLimited: true,
  limit: options.limit ?? 500,
  offset: 0,
});

/** A postgres provider whose query answers what `answer` gives, with `extra` laid over it. */
function providerOf(
  answer: (sql: string) => Promise<QueryResult>,
  extra: Record<string, unknown> = {},
): DatabaseProvider & { query: ReturnType<typeof mock>; prepareQuery: ReturnType<typeof mock> } {
  return Object.assign(
    createMockProvider({ type: "libredb" }),
    {
      query: mock<(sql: string) => Promise<QueryResult>>((sql) => answer(sql)),
      prepareQuery: mock(limiter),
    },
    extra,
  ) as never;
}

/** A provider configured with `queryTimeout`. */
function withTimeout<P extends DatabaseProvider>(provider: P, queryTimeout: number): P {
  return Object.assign(provider, { config: { ...provider.config, queryTimeout } as DatabaseConnection });
}

/** A script of `sql` as the route opens it, each member overridable. */
function scriptOf(sql: string, over: Partial<EditorScriptRun> = {}): EditorScriptRun {
  return {
    units: splitExecutionUnits(sql, POSTGRES_GRAMMAR),
    options: { limit: 50 },
    rows: VALUE_ROWS,
    scrub: providerTextScrub(
      { id: "c1", name: "Prod", type: "postgres", host: "db.internal" } as DatabaseConnection,
      "any",
    ),
    signal: new AbortController().signal,
    route: ROUTE,
    ...over,
  };
}

/** The unit's result, by reference, as its answer. */
const asIs = (result: QueryResult): QueryResult => result;

/** Runs every unit of `script` on `provider` in order, stopping at the first failure, and answers each outcome. */
async function runAll(provider: DatabaseProvider, script: EditorScriptRun): Promise<ScriptUnitOutcome<QueryResult>[]> {
  const opened = openEditorScript(await sessions.console(provider), script);
  return runOpened(opened, script);
}

/** Runs every unit of the script `opened` holds, `script`, in order, stopping at the first failure. */
async function runOpened(opened: EditorScript, script: EditorScriptRun): Promise<ScriptUnitOutcome<QueryResult>[]> {
  const outcomes: ScriptUnitOutcome<QueryResult>[] = [];
  for (let index = 0; index < script.units.length; index++) {
    // oxlint-disable-next-line no-await-in-loop -- the units run in order, as the route runs them.
    const outcome = await opened.runUnit(index, asIs);
    outcomes.push(outcome);
    if (outcome.kind === "failed") break;
  }
  return outcomes;
}

/** Runs `body` on a core `make` builds around the real one, then restores the real one. */
async function withCore<T>(make: (real: HostCore) => HostCore, body: () => Promise<T>): Promise<T> {
  const real = hostCore();
  forgetHostCore();
  installHostCore(make(real), "test");
  try {
    return await body();
  } finally {
    forgetHostCore();
    installHostCore(real, "test");
  }
}

/** One execute the counting core saw. */
interface SeenCall {
  readonly session: ConsoleSession;
  readonly request: ExecuteRequest;
  readonly ctx: CallContext;
}

/** A core around the real one that records every execute call and end call it is handed. */
function countingCore(seen: SeenCall[], ends: { request: EndScopeRequest; ctx: CallContext }[] = []) {
  return (real: HostCore): HostCore => ({
    ...real,
    executeCall: (session, request, ctx, limits, ports) => {
      seen.push({ session, request, ctx });
      return real.executeCall(session, request, ctx, limits, ports);
    },
    endScopeCall: (session, request, ctx, ports) => {
      ends.push({ request, ctx });
      return real.endScopeCall(session, request, ctx, ports);
    },
  });
}

/** Every warning `body` logged. */
async function warningsOf(body: () => Promise<void>): Promise<unknown[][]> {
  const warned: unknown[][] = [];
  const warn = spyOn(logger, "warn").mockImplementation((...args: unknown[]) => {
    warned.push(args);
  });
  try {
    await body();
  } finally {
    warn.mockRestore();
  }
  return warned;
}

/** The error of a failed outcome; an answered one fails the case. */
function failedWith<T>(outcome: ScriptUnitOutcome<T>): unknown {
  if (outcome.kind !== "failed") throw new Error("The unit was expected to fail, and it answered.");
  return outcome.error;
}

/** A unit start that puts a unit's deadline `ms` out on `provider`. */
const startFor = (provider: DatabaseProvider, ms: number): number =>
  Date.now() - ((provider.config.queryTimeout ?? DEFAULT_QUERY_TIMEOUT) + EXECUTE_SLACK_MS) + ms;

/** A turn of the event loop, so a settled call's handlers have run. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * Holds the installed core's large-page slot with a page run of its own, its second batch held, until `release` lets the
 * run end and releases its page.
 */
async function holdLargePageSlot(): Promise<{ readonly release: () => Promise<void> }> {
  // A page run on the installed core holds the slot: its second batch is held by the test.
  const secondPull = Promise.withResolvers<void>();
  const secondBatch = Promise.withResolvers<void>();
  let pulls = 0;
  const holderSource: ResultSource = {
    columns: [{ name: "v" }],
    next: async () => {
      pulls += 1;
      if (pulls === 2) {
        secondPull.resolve();
        await secondBatch.promise;
      }
      return { rows: [[pulls]], done: pulls >= 2 };
    },
    close: async () => {},
  };
  const holder = hostCore().executeCall(
    {
      calls: {
        console: {
          execute: { honours: [] },
          cancel: "not-offered",
          endScope: "not-offered",
          transaction: "not-offered",
        },
        objects: { tree: "not-offered", source: "not-offered" },
        maintenance: { run: "not-offered", preview: "not-offered" },
        monitoring: { panel: "not-offered", poolStats: "not-offered" },
      },
      readOnlyStatements: false,
      execute: async () => ({ results: [holderSource], warnings: [], executionTimeMs: 1, pageApplied: true }),
    },
    { statement: "SELECT 1", page: { limit: 10, offset: 0 } },
    { deadline: Date.now() + 60_000, signal: new AbortController().signal, env: envReader([], () => undefined) },
    // A row of one digit takes three bytes, a full batch here, so the second pull needs the slot.
    () => ({ maxRows: 10, maxBytes: PAGE_MAX_BYTES, batchMaxBytes: 3 }),
    { late: () => {}, cancelFailed: () => {} },
  );
  await secondPull.promise;
  return {
    release: async () => {
      secondBatch.resolve();
      const held: ExecuteRecord = await holder;
      if (held.kind === "page") held.release();
    },
  };
}

describe("openEditorScript", () => {
  test("each unit is one host core execute call on the session itself, on a fresh request and a context of deadline, signal, env and the session's socket egress alone", async () => {
    // Each unit ran on a script unit session of the legacy bridge's own before LibreDB, the last legacy engine, moved
    // into its provider package (#3182); a package's units run on its session itself.
    const provider = providerOf(async () => resultOf([{ n: 1 }]));
    const seen: SeenCall[] = [];

    const outcomes = await withCore(countingCore(seen), () =>
      runAll(provider, scriptOf("SELECT 1; SELECT 2; SELECT 3")),
    );

    expect(outcomes.map((outcome) => outcome.kind)).toEqual(["answered", "answered", "answered"]);
    expect(seen).toHaveLength(3);
    expect(new Set(seen.map((call) => call.session)).size).toBe(1);
    expect(new Set(seen.map((call) => call.request)).size).toBe(3);
    expect(new Set(seen.map((call) => call.ctx)).size).toBe(3);
    for (const call of seen) {
      expect(Object.isFrozen(call.request)).toBe(true);
      expect(Object.isFrozen(call.ctx)).toBe(true);
      expect(Reflect.ownKeys(call.ctx).sort()).toEqual(["deadline", "env", "signal", "socketEgress"]);
      expect(call.ctx.signal.aborted).toBe(false);
    }
    expect(seen.map((call) => call.request.statement)).toEqual(["SELECT 1", "SELECT 2", "SELECT 3 LIMIT 51"]);
    expect(provider.query.mock.calls.map((call) => call[0])).toEqual(["SELECT 1", "SELECT 2", "SELECT 3 LIMIT 51"]);

    const opened = openEditorScript(await sessions.console(provider), scriptOf("SELECT 1"));
    expect(() => opened.runUnit(1, asIs)).toThrow(
      "The editor's script was asked for its unit at index 1, and it holds 1, a defect of the caller.",
    );
  });

  test("every unit but the last asks every row, and the last is sent with the bound Studio writes for the request's page", async () => {
    // The last unit asked the request's page of the legacy bridge, whose provider's prepare wrote it, before LibreDB,
    // the last legacy engine, moved into its provider package (#3182); PostgreSQL's record states that Studio writes
    // it.
    const seen: SeenCall[] = [];
    const provider = providerOf(async () => resultOf([{ n: 1 }]));

    await withCore(countingCore(seen), () =>
      runAll(provider, scriptOf("SELECT 1; SELECT 2; SELECT 3", { options: { limit: 50, offset: 100 } })),
    );

    expect(seen.map((call) => call.request.page)).toEqual([
      { unlimited: true },
      { unlimited: true },
      { unlimited: true },
    ]);
    expect(seen.map((call) => call.request.statement)).toEqual([
      "SELECT 1",
      "SELECT 2",
      "SELECT 3 LIMIT 51 OFFSET 100",
    ]);
    expect(provider.prepareQuery).not.toHaveBeenCalled();
  });

  test("a unit before the last is sent as written and read to its end, and answers the first rows the request's page could hold and the statement's own count", async () => {
    const { rows, source, pulled } = countedSource(1200);
    const { entry, seen } = packageScriptEntry(async () => sourceAnswer(source()));
    const target = entryConsoleTarget(entry, PACKAGE_CONNECTION);
    const answerOf = async (options: QueryPrepareOptions) => {
      const script = scriptOf("SELECT n FROM t; SELECT 1", { options });
      const outcome = await openEditorScript(target, script).runUnit(0, (body, textBytes) => ({ body, textBytes }));
      if (outcome.kind !== "answered") throw outcome.error;
      return outcome.value;
    };

    // The request's own limit, the default one, and the most of an unlimited page.
    for (const [options, limit] of [
      [{ limit: 2, offset: 40 }, 2],
      [{}, 500],
      [{ unlimited: true }, 100_000],
    ] as const) {
      const held = rows.slice(0, limit);
      // oxlint-disable-next-line no-await-in-loop -- each script runs on its own source, one after another.
      const { body, textBytes } = await answerOf(options);
      expect([limit, body]).toEqual([
        limit,
        {
          rows: held,
          fields: ["n"],
          rowCount: 1200,
          executionTime: 6,
          pagination: {
            limit,
            offset: 0,
            hasMore: false,
            totalReturned: held.length,
            wasLimited: held.length < 1200,
          },
        },
      ]);
      expect([limit, textBytes]).toEqual([limit, 0]);
      expect([limit, pulled.splice(0).reduce((sum, count) => sum + count, 0)]).toEqual([limit, 1200]);
    }
    expect(new Set(seen.map((call) => call.request.statement))).toEqual(new Set(["SELECT n FROM t"]));
  });

  test("a script opened without a page is sent as written, its last statement too, and answers no row of a statement it reads to its end", async () => {
    const engine = plantedSqlEngine({ edit: withHostPaging() }).record;
    const { source, pulled } = countedSource(1200);
    const { entry, seen } = packageScriptEntry(async () => sourceAnswer(source()), engine);
    const script = scriptOf("SELECT 1; SELECT * FROM t", { options: undefined });

    const outcomes = await runOpened(openEditorScript(entryConsoleTarget(entry, PACKAGE_CONNECTION), script), script);

    expect(seen.map((call) => [call.request.statement, call.request.page])).toEqual([
      ["SELECT 1", { unlimited: true }],
      ["SELECT * FROM t", { unlimited: true }],
    ]);
    expect(
      outcomes.map((outcome) => outcome.kind === "answered" && [outcome.value.rows, outcome.value.rowCount]),
    ).toEqual([
      [[], 1200],
      [[], 1200],
    ]);
    expect(pulled.reduce((sum, count) => sum + count, 0)).toBe(2400);
  });

  test("the request names the run by its queryId, and carries the script's scope only on a session that offers console.endScope", async () => {
    const queryId = marker();
    const ending = providerOf(async () => resultOf([{ n: 1 }]), {
      endOpenQueryTransaction: mock<(scope: string) => Promise<string>>(async () => "none"),
    });
    const named: SeenCall[] = [];
    const plain: SeenCall[] = [];

    await withCore(countingCore(named), () => runAll(ending, scriptOf("SELECT 1; SELECT 2", { queryId })));
    await withCore(countingCore(plain), () =>
      runAll(
        providerOf(async () => resultOf([])),
        scriptOf("SELECT 1"),
      ),
    );

    expect(named.map((call) => call.request.runId)).toEqual([queryId, queryId]);
    const scopes = named.map((call) => call.request.scope);
    expect(typeof scopes[0]).toBe("string");
    expect(new Set(scopes).size).toBe(1);
    expect(Object.keys(plain[0]?.request ?? {}).sort()).toEqual(["page", "statement"]);
  });

  test("a unit's answer is built from the session's result before its page record is released exactly once", async () => {
    const result = resultOf([{ n: 1 }, { n: 2 }]);
    const provider = providerOf(async () => result);
    let releases = 0;
    let releasedAtBuild: number | undefined;

    const outcome = await withCore(
      (real) => ({
        ...real,
        executeCall: async (...args) => {
          const record = await real.executeCall(...args);
          if (record.kind !== "page") return record;
          return {
            ...record,
            release: () => {
              releases += 1;
              record.release();
            },
          };
        },
      }),
      async () =>
        openEditorScript(await sessions.console(provider), scriptOf("SELECT n FROM t")).runUnit(0, (answered) => {
          releasedAtBuild = releases;
          return answered;
        }),
    );

    expect(outcome).toEqual({ kind: "answered", value: pageOf(result) });
    expect(releasedAtBuild).toBe(0);
    expect(releases).toBe(1);
  });

  test("a page record is released once even when building the unit's answer throws", async () => {
    const provider = providerOf(async () => resultOf([{ n: 1 }]));
    const thrown = new Error(marker());
    let releases = 0;

    const outcome = await withCore(
      (real) => ({
        ...real,
        executeCall: async (...args) => {
          const record = await real.executeCall(...args);
          if (record.kind !== "page") return record;
          return {
            ...record,
            release: () => {
              releases += 1;
              record.release();
            },
          };
        },
      }),
      async () =>
        openEditorScript(await sessions.console(provider), scriptOf("SELECT n FROM t")).runUnit(0, () => {
          throw thrown;
        }),
    );

    expect(failedWith(outcome)).toBe(thrown);
    expect(releases).toBe(1);
  });

  test("a unit whose rows fill more than one page answers the ones that fit and says it is limited, and the script goes on", async () => {
    const mebibyte = "x".repeat(MIB);
    const rows = Array.from({ length: 40 }, () => ({ n: mebibyte }));
    const provider = providerOf(async () => resultOf(rows));

    const outcomes = await runAll(provider, scriptOf("SELECT n FROM t; SELECT n FROM t"));

    // The first ran whole, so its count is the statement's; the last's page holds a LIMIT, so its count is the page's.
    expect(outcomes.map((outcome) => outcome.kind === "answered" && [outcome.value.rowCount, outcome.value])).toEqual([
      [40, { ...pageOf(resultOf(rows.slice(0, 31)), { wasLimited: true }), rowCount: 40 }],
      [31, pageOf(resultOf(rows.slice(0, 31)), { wasLimited: true })],
    ]);
  });

  test("a unit row larger than one page is refused as StudioByteBudgetRefusal, outcome unknown", async () => {
    const wide = "x".repeat(33 * MIB);
    const provider = providerOf(async () => resultOf([{ wide }]));

    const refused = failedWith(
      await openEditorScript(await sessions.console(provider), scriptOf("SELECT wide FROM t")).runUnit(0, asIs),
    );

    expect(refused).toBeInstanceOf(StudioByteBudgetRefusal);
    expect((refused as Error).message).toMatch(
      /^A row of the result is larger than the 33554432 bytes one page of a result may hold, so Studio answers no page of it\.$/,
    );
    expect(errorOutcome(refused)).toBe("unknown");
  });

  test("a value nested past the value codec's depth bound in a unit's first result is the unit's error in the codec's sentence", async () => {
    let deep: unknown = 1;
    for (let depth = 0; depth < 300; depth++) deep = { d: deep };
    const provider = providerOf(async () => resultOf([{ n: deep }]));

    const refused = failedWith(
      await openEditorScript(await sessions.console(provider), scriptOf("SELECT n FROM t")).runUnit(0, asIs),
    );

    expect((refused as Error).name).toBe("ValueCodecError");
    expect((refused as Error).message).toStartWith(
      "The value codec cannot encode a value nested deeper than 256 arrays and objects",
    );
  });

  test("a script opened before the host core is installed throws by name and calls no provider", async () => {
    const provider = providerOf(async () => resultOf([]), {
      endOpenQueryTransaction: mock<(scope: string) => Promise<string>>(async () => "none"),
    });
    const target = await sessions.console(provider);
    const real = hostCore();
    forgetHostCore();
    let thrown: unknown;
    try {
      openEditorScript(target, scriptOf("SELECT 1"));
    } catch (error) {
      thrown = error;
    } finally {
      installHostCore(real, "test");
    }

    expect(thrown).toBeInstanceOf(HostCoreBootOrderError);
    expect(provider.query).not.toHaveBeenCalled();
    expect(provider.prepareQuery).not.toHaveBeenCalled();
  });

  test("each unit of a script on a package entry's console target is one host core execute on the session itself with the request's run id and scope, counted on the entry, and the scope is ended once through the session's console.endScope under its declared environment", async () => {
    const queryId = marker();
    const { entry, session, env, socketEgress, seen, ends } = packageScriptEntry();
    const target = entryConsoleTarget(entry, PACKAGE_CONNECTION);
    const script = scriptOf("SELECT 1; SELECT 2", { queryId, options: { limit: 1 } });

    const opened = openEditorScript(target, script);
    const outcomes = await runOpened(opened, script);
    expect(entry.running).toBe(0);
    const ended = await opened.end();

    const scope = seen[0]?.request.scope;
    expect(typeof scope).toBe("string");
    expect(seen.map((call) => call.request)).toEqual([
      { statement: "SELECT 1", page: { unlimited: true }, runId: queryId, scope },
      { statement: "SELECT 2", page: { limit: 2, offset: 0 }, runId: queryId, scope },
    ]);
    // Each unit is counted on the entry while its call runs, under the session's declared environment.
    expect(seen.map((call) => call.running)).toEqual([1, 1]);
    expect(seen.map((call) => call.ctx.env === env)).toEqual([true, true]);
    expect(seen.map((call) => call.ctx.socketEgress === socketEgress)).toEqual([true, true]);
    // Both answer the page of one row the request named, the first beside the count of a statement that ran whole.
    const first = pageOf(
      { rows: [{ n: 1 }], fields: ["n"], rowCount: 1, executionTime: 6 },
      { limit: 1, wasLimited: true },
    );
    expect(outcomes).toEqual([
      { kind: "answered", value: { ...first, rowCount: 2 } },
      { kind: "answered", value: first },
    ]);
    // The scope is ended once, on the session itself, under its declared environment, counted on the entry.
    expect(ended).toEqual({ offered: true, openTransaction: "rolled-back" });
    expect(ends.map((end) => [end.request, end.ctx.env === env, end.running])).toEqual([
      [{ scope: scope as string }, true, 1],
    ]);
    expect(ends.map((end) => end.ctx.socketEgress === socketEgress)).toEqual([true]);
    expect(entry.running).toBe(0);
    expect(session.cancel).not.toHaveBeenCalled();
  });
});

/** A provider package's connection, as the route resolves it. */
const PACKAGE_CONNECTION = { id: "p", name: "p", type: "acmescript" } as unknown as EngineConnection;

/**
 * A provider package's editor cache entry whose session offers `console.cancel` and `console.endScope`: its execute
 * answers two rows through `execute` when a case sets one, its end answers `rolled-back`, and each records what it was
 * sent, its context and how many calls the entry counted while it ran.
 */
function packageScriptEntry(
  execute?: (request: ExecuteRequest) => Promise<ExecuteAnswer>,
  engine: Pick<EngineRecord, "grants" | "paging"> = NO_PAGING,
) {
  const seen: { request: ExecuteRequest; ctx: CallContext; running: number }[] = [];
  const ends: { request: EndScopeRequest; ctx: CallContext; running: number }[] = [];
  const env = envReader([], () => undefined);
  const socketEgress: SocketEgress = { lookup: () => () => undefined };
  const session = {
    calls: {
      console: {
        execute: { honours: ["offset"] },
        cancel: "offered",
        endScope: "offered",
        transaction: "not-offered",
      },
      objects: { tree: "not-offered", source: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "not-offered", poolStats: "not-offered" },
    },
    readOnlyStatements: false,
    execute: async (request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> => {
      seen.push({ request, ctx, running: entry.running });
      if (execute !== undefined) return execute(request);
      return {
        results: [rowsSource([{ name: "n" }], [[1], [2]], 2)],
        warnings: [],
        executionTimeMs: 6,
        pageApplied: true,
      };
    },
    cancel: mock(async (_request: unknown, _ctx: CallContext) => ({ cancelled: true })),
    endScope: async (request: EndScopeRequest, ctx: CallContext) => {
      ends.push({ request, ctx, running: entry.running });
      return { openTransaction: "rolled-back" as const };
    },
  } satisfies ConsoleSession;
  const entry = {
    opened: { session, env, socketEgress },
    engine,
    running: 0,
    lastUsed: 0,
  } as unknown as CachedSession;
  return { entry, session, env, socketEgress, seen, ends };
}

/** What a source of `ExecuteAnswer` results answers beside it: no page applied, as a package of a host-paged engine. */
const sourceAnswer = (source: ResultSource): ExecuteAnswer => ({
  results: [source],
  warnings: [],
  executionTimeMs: 6,
  pageApplied: false,
});

/**
 * `count` rows of one column, a source over them made for each call that states `stated` as their count, or none for
 * null, and how many rows each pull of any of them took. The source does not say that its statement runs whole without
 * its rows being pulled, as one over a cursor does not.
 */
function countedSource(count: number, stated: number | null = count) {
  const pulled: number[] = [];
  const cells = Array.from({ length: count }, (_, n) => [n]);
  const source = (): ResultSource => {
    const { columns, rowCount, close, ...rows } = rowsSource([{ name: "n" }], cells, stated ?? undefined);
    return {
      columns,
      rowCount,
      close,
      next: async (limit) => {
        const batch = await rows.next(limit);
        pulled.push(batch.rows.length);
        return batch;
      },
    };
  };
  return { rows: cells.map(([n]) => ({ n })), source, pulled };
}

/** The record of an engine that states no paging, its own words through core's scrub. */
const NO_PAGING = { grants: { ownWords: "scrubbed" }, paging: null } as unknown as Pick<
  EngineRecord,
  "grants" | "paging"
>;

describe("the count of a unit's rows", () => {
  /** What each unit of `sql` answered, split into batches, on a package entry that answers `answer`, asked for `options`. */
  async function batchesOf(
    sql: string,
    answer: () => ExecuteAnswer,
    options: QueryPrepareOptions,
    engine?: EngineRecord,
  ): Promise<{ sent: string[]; answers: EditorQueryBody[] }> {
    const { entry, seen } = packageScriptEntry(async () => answer(), engine);
    const script = scriptOf(sql, { options, units: splitExecutionUnits(sql, batchScriptGrammar()) });
    const outcomes = await runOpened(openEditorScript(entryConsoleTarget(entry, PACKAGE_CONNECTION), script), script);
    return {
      sent: seen.map((call) => call.request.statement),
      answers: outcomes.map((outcome) => {
        if (outcome.kind !== "answered") throw outcome.error;
        return outcome.value as EditorQueryBody;
      }),
    };
  }

  /** What `answer` says of its rows: how many it holds, how many there are, and its page. */
  const countsOf = ({ rows, rowCount, pagination }: EditorQueryBody) => ({
    held: rows.length,
    rowCount,
    limit: pagination?.limit,
    offset: pagination?.offset,
    wasLimited: pagination?.wasLimited,
  });

  test("a statement read to its end behind its page counts every row of it where its package counts none", async () => {
    const { source } = countedSource(1200, null);
    const { entry } = packageScriptEntry(async () => sourceAnswer(source()));
    const script = scriptOf("SELECT n FROM t; SELECT n FROM t", { options: { limit: 2 } });

    const outcomes = await runOpened(openEditorScript(entryConsoleTarget(entry, PACKAGE_CONNECTION), script), script);

    expect(
      outcomes.map((outcome) => outcome.kind === "answered" && countsOf(outcome.value as EditorQueryBody)),
    ).toEqual([
      { held: 2, rowCount: 1200, limit: 2, offset: 0, wasLimited: true },
      { held: 1200, rowCount: 1200, limit: 2, offset: 0, wasLimited: false },
    ]);
  });

  test("a unit of several statements counts the rows of the result it shows, since the count its package states may be another statement's", async () => {
    const unit = "UPDATE t SET n = 1; SELECT n FROM t";

    // The package counts the two rows the UPDATE changed.
    const { answers } = await batchesOf(`${unit}\nGO\n${unit}`, () => sourceAnswer(countedSource(1200, 2).source()), {
      limit: 500,
      offset: 40,
    });

    expect(answers.map(countsOf)).toEqual([
      { held: 500, rowCount: 1200, limit: 500, offset: 0, wasLimited: true },
      { held: 1200, rowCount: 1200, limit: 500, offset: 0, wasLimited: false },
    ]);
    // A unit that answers no rows has no other count than the package's.
    const none = await batchesOf(unit, () => sourceAnswer(rowsSource([], [], 7)), { limit: 500 });
    expect(none.answers.map(countsOf)).toEqual([{ held: 0, rowCount: 7, limit: 500, offset: 0, wasLimited: false }]);
  });

  test("the last unit runs to its end too where it holds several statements, and any other last unit ends at its page", async () => {
    const wide = Array.from({ length: 40 }, () => ["x".repeat(MIB)]);
    let pulled = 0;
    const source = (): ResultSource => {
      const rows = rowsSource([{ name: "n" }], wide);
      return {
        ...rows,
        next: async (limit) => {
          const batch = await rows.next(limit);
          pulled += batch.rows.length;
          return batch;
        },
      };
    };

    const several = await batchesOf("SELECT n FROM t; DELETE FROM t", () => sourceAnswer(source()), {});
    expect(several.answers.map(countsOf)).toEqual([
      { held: 31, rowCount: 40, limit: 500, offset: 0, wasLimited: true },
    ]);
    expect(pulled).toBe(40);

    pulled = 0;
    const one = await batchesOf("SELECT n FROM t", () => sourceAnswer(source()), {});
    expect(one.answers.map(countsOf)).toEqual([{ held: 31, rowCount: 31, limit: 500, offset: 0, wasLimited: true }]);
    expect(pulled).toBeLessThan(40);
  });

  test("the page Studio wrote into the last statement of a unit is the answer's only where the rows answered are that statement's", async () => {
    const engine = plantedSqlEngine({
      edit: (facts) => {
        withHostPaging()(facts);
        withBatchScript(facts.sqlText.grammar as Record<string, unknown>);
      },
    }).record;
    const sql = "SELECT n FROM big; SELECT n FROM t";
    const options = { limit: 2, offset: 1 };
    const rows = (count: number) => countedSource(count).source();

    // Two results: the first is the first statement's, which no page was written into.
    const both = await batchesOf(
      sql,
      () => ({ ...sourceAnswer(rows(5)), results: [rows(5), rows(3)] }),
      options,
      engine,
    );
    expect(both.sent).toEqual(["SELECT n FROM big; SELECT n FROM t LIMIT 3 OFFSET 1"]);
    expect(both.answers.map(countsOf)).toEqual([{ held: 5, rowCount: 5, limit: 2, offset: 0, wasLimited: false }]);

    // One result: the last statement's, its third row the proof that there is more.
    const last = await batchesOf("UPDATE t SET n = 1; SELECT n FROM t", () => sourceAnswer(rows(3)), options, engine);
    expect(last.sent).toEqual(["UPDATE t SET n = 1; SELECT n FROM t LIMIT 3 OFFSET 1"]);
    expect(last.answers.map(countsOf)).toEqual([{ held: 2, rowCount: 2, limit: 2, offset: 1, wasLimited: true }]);
  });
});

describe("a script on a host-paged package engine", () => {
  test("a host-paged package's last unit is sent with its last read bounded by Studio, every other unit as written", async () => {
    const engine = plantedSqlEngine({ edit: withHostPaging() }).record;
    const { entry, seen } = packageScriptEntry(undefined, engine);
    const target = entryConsoleTarget(entry, PACKAGE_CONNECTION);
    const script = scriptOf("SELECT 1; UPDATE t SET n = 1 RETURNING n; SELECT * FROM t", { options: { limit: 1 } });

    const outcomes = await runOpened(openEditorScript(target, script), script);
    // Every unit is sent as every row: Studio wrote the last read's bound, and the package applies none.
    expect(seen.map((call) => [call.request.statement, call.request.page])).toEqual([
      ["SELECT 1", { unlimited: true }],
      ["UPDATE t SET n = 1 RETURNING n", { unlimited: true }],
      ["SELECT * FROM t LIMIT 2", { unlimited: true }],
    ]);
    // Each answers the page of one row the request named, and that there is more.
    expect(
      outcomes.map(
        (outcome) =>
          outcome.kind === "answered" && [
            outcome.value.rows.length,
            outcome.value.rowCount,
            outcome.value.pagination?.wasLimited,
          ],
      ),
    ).toEqual([
      [1, 2, true],
      [1, 2, true],
      [1, 1, true],
    ]);
    // A last unit that is no read is sent as written, and answers every row from the first at any offset.
    const write = scriptOf("SELECT 1; UPDATE t SET n = 1 RETURNING n", { options: { limit: 1, offset: 5 } });
    const [, last] = await runOpened(openEditorScript(target, write), write);
    expect(seen.slice(3).map((call) => call.request.statement)).toEqual(["SELECT 1", "UPDATE t SET n = 1 RETURNING n"]);
    expect(last).toEqual({
      kind: "answered",
      value: pageOf(
        { rows: [{ n: 1 }, { n: 2 }], fields: ["n"], rowCount: 2, executionTime: 6 },
        { limit: 1, offset: 0 },
      ),
    });
  });

  test("a host-paged package's last unit inside a transaction is bounded by Studio where it holds one read", async () => {
    const engine = plantedSqlEngine({ edit: withHostPaging() }).record;
    const seen: ExecuteRequest[] = [];
    const session: ConsoleSession = {
      calls: {
        console: { execute: { honours: [] }, cancel: "not-offered", endScope: "not-offered", transaction: "offered" },
        objects: { tree: "not-offered", source: "not-offered" },
        maintenance: { run: "not-offered", preview: "not-offered" },
        monitoring: { panel: "not-offered", poolStats: "not-offered" },
      },
      readOnlyStatements: false,
      execute: async (request) => {
        seen.push(request);
        return {
          results: [rowsSource([{ name: "n" }], [[1], [2]], 2)],
          warnings: [],
          executionTimeMs: 6,
          pageApplied: true,
          sessionState: "in-transaction",
        };
      },
    };
    const entry = {
      opened: { session, env: envReader([], () => undefined) },
      engine,
      running: 0,
      lastUsed: 0,
    } as unknown as CachedSession;
    const opened = openTransactionScript(
      entryConsoleTarget(entry, PACKAGE_CONNECTION),
      transactionScriptOf("SELECT 1; SELECT * FROM t", { options: { limit: 1 } }),
    );
    const outcomes: TransactionUnitOutcome<QueryResult>[] = [];
    for (const index of [0, 1]) {
      // oxlint-disable-next-line no-await-in-loop -- the units run in order, as the route runs them.
      outcomes.push(await opened.runUnit(index, asIs));
    }
    expect(seen).toEqual([
      { statement: "SELECT 1", page: { unlimited: true }, transaction: true },
      { statement: "SELECT * FROM t LIMIT 2", page: { unlimited: true }, transaction: true },
    ]);
    expect(outcomes.map((outcome) => outcome.kind)).toEqual(["answered", "answered"]);
  });
});

describe("a failure of a host-paged package's last unit", () => {
  /** What the planted engine answers for a statement whose bound it cannot read. */
  const INTO_BOUND = 'near "LIMIT": syntax error';
  /** A planted engine stating one clause that must follow the row limit, `FOR SHARE`. */
  const withForShare = (engine: Parameters<ReturnType<typeof withHostPaging>>[0]) => {
    withHostPaging()(engine);
    (engine.sqlText.grammar as { trailingLimitClauses: unknown[] }).trailingLimitClauses = [
      { source: "\\s+FOR\\s+SHARE\\s*$", flags: "i" },
    ];
  };

  /**
   * A failing execute: every statement it is sent fails as an engine fails on a bound it cannot read, with a package's
   * own plain error, frozen where `frozen` says so.
   */
  const failingWith = (frozen: boolean) => async (): Promise<ExecuteAnswer> => {
    const error = new Error(INTO_BOUND);
    throw frozen ? Object.freeze(error) : error;
  };
  const failing = failingWith(false);

  /** A host-paged package's console target whose session holds a transaction, its execute `execute`. */
  function transactionTarget(
    engine: EngineRecord,
    execute: (request: ExecuteRequest) => Promise<ExecuteAnswer>,
  ): { target: ConsoleTarget; seen: ExecuteRequest[] } {
    const seen: ExecuteRequest[] = [];
    const session: ConsoleSession = {
      calls: {
        console: { execute: { honours: [] }, cancel: "not-offered", endScope: "not-offered", transaction: "offered" },
        objects: { tree: "not-offered", source: "not-offered" },
        maintenance: { run: "not-offered", preview: "not-offered" },
        monitoring: { panel: "not-offered", poolStats: "not-offered" },
      },
      readOnlyStatements: false,
      execute: async (request) => {
        seen.push(request);
        return execute(request);
      },
    };
    const entry = {
      opened: { session, env: envReader([], () => undefined) },
      engine,
      running: 0,
      lastUsed: 0,
    } as unknown as CachedSession;
    return { target: entryConsoleTarget(entry, PACKAGE_CONNECTION), seen };
  }

  /** The message of the error `outcome` failed with; fails for any other outcome. */
  function failedMessage(outcome: { kind: string; error?: unknown }): string {
    if (outcome.kind !== "failed") throw new Error(`the unit did not fail: ${outcome.kind}`);
    return (outcome.error as Error).message;
  }

  test("an engine error on the editor script's last unit that points into the bound Studio wrote says so, and a unit sent as written gets none", async () => {
    const engine = plantedSqlEngine({ edit: withHostPaging() }).record;
    const { entry, seen } = packageScriptEntry(failing, engine);
    const target = entryConsoleTarget(entry, PACKAGE_CONNECTION);
    const script = scriptOf("SELECT * FROM t LIMIT 5; SELECT * FROM t");
    const opened = openEditorScript(target, script);

    expect(failedMessage(await opened.runUnit(0, asIs))).toBe(INTO_BOUND);
    expect(failedMessage(await opened.runUnit(1, asIs))).toBe(`${INTO_BOUND} ${appendedBoundNote("LIMIT 51")}`);
    // A last unit that holds its own bound is sent as written, and its error gets none.
    const own = scriptOf("SELECT 1; SELECT * FROM t LIMIT 5");
    expect(failedMessage(await openEditorScript(target, own).runUnit(1, asIs))).toBe(INTO_BOUND);
    expect(seen.map((call) => call.request.statement)).toEqual([
      "SELECT * FROM t LIMIT 5",
      "SELECT * FROM t LIMIT 51",
      "SELECT * FROM t LIMIT 5",
    ]);
  });

  test("an engine error on the last unit inside a transaction that points into the bound Studio wrote says so, and a unit sent as written gets none", async () => {
    const engine = plantedSqlEngine({ edit: withHostPaging() }).record;
    const { target, seen } = transactionTarget(engine, failing);
    const opened = openTransactionScript(target, transactionScriptOf("SELECT * FROM t LIMIT 5; SELECT * FROM t"));

    expect(failedMessage(await opened.runUnit(0, asIs))).toBe(INTO_BOUND);
    expect(failedMessage(await opened.runUnit(1, asIs))).toBe(`${INTO_BOUND} ${appendedBoundNote("LIMIT 51")}`);
    const own = openTransactionScript(target, transactionScriptOf("SELECT 1; SELECT * FROM t LIMIT 5"));
    expect(failedMessage(await own.runUnit(1, asIs))).toBe(INTO_BOUND);
    expect(seen.map((request) => request.statement)).toEqual([
      "SELECT * FROM t LIMIT 5",
      "SELECT * FROM t LIMIT 51",
      "SELECT * FROM t LIMIT 5",
    ]);
  });

  test("a frozen package error on the last unit that points into the bound Studio wrote is a new error carrying the note, the package's own as its cause, on both script paths", async () => {
    const engine = plantedSqlEngine({ edit: withHostPaging() }).record;
    const noted = `${INTO_BOUND} ${appendedBoundNote("LIMIT 51")}`;
    const failedError = (outcome: { kind: string; error?: unknown }): Error => {
      if (outcome.kind !== "failed") throw new Error(`the unit did not fail: ${outcome.kind}`);
      return outcome.error as Error;
    };

    const { entry } = packageScriptEntry(failingWith(true), engine);
    const script = openEditorScript(
      entryConsoleTarget(entry, PACKAGE_CONNECTION),
      scriptOf("SELECT 1; SELECT * FROM t"),
    );
    const inScript = failedError(await script.runUnit(1, asIs));
    expect(inScript.message).toBe(noted);
    expect(Object.isFrozen(inScript.cause)).toBe(true);
    expect((inScript.cause as Error).message).toBe(INTO_BOUND);

    const { target } = transactionTarget(engine, failingWith(true));
    const inTransaction = failedError(
      await openTransactionScript(target, transactionScriptOf("SELECT 1; SELECT * FROM t")).runUnit(1, asIs),
    );
    expect(inTransaction.message).toBe(noted);
    expect(Object.isFrozen(inTransaction.cause)).toBe(true);
    expect((inTransaction.cause as Error).message).toBe(INTO_BOUND);
  });

  test("a host defect while Studio builds a unit's form is a rejection, never a unit's failure, on both script paths", async () => {
    const engine = plantedSqlEngine({ edit: withHostPaging() }).record;
    const defect = new TypeError("a defect of Studio's own");
    const throwing = () => {
      throw defect;
    };
    const { entry, seen } = packageScriptEntry(undefined, engine);
    const scriptTarget = { ...entryConsoleTarget(entry, PACKAGE_CONNECTION), scriptUnit: throwing } as ConsoleTarget;
    await expect(openEditorScript(scriptTarget, scriptOf("SELECT 1")).runUnit(0, asIs)).rejects.toBe(defect);
    expect(seen).toEqual([]);

    const inTransaction = transactionTarget(engine, failing);
    const transactionTargetOf = { ...inTransaction.target, transactionScriptUnit: throwing } as ConsoleTarget;
    await expect(
      openTransactionScript(transactionTargetOf, transactionScriptOf("SELECT 1")).runUnit(0, asIs),
    ).rejects.toBe(defect);
    expect(inTransaction.seen).toEqual([]);
  });

  test("a last unit whose bound Studio refuses to write is that unit's failure, not-sent, after the units before it answered", async () => {
    const engine = plantedSqlEngine({ edit: withForShare }).record;
    const sql = `SELECT 1; SELECT * FROM t${" FOR SHARE".repeat(70)}`;
    const refusal = "The statement ends in more than 64 clauses that must follow the row limit";

    const { entry, seen } = packageScriptEntry(undefined, engine);
    const script = scriptOf(sql);
    const outcomes = await runOpened(openEditorScript(entryConsoleTarget(entry, PACKAGE_CONNECTION), script), script);
    expect(outcomes[0]?.kind).toBe("answered");
    expect(outcomes[1]?.kind === "failed" && outcomes[1].error).toBeInstanceOf(QueryError);
    expect(failedMessage(outcomes[1] as ScriptUnitOutcome<QueryResult>)).toBe(refusal);
    expect(outcomes[1]?.kind === "failed" && errorOutcome(outcomes[1].error)).toBe("not-sent");
    // The refused unit reached no session.
    expect(seen.map((call) => call.request.statement)).toEqual(["SELECT 1"]);

    const inTransaction = transactionTarget(engine, async () => ({
      results: [rowsSource([{ name: "n" }], [[1]], 1)],
      warnings: [],
      executionTimeMs: 1,
      pageApplied: false,
      sessionState: "in-transaction",
    }));
    const opened = openTransactionScript(inTransaction.target, transactionScriptOf(sql));
    expect((await opened.runUnit(0, asIs)).kind).toBe("answered");
    const refused = await opened.runUnit(1, asIs);
    expect(failedMessage(refused)).toBe(refusal);
    expect(refused.kind === "failed" && errorOutcome(refused.error)).toBe("not-sent");
    expect(inTransaction.seen.map((request) => request.statement)).toEqual(["SELECT 1"]);
  });
});

describe("a script unit's wait", () => {
  test("a unit's deadline is its connection's statement timeout plus ten seconds from the unit's start", async () => {
    const seen: SeenCall[] = [];
    const configured = withTimeout(
      providerOf(async () => resultOf([])),
      5_000,
    );
    const defaulted = providerOf(async () => resultOf([]));
    const now = Date.now();

    await withCore(countingCore(seen), async () => {
      await openEditorScript(await sessions.console(configured), scriptOf("SELECT 1")).runUnit(0, asIs, now);
      await openEditorScript(await sessions.console(defaulted), scriptOf("SELECT 1")).runUnit(0, asIs, now);
    });

    expect(seen.map((call) => call.ctx.deadline)).toEqual([
      now + 5_000 + EXECUTE_SLACK_MS,
      now + DEFAULT_QUERY_TIMEOUT + EXECUTE_SLACK_MS,
    ]);
  });

  test("a unit its deadline stops answers StudioTimeoutRefusal in the statement's sentence, outcome unknown, and its later failure is logged by kind and code only", async () => {
    const secret = marker();
    const pending = Promise.withResolvers<QueryResult>();
    const provider = withTimeout(
      providerOf(() => pending.promise),
      1,
    );
    const script = scriptOf("SELECT 1; SELECT 2");

    const warned = await warningsOf(async () => {
      const outcome = await openEditorScript(await sessions.console(provider), script).runUnit(
        0,
        asIs,
        startFor(provider, 30),
      );
      const stopped = failedWith(outcome);

      expect(stopped).toBeInstanceOf(StudioTimeoutRefusal);
      expect((stopped as Error).message).toBe(
        executeViewsFor(statementTimeoutOf(provider), script.signal).view.deadlineSentence,
      );
      expect(errorOutcome(stopped)).toBe("unknown");
      pending.reject(new Error(secret));
      await turn();
      await turn();
    });

    expect(warned).toEqual([
      [
        "A statement Studio stopped waiting for failed afterwards",
        { route: ROUTE, kind: "internal", code: "INTERNAL_ERROR" },
      ],
    ]);
    expect(JSON.stringify(warned)).not.toContain(secret);
  });

  test("a unit whose request leaves answers QueryCancelledError at once, and the core sends its run's cancel once", async () => {
    const reached = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<QueryResult>();
    const cancelQuery = mock<(runId: string) => Promise<boolean>>(async () => {
      pending.reject(new QueryCancelledError("The query was cancelled."));
      return true;
    });
    const provider = providerOf(
      () => {
        reached.resolve();
        return pending.promise;
      },
      { cancelQuery },
    );
    const controller = new AbortController();
    const queryId = marker();

    const warned = await warningsOf(async () => {
      const running = openEditorScript(
        await sessions.console(provider),
        scriptOf("SELECT 1", { signal: controller.signal, queryId }),
      ).runUnit(0, asIs);
      await reached.promise;
      controller.abort(new DOMException("The request went away.", "AbortError"));
      const stopped = failedWith(await running);

      expect(stopped).toBeInstanceOf(QueryCancelledError);
      expect(errorOutcome(stopped)).toBe("unknown");
      await turn();
      await turn();
    });

    expect(cancelQuery.mock.calls).toEqual([[queryId]]);
    // The cancelled call's own failure after the stop is logged by kind and code; the legacy bridge logged none for a
    // run whose cancel it had sent, before LibreDB, the last legacy engine, moved into its provider package (#3182).
    expect(warned).toEqual([
      [
        "A statement Studio stopped waiting for failed afterwards",
        { route: ROUTE, kind: "cancelled", code: "QUERY_CANCELLED" },
      ],
    ]);
  });

  test("a unit whose page waits for the large-page slot past its deadline answers the slot's sentence", async () => {
    const slot = await holdLargePageSlot();
    const mebibyte = "x".repeat(MIB);
    const provider = providerOf(async () => resultOf([{ n: mebibyte }, { n: mebibyte }, { n: mebibyte }]));
    const script = scriptOf("SELECT n FROM t; SELECT 1");

    // A deadline about 300 ms out, which the page spends waiting for the slot.
    const outcome = await openEditorScript(await sessions.console(provider), script).runUnit(
      0,
      asIs,
      startFor(provider, 300),
    );
    await slot.release();
    const stopped = failedWith(outcome);

    expect(stopped).toBeInstanceOf(StudioTimeoutRefusal);
    expect((stopped as Error).message).toBe(
      executeViewsFor(statementTimeoutOf(provider), script.signal).stopView({
        kind: "stopped",
        reason: undefined,
        waitingFor: "large-page-slot",
        settled: Promise.resolve(),
      }).deadlineSentence,
    );
    expect((stopped as Error).message).toContain("waited for another large page");
    expect(errorOutcome(stopped)).toBe("unknown");
  });

  test("a unit started after its request left is refused before the call and reaches no provider", async () => {
    const endOpenQueryTransaction = mock<(scope: string) => Promise<string>>(async () => "rolled-back");
    const provider = providerOf(async () => resultOf([]), { endOpenQueryTransaction });
    const controller = new AbortController();
    controller.abort(new DOMException("The request went away.", "AbortError"));
    const opened = openEditorScript(
      await sessions.console(provider),
      scriptOf("SELECT 1; SELECT 2", { signal: controller.signal }),
    );

    const refused = failedWith(await opened.runUnit(0, asIs));

    expect(refused).toBeInstanceOf(QueryCancelledError);
    expect(errorOutcome(refused)).toBe("not-sent");
    expect(provider.query).not.toHaveBeenCalled();
    // A script none of whose units reached its provider ends no scope.
    expect(await opened.end()).toEqual({ offered: true, openTransaction: "none" });
    expect(endOpenQueryTransaction).not.toHaveBeenCalled();
  });

  test("a provider's error passes as the same object", async () => {
    const thrown = new Error(marker());
    const provider = providerOf(async () => {
      throw thrown;
    });

    expect(
      failedWith(await openEditorScript(await sessions.console(provider), scriptOf("SELECT 1")).runUnit(0, asIs)),
    ).toBe(thrown);
  });
});

describe("a script's scope", () => {
  test("the script's scope is ended once after its last unit, under a cleanup context of its own", async () => {
    const endOpenQueryTransaction = mock<(scope: string) => Promise<string>>(async () => "rolled-back");
    const provider = providerOf(async () => resultOf([]), { endOpenQueryTransaction });
    const controller = new AbortController();
    const seen: SeenCall[] = [];
    const ends: { request: EndScopeRequest; ctx: CallContext }[] = [];
    const script = scriptOf("BEGIN; INSERT INTO t VALUES (1)", { signal: controller.signal });

    const before = Date.now();
    const ended = await withCore(countingCore(seen, ends), async () => {
      const opened = openEditorScript(await sessions.console(provider), script);
      await opened.runUnit(0, asIs);
      await opened.runUnit(1, asIs);
      expect(endOpenQueryTransaction).not.toHaveBeenCalled();
      controller.abort(new DOMException("The request went away.", "AbortError"));
      return opened.end();
    });
    const after = Date.now();

    expect(ended).toEqual({ offered: true, openTransaction: "rolled-back" });
    expect(ends).toHaveLength(1);
    expect(ends[0]?.request).toEqual({ scope: seen[0]?.request.scope as string });
    expect(seen[1]?.request.scope).toBe(seen[0]?.request.scope as string);
    expect(endOpenQueryTransaction.mock.calls).toEqual([[seen[0]?.request.scope as string]]);
    expect(ends[0]?.ctx.deadline).toBeGreaterThanOrEqual(before + CLEANUP_DEADLINE_MS);
    expect(ends[0]?.ctx.deadline).toBeLessThanOrEqual(after + CLEANUP_DEADLINE_MS);
    expect(ends[0]?.ctx.signal.aborted).toBe(false);
  });

  test("a provider that ends nothing is sent no scope and asked to end none", async () => {
    const provider = providerOf(async () => resultOf([]));
    const seen: SeenCall[] = [];
    const ends: { request: EndScopeRequest; ctx: CallContext }[] = [];

    const ended = await withCore(countingCore(seen, ends), async () => {
      const opened = openEditorScript(await sessions.console(provider), scriptOf("SELECT 1; SELECT 2"));
      await opened.runUnit(0, asIs);
      await opened.runUnit(1, asIs);
      return opened.end();
    });

    expect(ended).toEqual({ offered: false });
    expect(seen.map((call) => Object.hasOwn(call.request, "scope"))).toEqual([false, false]);
    expect(ends).toEqual([]);
  });

  test("after a unit Studio stopped waiting for, the scope is ended once that unit settled, and an end that fails is logged by kind and code only", async () => {
    const secret = marker();
    const reached = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<QueryResult>();
    const endReached = Promise.withResolvers<void>();
    const endOpenQueryTransaction = mock<(scope: string) => Promise<string>>(async () => {
      endReached.resolve();
      throw new Error(secret);
    });
    const provider = providerOf(
      () => {
        reached.resolve();
        return pending.promise;
      },
      { endOpenQueryTransaction },
    );
    const controller = new AbortController();
    const ends: { request: EndScopeRequest; ctx: CallContext }[] = [];

    const warned = await warningsOf(async () => {
      await withCore(countingCore([], ends), async () => {
        const opened = openEditorScript(
          await sessions.console(provider),
          scriptOf("BEGIN; SELECT 1", { signal: controller.signal }),
        );
        const running = opened.runUnit(0, asIs);
        await reached.promise;
        controller.abort(new DOMException("The request went away.", "AbortError"));
        expect(failedWith(await running)).toBeInstanceOf(QueryCancelledError);

        expect(await opened.end()).toEqual({ offered: true, openTransaction: "none" });
        await turn();
        expect(endOpenQueryTransaction).not.toHaveBeenCalled();
        pending.resolve(resultOf([]));
        await endReached.promise;
        await turn();
        await turn();
      });
    });

    expect(ends).toHaveLength(1);
    expect(endOpenQueryTransaction).toHaveBeenCalledTimes(1);
    expect(warned).toEqual([
      [
        "Ending the transaction a run Studio stopped waiting for may have left open failed",
        { route: ROUTE, kind: "internal", code: "INTERNAL_ERROR" },
      ],
    ]);
    expect(JSON.stringify(warned)).not.toContain(secret);
  });

  test("a package script unit whose request leaves sends the package's cancel with its run id, and the scope is ended once its call settled", async () => {
    const queryId = marker();
    const reached = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<ExecuteAnswer>();
    const { entry, session, seen, ends } = packageScriptEntry(() => {
      reached.resolve();
      return pending.promise;
    });
    const endReached = Promise.withResolvers<void>();
    const endScope = session.endScope;
    session.endScope = async (request, ctx) => {
      const answer = await endScope(request, ctx);
      endReached.resolve();
      return answer;
    };
    const controller = new AbortController();

    const opened = openEditorScript(
      entryConsoleTarget(entry, PACKAGE_CONNECTION),
      scriptOf("BEGIN; SELECT 1", { signal: controller.signal, queryId }),
    );
    const running = opened.runUnit(0, asIs);
    await reached.promise;
    controller.abort(new DOMException("The request went away.", "AbortError"));
    expect(failedWith(await running)).toBeInstanceOf(QueryCancelledError);
    // The core sent the package's cancel once, with the run id the execute was sent.
    expect(session.cancel.mock.calls.map((call) => call[0])).toEqual([{ runId: queryId }]);

    // The script is answered at once; its scope is ended once the stopped unit's call settled.
    expect(await opened.end()).toEqual({ offered: true, openTransaction: "none" });
    await turn();
    expect(ends).toEqual([]);
    expect(entry.running).toBe(1);
    pending.resolve({
      results: [rowsSource([{ name: "n" }], [])],
      warnings: [],
      executionTimeMs: 1,
      pageApplied: false,
    });
    await endReached.promise;
    await turn();
    expect(ends).toHaveLength(1);
    expect(ends.map((end) => end.request)).toEqual([{ scope: seen[0]?.request.scope as string }]);
    expect(entry.running).toBe(0);
  });
});

const TRANSACTION_ROUTE = "api/db/transaction";

/** A postgres transaction provider standing in a transaction, whose queryInTransaction answers what `answer` gives. */
function transactionProviderOf(
  answer: (sql: string) => Promise<QueryResult>,
  extra: Record<string, unknown> = {},
): DatabaseProvider &
  TransactionProvider & {
    query: ReturnType<typeof mock>;
    prepareQuery: ReturnType<typeof mock>;
    queryInTransaction: ReturnType<typeof mock>;
    isInTransaction: ReturnType<typeof mock>;
  } {
  return Object.assign(
    providerOf(async () => {
      throw new Error("A statement inside the transaction reached the provider's plain query.");
    }),
    {
      beginTransaction: mock(async () => {}),
      commitTransaction: mock(async () => {}),
      rollbackTransaction: mock(async () => {}),
      isInTransaction: mock(() => true),
      queryInTransaction: mock<(sql: string) => Promise<QueryResult>>((sql) => answer(sql)),
    },
    extra,
  ) as never;
}

/** A script inside a transaction of `sql` as the transaction route opens it, each member overridable. */
function transactionScriptOf(sql: string, over: Partial<TransactionScriptRun> = {}): TransactionScriptRun {
  return {
    units: splitExecutionUnits(sql, POSTGRES_GRAMMAR),
    options: { limit: 50 },
    rows: VALUE_ROWS,
    signal: new AbortController().signal,
    route: TRANSACTION_ROUTE,
    ...over,
  };
}

/** Runs every unit of `run` on `provider` in order, stopping at the first that did not answer. */
async function runAllInTransaction(
  provider: DatabaseProvider & TransactionProvider,
  run: TransactionScriptRun,
): Promise<TransactionUnitOutcome<QueryResult>[]> {
  const opened = openTransactionScript(await sessions.console(provider), run);
  const outcomes: TransactionUnitOutcome<QueryResult>[] = [];
  for (let index = 0; index < run.units.length; index++) {
    // oxlint-disable-next-line no-await-in-loop -- the units run in order, as the route runs them.
    const outcome = await opened.runUnit(index, asIs);
    outcomes.push(outcome);
    if (outcome.kind !== "answered") break;
  }
  return outcomes;
}

/** The error of an unanswered outcome, beside its `settled`; any other outcome fails the case. */
function unansweredWith<T>(outcome: TransactionUnitOutcome<T>): { error: Error; settled: Promise<void> } {
  if (outcome.kind !== "unanswered")
    throw new Error(`The unit was expected to be unanswered, and it was ${outcome.kind}.`);
  return { error: outcome.error, settled: outcome.settled };
}

/** The error of a failed outcome; any other outcome fails the case. */
function failedInTransaction<T>(outcome: TransactionUnitOutcome<T>): unknown {
  if (outcome.kind !== "failed") throw new Error(`The unit was expected to fail, and it was ${outcome.kind}.`);
  return outcome.error;
}

/** A core around the real one whose page records count their releases in `releases`. */
function releaseCountingCore(releases: { count: number }) {
  return (real: HostCore): HostCore => ({
    ...real,
    executeCall: async (...args) => {
      const record = await real.executeCall(...args);
      if (record.kind !== "page") return record;
      return {
        ...record,
        release: () => {
          releases.count += 1;
          record.release();
        },
      };
    },
  });
}

describe("openTransactionScript", () => {
  test("each unit of a script inside a transaction is one host core execute sent with transaction, on the session itself, a fresh request and a context of deadline, signal, env and the session's socket egress alone", async () => {
    // Each unit ran on a transaction script unit session of the legacy bridge's own before LibreDB, the last legacy
    // engine, moved into its provider package (#3182); a package's units run on its session itself.
    const provider = transactionProviderOf(async () => resultOf([{ n: 1 }]));
    const seen: SeenCall[] = [];

    const outcomes = await withCore(countingCore(seen), () =>
      runAllInTransaction(provider, transactionScriptOf("SELECT 1; SELECT 2; SELECT 3")),
    );

    expect(outcomes.map((outcome) => outcome.kind)).toEqual(["answered", "answered", "answered"]);
    expect(seen).toHaveLength(3);
    expect(new Set(seen.map((call) => call.session)).size).toBe(1);
    expect(new Set(seen.map((call) => call.request)).size).toBe(3);
    expect(new Set(seen.map((call) => call.ctx)).size).toBe(3);
    for (const call of seen) {
      expect(call.session.calls.console.transaction).toBe("offered");
      expect(call.request.transaction).toBe(true);
      expect(Object.isFrozen(call.request)).toBe(true);
      expect(Object.isFrozen(call.ctx)).toBe(true);
      expect(Reflect.ownKeys(call.ctx).sort()).toEqual(["deadline", "env", "signal", "socketEgress"]);
      expect(call.ctx.signal.aborted).toBe(false);
    }
    expect(provider.queryInTransaction.mock.calls).toEqual([["SELECT 1"], ["SELECT 2"], ["SELECT 3 LIMIT 51"]]);
    expect(provider.query).not.toHaveBeenCalled();

    const opened = openTransactionScript(await sessions.console(provider), transactionScriptOf("SELECT 1"));
    expect(() => opened.runUnit(1, asIs)).toThrow(
      "The editor's script inside a transaction was asked for its unit at index 1, and it holds 1, a defect of the caller.",
    );
  });

  test("every unit of a script inside a transaction but the last asks every row and the last is sent with the bound Studio writes for the request's page, with no run id and no scope", async () => {
    // The last unit asked the request's page of the legacy bridge, whose provider's prepare wrote it, before LibreDB,
    // the last legacy engine, moved into its provider package (#3182); PostgreSQL's record states that Studio writes
    // it.
    const seen: SeenCall[] = [];
    const provider = transactionProviderOf(async () => resultOf([{ n: 1 }]));

    await withCore(countingCore(seen), () =>
      runAllInTransaction(
        provider,
        transactionScriptOf("SELECT 1; SELECT 2; SELECT 3", { options: { limit: 50, offset: 100 } }),
      ),
    );

    expect(seen.map((call) => call.request)).toEqual([
      { statement: "SELECT 1", page: { unlimited: true }, transaction: true },
      { statement: "SELECT 2", page: { unlimited: true }, transaction: true },
      { statement: "SELECT 3 LIMIT 51 OFFSET 100", page: { unlimited: true }, transaction: true },
    ]);
    for (const call of seen) expect(Object.keys(call.request).sort()).toEqual(["page", "statement", "transaction"]);
    expect(provider.prepareQuery).not.toHaveBeenCalled();
  });

  test("a transaction script unit's answer is built from the session's result before its page record is released exactly once, even when building it throws", async () => {
    const result = resultOf([{ n: 1 }, { n: 2 }]);
    const provider = transactionProviderOf(async () => result);
    const releases = { count: 0 };
    let releasedAtBuild: number | undefined;
    const thrown = new Error(marker());

    const [answered, failed] = await withCore(releaseCountingCore(releases), async () => {
      const opened = openTransactionScript(
        await sessions.console(provider),
        transactionScriptOf("SELECT n FROM t; SELECT n FROM t"),
      );
      const first = await opened.runUnit(0, (built) => {
        releasedAtBuild = releases.count;
        return built;
      });
      const second = await opened.runUnit(1, () => {
        throw thrown;
      });
      return [first, second] as const;
    });

    expect(answered).toEqual({ kind: "answered", value: pageOf(result), sessionState: "in-transaction" });
    expect(releasedAtBuild).toBe(0);
    expect(failedInTransaction(failed)).toBe(thrown);
    expect(releases.count).toBe(2);
  });

  test("a transaction script unit whose rows fill more than one page answers the ones that fit and says it is limited, and the script goes on", async () => {
    const mebibyte = "x".repeat(MIB);
    const rows = Array.from({ length: 40 }, () => ({ n: mebibyte }));
    const provider = transactionProviderOf(async () => resultOf(rows));

    const outcomes = await runAllInTransaction(provider, transactionScriptOf("SELECT n FROM t; SELECT n FROM t"));

    expect(outcomes.map((outcome) => outcome.kind === "answered" && outcome.value)).toEqual([
      { ...pageOf(resultOf(rows.slice(0, 31)), { wasLimited: true }), rowCount: 40 },
      pageOf(resultOf(rows.slice(0, 31)), { wasLimited: true }),
    ]);
  });

  test("a script inside a transaction opened without a page is sent as written and answers no row", async () => {
    const provider = transactionProviderOf(async () => resultOf([{ n: 1 }, { n: 2 }]));

    const outcomes = await runAllInTransaction(
      provider,
      transactionScriptOf("SELECT 1; SELECT * FROM t", { options: undefined }),
    );

    expect(provider.queryInTransaction.mock.calls).toEqual([["SELECT 1"], ["SELECT * FROM t"]]);
    expect(
      outcomes.map((outcome) => outcome.kind === "answered" && [outcome.value.rows, outcome.value.rowCount]),
    ).toEqual([
      [[], 2],
      [[], 2],
    ]);
  });

  test("a transaction script unit row larger than one page is unanswered with StudioByteBudgetRefusal, its call settled", async () => {
    const wide = "x".repeat(33 * MIB);
    const provider = transactionProviderOf(async () => resultOf([{ wide }]));

    const { error, settled } = unansweredWith(
      await openTransactionScript(await sessions.console(provider), transactionScriptOf("SELECT wide FROM t")).runUnit(
        0,
        asIs,
      ),
    );

    expect(error).toBeInstanceOf(StudioByteBudgetRefusal);
    expect(error.message).toMatch(
      /^A row of the result is larger than the 33554432 bytes one page of a result may hold, so Studio answers no page of it\.$/,
    );
    expect(errorOutcome(error)).toBe("unknown");
    expect(await settled).toBeUndefined();
  });

  test("a value nested past the value codec's depth bound in a transaction script unit is the unit's error in the codec's sentence", async () => {
    let deep: unknown = 1;
    for (let depth = 0; depth < 300; depth++) deep = { d: deep };
    const provider = transactionProviderOf(async () => resultOf([{ n: deep }]));

    const refused = failedInTransaction(
      await openTransactionScript(await sessions.console(provider), transactionScriptOf("SELECT n FROM t")).runUnit(
        0,
        asIs,
      ),
    );

    expect((refused as Error).name).toBe("ValueCodecError");
    expect((refused as Error).message).toStartWith(
      "The value codec cannot encode a value nested deeper than 256 arrays and objects",
    );
  });

  test("each unit of a script inside a package's transaction is one host core execute on the session itself, sent with transaction, every row asked of a unit but the last, its answer built from its page and counted on the entry", async () => {
    const seen: { request: ExecuteRequest; running: number }[] = [];
    const env = envReader([], () => undefined);
    const session: ConsoleSession = {
      calls: {
        console: {
          execute: { honours: ["offset"] },
          cancel: "not-offered",
          endScope: "not-offered",
          transaction: "offered",
        },
        objects: { tree: "not-offered", source: "not-offered" },
        maintenance: { run: "not-offered", preview: "not-offered" },
        monitoring: { panel: "not-offered", poolStats: "not-offered" },
      },
      readOnlyStatements: false,
      execute: async (request) => {
        seen.push({ request, running: entry.running });
        return {
          results: [rowsSource([{ name: "n" }], [[1], [2]], 2)],
          warnings: [],
          executionTimeMs: 6,
          pageApplied: true,
          // The second unit leaves no transaction open, as a server that commits DDL by itself does.
          sessionState: seen.length === 1 ? "in-transaction" : "not-in-transaction",
        };
      },
    };
    const entry = {
      opened: { session, env },
      engine: NO_PAGING,
      running: 0,
      lastUsed: 0,
    } as unknown as CachedSession;
    const connection = { id: "p", name: "p", type: "acmescript" } as unknown as EngineConnection;
    const target = entryConsoleTarget(entry, connection);
    const runningAtBuild: number[] = [];

    const opened = openTransactionScript(target, transactionScriptOf("SELECT 1; SELECT 2", { options: { limit: 1 } }));
    const outcomes: TransactionUnitOutcome<QueryResult>[] = [];
    for (const index of [0, 1]) {
      // oxlint-disable-next-line no-await-in-loop -- the units run in order, as the route runs them.
      const outcome = await opened.runUnit(index, (result) => {
        runningAtBuild.push(entry.running);
        return result;
      });
      outcomes.push(outcome);
      expect(entry.running).toBe(0);
    }

    expect(seen.map((call) => call.request)).toEqual([
      { statement: "SELECT 1", page: { unlimited: true }, transaction: true },
      { statement: "SELECT 2", page: { limit: 2, offset: 0 }, transaction: true },
    ]);
    expect(seen.map((call) => call.running)).toEqual([1, 1]);
    // The entry counts each unit until its page was read and released.
    expect(runningAtBuild).toEqual([1, 1]);
    const first = pageOf(
      { rows: [{ n: 1 }], fields: ["n"], rowCount: 1, executionTime: 6 },
      { limit: 1, wasLimited: true },
    );
    expect(outcomes).toEqual([
      { kind: "answered", value: { ...first, rowCount: 2 }, sessionState: "in-transaction" },
      { kind: "answered", value: first, sessionState: "not-in-transaction" },
    ]);
    expect(entry.lastUsed > 0).toBe(true);
  });

  test("a unit of a script inside a transaction on a console target whose session offers no transaction is refused before the call as console.transaction not offered, not-sent, and reaches no provider", async () => {
    const provider = providerOf(async () => resultOf([{ n: 1 }]));

    // A failure, never unanswered: the core refused the request before the call, so the session's state is unchanged.
    const refused = failedInTransaction(
      await openTransactionScript(await sessions.console(provider), transactionScriptOf("SELECT 1")).runUnit(0, asIs),
    );

    expect(refused).toBeInstanceOf(FacetNotOfferedError);
    expect(errorOutcome(refused)).toBe("not-sent");
    expect([(refused as FacetNotOfferedError).facet, (refused as FacetNotOfferedError).operation]).toEqual([
      "console",
      "transaction",
    ]);
    expect(provider.query).not.toHaveBeenCalled();
    expect(provider.prepareQuery).not.toHaveBeenCalled();
  });

  test("a script inside a transaction opened before the host core is installed throws by name and calls no provider", async () => {
    const provider = transactionProviderOf(async () => resultOf([]));
    const target = await sessions.console(provider);
    const real = hostCore();
    forgetHostCore();
    let thrown: unknown;
    try {
      openTransactionScript(target, transactionScriptOf("SELECT 1"));
    } catch (error) {
      thrown = error;
    } finally {
      installHostCore(real, "test");
    }

    expect(thrown).toBeInstanceOf(HostCoreBootOrderError);
    expect(provider.queryInTransaction).not.toHaveBeenCalled();
    expect(provider.prepareQuery).not.toHaveBeenCalled();
    expect(provider.isInTransaction).not.toHaveBeenCalled();
  });
});

describe("a transaction script unit's wait", () => {
  test("a transaction script unit's deadline is its connection's statement timeout plus ten seconds from the unit's start", async () => {
    const seen: SeenCall[] = [];
    const configured = withTimeout(
      transactionProviderOf(async () => resultOf([])),
      5_000,
    );
    const defaulted = transactionProviderOf(async () => resultOf([]));
    const now = Date.now();

    await withCore(countingCore(seen), async () => {
      await openTransactionScript(await sessions.console(configured), transactionScriptOf("SELECT 1")).runUnit(
        0,
        asIs,
        now,
      );
      await openTransactionScript(await sessions.console(defaulted), transactionScriptOf("SELECT 1")).runUnit(
        0,
        asIs,
        now,
      );
    });

    expect(seen.map((call) => call.ctx.deadline)).toEqual([
      now + 5_000 + EXECUTE_SLACK_MS,
      now + DEFAULT_QUERY_TIMEOUT + EXECUTE_SLACK_MS,
    ]);
  });

  test("a transaction script unit its deadline stops is unanswered with StudioTimeoutRefusal in the statement's sentence, its later failure logged by kind and code only, and nothing cancelled", async () => {
    const secret = marker();
    const pending = Promise.withResolvers<QueryResult>();
    const cancelQuery = mock<(runId: string) => Promise<boolean>>(async () => true);
    const provider = withTimeout(
      transactionProviderOf(() => pending.promise, { cancelQuery }),
      1,
    );
    const run = transactionScriptOf("SELECT 1; SELECT 2");
    let settledAfter = false;

    const warned = await warningsOf(async () => {
      const outcome = await openTransactionScript(await sessions.console(provider), run).runUnit(
        0,
        asIs,
        startFor(provider, 30),
      );
      const { error, settled } = unansweredWith(outcome);

      expect(error).toBeInstanceOf(StudioTimeoutRefusal);
      expect(error.message).toBe(executeViewsFor(statementTimeoutOf(provider), run.signal).view.deadlineSentence);
      expect(errorOutcome(error)).toBe("unknown");
      const settling = settled.then(() => {
        settledAfter = true;
      });
      await turn();
      expect(settledAfter).toBe(false);
      pending.reject(new Error(secret));
      await settling;
      await turn();
    });

    expect(settledAfter).toBe(true);
    expect(cancelQuery).not.toHaveBeenCalled();
    expect(warned).toEqual([
      [
        "A statement Studio stopped waiting for failed afterwards",
        { route: TRANSACTION_ROUTE, kind: "internal", code: "INTERNAL_ERROR" },
      ],
    ]);
    expect(JSON.stringify(warned)).not.toContain(secret);
  });

  test("a transaction script unit whose request leaves is unanswered with QueryCancelledError at once, and nothing cancelled", async () => {
    const reached = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<QueryResult>();
    const cancelQuery = mock<(runId: string) => Promise<boolean>>(async () => true);
    const provider = transactionProviderOf(
      () => {
        reached.resolve();
        return pending.promise;
      },
      { cancelQuery },
    );
    const controller = new AbortController();

    const running = openTransactionScript(
      await sessions.console(provider),
      transactionScriptOf("SELECT 1", { signal: controller.signal }),
    ).runUnit(0, asIs);
    await reached.promise;
    controller.abort(new DOMException("The request went away.", "AbortError"));
    const { error, settled } = unansweredWith(await running);

    expect(error).toBeInstanceOf(QueryCancelledError);
    expect(errorOutcome(error)).toBe("unknown");
    pending.resolve(resultOf([]));
    await settled;
    await turn();
    expect(cancelQuery).not.toHaveBeenCalled();
  });

  test("a transaction script unit whose page waits for the large-page slot past its deadline answers the slot's sentence", async () => {
    const slot = await holdLargePageSlot();
    const mebibyte = "x".repeat(MIB);
    const provider = transactionProviderOf(async () => resultOf([{ n: mebibyte }, { n: mebibyte }, { n: mebibyte }]));
    const run = transactionScriptOf("SELECT n FROM t; SELECT 1");

    // A deadline about 300 ms out, which the page spends waiting for the slot.
    const outcome = await openTransactionScript(await sessions.console(provider), run).runUnit(
      0,
      asIs,
      startFor(provider, 300),
    );
    await slot.release();
    const { error } = unansweredWith(outcome);

    expect(error).toBeInstanceOf(StudioTimeoutRefusal);
    expect(error.message).toBe(
      executeViewsFor(statementTimeoutOf(provider), run.signal).stopView({
        kind: "stopped",
        reason: undefined,
        waitingFor: "large-page-slot",
        settled: Promise.resolve(),
      }).deadlineSentence,
    );
    expect(errorOutcome(error)).toBe("unknown");
  });

  test("a transaction script unit started after its request left is refused before the call and reaches no provider", async () => {
    const provider = transactionProviderOf(async () => resultOf([]));
    const controller = new AbortController();
    controller.abort(new DOMException("The request went away.", "AbortError"));

    const refused = failedInTransaction(
      await openTransactionScript(
        await sessions.console(provider),
        transactionScriptOf("SELECT 1; SELECT 2", { signal: controller.signal }),
      ).runUnit(0, asIs),
    );

    expect(refused).toBeInstanceOf(QueryCancelledError);
    expect(errorOutcome(refused)).toBe("not-sent");
    expect(provider.queryInTransaction).not.toHaveBeenCalled();
    expect(provider.isInTransaction).not.toHaveBeenCalled();
  });

  test("a transaction script unit's provider error passes as the same object", async () => {
    const thrown = new Error(marker());
    const provider = transactionProviderOf(async () => {
      throw thrown;
    });

    expect(
      failedInTransaction(
        await openTransactionScript(await sessions.console(provider), transactionScriptOf("SELECT 1")).runUnit(0, asIs),
      ),
    ).toBe(thrown);
  });
});
