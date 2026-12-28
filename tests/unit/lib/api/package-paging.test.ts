/**
 * The page Studio writes for a provider package's SQL engine: on an engine whose record states `paging`, the editor's
 * statement (`runEditorQuery` in src/lib/api/editor-query.ts) sends the statement Studio wrote its page into as an
 * every-row call, read one row past the page as the proof of a next one, and offer that next page only for a bound
 * Studio wrote; a statement Studio did not rewrite is sent as written, answers every row its page holds, and is refused
 * a non-zero offset before anything is sent.
 *
 * The engine is planted (tests/helpers/planted-sql-engine.ts), its id generated at run time, its grammar the SDK's
 * minimal manifest's and its unpaged ending a made-up clause, `KEEP <word>`. Its session is a fake whose execute honours
 * no request field and reads the statement it is sent as a small engine would: a trailing `LIMIT n [OFFSET m]` cuts its
 * table, any other statement answers every row it holds.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { VALUE_ROWS } from "@/lib/api/page-rows";
import { randomUUID } from "node:crypto";
import {
  type CallContext,
  type Column,
  type ExecuteAnswer,
  type ExecuteRequest,
  envReader,
  PAGE_MAX_BYTES,
  rowsSource,
} from "@libredb/provider-sdk/calls";
import type { ComposedCalls } from "@libredb/provider-sdk/manifest";
import { EXECUTE_SLACK_MS, runEditorQuery } from "@/lib/api/editor-query";
import { openProfileReads } from "@/lib/api/profile-reads";
import { entryConsoleTarget } from "@/lib/api/session-target";
import type { CachedSession } from "@/lib/db/factory";
import { errorOutcome } from "@/lib/db/error-record";
import { StudioOffsetRefusal, StudioTimeoutRefusal } from "@/lib/db/errors";
import { providerTextScrub } from "@/lib/db/operations/provider-text";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import type { QueryPrepareOptions } from "@/lib/db/types";
import { appendedBoundNote } from "@/lib/db/utils/query-limiter";
import type { ConsoleSession } from "@/lib/provider-host/core/console";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import type { DatabaseConnection } from "@/lib/types";
import { PLANTED_PLAN_FUNCTIONS, plantedPlanFormat, withHostPaging } from "../../../helpers/package-catalog";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(() => forgetHostCore());

const ROUTE = "package-paging-test";
const scrub = providerTextScrub(
  { id: "c1", name: "Prod", type: "postgres", host: "db.internal" } as DatabaseConnection,
  "any",
);
const connection = { id: "p", name: "p", type: "acmepaging", queryTimeout: 60_000 } as unknown as EngineConnection;

/** The planted unpaged ending: a statement that ends in `KEEP <word>` is sent as written. */
const KEEP_ENDING = { source: "\\bKEEP\\s+[A-Z]+\\s*$", flags: "i" } as const;

/** A planted engine whose record states that Studio writes its pages, under a reviewed grammar. */
const HOST_PAGED = plantedSqlEngine({ edit: withHostPaging([KEEP_ENDING]) }).record;

/** The one column every fake answer holds. */
const COLUMNS: readonly Column[] = [{ name: "n", type: "int8" }];

/** The calls of a session whose execute honours `honours` and nothing else, offering no facet. */
function callsOf(honours: readonly string[]): ComposedCalls {
  return {
    console: {
      execute: { honours: [...honours] } as ComposedCalls["console"]["execute"],
      cancel: "not-offered",
      endScope: "not-offered",
      transaction: "not-offered",
    },
    objects: { tree: "not-offered", source: "not-offered" },
    maintenance: { run: "not-offered", preview: "not-offered" },
    monitoring: { panel: "not-offered", poolStats: "not-offered" },
  };
}

/** The trailing bound a statement ends in, as the fake engine reads it, or none. */
function trailingBound(statement: string): { limit: number; offset: number } | undefined {
  const bound = /\bLIMIT\s+(\d+)(?:\s+OFFSET\s+(\d+))?\s*;?\s*$/i.exec(statement);
  if (bound === null) return undefined;
  return { limit: Number(bound[1]), offset: Number(bound[2] ?? 0) };
}

interface FakeEngine {
  /** Each request its execute was sent, in order. */
  readonly requests: ExecuteRequest[];
  readonly entry: CachedSession;
  readonly session: ConsoleSession;
}

/**
 * A package's cache entry whose engine record is `engine`, over a session that honours `honours` and answers a table of
 * `size` rows: cut by the statement's trailing bound where it ends in one, every row otherwise; `cell` is each row's
 * value, and `fail`, where given, is what its execute throws instead.
 */
