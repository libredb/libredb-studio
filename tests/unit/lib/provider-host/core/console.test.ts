/**
 * The host core's console calls (src/lib/provider-host/core/console.ts): each call is checked before it is made, an
 * execute held to its session's read-only policy too, and refused as a record, runs on a context and request frozen in
 * place, is waited for until the call's signal, has its first result pumped and every other result closed, and a stop
 * sends the run's cancel under a cleanup context of its own while the abandoned run keeps its handler.
 *
 * Every session here is a fake whose `execute`, `cancel` and sources the test drives through promises it settles
 * itself; no assertion follows a timer. A late handler resolves a promise the test awaits, so an abandoned rejection
 * with no handler fires while the test runs and fails it. `console-bounds.test.ts` holds a run that never settles with
 * a real deadline in a bounded Node child, and `console-pages.test.ts` the page budget the execute runs under. Each test
 * runs on console calls bound to a page budget of its own.
 */
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  BATCH_MAX_BYTES,
  type BatchLimit,
  type CallContext,
  type CallRefusal,
  CallRefusalError,
  type CancelAnswer,
  type CancelRequest,
  CLEANUP_DEADLINE_MS,
  envReader,
  type ExecuteAnswer,
  type ExecuteRequest,
  PAGE_MAX_BYTES,
  type PumpLimits,
  type ResultSource,
  type RowBatch,
  rowsSource,
  type SocketEgress,
  sparseRowsSource,
} from "@libredb/provider-sdk/calls";
import type { ComposedCalls, MetadataOnlyOperation } from "@libredb/provider-sdk/manifest";
import {
  type ConsoleSession,
  cancelCall,
  consoleCalls,
  type ExecuteCall,
  type ExecuteRecord,
  type HostCallPorts,
  type PageLimits,
} from "@/lib/provider-host/core/console";
import { createPageBudget, type PageTaker } from "@/lib/provider-host/core/page-budget";
import { createMockProvider } from "../../../../helpers/mock-provider";

let executeCall: ExecuteCall;

beforeEach(() => {
  executeCall = consoleCalls(createPageBudget(1)).executeCall;
});

const HOUR = 3_600_000;
const marker = (): string => randomUUID();

/** A session's calls: both request fields honoured unless told otherwise, cancel offered unless told otherwise. */
function callsOf(
  options: { readonly honours?: ("params" | "offset" | "readOnly")[]; readonly cancel?: boolean } = {},
): ComposedCalls {
  return {
    console: {
      execute: { honours: options.honours ?? ["params", "offset"] },
      cancel: options.cancel === false ? "not-offered" : "offered",
      endScope: "not-offered",
      transaction: "not-offered",
    },
    objects: { tree: "not-offered", source: "not-offered" },
    maintenance: { run: "not-offered", preview: "not-offered" },
    monitoring: { panel: "not-offered", poolStats: "not-offered" },
  };
}

function contextOf(controller = new AbortController(), deadline = Date.now() + HOUR): CallContext {
  return { deadline, signal: controller.signal, env: envReader([], () => undefined) };
}

function requestOf(over: Partial<ExecuteRequest> = {}): ExecuteRequest {
  return { statement: `select ${marker()}`, page: { limit: 2, offset: 0 }, ...over };
}

const LIMITS: PumpLimits = { maxRows: 2, maxBytes: PAGE_MAX_BYTES, batchMaxBytes: BATCH_MAX_BYTES };

/** An answer over `results`. */
function answerOf(results: readonly ResultSource[], over: Partial<ExecuteAnswer> = {}): ExecuteAnswer {
  return { results, warnings: [], executionTimeMs: 4, pageApplied: true, ...over };
}

/** A source over `rows` of one column that counts its pulls and its closes. */
function counted(rows: readonly (readonly unknown[])[], rowCount?: number) {
  const inner = rowsSource([{ name: "v" }], rows, rowCount);
  const seen = { pulls: 0, closes: 0 };
  const closed = Promise.withResolvers<void>();
  const source: ResultSource = {
    columns: inner.columns,
    ...(rowCount === undefined ? {} : { rowCount }),
    next: (limit: BatchLimit) => {
      seen.pulls += 1;
      return inner.next(limit);
    },
    close: async () => {
      seen.closes += 1;
      closed.resolve();
    },
  };
  return { source, seen, closed: closed.promise };
}

/** Ports whose late and cancel-failed handlers record each error and resolve a promise with the first. */
function portsOf() {
  const late: unknown[] = [];
  const cancelFailed: unknown[] = [];
  const firstLate = Promise.withResolvers<unknown>();
  const firstCancelFailed = Promise.withResolvers<unknown>();
  const ports: HostCallPorts = {
    late: (error) => {
      late.push(error);
      firstLate.resolve(error);
    },
    cancelFailed: (error) => {
      cancelFailed.push(error);
      firstCancelFailed.resolve(error);
    },
  };
  return { ports, late, cancelFailed, firstLate: firstLate.promise, firstCancelFailed: firstCancelFailed.promise };
}

interface Seen {
  readonly request: unknown;
  readonly ctx: CallContext;
}

/** A session whose execute answers what `answer` gives, recording each call; cancel answers `cancelled`. */
function sessionOf(
  answer: (request: ExecuteRequest, ctx: CallContext) => Promise<ExecuteAnswer>,
  options: {
    readonly calls?: ComposedCalls;
    readonly cancel?: (request: CancelRequest, ctx: CallContext) => Promise<CancelAnswer>;
  } = {},
) {
  const executes: Seen[] = [];
  const cancels: Seen[] = [];
  const executeCalled = Promise.withResolvers<void>();
  const cancelCalled = Promise.withResolvers<void>();
  const cancel = options.cancel ?? (async () => ({ cancelled: true }));
  const session: ConsoleSession = {
    calls: options.calls ?? callsOf(),
    readOnlyStatements: false,
    execute: (request, ctx) => {
      executes.push({ request, ctx });
      executeCalled.resolve();
      return answer(request, ctx);
    },
    cancel: (request, ctx) => {
      cancels.push({ request, ctx });
      cancelCalled.resolve();
      return cancel(request, ctx);
    },
  };
  return { session, executes, cancels, executeCalled: executeCalled.promise, cancelCalled: cancelCalled.promise };
}

/** What `run` threw; a run that does not throw fails the case. */
async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("The call was expected to fail, and it answered.");
}

/** Lets every callback already queued run: one turn of the event loop, never a timer an assertion waits on. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A promise the test settles itself. */
function held<T>() {
  return Promise.withResolvers<T>();
}

/**
 * Result lists of three elements whose middle one the host must neither read nor close: a number, and an accessor
 * that records each read and throws. `reads` lists the accessor's reads.
 */
function laterElementShapes() {
  const number = {
    name: "a number",
    reads: [] as string[],
    results: (first: ResultSource, later: ResultSource) => [first, 42, later] as unknown as ResultSource[],
  };
  const accessor = {
    name: "an accessor",
    reads: [] as string[],
    results: (first: ResultSource, later: ResultSource) => {
      const results: unknown[] = [first];
      Object.defineProperty(results, "1", {
        enumerable: true,
        get: () => {
          accessor.reads.push("element");
          throw new Error(marker());
        },
      });
      results[2] = later;
      return results as ResultSource[];
    },
  };
  return [number, accessor];
}

