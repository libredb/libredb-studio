/**
 * The data profile's reads on a provider package's console target (src/lib/api/profile-reads.ts):
 * each read the profile route composes runs through the host core's console execute on the composed statement form the
 * target states, exactly as written, and the sample on the console session asking a page of its own; each read under a
 * deadline of its own, the target's statement timeout plus the host's slack from that read's start, and the request's
 * signal, answering the accessor's classes when it does not answer. The target is a session of PostgreSQL's committed
 * package over a provider double (tests/helpers/mock-provider.ts `mockProviderSessions`); the reads ran on a legacy
 * provider's bridged target before LibreDB, the last legacy engine, moved into its provider package (#3182).
 * tests/unit/lib/api/package-paging.test.ts holds the same reads on a package's console target of its own.
 *
 * The real host core is installed for the file; a case that needs to see the call installs the recording core around
 * it. A deadline case sets the facade's clock so the deadline is 30 ms out and settles the read with a plain `await`
 * before asserting. A bounded Node child held a provider that never answers over the legacy bridge's target until
 * LibreDB, the last legacy engine, moved into its provider package (#3182); restating it on a package session's target
 * is backlog PP398. A `process.on("unhandledRejection")` counter must read zero after every abandoned read settled.
 */
import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { EXECUTE_SLACK_MS, executeViewsFor } from "@/lib/api/editor-query";
import { openProfileReads } from "@/lib/api/profile-reads";
import { errorKind, errorOutcome } from "@/lib/db/error-record";
import { QueryCancelledError, StudioByteBudgetRefusal, StudioTimeoutRefusal } from "@/lib/db/errors";
import { providerTextScrub } from "@/lib/db/operations/provider-text";
import type { DatabaseProvider, PreparedQuery, QueryPrepareOptions } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, HostCoreBootOrderError, hostCore, installHostCore } from "@/lib/provider-host/instance";
import type { QueryResult } from "@/lib/types";
import { createMockProvider, mockProviderSessions, statementTimeoutOf } from "../../../helpers/mock-provider";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { withRecordingHostCore } from "../../../helpers/recording-host-core";

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

/** PostgreSQL's committed package over the double a case opens (tests/helpers/mock-provider.ts `mockProviderSessions`). */
const sessions = await mockProviderSessions();
beforeAll(() => installServerCatalog(sessions.catalog));
afterAll(forgetServerCatalog);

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

const ROUTE = "profile-reads-test";
/** The statement timeout every provider here is built with, so a deadline is known to the millisecond. */
const STATEMENT_TIMEOUT_MS = 1_000;
const marker = (): string => randomUUID();

const resultOf = (rows: Record<string, unknown>[]): QueryResult => ({
  rows,
  fields: Object.keys(rows[0] ?? { n: 1 }),
  rowCount: rows.length,
  executionTime: 2,
});

/** A limiter that honours the limit it is asked for, as a provider's own limiter does. */
const honouredLimit = (statement: string, options?: QueryPrepareOptions): PreparedQuery => ({
  query: `${statement} LIMIT ${options?.limit}`,
  wasLimited: true,
  limit: options?.limit ?? 0,
  offset: 0,
});

/** A provider whose plain query answers what `answer` gives, and whose prepare honours the limit it is asked for. */
function providerOf(answer: () => Promise<QueryResult>) {
  const reached = Promise.withResolvers<void>();
  const query = mock<(...args: unknown[]) => Promise<QueryResult>>(() => {
    reached.resolve();
    return answer();
  });
  const prepareQuery = mock(honouredLimit);
  const base = createMockProvider();
  const provider: DatabaseProvider = Object.assign(base, {
    query,
    prepareQuery,
    config: { ...base.config, queryTimeout: STATEMENT_TIMEOUT_MS },
  });
  return { provider, query, prepareQuery, reached: reached.promise };
}

/** Core's scrub of the doubles' connection. */
const SCRUB = providerTextScrub(createMockProvider().config, "any");

/**
 * The profile's reads on the console target of a session over `provider` for the request whose signal is `caller`, its
 * late failures logged under `route`, each failure answered as itself.
 */
async function readsOf(provider: DatabaseProvider, caller: AbortSignal, route: string, now?: () => number) {
  return openProfileReads(
    await sessions.console(provider),
    { caller, route, scrub: SCRUB, answer: (error) => error },
    now,
  );
}

/** A clock that reads so the deadline of a read starting now falls `ms` from now: negative for one already passed. */
const deadlineIn = (ms: number) => () => Date.now() - (STATEMENT_TIMEOUT_MS + EXECUTE_SLACK_MS) + ms;