function fakeEngine(
  engine: EngineRecord,
  size: number,
  options: { honours?: readonly string[]; cell?: (n: number) => unknown; fail?: Error } = {},
): FakeEngine {
  const requests: ExecuteRequest[] = [];
  const cell = options.cell ?? ((n: number) => BigInt(n));
  const session: ConsoleSession = {
    calls: callsOf(options.honours ?? []),
    readOnlyStatements: false,
    execute: async (request): Promise<ExecuteAnswer> => {
      requests.push(request);
      if (options.fail !== undefined) throw options.fail;
      const bound = trailingBound(request.statement);
      const from = bound?.offset ?? 0;
      const to = bound === undefined ? size : Math.min(size, from + bound.limit);
      const rows = Array.from({ length: Math.max(0, to - from) }, (_, index) => [cell(from + index)]);
      return { results: [rowsSource(COLUMNS, rows)], warnings: [], executionTimeMs: 1, pageApplied: false };
    },
  };
  const entry = {
    opened: { session, env: envReader([], () => undefined) },
    engine,
    running: 0,
    lastUsed: 0,
  } as unknown as CachedSession;
  return { requests, entry, session };
}

/** Runs `statement` on `fake`'s console target with `options` and `params`, as the query route runs it. */
function editorRun(fake: FakeEngine, statement: string, options: QueryPrepareOptions = {}, params?: unknown[]) {
  return runEditorQuery(entryConsoleTarget(fake.entry, connection), {
    statement,
    options,
    rows: VALUE_ROWS,
    ...(params === undefined ? {} : { params }),
    signal: new AbortController().signal,
    route: ROUTE,
    scrub,
  });
}

/** Runs `statement` on `fake`'s console target marked as a statement Studio composed, as the query route runs a plan. */
function composedRun(fake: FakeEngine, statement: string, options: QueryPrepareOptions = {}) {
  return runEditorQuery(entryConsoleTarget(fake.entry, connection), {
    statement,
    options,
    rows: VALUE_ROWS,
    composed: true,
    signal: new AbortController().signal,
    route: ROUTE,
    scrub,
  });
}

/** The error `run` rejects with. */
async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("nothing was rejected");
}