describe("executeCall", () => {
  test("a call whose signal aborted or whose deadline passed is refused as a record, and the provider is never called", async () => {
    const execute = mock(async () => answerOf([]));
    const session: ConsoleSession = { calls: callsOf(), readOnlyStatements: false, execute };
    const controller = new AbortController();
    const reason = new Error(marker());
    controller.abort(reason);
    const { ports } = portsOf();

    const aborted = await executeCall(session, requestOf(), contextOf(controller), () => LIMITS, ports);
    const late = await executeCall(
      session,
      requestOf(),
      contextOf(new AbortController(), Date.now() - 1),
      () => LIMITS,
      ports,
    );

    expect(aborted).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "call-signal-aborted", pointer: "/signal" }],
      cause: reason,
    });
    expect((aborted as { readonly cause: unknown }).cause).toBe(reason);
    expect(late).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "call-deadline-passed", pointer: "/deadline" }],
    });
    expect(execute).not.toHaveBeenCalled();
  });

  test("a request field the session does not honour is refused as a record before the call", async () => {
    const execute = mock(async () => answerOf([]));
    const session: ConsoleSession = { calls: callsOf({ honours: [] }), readOnlyStatements: false, execute };
    const { ports } = portsOf();

    const params = await executeCall(session, requestOf({ params: [1] }), contextOf(), () => LIMITS, ports);
    const offset = await executeCall(
      session,
      requestOf({ page: { limit: 2, offset: 4 } }),
      contextOf(),
      () => LIMITS,
      ports,
    );
    const scope = await executeCall(session, requestOf({ scope: marker() }), contextOf(), () => LIMITS, ports);

    expect(params).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "request-field-not-honoured", pointer: "/params", name: "params" }],
    });
    expect(offset).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "request-field-not-honoured", pointer: "/page/offset", name: "offset" }],
    });
    expect(scope).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "request-scope-not-offered", pointer: "/scope" }],
    });
    expect(execute).not.toHaveBeenCalled();
  });

  test("a read-only execute is refused before the call on a session not opened for read-only statements, and a plain execute on one that is", async () => {
    const execute = mock(async () => answerOf([counted([[1]]).source]));
    const readOnlyCalls = callsOf({ honours: ["params", "offset", "readOnly"] });
    const statements: ConsoleSession = { calls: readOnlyCalls, readOnlyStatements: true, execute };
    const plainSession: ConsoleSession = { calls: readOnlyCalls, readOnlyStatements: false, execute };
    const readOnly = { budget: { maxRows: 200, maxBytes: 262144 }, mode: "estimate-plan" as const };
    const { ports } = portsOf();

    const plain = await executeCall(statements, requestOf(), contextOf(), () => LIMITS, ports);
    const notOpened = await executeCall(plainSession, requestOf({ readOnly }), contextOf(), () => LIMITS, ports);

    expect(plain).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "request-read-only-missing", pointer: "/readOnly" }],
    });
    expect(notOpened).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "request-read-only-not-opened", pointer: "/readOnly" }],
    });
    expect(execute).not.toHaveBeenCalled();

    const sent = requestOf({ page: { unlimited: true }, readOnly });
    const answered = await executeCall(statements, sent, contextOf(), () => LIMITS, ports);

    expect(answered.kind).toBe("page");
    if (answered.kind === "page") answered.release();
    expect(execute).toHaveBeenCalledTimes(1);
    const [received] = execute.mock.calls[0] as unknown as [ExecuteRequest];
    expect(received).toBe(sent);
    expect(received.readOnly).toBe(readOnly);
    expect(Object.isFrozen(received.readOnly)).toBe(true);
    expect(Object.isFrozen(received.readOnly?.budget)).toBe(true);
  });

  test("every call gets a fresh context and request, frozen at every depth", async () => {
    const fx = sessionOf(async () => answerOf([counted([[1]]).source]));
    const { ports } = portsOf();
    const controller = new AbortController();
    const first = { ctx: contextOf(controller), request: requestOf({ params: [marker(), [1]], runId: marker() }) };
    const second = { ctx: contextOf(controller), request: requestOf() };
    const { env, signal } = first.ctx;

    await executeCall(fx.session, first.request, first.ctx, () => LIMITS, ports);
    await executeCall(fx.session, second.request, second.ctx, () => LIMITS, ports);

    const [one, two] = fx.executes;
    expect(one?.ctx).toBe(first.ctx);
    expect(one?.request).toBe(first.request);
    expect(two?.ctx).toBe(second.ctx);
    expect(two?.request).toBe(second.request);
    const ctx = one?.ctx as CallContext & { deadline: number };
    const request = one?.request as { statement: string; page: { limit: number }; params: unknown[][] };
    expect(Object.isFrozen(ctx)).toBe(true);
    expect(Object.isFrozen(request.page)).toBe(true);
    expect(Object.isFrozen(request.params[1])).toBe(true);
    expect(() => {
      ctx.deadline = 0;
    }).toThrow(TypeError);
    expect(() => {
      request.page.limit = 0;
    }).toThrow(TypeError);
    expect(() => {
      request.params[1]?.push(2);
    }).toThrow(TypeError);
    expect(ctx.signal).toBe(signal);
    expect(ctx.env).toBe(env);
    expect(Object.isFrozen(signal)).toBe(false);
    controller.abort();
    expect(signal.aborted).toBe(true);
  });

  test("the first result is pumped within the limits set from the answer, and every other result is closed once", async () => {
    const first = counted([[1], [2], [3]], 3);
    const second = counted([[4]]);
    const answer = answerOf([first.source, second.source], {
      warnings: [{ message: marker() }],
      executionTimeMs: 7,
      boundApplied: true,
    });
    const fx = sessionOf(async () => answer);
    const pumpLimits = mock<(answer: ExecuteAnswer) => PumpLimits>(() => LIMITS);
    const { ports } = portsOf();

    const record = await executeCall(fx.session, requestOf(), contextOf(), pumpLimits, ports);

    expect(pumpLimits.mock.calls).toHaveLength(1);
    expect(pumpLimits.mock.calls[0]?.[0]).toBe(answer);
    expect(record).toEqual({
      kind: "page",
      page: { rows: [[1], [2]], bytes: 6, end: "row-limit" },
      resultCount: 2,
      rowCount: 3,
      pageApplied: true,
      boundApplied: true,
      executionTimeMs: 7,
      warnings: answer.warnings,
      release: expect.any(Function),
    });
    expect((record as { readonly warnings: unknown }).warnings).not.toBe(answer.warnings);
    expect(first.seen).toEqual({ pulls: 1, closes: 1 });
    expect(second.seen).toEqual({ pulls: 0, closes: 1 });

    const empty = await executeCall(
      sessionOf(async () => answerOf([], { pageApplied: false })).session,
      requestOf(),
      contextOf(),
      () => LIMITS,
      ports,
    );
    expect(empty).toEqual({
      kind: "page",
      page: { rows: [], bytes: 0, end: "done" },
      resultCount: 0,
      pageApplied: false,
      executionTimeMs: 4,
      warnings: [],
      release: expect.any(Function),
    });
  });

  test("an answer member the host does not read is not carried into the page record", async () => {
    const { ports } = portsOf();
    const answer = Object.assign(answerOf([rowsSource([{ name: "v" }], [[1]])]), {
      explainPlan: { plan: marker() },
      [marker()]: marker(),
    });

    const record = await executeCall(
      sessionOf(async () => answer).session,
      requestOf(),
      contextOf(),
      () => LIMITS,
      ports,
    );

    expect(record).toEqual({
      kind: "page",
      page: { rows: [[1]], bytes: 3, end: "done" },
      resultCount: 1,
      pageApplied: true,
      executionTimeMs: 4,
      warnings: [],
      release: expect.any(Function),
    });
    if (record.kind !== "page") throw new Error(`the answer was not a page: ${JSON.stringify(record)}`);
    record.release();
  });

  test("a page record carries sparseRows only for a first result that stated it", async () => {
    const { ports } = portsOf();
    const columns = [{ name: "id" }, { name: "state" }];
    const absent = ["a", undefined];
    const run = (results: readonly ResultSource[]) =>
      executeCall(sessionOf(async () => answerOf(results)).session, requestOf(), contextOf(), () => LIMITS, ports);

    const sparse = await run([sparseRowsSource(columns, [absent, ["b", null]])]);
    if (sparse.kind !== "page") throw new Error(`the answer was not a page: ${JSON.stringify(sparse)}`);
    expect(sparse.sparseRows).toBe(true);
    expect(sparse.page.rows[0]).toBe(absent);
    expect(sparse.page.bytes).toBe(20);
    sparse.release();

    for (const results of [
      [rowsSource(columns, [["a", null]])],
      [rowsSource(columns, [["a", null]]), sparseRowsSource(columns, [])],
      [],
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one execute at a time, each record released before the next.
      const record = await run(results);
      if (record.kind !== "page") throw new Error(`the answer was not a page: ${JSON.stringify(record)}`);
      expect("sparseRows" in record).toBe(false);
      record.release();
    }

    // A first result whose statement is not true is refused before any pull, and every source is closed once.
    const stated = counted([["a"]]);
    const refused = await run([Object.assign(stated.source, { sparseRows: false })]);
    expect(refused).toEqual({
      kind: "refused",
      called: true,
      refusals: [{ rule: "execute-answer-unreadable", pointer: "/results/0/sparseRows" }],
    });
    expect(stated.seen).toEqual({ pulls: 0, closes: 1 });
  });

  test("a page record carries the statement figures the answer stated, frozen, and none where it stated none", async () => {
    const { ports } = portsOf();
    const stats = [{ key: "rowsRead", label: "Rows read", value: 3, unit: "rows", inline: true as const }];
    const run = (over: Partial<ExecuteAnswer>) =>
      executeCall(
        sessionOf(async () => answerOf([rowsSource([{ name: "v" }], [[1]])], over)).session,
        requestOf(),
        contextOf(),
        () => LIMITS,
        ports,
      );

    const record = await run({ stats });
    if (record.kind !== "page") throw new Error(`the answer was not a page: ${JSON.stringify(record)}`);
    expect(record.stats).toEqual(stats);
    expect(record.stats).not.toBe(stats);
    expect(Object.isFrozen(record.stats)).toBe(true);
    expect(Object.isFrozen(record.stats?.[0])).toBe(true);
    record.release();

    const plain = await run({});
    if (plain.kind !== "page") throw new Error(`the answer was not a page: ${JSON.stringify(plain)}`);
    expect("stats" in plain).toBe(false);
    plain.release();

    const empty = await run({ stats: [] });
    if (empty.kind !== "page") throw new Error(`the answer was not a page: ${JSON.stringify(empty)}`);
    expect("stats" in empty).toBe(false);
    empty.release();
  });

  test("a page record and the taker of its rows are told the columns the rows bring", async () => {
    const { ports } = portsOf();
    const growing = (): ResultSource => {
      const batches: RowBatch[] = [
        { rows: [["a"]], done: false },
        { rows: [["b", 1]], done: false, newColumns: [{ name: "n", type: "int" }] },
        { rows: [[undefined, 2, true]], done: true, newColumns: [{ name: "live" }] },
      ];
      return {
        columns: [{ name: "id" }],
        sparseRows: true,
        next: async () => batches.shift() as RowBatch,
        close: async () => {},
      };
    };
    const limits = { ...LIMITS, maxRows: 10 };
    const run = (over: Partial<PageLimits> = {}) =>
      executeCall(
        sessionOf(async () => answerOf([growing()])).session,
        requestOf(),
        contextOf(),
        () => ({ ...limits, ...over }),
        ports,
      );
    const brought = [{ name: "n", type: "int" }, { name: "live" }];

    const kept = await run();
    if (kept.kind !== "page") throw new Error(`the answer was not a page: ${JSON.stringify(kept)}`);
    expect(kept.page).toMatchObject({ rows: [["a"], ["b", 1], [undefined, 2, true]], newColumns: brought });
    kept.release();

    const taken: unknown[] = [];
    const into: PageTaker = {
      take: (rows, _, newColumns) => taken.push([rows, newColumns]),
      room: () => undefined,
    };
    const handed = await run({ into });
    if (handed.kind !== "page") throw new Error(`the answer was not a page: ${JSON.stringify(handed)}`);
    expect(handed.page).toMatchObject({ rows: [], newColumns: brought });
    expect(taken).toEqual([
      [[["a"]], []],
      [[["b", 1]], [brought[0]]],
      [[[undefined, 2, true]], [brought[1]]],
    ]);
    handed.release();
  });

  test("a page record hands on the JSON texts its first result states, each a row, a column and a text, as its reader walks them", async () => {
    const { ports } = portsOf();
    const columns = [{ name: "id" }, { name: "doc" }];
    const source = (jsonTexts?: unknown) =>
      ({ ...rowsSource(columns, [["a", { n: "9007199254740993" }]]), jsonTexts }) as ResultSource;
    const recordOf = async (results: readonly ResultSource[]) => {
      const { session } = sessionOf(async () => answerOf(results));
      const record = await executeCall(session, requestOf(), contextOf(), () => LIMITS, ports);
      if (record.kind !== "page") throw new Error(`the answer was not a page: ${JSON.stringify(record)}`);
      record.release();
      return record;
    };
    const text = { row: 0, column: 1, text: '{"n": 9007199254740993}' };
    let made = 0;
    const walked = (entries: readonly unknown[]) => ({
      *[Symbol.iterator]() {
        for (const entry of entries) {
          made += 1;
          yield entry;
        }
      },
    });

    // One of a row the page does not hold is the reader's to leave out.
    const record = await recordOf([source(walked([text, { ...text, row: 7 }]))]);
    expect(made).toBe(0);
    for (const entry of record.jsonTexts ?? []) {
      expect(entry).toEqual(text);
      break;
    }
    expect(made).toBe(1);

    // What is no text of a cell is left out, and one that is arrives as its three members and nothing else of its own.
    class Cell {
      readonly row = 0;
      readonly column = 1;
      readonly text = text.text;
    }
    const stated = [
      null,
      "x",
      { ...text, row: -1 },
      { ...text, column: 0.5 },
      { row: 0, text: text.text },
      { ...text, text: 1 },
      new Cell(),
      { ...text, planted: marker() },
    ];
    expect([...((await recordOf([source(stated)])).jsonTexts ?? [])]).toStrictEqual([text, text]);

    // No text to walk: no result, none stated, and the texts of a result that is not read.
    for (const results of [[], [source()], [source(), source([text])]]) {
      // oxlint-disable-next-line no-await-in-loop -- one execute at a time, each record released before the next.
      expect("jsonTexts" in (await recordOf(results))).toBe(false);
    }

    // Texts that cannot be walked, or that are an accessor, are refused as the package's defect, and nothing is walked.
    const getter = Object.defineProperty(source(), "jsonTexts", { get: () => walked([text]), enumerable: true });
    for (const refused of [source({ 0: text, length: 1 }), source(1), getter]) {
      // oxlint-disable-next-line no-await-in-loop -- one execute at a time.
      const answer = await executeCall(
        sessionOf(async () => answerOf([refused])).session,
        requestOf(),
        contextOf(),
        () => LIMITS,
        ports,
      );
      expect(answer).toEqual({
        kind: "refused",
        called: true,
        refusals: [{ rule: "execute-answer-unreadable", pointer: "/results/0/jsonTexts" }],
      });
    }
    expect(made).toBe(1);
  });

  test("a malformed execution time, row count or warning list is refused at the core as the package's defect", async () => {
    const { ports } = portsOf();
    const refusedFor = async (over: Partial<Record<keyof ExecuteAnswer, unknown>>, rowCount?: unknown) => {
      const first = counted([[1]]);
      const second = counted([[2]]);
      const source = (rowCount === undefined ? first.source : { ...first.source, rowCount }) as ResultSource;
      const pumpLimits = mock<(answer: ExecuteAnswer) => PumpLimits>(() => LIMITS);
      const record = await executeCall(
        sessionOf(async () => ({ ...answerOf([source, second.source]), ...over }) as ExecuteAnswer).session,
        requestOf(),
        contextOf(),
        pumpLimits,
        ports,
      );
      expect([first.seen, second.seen]).toEqual([
        { pulls: 0, closes: 1 },
        { pulls: 0, closes: 1 },
      ]);
      expect(pumpLimits.mock.calls).toHaveLength(0);
      return record;
    };
    const refused = (...pointers: string[]): ExecuteRecord => ({
      kind: "refused",
      called: true,
      refusals: pointers.map((pointer) => ({ rule: "execute-answer-unreadable", pointer })),
    });

    expect(await refusedFor({ executionTimeMs: -1 })).toEqual(refused("/executionTimeMs"));
    expect(await refusedFor({ executionTimeMs: Number.NaN })).toEqual(refused("/executionTimeMs"));
    expect(await refusedFor({}, 1.5)).toEqual(refused("/results/0/rowCount"));
    expect(await refusedFor({ warnings: marker() })).toEqual(refused("/warnings"));
    expect(await refusedFor({ warnings: [{ message: 1 }] })).toEqual(refused("/warnings/0/message"));
    expect(await refusedFor({ executionTimeMs: "1", warnings: null }, -1)).toEqual(
      refused("/results/0/rowCount", "/executionTimeMs", "/warnings"),
    );

    // A result list that is not a list holds no source to close.
    const notAList = await executeCall(
      sessionOf(async () => ({ ...answerOf([]), results: marker() }) as unknown as ExecuteAnswer).session,
      requestOf(),
      contextOf(),
      () => LIMITS,
      ports,
    );
    expect(notAList).toEqual(refused("/results"));
  });

  test("a refused execute answer closes every source once and pulls none, and a page record carries the checked members, its warnings a fresh frozen list", async () => {
    const { ports } = portsOf();
    const closeError = new Error(marker());
    const failingClose: ResultSource = {
      columns: [{ name: "v" }],
      next: async () => ({ rows: [], done: true }),
      close: () => {
        throw closeError;
      },
    };
    const other = counted([[1]]);
    // A close that fails rides on the refused record, never thrown past it.
    const failed = await executeCall(
      sessionOf(async () => answerOf([failingClose, other.source], { executionTimeMs: -1 })).session,
      requestOf(),
      contextOf(),
      () => LIMITS,
      ports,
    );
    expect(failed).toEqual({
      kind: "refused",
      called: true,
      refusals: [{ rule: "execute-answer-unreadable", pointer: "/executionTimeMs" }],
      closeFailures: [closeError],
    });
    expect(other.seen).toEqual({ pulls: 0, closes: 1 });

    const warning = { message: marker(), code: 7, severity: marker() };
    const answer = answerOf([counted([[1]], 1).source], { warnings: [warning], executionTimeMs: 2.5 });
    const record = await executeCall(
      sessionOf(async () => answer).session,
      requestOf(),
      contextOf(),
      () => LIMITS,
      ports,
    );
    if (record.kind !== "page") throw new Error(`The execute answered ${record.kind}, not a page.`);
    record.release();
    expect([record.executionTimeMs, record.rowCount, record.warnings]).toEqual([2.5, 1, [warning]]);
    expect(record.warnings).not.toBe(answer.warnings);
    expect(record.warnings[0]).not.toBe(warning);
    expect(Object.isFrozen(record.warnings) && Object.isFrozen(record.warnings[0])).toBe(true);
  });

  test("closing a refused answer never throws past the refused record: an element that is no object or an accessor is never read or closed", async () => {
    const { ports } = portsOf();
    const later = counted([[1]]);
    const notAnObject = await executeCall(
      sessionOf(async () => answerOf([42, later.source] as unknown as ResultSource[])).session,
      requestOf(),
      contextOf(),
      () => LIMITS,
      ports,
    );
    expect(notAnObject).toEqual({
      kind: "refused",
      called: true,
      refusals: [{ rule: "execute-answer-unreadable", pointer: "/results/0/columns" }],
    });
    expect(later.seen).toEqual({ pulls: 0, closes: 1 });

    const reads: string[] = [];
    const results: unknown[] = [];
    Object.defineProperty(results, "0", {
      enumerable: true,
      get: () => {
        reads.push("element");
        throw new Error(marker());
      },
    });
    results[1] = later.source;
    const accessor = await executeCall(
      sessionOf(async () => answerOf(results as ResultSource[])).session,
      requestOf(),
      contextOf(),
      () => LIMITS,
      ports,
    );
    expect(accessor).toEqual({
      kind: "refused",
      called: true,
      refusals: [{ rule: "execute-answer-unreadable", pointer: "/results/0/columns" }],
    });
    expect(reads).toEqual([]);
    expect(later.seen).toEqual({ pulls: 0, closes: 2 });

    // The walk ends at the first hole, as every loop over a provider's array does, so its length bounds no work.
    const holed: unknown[] = [];
    holed.length = 1000;
    holed[1] = later.source;
    const sparse = await executeCall(
      sessionOf(async () => answerOf(holed as ResultSource[])).session,
      requestOf(),
      contextOf(),
      () => LIMITS,
      ports,
    );
    expect(sparse).toEqual({
      kind: "refused",
      called: true,
      refusals: [{ rule: "execute-answer-unreadable", pointer: "/results/0/columns" }],
    });
    expect(later.seen).toEqual({ pulls: 0, closes: 2 });

    // A result list longer than its bound is refused at the list, which then holds no source the run closes.
    holed.length = 2 ** 32 - 1;
    const longest = await executeCall(
      sessionOf(async () => answerOf(holed as ResultSource[])).session,
      requestOf(),
      contextOf(),
      () => LIMITS,
      ports,
    );
    expect(longest).toEqual({
      kind: "refused",
      called: true,
      refusals: [{ rule: "execute-answer-unreadable", pointer: "/results" }],
    });
    expect(later.seen).toEqual({ pulls: 0, closes: 2 });
  });

  test("closing the other results of a page never throws past the page: a later element that is no object or an accessor is never read or closed", async () => {
    const { ports } = portsOf();
    for (const shape of laterElementShapes()) {
      const first = counted([[1]], 1);
      const later = counted([[2]]);
      const record = await executeCall(
        sessionOf(async () => answerOf(shape.results(first.source, later.source))).session,
        requestOf(),
        contextOf(),
        () => LIMITS,
        ports,
      );
      if (record.kind !== "page") throw new Error(`${shape.name}: the execute answered ${record.kind}, not a page.`);
      record.release();
      expect([shape.name, record.page.rows, record.resultCount]).toEqual([shape.name, [[1]], 3]);
      expect([shape.name, shape.reads]).toEqual([shape.name, []]);
      expect([shape.name, first.seen, later.seen]).toEqual([
        shape.name,
        { pulls: 1, closes: 1 },
        { pulls: 0, closes: 1 },
      ]);
    }
  });

  test("closing an aborted run's results never throws past the stop: an element that is no object or an accessor is never read or closed", async () => {
    for (const shape of laterElementShapes()) {
      const first = counted([[1]]);
      const later = counted([[2]]);
      const answer = held<ExecuteAnswer>();
      const fx = sessionOf(() => answer.promise);
      const { ports, late } = portsOf();
      const controller = new AbortController();

      const running = executeCall(fx.session, requestOf(), contextOf(controller), () => LIMITS, ports);
      await fx.executeCalled;
      controller.abort();
      const stopped = await running;
      if (stopped.kind !== "stopped")
        throw new Error(`${shape.name}: the execute answered ${stopped.kind}, not a stop.`);
      answer.resolve(answerOf(shape.results(first.source, later.source)));
      await stopped.settled;
      await turn();

      expect([shape.name, late]).toEqual([shape.name, []]);
      expect([shape.name, shape.reads]).toEqual([shape.name, []]);
      expect([shape.name, first.seen, later.seen]).toEqual([
        shape.name,
        { pulls: 0, closes: 1 },
        { pulls: 0, closes: 1 },
      ]);
    }
  });

  test("a row no page can hold is refused as a record, and the source is closed once", async () => {
    const wide = counted([["x".repeat(64)]]);
    const other = counted([[1]]);
    const { ports } = portsOf();
    const small: PumpLimits = { maxRows: 10, maxBytes: 16, batchMaxBytes: 16 };

    const overPage = await executeCall(
      sessionOf(async () => answerOf([wide.source, other.source])).session,
      requestOf(),
      contextOf(),
      () => small,
      ports,
    );

    let overRowsCloses = 0;
    const overRows: ResultSource = {
      columns: [{ name: "v" }],
      next: async () => ({ rows: [[1], [2], [3]], done: true }),
      close: async () => {
        overRowsCloses += 1;
      },
    };
    const batchOverRows = await executeCall(
      sessionOf(async () => answerOf([overRows])).session,
      requestOf(),
      contextOf(),
      () => LIMITS,
      ports,
    );

    expect(overPage).toEqual({
      kind: "refused",
      called: true,
      refusals: [{ rule: "row-over-page", pointer: "/rows/0", limit: 16 }],
    });
    expect(wide.seen.closes).toBe(1);
    expect(other.seen).toEqual({ pulls: 0, closes: 1 });
    expect(batchOverRows).toEqual({
      kind: "refused",
      called: true,
      refusals: [{ rule: "batch-over-rows", pointer: "/rows", limit: 2, size: 3 }],
    });
    expect(overRowsCloses).toBe(1);
  });

  test("an error the provider throws reaches the caller as the same object, and every source is closed once", async () => {
    const { ports } = portsOf();
    const thrown = new Error(marker());

    const fromExecute = await failure(() =>
      executeCall(
        sessionOf(async () => {
          throw thrown;
        }).session,
        requestOf(),
        contextOf(),
        () => LIMITS,
        ports,
      ),
    );
    expect(fromExecute).toBe(thrown);

    const pulled = new Error(marker());
    let failingCloses = 0;
    const failing: ResultSource = {
      columns: [{ name: "v" }],
      next: async () => {
        throw pulled;
      },
      close: async () => {
        failingCloses += 1;
      },
    };
    const rest = counted([[1]]);
    const fromPull = await failure(() =>
      executeCall(
        sessionOf(async () => answerOf([failing, rest.source])).session,
        requestOf(),
        contextOf(),
        () => LIMITS,
        ports,
      ),
    );
    expect(fromPull).toBe(pulled);
    expect(failingCloses).toBe(1);
    expect(rest.seen.closes).toBe(1);

    const limitError = new Error(marker());
    const unpumped = [counted([[1]]), counted([[2]])];
    const fromLimits = await failure(() =>
      executeCall(
        sessionOf(async () => answerOf(unpumped.map((item) => item.source))).session,
        requestOf(),
        contextOf(),
        () => {
          throw limitError;
        },
        ports,
      ),
    );
    expect(fromLimits).toBe(limitError);
    expect(unpumped.map((item) => item.seen)).toEqual([
      { pulls: 0, closes: 1 },
      { pulls: 0, closes: 1 },
    ]);

    const closeError = new Error(marker());
    const brokenClose = (): ResultSource => ({
      columns: [{ name: "v" }],
      next: async () => ({ rows: [], done: true }),
      close: () => {
        throw closeError;
      },
    });
    const afterPage = await failure(() =>
      executeCall(
        sessionOf(async () => answerOf([counted([[1]]).source, brokenClose()])).session,
        requestOf(),
        contextOf(),
        () => LIMITS,
        ports,
      ),
    );
    expect(afterPage).toBe(closeError);
    const twoCloses = await failure(() =>
      executeCall(
        sessionOf(async () => answerOf([counted([[1]]).source, brokenClose(), brokenClose()])).session,
        requestOf(),
        contextOf(),
        () => LIMITS,
        ports,
      ),
    );
    expect(twoCloses).toBeInstanceOf(AggregateError);
    expect((twoCloses as AggregateError).errors).toEqual([closeError, closeError]);
    const beside = await failure(() =>
      executeCall(
        sessionOf(async () => answerOf([failing, brokenClose()])).session,
        requestOf(),
        contextOf(),
        () => LIMITS,
        ports,
      ),
    );
    expect(beside).toBeInstanceOf(AggregateError);
    expect((beside as AggregateError).errors[0]).toBe(pulled);
    expect((beside as AggregateError).errors[1]).toBe(closeError);
  });
});