/** What `run` threw; a run that does not throw fails the case. */
async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("The read was expected to fail, and it answered.");
}

/** Every warning `body` logged. */
async function warningsOf(body: (warned: unknown[][]) => Promise<void>): Promise<unknown[][]> {
  const warned: unknown[][] = [];
  const warn = spyOn(logger, "warn").mockImplementation((...args: unknown[]) => {
    warned.push(args);
  });
  try {
    await body(warned);
  } finally {
    warn.mockRestore();
  }
  return warned;
}

/** Turns of the event loop until `done` holds, at most `turns`: a settled read's late port runs within a few. */
async function turnsUntil(done: () => boolean, turns = 20): Promise<void> {
  if (turns === 0 || done()) return;
  await new Promise((resolve) => setImmediate(resolve));
  await turnsUntil(done, turns - 1);
}

describe("openProfileReads: the composed reads", () => {
  test("a profile's composed read is one host core execute call on a composed statement session, its statement exactly as written, every row, and a context of its own deadline, the request's signal, env and the session's socket egress alone", async () => {
    const result = resultOf([{ total: 3 }]);
    const { provider, query, prepareQuery } = providerOf(async () => result);
    const caller = new AbortController();
    const start = Date.now();
    const statement = `SELECT COUNT(*) AS total FROM ${marker()}`;

    const record = await withRecordingHostCore(async (recorded) => {
      const answer = await (await readsOf(provider, caller.signal, ROUTE, () => start)).composed(statement);
      expect(answer).toEqual(result);
      return recorded;
    });

    expect(query.mock.calls.map(([sent]) => sent)).toEqual([statement]);
    expect(prepareQuery).not.toHaveBeenCalled();
    expect(record.executes).toHaveLength(1);
    const [execute] = record.executes;
    expect(execute?.readOnlyStatements).toBe(false);
    expect(execute?.request).toEqual({ statement, page: { unlimited: true } });
    expect(Reflect.ownKeys(execute?.ctx ?? {}).sort()).toEqual(["deadline", "env", "signal", "socketEgress"]);
    expect(execute?.ctx.deadline).toBe(start + STATEMENT_TIMEOUT_MS + EXECUTE_SLACK_MS);
    expect(execute?.ctx.signal.aborted).toBe(false);
    // The read's deadline was released once it settled (#3531): a request that leaves afterwards ends nothing, and one
    // that leaves while the read runs is "a composed read whose request leaves answers the cancel at once".
    caller.abort();
    expect(execute?.ctx.signal.aborted).toBe(false);
  });

  test("each composed read takes a deadline of its own from its start", async () => {
    const { provider } = providerOf(async () => resultOf([{ n: 1 }]));
    const start = Date.now();
    const starts = [start, start + 500];
    const clock = mock(() => starts.shift() as number);

    const record = await withRecordingHostCore(async (recorded) => {
      const reads = await readsOf(provider, new AbortController().signal, ROUTE, clock);
      expect(clock).not.toHaveBeenCalled();
      await reads.composed("SELECT 1");
      await reads.composed("SELECT 2");
      return recorded;
    });

    expect(record.executes.map((execute) => execute.ctx.deadline)).toEqual([
      start + STATEMENT_TIMEOUT_MS + EXECUTE_SLACK_MS,
      start + 500 + STATEMENT_TIMEOUT_MS + EXECUTE_SLACK_MS,
    ]);
    expect(record.executes[0]?.ctx.signal).not.toBe(record.executes[1]?.ctx.signal);
  });

  test("a composed read answers the session's result, and its page is released", async () => {
    // A legacy provider's result was answered by reference on the legacy bridge before LibreDB, the last legacy engine,
    // moved into its provider package (#3182); a package session's is built from its page.
    // Two answers over 1 MiB each wait for the host's large-page slot in turn, so the second answers only once the
    // first released its page; unreleased, it would wait until its deadline, past the test's own timeout.
    const wide = (): QueryResult => resultOf([{ wide: "x".repeat(1_100_000) }, { wide: "y".repeat(1_100_000) }]);
    const first = wide();
    const second = wide();
    const answers = [first, second];
    const { provider } = providerOf(async () => answers.shift() as QueryResult);
    const reads = await readsOf(provider, new AbortController().signal, ROUTE);

    expect(await reads.composed("SELECT wide FROM t")).toEqual(first);
    expect(await reads.composed("SELECT wide FROM t")).toEqual(second);
  });

  test("a composed read its deadline stopped answers Studio's timeout refusal naming the statement timeout, and a later failure is logged by kind and code only", async () => {
    const secret = marker();
    const pending = Promise.withResolvers<QueryResult>();
    const { provider } = providerOf(() => pending.promise);
    const caller = new AbortController();

    const warned = await warningsOf(async (seen) => {
      // A plain await of the read, which its real deadline, 30 ms out, ends.
      const stopped = await failure(async () =>
        (await readsOf(provider, caller.signal, ROUTE, deadlineIn(30))).composed("SELECT 1"),
      );

      expect(stopped).toBeInstanceOf(StudioTimeoutRefusal);
      expect((stopped as Error).message).toBe(
        executeViewsFor(statementTimeoutOf(provider), caller.signal).view.deadlineSentence,
      );
      expect(errorKind(stopped)).toBe("studio-timeout-refusal");
      expect(errorOutcome(stopped)).toBe("unknown");
      pending.reject(new Error(secret));
      await turnsUntil(() => seen.length > 0);
    });

    expect(warned).toEqual([
      [
        "A statement Studio stopped waiting for failed afterwards",
        { route: ROUTE, kind: "internal", code: "INTERNAL_ERROR" },
      ],
    ]);
    expect(JSON.stringify(warned)).not.toContain(secret);
  });

  test("a composed read whose request leaves answers the cancel at once", async () => {
    const pending = Promise.withResolvers<QueryResult>();
    const { provider, reached } = providerOf(() => pending.promise);
    const caller = new AbortController();

    const read = failure(async () => (await readsOf(provider, caller.signal, ROUTE)).composed("SELECT 1"));
    await reached;
    caller.abort();
    const cancelled = await read;
    pending.resolve(resultOf([{ n: 1 }]));
    await pending.promise;

    expect(cancelled).toBeInstanceOf(QueryCancelledError);
    expect(errorKind(cancelled)).toBe("cancelled");
    expect(errorOutcome(cancelled)).toBe("unknown");
  });

  test("a composed read after the request left or past its deadline is refused before the call, not-sent, and never reaches the provider", async () => {
    const { provider, query } = providerOf(async () => resultOf([]));
    const left = new AbortController();
    left.abort();
    const caller = new AbortController();

    const cancelled = await failure(async () => (await readsOf(provider, left.signal, ROUTE)).composed("SELECT 1"));
    const late = await failure(async () =>
      (await readsOf(provider, caller.signal, ROUTE, deadlineIn(-1))).composed("SELECT 1"),
    );

    expect(cancelled).toBeInstanceOf(QueryCancelledError);
    expect(errorOutcome(cancelled)).toBe("not-sent");
    expect(late).toBeInstanceOf(StudioTimeoutRefusal);
    expect((late as Error).message).toBe(
      executeViewsFor(statementTimeoutOf(provider), caller.signal).view.deadlineSentence,
    );
    expect(errorOutcome(late)).toBe("not-sent");
    expect(query).not.toHaveBeenCalled();
  });

  test("a composed read's row larger than one page is refused by the host's page budget", async () => {
    const wide = "x".repeat(33 * 1024 * 1024);
    const { provider } = providerOf(async () => resultOf([{ wide }]));

    const refused = await failure(async () =>
      (await readsOf(provider, new AbortController().signal, ROUTE)).composed("SELECT wide FROM t"),
    );

    expect(refused).toBeInstanceOf(StudioByteBudgetRefusal);
    expect((refused as Error).message).toMatch(
      /^A row of the result is larger than the 33554432 bytes one page of a result may hold, so Studio answers no page of it\.$/,
    );
    expect(errorOutcome(refused)).toBe("unknown");
  });

  test("a composed read whose page the host cut by bytes answers no figure, its refusal handed to the request's answer", async () => {
    // Three rows of 12 MiB each: every row fits a page, and together they pass the page's 32 MiB.
    const rows = Array.from({ length: 3 }, (_, index) => ({ wide: `${index}`.repeat(12 * 1024 * 1024) }));
    const { provider } = providerOf(async () => resultOf(rows));
    const answered: unknown[] = [];
    const reads = openProfileReads(await sessions.console(provider), {
      caller: new AbortController().signal,
      route: ROUTE,
      scrub: SCRUB,
      answer: (error) => {
        answered.push(error);
        return error;
      },
    });

    const refused = await failure(() => reads.composed("SELECT wide FROM t"));

    expect(refused).toBeInstanceOf(StudioByteBudgetRefusal);
    expect((refused as Error).message).toBe(
      "The data profile's read answered more than the 33554432 bytes one page of a result may hold, so Studio answers no figure from it.",
    );
    expect(answered).toEqual([refused]);
  });

  test("a composed read passes the provider's error as the same object", async () => {
    const thrown = new Error(marker());
    const { provider } = providerOf(async () => {
      throw thrown;
    });

    expect(
      await failure(async () => (await readsOf(provider, new AbortController().signal, ROUTE)).composed("SELECT 1")),
    ).toBe(thrown);
  });

  test("opening the profile's reads before the host core is installed throws by name and calls no provider", async () => {
    const { provider, query, prepareQuery } = providerOf(async () => resultOf([]));
    const target = await sessions.console(provider);
    const real = hostCore();
    forgetHostCore();
    let thrown: unknown;
    try {
      openProfileReads(target, {
        caller: new AbortController().signal,
        route: ROUTE,
        scrub: SCRUB,
        answer: (error) => error,
      });
    } catch (error) {
      thrown = error;
    } finally {
      installHostCore(real, "test");
    }

    expect(thrown).toBeInstanceOf(HostCoreBootOrderError);
    expect(query).not.toHaveBeenCalled();
    expect(prepareQuery).not.toHaveBeenCalled();
  });
});