describe("the editor's page on a host-paged package engine", () => {
  test("the host writes a declared SQL engine's page and offers the next one only for a bound it wrote", async () => {
    const fake = fakeEngine(HOST_PAGED, 1000);

    const first = await editorRun(fake, "SELECT * FROM t");
    expect(fake.requests.map(({ statement, page }) => ({ statement, page }))).toEqual([
      { statement: "SELECT * FROM t LIMIT 501", page: { unlimited: true } },
    ]);
    expect(first.body.rows).toHaveLength(500);
    expect(first.body.pagination).toEqual({
      limit: 500,
      offset: 0,
      hasMore: true,
      totalReturned: 500,
      wasLimited: true,
    });

    // The next page is a statement Studio wrote, and the session is sent no offset; a last page of exactly the limit
    // has no next page (#1440).
    const next = await editorRun(fake, "SELECT * FROM t", { offset: 500 });
    expect(fake.requests[1]).toEqual({ statement: "SELECT * FROM t LIMIT 501 OFFSET 500", page: { unlimited: true } });
    // A 64-bit integer cell is answered as its digits, a legacy provider's row form (`packageRows`).
    expect(next.body.rows[0]).toEqual({ n: "500" });
    expect(next.body.pagination).toEqual({
      limit: 500,
      offset: 500,
      hasMore: false,
      totalReturned: 500,
      wasLimited: false,
    });

    // Bound params ride with the written statement unchanged, on a package that honours them.
    const bound = fakeEngine(HOST_PAGED, 1000, { honours: ["params"] });
    await editorRun(bound, "SELECT * FROM t WHERE n > $1", { limit: 2 }, [7]);
    expect(bound.requests).toEqual([
      { statement: "SELECT * FROM t WHERE n > $1 LIMIT 3", page: { unlimited: true }, params: [7] },
    ]);

    // An unbounded page (`unlimited`) is one page of 100,000 rows, written the same way.
    const big = fakeEngine(HOST_PAGED, 100_002, { cell: () => 1 });
    const all = await editorRun(big, "SELECT * FROM t", { unlimited: true });
    expect(big.requests.map(({ statement }) => statement)).toEqual(["SELECT * FROM t LIMIT 100001"]);
    expect(all.body.rows).toHaveLength(100_000);
    expect(all.body.pagination).toMatchObject({ limit: 100_000, hasMore: true, wasLimited: true });

    // A page the host cut by bytes under a bound it wrote has a next page.
    const wide = "w".repeat(Math.ceil(PAGE_MAX_BYTES / 400));
    const cut = fakeEngine(HOST_PAGED, 1000, { cell: () => wide });
    const cutPage = await editorRun(cut, "SELECT * FROM t");
    expect(cutPage.body.rows.length).toBeLessThan(500);
    expect(cutPage.body.pagination).toMatchObject({ hasMore: true, wasLimited: true });
  });

  test("a statement the host did not rewrite is never offered a next page", async () => {
    // A write that returns rows, and more of them than the page.
    const write = "INSERT INTO t (n) SELECT n FROM s RETURNING n";
    for (const statement of [
      write,
      "SELECT * FROM t LIMIT 700",
      "SELECT * FROM t KEEP ROWS",
      "EXPLAIN SELECT * FROM t",
    ]) {
      const fake = fakeEngine(HOST_PAGED, 600);
      // oxlint-disable-next-line no-await-in-loop -- each statement runs on its own fake, one after another.
      const answer = await editorRun(fake, statement);
      expect(fake.requests).toEqual([{ statement, page: { unlimited: true } }]);
      // Every row it answered within the page's bytes, and no next page.
      expect([statement, answer.body.rows.length]).toEqual([statement, 600]);
      expect([statement, answer.body.pagination]).toEqual([
        statement,
        { limit: 500, offset: 0, hasMore: false, totalReturned: 600, wasLimited: false },
      ]);
    }
  });

  test("a non-zero offset on a statement the host did not rewrite is refused before anything is sent", async () => {
    const write = "INSERT INTO t (n) SELECT n FROM s RETURNING n";
    for (const statement of [
      write,
      "SELECT * FROM t LIMIT 700",
      "SELECT * FROM t KEEP ROWS",
      "EXPLAIN SELECT * FROM t",
    ]) {
      const fake = fakeEngine(HOST_PAGED, 600);
      // oxlint-disable-next-line no-await-in-loop -- the first run lands before the refused next page is asked.
      await editorRun(fake, statement);
      // oxlint-disable-next-line no-await-in-loop -- each statement's refusal is read before the next one runs.
      const refused = await rejection(() => editorRun(fake, statement, { offset: 500 }));
      expect(refused).toBeInstanceOf(StudioOffsetRefusal);
      expect(errorOutcome(refused)).toBe("not-sent");
      expect((refused as Error).message).toContain("Studio did not write a page into this statement");
      expect((refused as Error).message).not.toContain(statement);
      // The write ran once: the click and the hand-made request alike are refused before the execute.
      expect([statement, fake.requests.length]).toEqual([statement, 1]);
    }
  });

  test("an engine error that points into the bound Studio wrote says so, and one about the user's own text does not", async () => {
    const intoBound = () => new Error('syntax error at or near "LIMIT"');
    const written = await rejection(() =>
      editorRun(fakeEngine(HOST_PAGED, 1, { fail: intoBound() }), "SELECT * FROM t"),
    );
    expect((written as Error).message).toBe(`syntax error at or near "LIMIT" ${appendedBoundNote("LIMIT 501")}`);
    // A statement sent as written gets no note, whatever its error names.
    const asWritten = await rejection(() =>
      editorRun(fakeEngine(HOST_PAGED, 1, { fail: intoBound() }), "SELECT * FROM t LIMIT 5"),
    );
    expect((asWritten as Error).message).toBe('syntax error at or near "LIMIT"');
    // An error about the user's own text gets none.
    const own = await rejection(() =>
      editorRun(fakeEngine(HOST_PAGED, 1, { fail: new Error('syntax error at or near "FROM"') }), "SELECT * FROM t"),
    );
    expect((own as Error).message).toBe('syntax error at or near "FROM"');
  });

  test("a frozen package error that points into the bound Studio wrote is answered as a new error carrying the note, the package's own as its cause", async () => {
    const frozen = Object.freeze(new Error('syntax error at or near "LIMIT"'));
    const noted = await rejection(() => editorRun(fakeEngine(HOST_PAGED, 1, { fail: frozen }), "SELECT * FROM t"));
    expect(noted).not.toBe(frozen);
    expect(noted).toBeInstanceOf(Error);
    expect((noted as Error).message).toBe(`syntax error at or near "LIMIT" ${appendedBoundNote("LIMIT 501")}`);
    expect((noted as Error).cause).toBe(frozen);
    // The package's own error is left as it was.
    expect(frozen.message).toBe('syntax error at or near "LIMIT"');
  });

  test("a text of more than one statement that leads with SELECT is sent as written, with no bound and no next page, and refused a non-zero offset", async () => {
    const text = "SELECT * FROM t; DELETE FROM t";
    const fake = fakeEngine(HOST_PAGED, 600);
    const answer = await editorRun(fake, text);
    expect(fake.requests).toEqual([{ statement: text, page: { unlimited: true } }]);
    expect(answer.body.pagination).toMatchObject({ hasMore: false, wasLimited: false });
    const refused = await rejection(() => editorRun(fake, text, { offset: 500 }));
    expect(refused).toBeInstanceOf(StudioOffsetRefusal);
    expect(errorOutcome(refused)).toBe("not-sent");
    expect(fake.requests).toHaveLength(1);
    // A single statement still pages.
    const single = fakeEngine(HOST_PAGED, 600);
    await editorRun(single, "SELECT * FROM t;");
    expect(single.requests).toEqual([{ statement: "SELECT * FROM t LIMIT 501;", page: { unlimited: true } }]);
  });
});