/** One stated metadata-only operation of neutral names: a name, a count and a flag. */
const THINGS: MetadataOnlyOperation = Object.freeze({
  operation: "things",
  columns: Object.freeze([
    Object.freeze({ column: "label", kind: "name" as const }),
    Object.freeze({ column: "total", kind: "count" as const }),
    Object.freeze({ column: "live", kind: "flag" as const }),
  ]),
});

/**
 * A source of columns named `names` answering `rows` one row per pull, so a page of two rows takes a second batch and
 * with it the large-page slot, counting its pulls and closes.
 */
function rowPerPull(names: readonly string[], rows: readonly (readonly unknown[])[]) {
  const seen = { pulls: 0, closes: 0 };
  let next = 0;
  const source: ResultSource = {
    columns: names.map((name) => ({ name })),
    next: async () => {
      seen.pulls += 1;
      const row = rows[next];
      next += 1;
      return { rows: row === undefined ? [] : [row], done: next >= rows.length };
    },
    close: async () => {
      seen.closes += 1;
    },
  };
  return { source, seen };
}

describe("a package's metadata-only answer", () => {
  test("a package's read-only answer is held to its declared metadata-only columns and kinds, and refused whole otherwise", async () => {
    const budget = createPageBudget(1);
    const { executeCall: run } = consoleCalls(budget);
    const { ports } = portsOf();
    const readOnly = { budget: { maxRows: 200, maxBytes: 262144 } };
    const calls = callsOf({ honours: ["params", "offset", "readOnly"] });
    const session = (
      answer: () => ExecuteAnswer,
      over: Partial<ConsoleSession> = { readOnlyStatements: true, metadataOnly: [THINGS] },
    ): ConsoleSession => ({ calls, readOnlyStatements: false, execute: async () => answer(), ...over });
    const names = ["label", "total", "live"];

    const first: unknown[] = ["a", 1, true];
    const fits = rowPerPull(names, [first, [null, null, null]]);
    const held = await run(
      session(() => answerOf([fits.source])),
      requestOf({ readOnly }),
      contextOf(),
      () => LIMITS,
      ports,
    );
    if (held.kind !== "page") throw new Error(`the answer was not a page: ${JSON.stringify(held)}`);
    expect(held.page.rows).toEqual([
      ["a", 1, true],
      [null, null, null],
    ]);
    expect(held.page.rows[0]).not.toBe(first);
    expect(Object.isFrozen(held.page.rows[0])).toBe(true);
    first[0] = marker();
    expect(held.page.rows[0]).toEqual(["a", 1, true]);
    // The record names the declared operation's columns, never the package's column objects.
    expect(held.metadataColumns).toEqual(names);
    expect(Object.isFrozen(held.metadataColumns)).toBe(true);
    held.release();

    // A text the package lists is none of the declared kinds, so the record carries none.
    const texted = Object.assign(rowPerPull(names, [["a", 1, true]]).source, {
      jsonTexts: [{ row: 0, column: 0, text: marker() }],
    });
    const textless = await run(
      session(() => answerOf([texted])),
      requestOf({ readOnly }),
      contextOf(),
      () => LIMITS,
      ports,
    );
    if (textless.kind !== "page") throw new Error(`the answer was not a page: ${JSON.stringify(textless)}`);
    expect("jsonTexts" in textless).toBe(false);
    textless.release();

    // A package that renames its column during the pump, after the column check, is answered the declared names.
    const renamed = rowPerPull(names, [["a", 1, true]]);
    const pull = renamed.source.next;
    const renamedName = marker();
    const renaming: ResultSource = {
      ...renamed.source,
      next: (limit) => {
        (renamed.source.columns[0] as { name: string }).name = renamedName;
        return pull(limit);
      },
    };
    const late = await run(
      session(() => answerOf([renaming])),
      requestOf({ readOnly }),
      contextOf(),
      () => LIMITS,
      ports,
    );
    if (late.kind !== "page") throw new Error(`the answer was not a page: ${JSON.stringify(late)}`);
    expect(renamed.source.columns[0]?.name).toBe(renamedName);
    expect(late.metadataColumns).toEqual(names);
    late.release();

    // Rows that bring a column beside the operation's are an answer of none that is stated, whatever they hold there.
    const planted = marker();
    const grown = [
      { rows: [["a", 1, true]], done: false },
      { rows: [["b", 2, false, planted]], done: true, newColumns: [{ name: planted }] },
    ];
    let grownCloses = 0;
    const wider: ResultSource = {
      columns: names.map((name) => ({ name })),
      sparseRows: true,
      next: async () => grown.shift() as RowBatch,
      close: async () => {
        grownCloses += 1;
      },
    };
    const taken: unknown[] = [];
    const into: PageTaker = { take: (rows) => taken.push(rows), room: () => undefined };
    const refusedColumns = await run(
      session(() => answerOf([wider])),
      requestOf({ readOnly }),
      contextOf(),
      () => ({ ...LIMITS, into }),
      ports,
    );
    expect(refusedColumns).toEqual({
      kind: "refused",
      called: true,
      refusals: [{ rule: "metadata-only-answer-unreadable", pointer: "/newColumns" }],
    });
    expect([taken, grownCloses]).toEqual([[], 1]);
    expect(budget.state().held).toBe(0);

    const columnCases: readonly (readonly string[])[] = [
      ["total", "label", "live"],
      ["label", "total", "live", planted],
    ];
    for (const columns of columnCases) {
      const wrong = rowPerPull(columns, [["a", 1, true, 1]]);
      const other = counted([[1]]);
      const record = await run(
        session(() => answerOf([wrong.source, other.source])),
        requestOf({ readOnly }),
        contextOf(),
        () => LIMITS,
        ports,
      );

      expect(record).toEqual({
        kind: "refused",
        called: true,
        refusals: [{ rule: "metadata-only-answer-unreadable", pointer: "/results/0/columns" }],
      });
      expect(wrong.seen).toEqual({ pulls: 0, closes: 1 });
      expect(other.seen).toEqual({ pulls: 0, closes: 1 });
      expect(JSON.stringify(record)).not.toContain(planted);
    }

    const cellCases: readonly (readonly [readonly unknown[], string, string])[] = [
      [["b", planted, true], "/rows/1/1", "total"],
      [["b", 2, planted], "/rows/1/2", "live"],
    ];
    for (const [row, pointer, column] of cellCases) {
      const wrong = rowPerPull(names, [["a", 1, true], row]);
      const other = counted([[1]]);
      const record = await run(
        session(() => answerOf([wrong.source, other.source])),
        requestOf({ readOnly }),
        contextOf(),
        () => LIMITS,
        ports,
      );

      expect(record).toEqual({
        kind: "refused",
        called: true,
        refusals: [{ rule: "metadata-only-answer-unreadable", pointer, name: column }],
      });
      expect(wrong.seen).toEqual({ pulls: 2, closes: 1 });
      expect(other.seen).toEqual({ pulls: 0, closes: 1 });
      expect(budget.state().held).toBe(0);
      expect(JSON.stringify(record)).not.toContain(planted);
    }

    // An absent cell of a sparse result is no cell of its column's kind, so a held answer is refused at it.
    const sparse = await run(
      session(() =>
        answerOf([
          sparseRowsSource(
            names.map((name) => ({ name })),
            [
              ["a", 1, true],
              ["b", undefined, true],
            ],
          ),
        ]),
      ),
      requestOf({ readOnly }),
      contextOf(),
      () => LIMITS,
      ports,
    );
    expect(sparse).toEqual({
      kind: "refused",
      called: true,
      refusals: [{ rule: "metadata-only-answer-unreadable", pointer: "/rows/1/1", name: "total" }],
    });
    expect(budget.state().held).toBe(0);

    // A session that states no metadata-only operation, and a plain execute on one that states some, answer as before.
    const unheld = await run(
      session(() => answerOf([rowPerPull(names, [["b", planted, true]]).source]), { readOnlyStatements: true }),
      requestOf({ readOnly }),
      contextOf(),
      () => LIMITS,
      ports,
    );
    const plain = await run(
      session(() => answerOf([rowPerPull(["total", "label"], [[planted, 1]]).source]), { metadataOnly: [THINGS] }),
      requestOf(),
      contextOf(),
      () => LIMITS,
      ports,
    );
    for (const record of [unheld, plain]) {
      expect(record.kind).toBe("page");
      if (record.kind === "page") {
        expect("metadataColumns" in record).toBe(false);
        record.release();
      }
    }
  });
});

