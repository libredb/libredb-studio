/**
 * The console execute under the host's page budget (src/lib/provider-host/core/console.ts and page-budget.ts):
 * every page takes its first batch without waiting, a page that holds a full batch and needs more takes the one
 * large-page slot first and holds it until its record is released, every path that ends without a page gives the slot
 * back before the call answers, and a page whose limits name a taker hands its rows to that and takes no slot.
 *
 * Each call runs on `consoleCalls` over a budget of one slot this file creates per test, with fake sessions whose
 * sources answer one row per pull and record the budget at each pull. The test waits on what its fixtures signal, a
 * pull reached or a batch it holds, and on the budget's state through a bounded poll over turns that fails by name; no
 * timer is awaited and no assertion follows one.
 */
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type CallContext,
  CallRefusalError,
  deadlineSignal,
  envReader,
  type ExecuteAnswer,
  type ExecuteRequest,
  PAGE_MAX_BYTES,
  type ResultSource,
  rowsSource,
} from "@libredb/provider-sdk/calls";
import type { MetadataOnlyOperation } from "@libredb/provider-sdk/manifest";
import {
  type ConsoleCalls,
  type ConsoleSession,
  consoleCalls,
  type ExecuteRecord,
  type HostCallPorts,
  type PageLimits,
  type PageRecord,
} from "@/lib/provider-host/core/console";
import { createPageBudget, type PageBudget } from "@/lib/provider-host/core/page-budget";

const HOUR = 3_600_000;
/** A batch is full with three bytes, one row of one digit, so a page of two such rows is a large one. */
const LIMITS: PageLimits = { maxRows: 100, maxBytes: PAGE_MAX_BYTES, batchMaxBytes: 3 };

let budget: PageBudget;
let calls: ConsoleCalls;

beforeEach(() => {
  budget = createPageBudget(1);
  calls = consoleCalls(budget);
});

/** Lets every callback already queued run: one turn of the event loop, never a timer an assertion waits on. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Waits, one turn at a time, until `condition` holds; one that never holds within 200 turns fails by name. */
async function until(what: string, condition: () => boolean): Promise<void> {
  for (let turns = 0; turns < 200; turns += 1) {
    if (condition()) return;
    // oxlint-disable-next-line no-await-in-loop -- one turn at a time until the condition holds, bounded.
    await turn();
  }
  throw new Error(`Waited 200 turns and ${what} never held.`);
}

function contextOf(controller = new AbortController()): CallContext {
  return { deadline: Date.now() + HOUR, signal: controller.signal, env: envReader([], () => undefined) };
}

function requestOf(): ExecuteRequest {
  return { statement: `select ${randomUUID()}`, page: { limit: 100, offset: 0 } };
}

/**
 * A source of `count` batches of one row each, `[1]` to `[count]`, that records the budget's held count at each pull
 * and its closes; `gate(n)` holds the answer of pull `n` until the test opens it, and `reached(n)` resolves when pull
 * `n` starts.
 */
function paged(count: number) {
  const seen = { pulls: 0, closes: 0, heldAtPull: [] as number[] };
  const starts = Array.from({ length: count + 1 }, () => Promise.withResolvers<void>());
  const gates: (PromiseWithResolvers<void> | undefined)[] = [];
  const source: ResultSource = {
    columns: [{ name: "v" }],
    next: async () => {
      seen.pulls += 1;
      const pull = seen.pulls;
      seen.heldAtPull.push(budget.state().held);
      starts[pull]?.resolve();
      await gates[pull]?.promise;
      return { rows: [[pull]], done: pull >= count };
    },
    close: async () => {
      seen.closes += 1;
    },
  };
  return {
    source,
    seen,
    reached: (pull: number) => (starts[pull] as PromiseWithResolvers<void>).promise,
    gate: (pull: number) => {
      const gate = Promise.withResolvers<void>();
      gates[pull] = gate;
      return gate;
    },
  };
}

/** The rows of a page of `count` batches. */
const rowsUpTo = (count: number) => Array.from({ length: count }, (_, index) => [index + 1]);