describe("the editor's page on a package engine that states no paging", () => {
  test("a session-paged package is offered a next page only for a page its session says it applied", async () => {
    const unpaged = plantedSqlEngine().record;
    expect(unpaged.paging).toBeNull();
    const answering = (pageApplied: boolean) => {
      const requests: ExecuteRequest[] = [];
      const session: ConsoleSession = {
        calls: callsOf(["offset"]),
        readOnlyStatements: false,
        execute: async (request) => {
          requests.push(request);
          const rows = Array.from({ length: 3 }, (_, index) => [BigInt(index)]);
          return { results: [rowsSource(COLUMNS, rows)], warnings: [], executionTimeMs: 1, pageApplied };
        },
      };
      const entry = {
        opened: { session, env: envReader([], () => undefined) },
        engine: unpaged,
        running: 0,
        lastUsed: 0,
      } as unknown as CachedSession;
      return { requests, entry, session };
    };
    const applied = answering(true);
    const appliedPage = await editorRun(applied, "SELECT * FROM t", { limit: 2, offset: 4 });
    // The session is sent the caller's page, one row past it, as before.
    expect(applied.requests).toEqual([{ statement: "SELECT * FROM t", page: { limit: 3, offset: 4 } }]);
    expect(appliedPage.body.pagination).toMatchObject({ hasMore: true });
    // A session that says it did not apply the page answers the same rows at every offset: no next page.
    const notApplied = answering(false);
    const notAppliedPage = await editorRun(notApplied, "SELECT * FROM t", { limit: 2, offset: 4 });
    expect(notAppliedPage.body.pagination).toMatchObject({ hasMore: false });
  });

  test("a session that applied no page answers every row it holds, since the rows past a cut could never be asked for", async () => {
    const unpaged = fakeEngine(plantedSqlEngine().record, 1200);
    const { body } = await editorRun(unpaged, "READ t", { limit: 500 });
    expect(unpaged.requests).toEqual([{ statement: "READ t", page: { limit: 501, offset: 0 } }]);
    expect(body.rows).toHaveLength(1200);
    expect(body.pagination).toEqual({
      limit: 500,
      offset: 0,
      hasMore: false,
      totalReturned: 1200,
      wasLimited: false,
    });
  });

  test("the last unit of a script answers every row of a session that applied no page", async () => {
    const unpaged = fakeEngine(plantedSqlEngine().record, 1200);
    const form = entryConsoleTarget(unpaged.entry, connection).scriptUnit({
      unit: { sql: "READ t", statements: [{ sql: "READ t" }] } as never,
      read: { page: { limit: 500 } },
      rows: VALUE_ROWS,
      scrub,
      route: ROUTE,
    });
    const limits = (pageApplied: boolean) =>
      form.pumpLimits({ results: [], warnings: [], executionTimeMs: 0, pageApplied }).maxRows;
    expect(limits(false)).toBe(Number.MAX_SAFE_INTEGER);
    expect(limits(true)).toBe(501);
  });
});