describe("a stopped wait", () => {
  test("a wait the caller's signal ends answers a stop at once and sends the run's cancel with a context of its own", async () => {
    const answer = held<ExecuteAnswer>();
    const fx = sessionOf(() => answer.promise);
    const { ports, late } = portsOf();
    const controller = new AbortController();
    const reason = new Error(marker());
    const runId = marker();
    const socketEgress: SocketEgress = { lookup: () => () => undefined };
    const ctx = { ...contextOf(controller), socketEgress };

    const running = executeCall(fx.session, requestOf({ runId }), ctx, () => LIMITS, ports);
    await fx.executeCalled;
    const before = Date.now();
    controller.abort(reason);
    const record = await running;
    const after = Date.now();

    expect(record).toEqual({ kind: "stopped", reason, settled: expect.any(Promise) });
    expect((record as { readonly reason: unknown }).reason).toBe(reason);
    expect(fx.cancels).toHaveLength(1);
    const cancel = fx.cancels[0] as Seen;
    expect(cancel.request).toEqual({ runId });
    expect(Object.isFrozen(cancel.request)).toBe(true);
    expect(Object.isFrozen(cancel.ctx)).toBe(true);
    expect(cancel.ctx.signal.aborted).toBe(false);
    expect(cancel.ctx.env).toBe(ctx.env);
    expect(cancel.ctx.socketEgress).toBe(socketEgress);
    expect(cancel.ctx.deadline).toBeGreaterThanOrEqual(before + CLEANUP_DEADLINE_MS);
    expect(cancel.ctx.deadline).toBeLessThanOrEqual(after + CLEANUP_DEADLINE_MS);
    answer.resolve(answerOf([]));
    await turn();
    expect(late).toEqual([]);
  });

  test("a stopped wait's cancel carries the Studio version of the call it follows, and none where that call carries none", async () => {
    const studioVersion = marker();
    const stop = async (ctx: CallContext): Promise<Seen> => {
      const answer = held<ExecuteAnswer>();
      const fx = sessionOf(() => answer.promise);
      const { ports } = portsOf();
      const controller = new AbortController();
      const running = executeCall(
        fx.session,
        requestOf({ runId: marker() }),
        { ...ctx, signal: controller.signal },
        () => LIMITS,
        ports,
      );
      await fx.executeCalled;
      controller.abort(new Error(marker()));
      await running;
      answer.resolve(answerOf([]));
      await turn();
      expect(fx.cancels).toHaveLength(1);
      return fx.cancels[0] as Seen;
    };

    const carried = await stop({ ...contextOf(), studioVersion });
    const bare = await stop(contextOf());

    expect(carried.ctx.studioVersion).toBe(studioVersion);
    expect(Object.hasOwn(bare.ctx, "studioVersion")).toBe(false);
  });

  test("an answer that arrives after the stop has its sources closed and is never pumped", async () => {
    const answer = held<ExecuteAnswer>();
    const fx = sessionOf(() => answer.promise);
    const { ports, late } = portsOf();
    const controller = new AbortController();
    const pumpLimits = mock(() => LIMITS);

    const running = executeCall(fx.session, requestOf(), contextOf(controller), pumpLimits, ports);
    await fx.executeCalled;
    controller.abort();
    expect((await running).kind).toBe("stopped");
    const first = counted([[1]]);
    const second = counted([[2]]);
    answer.resolve(answerOf([first.source, second.source]));
    await Promise.all([first.closed, second.closed]);
    await turn();

    expect(first.seen).toEqual({ pulls: 0, closes: 1 });
    expect(second.seen).toEqual({ pulls: 0, closes: 1 });
    expect(pumpLimits).not.toHaveBeenCalled();
    expect(late).toEqual([]);
  });

  test("a failure after the stop reaches the late handler once and is never a detached rejection", async () => {
    const answer = held<ExecuteAnswer>();
    const fx = sessionOf(() => answer.promise);
    const { ports, late, firstLate } = portsOf();
    const controller = new AbortController();

    const running = executeCall(fx.session, requestOf(), contextOf(controller), () => LIMITS, ports);
    await fx.executeCalled;
    controller.abort();
    expect((await running).kind).toBe("stopped");
    const thrown = new Error(marker());
    answer.reject(thrown);

    expect(await firstLate).toBe(thrown);
    await turn();
    expect(late).toEqual([thrown]);
  });

  test("no cancel is sent to a session without console.cancel or for a request without a run id", async () => {
    const { ports } = portsOf();
    const stopped = async (calls: ComposedCalls, request: ExecuteRequest) => {
      const fx = sessionOf(() => new Promise<ExecuteAnswer>(() => {}), { calls });
      const controller = new AbortController();
      const running = executeCall(fx.session, request, contextOf(controller), () => LIMITS, ports);
      await fx.executeCalled;
      controller.abort();
      return { record: await running, cancels: fx.cancels };
    };

    const [notOffered, noRunId] = await Promise.all([
      stopped(callsOf({ cancel: false }), requestOf({ runId: marker() })),
      stopped(callsOf(), requestOf()),
    ]);

    expect(notOffered.record.kind).toBe("stopped");
    expect(notOffered.cancels).toEqual([]);
    expect(noRunId.record.kind).toBe("stopped");
    expect(noRunId.cancels).toEqual([]);
  });

  test("a cancel that fails after a stop reaches its handler once", async () => {
    const stoppedWith = async (cancel: () => Promise<CancelAnswer>) => {
      const fx = sessionOf(() => new Promise<ExecuteAnswer>(() => {}), { cancel });
      const fixture = portsOf();
      const controller = new AbortController();
      const running = executeCall(
        fx.session,
        requestOf({ runId: marker() }),
        contextOf(controller),
        () => LIMITS,
        fixture.ports,
      );
      await fx.executeCalled;
      controller.abort();
      const record = await running;
      const error = await fixture.firstCancelFailed;
      await turn();
      return { record, error, cancelFailed: fixture.cancelFailed };
    };
    const rejected = new Error(marker());
    const thrownNow = new Error(marker());

    const [later, now] = await Promise.all([
      stoppedWith(async () => {
        throw rejected;
      }),
      stoppedWith(() => {
        throw thrownNow;
      }),
    ]);

    expect(later.record.kind).toBe("stopped");
    expect(later.error).toBe(rejected);
    expect(later.cancelFailed).toEqual([rejected]);
    expect(now.error).toBe(thrownNow);
    expect(now.cancelFailed).toEqual([thrownNow]);
  });

  test("a stopped execute's record settles once the run it stopped waiting for settles, answered or failed", async () => {
    /** Stops the call while it runs, then settles it as `settle` says. */
    async function stopThenSettle(settle: "answered" | "failed"): Promise<void> {
      const answer = held<ExecuteAnswer>();
      const fx = sessionOf(() => answer.promise);
      const { ports } = portsOf();
      const controller = new AbortController();

      const running = executeCall(
        fx.session,
        requestOf({ runId: marker() }),
        contextOf(controller),
        () => LIMITS,
        ports,
      );
      await fx.executeCalled;
      controller.abort(new Error(marker()));
      const record = await running;
      if (record.kind !== "stopped") throw new Error(`A stop was expected, not ${record.kind}.`);
      let settled = false;
      const watched = record.settled.then(() => {
        settled = true;
      });
      await turn();
      expect(settled).toBe(false);

      if (settle === "answered") answer.resolve(answerOf([]));
      else answer.reject(new Error(marker()));
      await watched;
      expect(settled).toBe(true);
    }

    await stopThenSettle("answered");
    await stopThenSettle("failed");
  });

  test("a provider that throws its own signal's reason is answered as a stop", async () => {
    const fx = sessionOf(
      (_, ctx) =>
        new Promise<ExecuteAnswer>((_resolve, reject) => {
          ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason), { once: true });
        }),
    );
    const { ports, late } = portsOf();
    const controller = new AbortController();
    const reason = new Error(marker());

    const running = executeCall(fx.session, requestOf({ runId: marker() }), contextOf(controller), () => LIMITS, ports);
    await fx.executeCalled;
    controller.abort(reason);
    const record: ExecuteRecord = await running;
    await turn();

    expect(record).toEqual({ kind: "stopped", reason, settled: expect.any(Promise) });
    expect(fx.cancels).toHaveLength(1);
    expect(late).toEqual([]);
  });
});