/** A session whose execute answers `results`, and no cancel. */
function sessionOf(results: readonly ResultSource[]): ConsoleSession {
  return {
    calls: {
      console: {
        execute: { honours: ["params", "offset"] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "not-offered", source: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "not-offered", poolStats: "not-offered" },
    },
    readOnlyStatements: false,
    execute: async (): Promise<ExecuteAnswer> => ({ results, warnings: [], executionTimeMs: 1, pageApplied: true }),
  };
}

/** Ports that record every late failure and every failed cancel. */
function portsOf() {
  const late: unknown[] = [];
  const ports: HostCallPorts = { late: (error) => late.push(error), cancelFailed: (error) => late.push(error) };
  return { ports, late };
}

/** One execute of `results` on the file's console calls. */
function run(
  results: readonly ResultSource[],
  options: { readonly controller?: AbortController; readonly limits?: PageLimits; readonly ports?: HostCallPorts } = {},
): Promise<ExecuteRecord> {
  return calls.executeCall(
    sessionOf(results),
    requestOf(),
    contextOf(options.controller),
    () => options.limits ?? LIMITS,
    options.ports ?? portsOf().ports,
  );
}

/** `record` as a page record; any other kind fails the case. */
function pageOf(record: ExecuteRecord): PageRecord {
  if (record.kind !== "page") throw new Error(`The call answered ${record.kind}, not a page.`);
  return record;
}

/** What `promise` threw; one that answers fails the case. */
async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("The call was expected to fail, and it answered.");
}