describe("a statement Studio composed on a package engine", () => {
  /** A planted engine whose record states no paging, its session sent the caller's page for an unmarked run. */
  const UNPAGED = plantedSqlEngine().record;

  test("a composed statement and a plan statement are sent as built", async () => {
    expect(UNPAGED.paging).toBeNull();
    // The plan statement a declared statement function builds, the planted one of tests/helpers/package-catalog.ts.
    if (HOST_PAGED.statementGrammar === null) throw new Error("no grammar to build with");
    const built = PLANTED_PLAN_FUNCTIONS.plantedPlanStatement(
      plantedPlanFormat(),
      "SELECT * FROM t",
      "estimate",
      HOST_PAGED.statementGrammar,
    );
    if (!("statement" in built)) throw new Error("the planted statement function declines SELECT * FROM t");
    const plan = built.statement;

    for (const engine of [HOST_PAGED, UNPAGED]) {
      for (const [statement, options] of [
        ["SELECT * FROM t", {}],
        ["SELECT * FROM t", { unlimited: true }],
        [plan, {}],
      ] as const) {
        const fake = fakeEngine(engine, 600);
        // oxlint-disable-next-line no-await-in-loop -- each statement runs on its own fake, one after another.
        const answer = await composedRun(fake, statement, options);
        // Sent as composed, every row within the page's bytes, no next page.
        expect(fake.requests).toEqual([{ statement, page: { unlimited: true } }]);
        expect([statement, answer.body.rows.length]).toEqual([statement, 600]);
        expect([statement, answer.body.pagination]).toEqual([
          statement,
          { limit: 500, offset: 0, hasMore: false, totalReturned: 600, wasLimited: false },
        ]);
      }
    }

    // The same text unmarked is paged as before: written on the host-paged engine, the caller's page on the other.
    const written = fakeEngine(HOST_PAGED, 600);
    await editorRun(written, "SELECT * FROM t");
    expect(written.requests).toEqual([{ statement: "SELECT * FROM t LIMIT 501", page: { unlimited: true } }]);
    const sessionPaged = fakeEngine(UNPAGED, 600);
    await editorRun(sessionPaged, "SELECT * FROM t");
    expect(sessionPaged.requests).toEqual([{ statement: "SELECT * FROM t", page: { limit: 501, offset: 0 } }]);

    // A page the host cut by bytes answers the rows it holds, limited, with no next page.
    const wide = "w".repeat(Math.ceil(PAGE_MAX_BYTES / 400));
    const cut = fakeEngine(HOST_PAGED, 1000, { cell: () => wide });
    const cutPage = await composedRun(cut, "SELECT * FROM t");
    expect(cutPage.body.rows.length).toBeLessThan(1000);
    expect(cutPage.body.pagination).toMatchObject({ hasMore: false, wasLimited: true });

    // An engine error carries no bound note: the text sent is the composed one.
    const failed = await rejection(() =>
      composedRun(fakeEngine(HOST_PAGED, 1, { fail: new Error('syntax error at or near "LIMIT"') }), "SELECT * FROM t"),
    );
    expect((failed as Error).message).toBe('syntax error at or near "LIMIT"');
  });

  test("a composed statement asked at a non-zero offset is refused before anything is sent", async () => {
    for (const engine of [HOST_PAGED, UNPAGED]) {
      const fake = fakeEngine(engine, 600, { honours: ["offset"] });
      // oxlint-disable-next-line no-await-in-loop -- each engine's refusal is read before the next one runs.
      const refused = await rejection(() => composedRun(fake, "SELECT * FROM t", { offset: 500 }));
      expect(refused).toBeInstanceOf(StudioOffsetRefusal);
      expect(errorOutcome(refused)).toBe("not-sent");
      expect((refused as Error).message).toContain("Studio did not write a page into this statement");
      expect(fake.requests).toHaveLength(0);
    }
  });
});