describe("openProfileReads: the sample", () => {
  test("the sample is one host core execute call on the console session asking a page of the given rows: the bound Studio writes one row past it where the record states paging, and at most that many rows answered", async () => {
    // The sample asked the page of a legacy provider's own prepare, its rows answered by reference, on the legacy
    // bridge before LibreDB, the last legacy engine, moved into its provider package (#3182); PostgreSQL's record
    // states that Studio writes the bound.
    const six = Array.from({ length: 6 }, (_, id) => ({ id }));
    const three = six.slice(0, 3);
    const answers = [resultOf(six), resultOf(three)];
    const { provider, query, prepareQuery } = providerOf(async () => answers.shift() as QueryResult);
    const caller = new AbortController();
    const start = Date.now();
    const statement = 'SELECT "id" FROM public.users';

    const { record, rows, few } = await withRecordingHostCore(async (recorded) => {
      const reads = await readsOf(provider, caller.signal, ROUTE, () => start);
      return { record: recorded, rows: await reads.sample(statement, 5), few: await reads.sample(statement, 5) };
    });

    expect(record.executes).toHaveLength(2);
    const [execute] = record.executes;
    expect(execute?.readOnlyStatements).toBe(false);
    expect(execute?.request).toEqual({ statement: `${statement} LIMIT 6`, page: { unlimited: true } });
    expect(Reflect.ownKeys(execute?.request ?? {}).sort()).toEqual(["page", "statement"]);
    expect(Reflect.ownKeys(execute?.ctx ?? {}).sort()).toEqual(["deadline", "env", "signal", "socketEgress"]);
    expect(execute?.ctx.deadline).toBe(start + STATEMENT_TIMEOUT_MS + EXECUTE_SLACK_MS);
    // Released once the read settled (#3531), so a request that leaves afterwards ends nothing.
    caller.abort();
    expect(execute?.ctx.signal.aborted).toBe(false);
    expect(prepareQuery).not.toHaveBeenCalled();
    expect(query.mock.calls[0]?.[0]).toBe(`${statement} LIMIT 6`);
    expect(rows).toEqual(six.slice(0, 5));
    expect(few).toEqual(three);
  });

  test("a sample its deadline stopped or whose request left answers the accessor's class", async () => {
    const held = [Promise.withResolvers<QueryResult>(), Promise.withResolvers<QueryResult>()];
    const pending = [...held];
    const secondReached = Promise.withResolvers<void>();
    const { provider } = providerOf(() => {
      if (pending.length === 1) secondReached.resolve();
      return (pending.shift() as PromiseWithResolvers<QueryResult>).promise;
    });
    const caller = new AbortController();

    // A plain await of the sample, which its real deadline, 30 ms out, ends.
    const stopped = await failure(async () =>
      (await readsOf(provider, caller.signal, ROUTE, deadlineIn(30))).sample("SELECT 1", 5),
    );
    const leaving = new AbortController();
    const read = failure(async () => (await readsOf(provider, leaving.signal, ROUTE)).sample("SELECT 1", 5));
    await secondReached.promise;
    leaving.abort();
    const cancelled = await read;
    for (const each of held) each.resolve(resultOf([{ n: 1 }]));
    await Promise.all(held.map((each) => each.promise));

    expect(stopped).toBeInstanceOf(StudioTimeoutRefusal);
    expect((stopped as Error).message).toBe(
      executeViewsFor(statementTimeoutOf(provider), caller.signal).view.deadlineSentence,
    );
    expect(errorOutcome(stopped)).toBe("unknown");
    expect(cancelled).toBeInstanceOf(QueryCancelledError);
    expect(errorOutcome(cancelled)).toBe("unknown");
  });
});