describe("the console execute under the page budget", () => {
  test("every page takes its first batch without waiting", async () => {
    const holder = paged(3);
    const gate = holder.gate(2);
    const a = run([holder.source]);
    await holder.reached(2);
    const b = paged(3);
    const c = paged(1);
    const others = [run([b.source]), run([c.source])];

    await until("the second page waiting for the slot", () => budget.state().waiting === 1);
    const one = pageOf(await (others[1] as Promise<ExecuteRecord>));

    expect(b.seen.pulls).toBe(1);
    expect(one.page.rows).toEqual([[1]]);
    expect(c.seen.heldAtPull).toEqual([1]);
    gate.resolve();
    pageOf(await a).release();
    const second = pageOf(await (others[0] as Promise<ExecuteRecord>));
    expect(second.page.rows).toEqual(rowsUpTo(3));
    second.release();
    one.release();
    expect(budget.state()).toEqual({ slots: 1, held: 0, waiting: 0 });
  });

  test("of two concurrent large pages the second waits for the slot holding one batch, and is pumped once the first page is released", async () => {
    const first = paged(3);
    const second = paged(3);
    const a = run([first.source]);
    await first.reached(2);
    const b = run([second.source]);

    const recordA = pageOf(await a);
    await until("the second page waiting for the slot", () => budget.state().waiting === 1);
    await turn();

    expect(recordA.page.rows).toEqual(rowsUpTo(3));
    expect(second.seen.pulls).toBe(1);
    expect(budget.state()).toEqual({ slots: 1, held: 1, waiting: 1 });
    recordA.release();
    const recordB = pageOf(await b);
    expect(recordB.page.rows).toEqual(rowsUpTo(3));
    expect(second.seen.heldAtPull).toEqual([1, 1, 1]);
    expect(budget.state()).toEqual({ slots: 1, held: 1, waiting: 0 });
    recordB.release();
    expect(budget.state()).toEqual({ slots: 1, held: 0, waiting: 0 });
    expect([first.seen.closes, second.seen.closes]).toEqual([1, 1]);
  });

  test("three concurrent large pages are pumped one after another in arrival order, each waiting page holding one batch and no slot", async () => {
    const pages = [paged(3), paged(3), paged(3)];
    const [first, second, third] = pages as [ReturnType<typeof paged>, ...ReturnType<typeof paged>[]];
    const a = run([first.source]);
    await first.reached(2);
    const b = run([(second as ReturnType<typeof paged>).source]);
    await until("the second page waiting", () => budget.state().waiting === 1);
    const c = run([(third as ReturnType<typeof paged>).source]);
    await until("the third page waiting", () => budget.state().waiting === 2);

    expect(pages.map((page) => page.seen.pulls)).toEqual([3, 1, 1]);
    pageOf(await a).release();
    const recordB = pageOf(await b);
    expect(pages.map((page) => page.seen.pulls)).toEqual([3, 3, 1]);
    expect(budget.state()).toEqual({ slots: 1, held: 1, waiting: 1 });
    recordB.release();
    const recordC = pageOf(await c);
    recordC.release();

    expect([recordB.page.rows, recordC.page.rows]).toEqual([rowsUpTo(3), rowsUpTo(3)]);
    expect(pages.flatMap((page) => page.seen.heldAtPull).every((held) => held <= 1)).toBe(true);
    expect(pages.map((page) => page.seen.closes)).toEqual([1, 1, 1]);
    expect(budget.state()).toEqual({ slots: 1, held: 0, waiting: 0 });
  });

  test("a page of one batch answers at once beside a large page that holds the slot", async () => {
    const large = paged(3);
    const gate = large.gate(3);
    const a = run([large.source]);
    await large.reached(3);
    const small = paged(1);

    const record = pageOf(await run([small.source]));

    expect(record.page).toEqual({ rows: [[1]], bytes: 3, end: "done" });
    expect(budget.state()).toEqual({ slots: 1, held: 1, waiting: 0 });
    record.release();
    expect(budget.state()).toEqual({ slots: 1, held: 1, waiting: 0 });
    gate.resolve();
    pageOf(await a).release();
    expect(budget.state()).toEqual({ slots: 1, held: 0, waiting: 0 });
  });

  test("a page that needs a second batch and holds no full one yet waits for nobody", async () => {
    const large = pageOf(await run([paged(3).source]));
    expect(budget.state().held).toBe(1);

    // Two rows fill a batch of six bytes, which this page holds only after its second pull, its last.
    const small = paged(2);
    const record = pageOf(await run([small.source], { limits: { ...LIMITS, batchMaxBytes: 6 } }));

    expect(record.page.rows).toEqual(rowsUpTo(2));
    expect(budget.state()).toEqual({ slots: 1, held: 1, waiting: 0 });
    record.release();
    large.release();
  });

  test("a page whose limits name a taker hands it each batch as it is read, keeps no row and takes no slot", async () => {
    const holder = pageOf(await run([paged(2).source]));
    const read = paged(3);
    const taken: unknown[] = [];
    const into = {
      take: (rows: readonly (readonly unknown[])[], bytes: number) => taken.push([read.seen.pulls, rows, bytes]),
      room: () => undefined,
    };

    const record = pageOf(await run([read.source], { limits: { ...LIMITS, into } }));

    expect(taken).toEqual([
      [1, [[1]], 3],
      [2, [[2]], 3],
      [3, [[3]], 3],
    ]);
    expect(record.page).toEqual({ rows: [], bytes: 9, end: "done" });
    expect(budget.state()).toEqual({ slots: 1, held: 1, waiting: 0 });
    record.release();
    holder.release();
  });

  test("each pull of a page with a taker waits for the room it asks for, a stop in that wait is marked, and what its take throws is the call's failure", async () => {
    const read = paged(3);
    const room = Promise.withResolvers<void>();
    const asked: AbortSignal[] = [];
    const into = {
      take: () => {},
      room: (signal: AbortSignal) => (asked.push(signal) === 2 ? room.promise : undefined),
    };
    const running = run([read.source], { limits: { ...LIMITS, into } });
    await until("the second pull waiting for its room", () => asked.length === 2);
    await turn();
    expect(read.seen.pulls).toBe(1);
    room.resolve();
    expect(pageOf(await running).page.end).toBe("done");
    expect(asked).toHaveLength(3);

    const controller = new AbortController();
    const reason = new DOMException("The request went away.", "AbortError");
    const waiting = {
      take: () => {},
      room: (signal: AbortSignal) =>
        new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
    };
    const stopped = run([paged(3).source], { controller, limits: { ...LIMITS, into: waiting } });
    await turn();
    controller.abort(reason);
    expect(await stopped).toMatchObject({ kind: "stopped", reason, waitingFor: "large-page-slot" });

    const refused = new Error(randomUUID());
    const refusing = {
      take: () => {
        throw refused;
      },
      room: () => undefined,
    };
    const failing = paged(3);
    expect(await failure(run([failing.source], { limits: { ...LIMITS, into: refusing } }))).toBe(refused);
    expect(failing.seen).toMatchObject({ pulls: 1, closes: 1 });
  });

  test("a taker is handed the rows of an answer held to a metadata-only operation only once every cell was checked", async () => {
    const operation: MetadataOnlyOperation = { operation: "counts", columns: [{ column: "v", kind: "count" }] };
    const session = (source: ResultSource): ConsoleSession => ({
      ...sessionOf([source]),
      calls: {
        ...sessionOf([]).calls,
        console: { ...sessionOf([]).calls.console, execute: { honours: ["readOnly"] } },
      },
      readOnlyStatements: true,
      metadataOnly: [operation],
    });
    const taken: unknown[] = [];
    const into = {
      take: (rows: readonly unknown[], bytes: number) => taken.push([rows, bytes]),
      room: () => undefined,
    };
    const execute = (source: ResultSource) =>
      calls.executeCall(
        session(source),
        { ...requestOf(), readOnly: { budget: { maxRows: 10, maxBytes: 1_000 } } },
        contextOf(),
        () => ({ ...LIMITS, into }),
        portsOf().ports,
      );

    pageOf(await execute(paged(2).source)).release();
    expect(taken).toEqual([[[[1], [2]], 6]]);

    const text: ResultSource = {
      columns: [{ name: "v" }],
      next: async () => ({ rows: [["a text of the data"]], done: true }),
      close: async () => {},
    };
    expect((await execute(text)).kind).toBe("refused");
    expect(taken).toHaveLength(1);
  });

  test("a page whose pump is refused or fails, or whose other results fail to close, gives its slot back before the call answers", async () => {
    // A second batch whose row is larger than the whole page.
    const overPage: ResultSource = {
      columns: [{ name: "v" }],
      next: async () =>
        budget.state().held === 0 ? { rows: [[1]], done: false } : { rows: [["x".repeat(64)]], done: true },
      close: async () => {},
    };
    const refused = await run([overPage], { limits: { maxRows: 100, maxBytes: 16, batchMaxBytes: 3 } });
    expect(refused).toEqual({
      kind: "refused",
      called: true,
      refusals: [{ rule: "row-over-page", pointer: "/rows/0", limit: 16 }],
    });
    expect(budget.state()).toEqual({ slots: 1, held: 0, waiting: 0 });

    const pulled = new Error(randomUUID());
    let pulls = 0;
    const failing: ResultSource = {
      columns: [{ name: "v" }],
      next: async () => {
        pulls += 1;
        if (pulls === 2) throw pulled;
        return { rows: [[pulls]], done: false };
      },
      close: async () => {},
    };
    expect(await failure(run([failing]))).toBe(pulled);
    expect(budget.state()).toEqual({ slots: 1, held: 0, waiting: 0 });

    const closeError = new Error(randomUUID());
    const brokenClose: ResultSource = {
      columns: [{ name: "v" }],
      next: async () => ({ rows: [], done: true }),
      close: async () => {
        throw closeError;
      },
    };
    const large = paged(2);
    expect(await failure(run([large.source, brokenClose]))).toBe(closeError);
    expect(large.seen.heldAtPull).toEqual([0, 1]);
    expect(budget.state()).toEqual({ slots: 1, held: 0, waiting: 0 });
  });

  test("a result its caller reads whole runs to its end behind its page, the rest under no slot, and any other is closed at its page", async () => {
    const whole = paged(4);
    const record = pageOf(await run([whole.source], { limits: { ...LIMITS, maxRows: 1, wholeRead: true } }));

    expect(record.page).toEqual({ rows: [[1]], bytes: 3, end: "row-limit" });
    expect(record.rowsRead).toBe(4);
    expect(whole.seen).toEqual({ pulls: 4, closes: 1, heldAtPull: [0, 0, 0, 0] });
    record.release();

    const paging = paged(4);
    const page = pageOf(await run([paging.source], { limits: { ...LIMITS, maxRows: 1 } }));
    expect(Object.hasOwn(page, "rowsRead")).toBe(false);
    expect(paging.seen).toEqual({ pulls: 1, closes: 1, heldAtPull: [0] });
    page.release();
  });

  test("a result that says its statement runs whole is closed at its page, though its caller reads it whole", async () => {
    const { source, seen } = paged(4);
    const limits = { ...LIMITS, maxRows: 1, wholeRead: true };
    const record = pageOf(await run([{ ...source, runsWhole: true }], { limits }));

    expect(record.page.rows).toEqual([[1]]);
    expect(Object.hasOwn(record, "rowsRead")).toBe(false);
    expect(seen).toEqual({ pulls: 1, closes: 1, heldAtPull: [0] });
    record.release();

    // Unless the caller needs its rows counted.
    const counted = paged(4);
    const limitsOfCount = { ...limits, countsRows: true };
    const all = pageOf(await run([{ ...counted.source, runsWhole: true }], { limits: limitsOfCount }));
    expect([all.page.rows, all.rowsRead, counted.seen.pulls]).toEqual([[[1]], 4, 4]);
    all.release();
  });

  test("what the first result says as it closes completes its record: its count, its bound, its later warnings and results", async () => {
    const [before, after] = [{ message: randomUUID(), code: "01000" }, { message: randomUUID() }];
    const said = { rowCount: 40, warnings: [after], laterResults: 2, boundApplied: true };
    const closing = (end: unknown, stated: Partial<ResultSource> = {}): ResultSource => ({
      ...paged(1).source,
      ...stated,
      close: async () => end as Awaited<ReturnType<ResultSource["close"]>>,
    });
    const recordOf = async (source: ResultSource) => {
      const session: ConsoleSession = {
        ...sessionOf([source, paged(1).source]),
        execute: async () => ({
          results: [source, paged(1).source],
          warnings: [before],
          executionTimeMs: 1,
          pageApplied: true,
        }),
      };
      const { ports } = portsOf();
      const record = await calls.executeCall(session, requestOf(), contextOf(), () => LIMITS, ports);
      if (record.kind === "page") record.release();
      return record;
    };

    const complete = pageOf(await recordOf(closing(said)));
    expect(complete).toMatchObject({ rowCount: 40, warnings: [before, after], resultCount: 4, boundApplied: true });
    expect(Object.isFrozen(complete.warnings)).toBe(true);
    // A count the source stated already is the result's.
    expect(await recordOf(closing(said, { rowCount: 1 }))).toMatchObject({ rowCount: 1 });
    const silent = await recordOf(closing(undefined));
    expect(silent).toMatchObject({ warnings: [before], resultCount: 2 });
    expect(Object.hasOwn(silent, "rowCount")).toBe(false);
    expect(Object.hasOwn(silent, "boundApplied")).toBe(false);
    // What no source says is refused by name, with the other results closed.
    expect(await recordOf(closing({ rowCount: -1 }))).toEqual({
      kind: "refused",
      called: true,
      refusals: [{ rule: "close-answer-unreadable", pointer: "/rowCount" }],
    });
    expect(budget.state()).toEqual({ slots: 1, held: 0, waiting: 0 });
  });

  test("the time of a statement whose rows were still coming runs to its end, and any other's is the package's own", async () => {
    let now = 0;
    const clock = spyOn(performance, "now").mockImplementation(() => now);
    /** Four rows, each 100 ms after its pull, and a close that takes 50 ms more and answers `end`. */
    const slow = (end: Awaited<ReturnType<ResultSource["close"]>>): ResultSource => {
      const { source } = paged(4);
      return {
        ...source,
        next: async (limit) => {
          now += 100;
          return source.next(limit);
        },
        close: async () => {
          now += 50;
          return end;
        },
      };
    };
    const timeOf = async (end: Awaited<ReturnType<ResultSource["close"]>>, limits: PageLimits = LIMITS) => {
      const page = pageOf(await run([slow(end)], { limits }));
      page.release();
      return page.executionTimeMs;
    };

    try {
      // The execute's own 1 ms, each pull, and the close, which reads to the statement's end what the page left.
      expect(await timeOf({ rowCount: 4 })).toBe(451);
      expect(await timeOf({ rowCount: 4 }, { ...LIMITS, maxRows: 1 })).toBe(151);
      expect(await timeOf({ rowCount: 4 }, { ...LIMITS, maxRows: 1, wholeRead: true })).toBe(451);
      // A result that was whole as the execute answered says nothing as it closes: its rows took Studio's time only.
      expect(await timeOf(undefined)).toBe(1);

      // What a page waits for beside the other large pages is no part of its statement's time.
      const other = pageOf(await run([paged(2).source]));
      const waiting = timeOf({ rowCount: 4 });
      await until("the page waits for the slot", () => budget.state().waiting === 1);
      now += 10_000;
      other.release();
      expect(await waiting).toBe(451);
    } finally {
      clock.mockRestore();
    }
  });

  test("a statement read whole that fails past its page is the call's failure, and a batch no page reader takes a refused record, called", async () => {
    const failing = (answer: () => unknown): ResultSource => {
      let pulls = 0;
      return {
        columns: [{ name: "v" }],
        next: async () => {
          pulls += 1;
          return (pulls === 1 ? { rows: [[1]], done: false } : answer()) as Awaited<ReturnType<ResultSource["next"]>>;
        },
        close: async () => {},
      };
    };
    const limits = { ...LIMITS, maxRows: 1, wholeRead: true };
    const late = new Error(randomUUID());

    const thrown = await failure(
      run(
        [
          failing(() => {
            throw late;
          }),
        ],
        { limits },
      ),
    );
    expect(thrown).toBe(late);
    expect(await run([failing(() => ({ rows: [], done: false }))], { limits })).toEqual({
      kind: "refused",
      called: true,
      refusals: [{ rule: "batch-empty-not-done", pointer: "" }],
    });
    expect(budget.state()).toEqual({ slots: 1, held: 0, waiting: 0 });
  });

  for (const [rule, batch, limits] of [
    ["batch-malformed", { rows: [[1]] }, LIMITS],
    ["batch-empty-not-done", { rows: [], done: false }, LIMITS],
    ["row-not-positional", { rows: [{ v: 1 }], done: true }, LIMITS],
    // Two rows of about 14 bytes each over a batch bound of 16 bytes, within the page's 1,000.
    [
      "batch-over-bytes",
      { rows: [["x".repeat(10)], ["y".repeat(10)]], done: true },
      { maxRows: 100, maxBytes: 1_000, batchMaxBytes: 16 },
    ],
  ] as const) {
    test(`a batch the SDK's page reader refuses by ${rule} answers a refused record, called`, async () => {
      const source: ResultSource = {
        columns: [{ name: "v" }],
        next: async () => batch as unknown as Awaited<ReturnType<ResultSource["next"]>>,
        close: async () => {},
      };
      const record = await run([source], { limits });
      expect(record.kind).toBe("refused");
      const refused = record as { readonly called?: boolean; readonly refusals: readonly { readonly rule: string }[] };
      expect({ called: refused.called, rules: [...new Set(refused.refusals.map((refusal) => refusal.rule))] }).toEqual({
        called: true,
        rules: [rule],
      });
      expect(budget.state()).toEqual({ slots: 1, held: 0, waiting: 0 });
    });
  }

  test("a call refusal a result source throws of a rule no page reading names is the package's error, thrown as it is", async () => {
    // The reviewer's probe: a facet refusal thrown after execute answered, its name the package's own text, which the
    // refusal reader would answer not-sent in Studio's facet sentence.
    const thrown = new CallRefusalError([
      { rule: "facet-not-offered", pointer: "/console/execute", name: `the package's ${randomUUID()}` },
    ]);
    const refusing: ResultSource = {
      columns: [{ name: "v" }],
      next: async () => {
        throw thrown;
      },
      close: async () => {},
    };
    expect(await failure(run([refusing]))).toBe(thrown);
    expect(budget.state()).toEqual({ slots: 1, held: 0, waiting: 0 });

    // A refusal beside a page rule is no page refusal either.
    const mixed = new CallRefusalError([
      { rule: "row-over-page", pointer: "/rows/0", limit: 16 },
      { rule: "request-field-not-honoured", pointer: "/offset", name: "offset" },
    ]);
    const mixing: ResultSource = { ...refusing, next: async () => Promise.reject(mixed) };
    expect(await failure(run([mixing]))).toBe(mixed);
  });

  test("a page answered after its call stopped gives its slot back", async () => {
    const large = paged(3);
    const gate = large.gate(3);
    const controller = new AbortController();
    const { ports, late } = portsOf();
    const running = run([large.source], { controller, ports });
    await large.reached(3);
    expect(budget.state().held).toBe(1);

    controller.abort();
    const record = await running;
    expect(record.kind).toBe("stopped");
    expect((record as { readonly waitingFor?: string }).waitingFor).toBe("page");
    expect(budget.state().held).toBe(1);
    gate.resolve();
    await until("the late page giving its slot back", () => budget.state().held === 0);
    await turn();

    expect(large.seen.closes).toBe(1);
    expect(late).toEqual([]);
  });

  /** A large page that holds the slot, and a second one whose call `controller` ends while it waits for the slot. */
  async function stoppedWhileWaiting(reason: unknown) {
    const holder = paged(2);
    const held = pageOf(await run([holder.source]));
    const waiting = paged(3);
    const controller = new AbortController();
    const { ports, late } = portsOf();
    const running = run([waiting.source], { controller, ports });
    await until("the second page waiting for the slot", () => budget.state().waiting === 1);

    controller.abort(reason);
    const record = await running;
    const state = budget.state();
    await until("the waiting page's source closed", () => waiting.seen.closes === 1);
    await turn();
    held.release();
    return { record, state, waiting, late };
  }

  test("a call whose wait for a slot its caller ends answers a stop marked as waiting for the slot, and holds no slot", async () => {
    const reason = new DOMException("The request went away.", "AbortError");

    const { record, state, waiting, late } = await stoppedWhileWaiting(reason);

    expect(record).toEqual({ kind: "stopped", reason, waitingFor: "large-page-slot", settled: expect.any(Promise) });
    expect((record as { readonly reason: unknown }).reason).toBe(reason);
    expect(state).toEqual({ slots: 1, held: 1, waiting: 0 });
    expect(waiting.seen.pulls).toBe(1);
    expect(late).toEqual([]);
    expect(budget.state()).toEqual({ slots: 1, held: 0, waiting: 0 });
  });

  test("a call whose wait for a slot its deadline ends answers a stop marked as waiting for the slot", async () => {
    const reason = new DOMException("The call's deadline has passed.", "TimeoutError");

    const { record, state, late } = await stoppedWhileWaiting(reason);

    expect(record).toEqual({ kind: "stopped", reason, waitingFor: "large-page-slot", settled: expect.any(Promise) });
    expect(state).toEqual({ slots: 1, held: 1, waiting: 0 });
    expect(late).toEqual([]);
  });

  /**
   * A page whose first pull the test holds, on a session that offers cancel, run under `ctx`; it answers the record,
   * once `stop` ended the call while the pull was held, and the runs the cancel was sent for, and then lets the pull go.
   */
  async function stoppedWhileRead(ctx: CallContext, stop: () => void) {
    const read = paged(2);
    const gate = read.gate(1);
    const cancelled: string[] = [];
    const session: ConsoleSession = {
      calls: {
        console: { execute: { honours: [] }, cancel: "offered", endScope: "not-offered", transaction: "not-offered" },
        objects: { tree: "not-offered", source: "not-offered" },
        maintenance: { run: "not-offered", preview: "not-offered" },
        monitoring: { panel: "not-offered", poolStats: "not-offered" },
      },
      readOnlyStatements: false,
      execute: async (): Promise<ExecuteAnswer> => ({
        results: [read.source],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: true,
      }),
      cancel: async (request) => {
        cancelled.push(request.runId);
        return { cancelled: true };
      },
    };
    const { ports, late } = portsOf();
    const runId = randomUUID();
    const running = calls.executeCall(session, { ...requestOf(), runId }, ctx, () => LIMITS, ports);
    await read.reached(1);
    stop();
    const record = await running;
    gate.resolve();
    await until("the read page's source closed", () => read.seen.closes === 1);
    await turn();
    return { record, cancelled, runId, late };
  }

  test("a call whose page its caller stops while it is read answers a stop marked as waiting for the page", async () => {
    const controller = new AbortController();
    const reason = new DOMException("The request went away.", "AbortError");

    const { record, cancelled, runId, late } = await stoppedWhileRead(contextOf(controller), () =>
      controller.abort(reason),
    );

    expect(record).toEqual({ kind: "stopped", reason, waitingFor: "page", settled: expect.any(Promise) });
    expect((record as { readonly reason: unknown }).reason).toBe(reason);
    expect(cancelled).toEqual([runId]);
    expect(late).toEqual([]);
    expect(budget.state()).toEqual({ slots: 1, held: 0, waiting: 0 });
  });

  test("a call whose page its deadline stops while it is read answers a stop marked as waiting for the page", async () => {
    // The deadline's own timer is an hour away, so the test ends the call with the deadline's reason itself, once the
    // pull is held, and no runner's speed decides when the stop lands.
    const deadline = Date.now() + HOUR;
    const passed = new AbortController();
    const signal = AbortSignal.any([deadlineSignal(deadline), passed.signal]);
    const ctx: CallContext = { deadline, signal, env: envReader([], () => undefined) };
    const reason = new DOMException("The call's deadline has passed.", "TimeoutError");

    const { record, cancelled, runId, late } = await stoppedWhileRead(ctx, () => passed.abort(reason));

    expect(record).toEqual({ kind: "stopped", reason, waitingFor: "page", settled: expect.any(Promise) });
    expect((record as { readonly reason: unknown }).reason).toBe(signal.reason);
    expect(cancelled).toEqual([runId]);
    expect(late).toEqual([]);
    expect(budget.state()).toEqual({ slots: 1, held: 0, waiting: 0 });
  });

  test("a call stopped after its page was read, while its other results close, answers a stop marked as closing them", async () => {
    const read = paged(1);
    const closing = Promise.withResolvers<void>();
    const closeHeld = Promise.withResolvers<void>();
    const other: ResultSource = {
      columns: [{ name: "w" }],
      next: async () => ({ rows: [], done: true }),
      close: async () => {
        closing.resolve();
        await closeHeld.promise;
      },
    };
    const controller = new AbortController();
    const reason = new DOMException("The request went away.", "AbortError");
    const running = run([read.source, other], { controller });
    await closing.promise;

    controller.abort(reason);
    const record = await running;
    closeHeld.resolve();

    expect(read.seen).toEqual({ pulls: 1, closes: 1, heldAtPull: [0] });
    expect(record).toEqual({ kind: "stopped", reason, waitingFor: "other-results", settled: expect.any(Promise) });
    await until("the late page giving its slot back", () => budget.state().held === 0);
  });

  test("a page record released twice is refused by name", async () => {
    const large = pageOf(await run([paged(2).source]));
    const small = pageOf(await run([paged(1).source]));
    const message =
      "A page record was released twice, a defect of its caller: each page record is released exactly once, after its answer body is built.";

    large.release();
    small.release();

    expect(() => large.release()).toThrow(new Error(message));
    expect(() => small.release()).toThrow(new Error(message));
    expect(budget.state()).toEqual({ slots: 1, held: 0, waiting: 0 });
  });
});