describe("cancelCall", () => {
  test("a cancel to a session without console.cancel is refused as a record, and the provider is never called", async () => {
    const fx = sessionOf(async () => answerOf([]), { calls: callsOf({ cancel: false }) });
    const { ports } = portsOf();

    const record = await cancelCall(fx.session, { runId: marker() }, contextOf(), ports);

    expect(record).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "facet-not-offered", pointer: "/console/cancel", name: "console.cancel" }],
    });
    expect(fx.cancels).toEqual([]);
  });

  test("a cancel of a run the provider does not know answers not cancelled", async () => {
    const fx = sessionOf(async () => answerOf([]), { cancel: async () => ({ cancelled: false }) });
    const { ports } = portsOf();
    const request = { runId: marker() };
    const ctx = contextOf();

    const record = await cancelCall(fx.session, request, ctx, ports);

    expect(record).toEqual({ kind: "answered", cancelled: false });
    expect(fx.cancels).toHaveLength(1);
    expect(fx.cancels[0]?.request).toBe(request);
    expect(fx.cancels[0]?.ctx).toBe(ctx);
    expect(Object.isFrozen(request)).toBe(true);
    expect(Object.isFrozen(ctx)).toBe(true);
  });

  test("a cancel whose signal already aborted is refused as a record", async () => {
    const fx = sessionOf(async () => answerOf([]));
    const { ports } = portsOf();
    const controller = new AbortController();
    const reason = new Error(marker());
    controller.abort(reason);

    const record = await cancelCall(fx.session, { runId: marker() }, contextOf(controller), ports);

    expect(record).toEqual({
      kind: "refused",
      called: false,
      refusals: [{ rule: "call-signal-aborted", pointer: "/signal" }],
      cause: reason,
    });
    expect(fx.cancels).toEqual([]);
  });

  test("a cancel the caller stops waiting for answers a stop, and its later failure reaches the late handler once", async () => {
    const answer = held<CancelAnswer>();
    const fx = sessionOf(async () => answerOf([]), { cancel: () => answer.promise });
    const { ports, late, firstLate } = portsOf();
    const controller = new AbortController();
    const reason = new Error(marker());

    const running = cancelCall(fx.session, { runId: marker() }, contextOf(controller), ports);
    await fx.cancelCalled;
    controller.abort(reason);
    const record = await running;
    const thrown = new Error(marker());
    answer.reject(thrown);

    expect(record).toEqual({ kind: "stopped", reason, settled: expect.any(Promise) });
    expect(await firstLate).toBe(thrown);
    await turn();
    expect(late).toEqual([thrown]);
  });

  test("a stopped cancel's record settles once the cancel it stopped waiting for settles", async () => {
    const answer = held<CancelAnswer>();
    const fx = sessionOf(async () => answerOf([]), { cancel: () => answer.promise });
    const { ports } = portsOf();
    const controller = new AbortController();

    const running = cancelCall(fx.session, { runId: marker() }, contextOf(controller), ports);
    await fx.cancelCalled;
    controller.abort(new Error(marker()));
    const record = await running;
    if (record.kind !== "stopped") throw new Error(`A stop was expected, not ${record.kind}.`);
    let settled = false;
    const watched = record.settled.then(() => {
      settled = true;
    });
    await turn();
    expect(settled).toBe(false);

    answer.resolve({ cancelled: true });
    await watched;
    expect(settled).toBe(true);
  });

  test("a cancel that fails reaches the caller as the same object", async () => {
    const thrown = new Error(marker());
    const fx = sessionOf(async () => answerOf([]), {
      cancel: () => {
        throw thrown;
      },
    });
    const { ports } = portsOf();
    const missing: ConsoleSession = {
      calls: callsOf(),
      readOnlyStatements: false,
      execute: async () => answerOf([]),
    };

    const caught = await failure(() => cancelCall(fx.session, { runId: marker() }, contextOf(), ports));
    const defect = await failure(() => cancelCall(missing, { runId: marker() }, contextOf(), ports));

    expect(caught).toBe(thrown);
    expect(defect).toBeInstanceOf(Error);
    expect((defect as Error).message).toBe(
      "The session offers console.cancel and has no cancel function, a defect of the host's session.",
    );
    expect(defect).not.toBeInstanceOf(CallRefusalError);
  });
});