describe("the data profile's reads on a package engine", () => {
  /** A planted engine whose record states no paging, its session sent the caller's page for an unmarked read. */
  const UNPAGED = plantedSqlEngine().record;
  /** The connection's statement timeout plus the host's slack: a read's deadline from its start. */
  const DEADLINE_MS = (connection.queryTimeout as number) + EXECUTE_SLACK_MS;

  /** What each execute of `fake` was handed: the entry's running count while it ran, and its context's environment. */
  function seenBy(fake: FakeEngine): { running: number; env: unknown }[] {
    const seen: { running: number; env: unknown }[] = [];
    const execute = fake.session.execute.bind(fake.session);
    Object.assign(fake.session, {
      execute: (request: ExecuteRequest, ctx: CallContext) => {
        seen.push({ running: fake.entry.running, env: ctx.env });
        return execute(request, ctx);
      },
    });
    return seen;
  }

  /** The profile's reads on `fake`'s console target, each failure answered by `answer`, the deadline read off `now`. */
  function readsOn(fake: FakeEngine, answer: (error: unknown) => unknown = (error) => error, now?: () => number) {
    const target = entryConsoleTarget(fake.entry, connection);
    return openProfileReads(target, { caller: new AbortController().signal, route: ROUTE, scrub, answer }, now);
  }

  test("a package's composed read is sent exactly as composed, every row as its page, on the entry's own session with its declared environment, and counted on the entry while it runs", async () => {
    const count = "SELECT COUNT(*) AS total FROM t";
    for (const engine of [HOST_PAGED, UNPAGED]) {
      const fake = fakeEngine(engine, 600);
      const seen = seenBy(fake);
      // oxlint-disable-next-line no-await-in-loop -- each engine's read is answered before the next one runs.
      const result = await readsOn(fake).composed(count);
      expect(fake.requests).toEqual([{ statement: count, page: { unlimited: true } }]);
      expect(Reflect.ownKeys(fake.requests[0] ?? {}).sort()).toEqual(["page", "statement"]);
      expect(seen).toEqual([{ running: 1, env: (fake.entry.opened as { env: unknown }).env }]);
      expect(fake.entry.running).toBe(0);
      // Every row the session answered, each cell in a legacy provider's row form.
      expect(result.rows).toHaveLength(600);
      expect(result.rows[599]).toEqual({ n: "599" });
    }
  });

  test("a package's sample is its statement asked a page of five: the bound Studio wrote where its record states paging, the session's page where it states none, and at most five rows answered", async () => {
    const statement = "SELECT n FROM t";
    const written = fakeEngine(HOST_PAGED, 1000);
    const writtenRows = await readsOn(written).sample(statement, 5);
    expect(written.requests).toEqual([{ statement: "SELECT n FROM t LIMIT 6", page: { unlimited: true } }]);
    expect(writtenRows).toEqual([0, 1, 2, 3, 4].map((n) => ({ n: String(n) })));

    const sessionPaged = fakeEngine(UNPAGED, 1000);
    const sessionRows = await readsOn(sessionPaged).sample(statement, 5);
    expect(sessionPaged.requests).toEqual([{ statement, page: { limit: 6, offset: 0 } }]);
    expect(sessionRows).toEqual([0, 1, 2, 3, 4].map((n) => ({ n: String(n) })));

    // A table of fewer rows than the page answers every one of them.
    const few = await readsOn(fakeEngine(UNPAGED, 3)).sample(statement, 5);
    expect(few).toHaveLength(3);
  });

  test("a package's failed read is thrown as the request's answer of it, and a read its deadline stopped stays counted on its entry until the call it stopped waiting for has settled", async () => {
    const raised = new Error(randomUUID());
    const answered = new Error(randomUUID());
    const handed: unknown[] = [];
    const answer = (error: unknown): unknown => {
      handed.push(error);
      return error === raised ? answered : error;
    };
    const failing = fakeEngine(UNPAGED, 1, { fail: raised });
    expect(await rejection(() => readsOn(failing, answer).composed("SELECT 1"))).toBe(answered);
    expect(await rejection(() => readsOn(failing, answer).sample("SELECT n FROM t", 5))).toBe(answered);
    expect(handed).toEqual([raised, raised]);
    expect(failing.entry.running).toBe(0);

    // A read whose deadline falls 30 ms out, settled by a plain await before any assertion.
    const held = Promise.withResolvers<ExecuteAnswer>();
    const reached = Promise.withResolvers<void>();
    const holding = fakeEngine(UNPAGED, 1);
    Object.assign(holding.session, {
      execute: () => {
        reached.resolve();
        return held.promise;
      },
    });
    handed.length = 0;
    const stopped = await rejection(() =>
      readsOn(holding, answer, () => Date.now() - DEADLINE_MS + 30).composed("SELECT 1"),
    );
    await reached.promise;
    expect(stopped).toBeInstanceOf(StudioTimeoutRefusal);
    expect(handed).toEqual([stopped]);
    expect(holding.entry.running).toBe(1);
    held.resolve({ results: [rowsSource(COLUMNS, [])], warnings: [], executionTimeMs: 1, pageApplied: false });
    await held.promise;
    for (let turn = 0; turn < 20 && holding.entry.running !== 0; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one turn of the event loop at a time, until the stop settled.
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(holding.entry.running).toBe(0);
  });
});