describe("calls on an engine that answers in this process", () => {
  /** What the event loop does beside the calls of `work`: how many turns came, each telling `inTurn` first. */
  async function turnsBeside(work: () => Promise<void>, inTurn: () => void = () => {}): Promise<number> {
    let turns = 0;
    let isDone = false;
    const next = () => {
      if (isDone) return;
      turns += 1;
      inTurn();
      setImmediate(next);
    };
    setImmediate(next);
    await work();
    isDone = true;
    return turns;
  }

  test("the others have their turn before each, however many statements a script runs", async () => {
    const script = async () => {
      // oxlint-disable-next-line no-await-in-loop -- a script runs its statements one after the other.
      for (let statement = 0; statement < 20; statement += 1) await run([paged(1).source]);
    };
    expect(await turnsBeside(script)).toBeGreaterThanOrEqual(20);
  });

  test("also beside ones that fail", async () => {
    const failing: ResultSource = {
      columns: [{ name: "v" }],
      next: async () => {
        throw new Error("no rows");
      },
      close: async () => {},
    };
    const script = async () => {
      // oxlint-disable-next-line no-await-in-loop -- as above.
      for (let statement = 0; statement < 20; statement += 1) await run([failing]).catch(() => {});
    };
    expect(await turnsBeside(script)).toBeGreaterThanOrEqual(20);
  });

  test.each([
    { kept: "its rows", into: undefined },
    { kept: "their text", into: { room: () => undefined, take: () => {} } },
  ])("no turn comes while the rows of a page that keeps $kept stand as values", async ({ into }) => {
    let turns = 0;
    let atThePull = -1;
    const source = rowsSource([{ name: "v" }], [[1]]);
    const watched: ResultSource = {
      ...source,
      next: (limit) => {
        atThePull = turns;
        return source.next(limit);
      },
    };
    let atTheEnd = -1;
    await turnsBeside(
      async () => {
        const limits: PageLimits = { ...LIMITS, ...(into === undefined ? {} : { into }) };
        await calls.executeCall(sessionOf([watched]), requestOf(), contextOf(), () => limits, portsOf().ports);
        atTheEnd = turns;
      },
      () => (turns += 1),
    );
    expect(atThePull).toBeGreaterThan(0);
    expect(atTheEnd).toBe(atThePull);
  });

  test("the rows of the statement before are let go by then", async () => {
    let last: WeakRef<object> | undefined;
    let alive = 0;
    const session: ConsoleSession = {
      ...sessionOf([]),
      execute: async (): Promise<ExecuteAnswer> => {
        const row = [1];
        last = new WeakRef(row);
        return { results: [rowsSource([{ name: "v" }], [row])], warnings: [], executionTimeMs: 1, pageApplied: true };
      },
    };
    const script = async () => {
      for (let statement = 0; statement < 20; statement += 1) {
        const limits: PageLimits = { ...LIMITS, into: { room: () => undefined, take: () => {} } };
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await calls.executeCall(session, requestOf(), contextOf(), () => limits, portsOf().ports);
      }
    };
    await turnsBeside(script, () => {
      Bun.gc(true);
      if (last?.deref() !== undefined) alive += 1;
    });
    // The collector of this runtime may take what is left on the stack for a reference, now and then.
    expect(alive).toBeLessThan(5);
  });
});