describe("cancelCall's answer check", () => {
  test("a malformed cancel answer is refused at the core as the package's defect, and the cancel a stopped run sends is not read", async () => {
    const { ports } = portsOf();
    const planted = marker();
    const malformed: [unknown, readonly CallRefusal[]][] = [
      [{ cancelled: "yes" }, [{ rule: "cancel-answer-unreadable", pointer: "/cancelled" }]],
      [{}, [{ rule: "cancel-answer-unreadable", pointer: "/cancelled" }]],
      [null, [{ rule: "cancel-answer-unreadable", pointer: "" }]],
      [
        { cancelled: true, [planted]: 1 },
        [{ rule: "cancel-answer-unreadable", pointer: `/${planted}`, name: planted }],
      ],
    ];
    for (const [answer, refusals] of malformed) {
      const fx = sessionOf(async () => answerOf([]), { cancel: async () => answer as CancelAnswer });
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each record is its own answer's.
      const record = await cancelCall(fx.session, { runId: marker() }, contextOf(), ports);
      expect(record).toEqual({ kind: "refused", called: true, refusals });
      expect(fx.cancels).toHaveLength(1);
    }

    // A well-formed answer is answered from the checked data member, never the session's record itself.
    const answered = { cancelled: true };
    const fx = sessionOf(async () => answerOf([]), { cancel: async () => answered });
    const record = await cancelCall(fx.session, { runId: marker() }, contextOf(), ports);
    expect(record).toEqual({ kind: "answered", cancelled: true });
    expect(record).not.toBe(answered);

    // A legacy provider's answer through the bridge was held to the same form until LibreDB, the last engine the bridge
    // served, moved into its provider package (#3182); the bridge goes with the legacy machinery (backlog PP398).

    // The cancel a stop sends answers nothing anyone reads, so a malformed answer to it is not read: nothing is late.
    const stoppedCancel = Promise.withResolvers<void>();
    const stopped = sessionOf(() => new Promise<ExecuteAnswer>(() => {}), {
      cancel: async () => {
        stoppedCancel.resolve();
        return { cancelled: "yes" } as unknown as CancelAnswer;
      },
    });
    const fixture = portsOf();
    const controller = new AbortController();
    const running = executeCall(
      stopped.session,
      requestOf({ runId: marker() }),
      contextOf(controller),
      () => LIMITS,
      fixture.ports,
    );
    await stopped.executeCalled;
    controller.abort();
    expect((await running).kind).toBe("stopped");
    await stoppedCancel.promise;
    await turn();
    expect(stopped.cancels).toHaveLength(1);
    expect(fixture.late).toEqual([]);
    expect(fixture.cancelFailed).toEqual([]);
  });
});
