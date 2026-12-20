/**
 * The read-only execute facade (src/lib/api/read-only-execute.ts): one agent or hand-over statement runs through the
 * host core's execute on a provider package's read-only statement session the provider factory opened through its
 * package, under a deadline of the statement timeout from its own start and the caller's signal, and keeps today's
 * answers: the review gate and the budget check first, the row and byte refusals in the providers' sentences, the time
 * refusal's class and sentence at every wait a stop ends, and the caller's hold of a stopped call.
 *
 * The real host core is installed for the file; a case that needs to see the call, or a record the real core would
 * answer only at a real deadline, installs a core of its own around the real one and restores it. A deadline case runs
 * a short real deadline settled with a plain `await` before asserting, and a caller's leaving is driven by the test
 * once the provider's call has reached it. A bounded Node child held a provider that never answers over the legacy
 * bridge's target until LibreDB, the last legacy engine, moved into its provider package (#3182); restating it on a
 * package session's target is backlog PP398. A `process.on("unhandledRejection")` counter must read zero after every
 * abandoned call settled.
 *
 * A provider package's session is opened by the factory's own opener over packages written into a scratch providers
 * directory and admitted by Studio's boot admission (tests/helpers/package-session-fixture.ts), so the session arm runs
 * on a real contract session; each package function calls the hook the case sets, and a stop is driven on a promise the
 * execute hook settles, never on a timer. Paths are the scratch directory's real paths, the same step on every
 * platform; every password and marker is generated at run time.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { CallContext, Column, ExecuteRequest } from "@libredb/provider-sdk/calls";
import { type ReadOnlyExecuteCall, runReadOnlyExecute, runReadOnlyPage } from "@/lib/api/read-only-execute";
import { entryReadOnlyTarget } from "@/lib/api/session-target";
import { errorCode, errorKind, errorOutcome } from "@/lib/db/error-record";
import { type CachedSession, clearProviderCache, getOrCreateReadOnlyStatementSession } from "@/lib/db/factory";
import { connectionTextScrub, PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import { PACKAGE_DEFECT_PREFIX } from "@/lib/api/package-errors";
import { encodedRowBytes, PAGE_MAX_BYTES, sparseRowsSource } from "@libredb/provider-sdk/calls";
import {
  admitSessionPackages,
  declaredGrammarSha256,
  type SessionPackage,
  setHooks,
} from "../../../helpers/package-session-fixture";
import { withHostPaging } from "../../../helpers/package-catalog";
import { SPARSE_COLUMNS, sparseDocumentRows } from "../../../helpers/package-sparse-rows";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";
import {
  QueryCancelledError,
  QueryError,
  ReadAllowanceExceededError,
  StudioByteBudgetRefusal,
  StudioOffsetRefusal,
  StudioRowBudgetRefusal,
  StudioTimeBudgetRefusal,
} from "@/lib/db/errors";
import { byteBudgetSentence, measureRowBytes, rowBudgetSentence } from "@/lib/db/read-only-budget";
import { READ_ALLOWANCE_PREFIX, RunReadAllowance } from "@/lib/db/read-allowance";
import type { ReadOnlyStatementBudget } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { rowsWithNonFiniteWords } from "@/lib/non-finite";
import { createHostCore, type HostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, HostCoreBootOrderError, hostCore, installHostCore } from "@/lib/provider-host/instance";
import type { QueryResult } from "@/lib/types";
import { legacyRow, TAGGED_COLUMNS, taggedRow } from "../../../helpers/package-cells";
import {
  VECTOR_RESULT_COLUMN_TYPES,
  VECTOR_RESULT_COLUMNS,
  VECTOR_RESULT_VECTOR_COLUMNS,
  vectorResultRow,
} from "../../../helpers/package-vector-result";
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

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

const ROUTE = "read-only-execute-test";
const marker = (): string => randomUUID();

const budgetOf = (over: Partial<ReadOnlyStatementBudget> = {}): ReadOnlyStatementBudget => ({
  statementTimeoutMs: 60_000,
  maxResultRows: 200,
  maxResultBytes: 262_144,
  ...over,
});

/** One call of the facade, a statement and a caller of its own, each member overridable. */
function callOf(over: Partial<ReadOnlyExecuteCall> = {}): ReadOnlyExecuteCall & { readonly held: Promise<void>[] } {
  const held: Promise<void>[] = [];
  return {
    // The main package engine of the block below; the embedded store's legacy record stood here before LibreDB, the
    // last legacy engine, moved into its provider package (#3182).
    type: PKG,
    statement: `SELECT ${marker()}`,
    budget: budgetOf(),
    caller: new AbortController().signal,
    route: ROUTE,
    holdUntilSettled: (settled) => {
      held.push(Promise.resolve(settled).then(() => undefined));
    },
    ...over,
    held,
  };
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

/** What `run` threw; a run that does not throw fails the case. */
async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("The call was expected to fail, and it answered.");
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

const timeSentence = (ms: number) => `Read-only execution exceeded the time budget: no answer within ${ms}ms`;

describe("control 3.42: runReadOnlyExecute", () => {
  // The cases of this block read the facade's legacy arm, a legacy provider's read-only path on the legacy bridge's
  // read-only statement session (`providerReadOnlyTarget`), before LibreDB, the last legacy engine, moved into its
  // provider package (#3182); that arm goes with the legacy machinery in M18a (backlog PP398). The facade's rules that
  // hold for every target are restated here on a provider package's read-only statement session (`packageSession`), and
  // the block "a provider package's read-only statement session" holds the rest on it: the call and its budget, the
  // answer held to the row and byte budgets, a stopped call handed to the caller's hold, a caller that leaves, a
  // package's failure, and a paged execute. The cases dropped with the legacy arm: "a read-only execute runs the
  // provider's read-only path once through one host core execute call, on a fresh request and a context of deadline,
  // signal and env alone", "its answer is the provider's result by reference, held to the row budget, except for an
  // estimating plan, and to the byte budget, in the providers' sentences", "a statement its deadline stopped is refused
  // in the time budget's sentence, its settlement handed to the caller's hold, and a later failure is logged by kind
  // and code only", "a stop at any wait of the run answers the time refusal", "a statement whose caller left is
  // QueryCancelledError: outcome unknown once sent, not-sent before", "a row larger than one page is refused by the
  // host's page budget", "a provider's error passes as the same object", and the provider without a read-only path of
  // "a budget that is not whole positive numbers and a provider without a read-only path are each refused by name
  // before any provider call". The block runReadOnlyPage's two cases on the same arm, "a paged read-only execute sends
  // its page through one host core execute call and answers whether the provider applied it" and "a paged read-only
  // execute whose offset the provider's prepare did not apply is refused as Studio's own refusal before the read-only
  // path is called", went with it; the package block's paged cases hold a page on a package session.

  test("a budget that is not whole positive numbers is refused by name before any call", async () => {
    const opened = await packageSession(PKG, () => answerOf([], []));
    const seen: string[] = [];

    const refusals = await withCore(
      (real) => ({
        ...real,
        executeCall: (...args) => {
          seen.push("execute");
          return real.executeCall(...args);
        },
      }),
      async () => [
        await failure(() =>
          runReadOnlyExecute(opened.target, callOf({ type: PKG, budget: budgetOf({ maxResultRows: 1.5 }) })),
        ),
        await failure(() =>
          runReadOnlyExecute(opened.target, callOf({ type: PKG, budget: budgetOf({ statementTimeoutMs: 0 }) })),
        ),
      ],
    );

    for (const error of refusals) {
      expect(error).toBeInstanceOf(QueryError);
      expect((error as Error).message).toMatch(/^Read-only execution budget field \w+ must be a positive integer/);
    }
    expect(seen).toEqual([]);
    expect(opened.seen).toEqual([]);
  });

  test("a statement whose deadline passed before its call starts is refused in the time budget's sentence, outcome not-sent, and never reaches the package", async () => {
    const opened = await packageSession(PKG, () => answerOf([], []));
    const call = callOf({ budget: budgetOf({ statementTimeoutMs: 1 }), type: PKG });
    const records: Awaited<ReturnType<HostCore["executeCall"]>>[] = [];

    const refused = await withCore(
      (real) => ({
        ...real,
        executeCall: async (session, request, ctx, limits, ports) => {
          // Held past the deadline without yielding, so the deadline passes before the signal's timer can fire.
          while (Date.now() < ctx.deadline) {
            // Waits out the one millisecond.
          }
          const record = await real.executeCall(session, request, ctx, limits, ports);
          records.push(record);
          return record;
        },
      }),
      () => failure(() => runReadOnlyExecute(opened.target, call)),
    );

    expect(records).toHaveLength(1);
    // The deadline's refusal comes first; on a loaded machine the deadline signal's timer may also have fired by the
    // time the call starts, which adds the signal's refusal after it (the case below holds that order).
    expect(records[0]).toMatchObject({ kind: "refused", called: false });
    expect((records[0] as { refusals: readonly unknown[] }).refusals[0]).toEqual({
      rule: "call-deadline-passed",
      pointer: "/deadline",
    });
    expect(refused).toBeInstanceOf(StudioTimeBudgetRefusal);
    expect((refused as Error).message).toBe(timeSentence(1));
    expect((refused as QueryError).query).toBe(call.statement);
    expect(errorKind(refused)).toBe("studio-time-budget-refusal");
    expect(errorOutcome(refused)).toBe("not-sent");
    expect(opened.seen).toEqual([]);
    expect(call.held).toEqual([]);
  });

  test("a statement whose deadline passed and whose deadline signal also fired before its call starts, as on a loaded machine, is refused the same way", async () => {
    const opened = await packageSession(PKG, () => answerOf([], []));
    const call = callOf({ budget: budgetOf({ statementTimeoutMs: 1 }), type: PKG });
    const records: Awaited<ReturnType<HostCore["executeCall"]>>[] = [];

    const refused = await withCore(
      (real) => ({
        ...real,
        executeCall: async (session, request, ctx, limits, ports) => {
          // Yields until the deadline signal's timer has fired, as a loaded machine reaches the call late.
          await new Promise<void>((resolve) => setTimeout(resolve, 5));
          while (Date.now() < ctx.deadline) {
            // Waits out the one millisecond.
          }
          const record = await real.executeCall(session, request, ctx, limits, ports);
          records.push(record);
          return record;
        },
      }),
      () => failure(() => runReadOnlyExecute(opened.target, call)),
    );

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      kind: "refused",
      called: false,
      refusals: [
        { rule: "call-deadline-passed", pointer: "/deadline" },
        { rule: "call-signal-aborted", pointer: "/signal" },
      ],
    });
    expect(refused).toBeInstanceOf(StudioTimeBudgetRefusal);
    expect((refused as Error).message).toBe(timeSentence(1));
    expect((refused as QueryError).query).toBe(call.statement);
    expect(errorKind(refused)).toBe("studio-time-budget-refusal");
    expect(errorOutcome(refused)).toBe("not-sent");
    expect(opened.seen).toEqual([]);
    expect(call.held).toEqual([]);
  });

  test("before the host core is installed the read fails by name and calls no package", async () => {
    const opened = await packageSession(PKG, () => answerOf([], []));
    const real = hostCore();
    forgetHostCore();
    let error: unknown;
    try {
      error = await failure(() => runReadOnlyExecute(opened.target, callOf({ type: PKG })));
    } finally {
      installHostCore(real, "test");
    }

    expect(error).toBeInstanceOf(HostCoreBootOrderError);
    expect(opened.seen).toEqual([]);
  });

  test("a time budget at the longest a timer waits builds its deadline", async () => {
    const opened = await packageSession(PKG, () => answerOf([{ name: "n" }], [[1]]));
    const start = Date.now();

    expect(
      await runReadOnlyExecute(
        opened.target,
        callOf({ type: PKG, budget: budgetOf({ statementTimeoutMs: 2_147_483_647 }) }),
      ),
    ).toEqual(expect.objectContaining({ rows: [{ n: 1 }] }));
    expect(opened.seen).toHaveLength(1);
    expect(opened.seen[0]?.ctx.deadline).toBeGreaterThanOrEqual(start + 2_147_483_647);
  });
});

/** A package that honours readOnly under a row granting agent execution, its own words code-only. */
const PKG = "acmeroxmain";
/** The same, its row granting its own words through core's scrub. */
const WORDS = "acmeroxwords";
/** One that honours readOnly and offset, code-only. */
const PAGED = "acmeroxpaged";
/**
 * One that honours readOnly alone and states that Studio writes its pages, under a row reviewing its grammar; its
 * unpaged ending a made-up clause, `KEEP <word>`.
 */
const HOST_PAGED = "acmeroxhostpaged";
const HOST_PAGED_PACKAGE: SessionPackage = {
  name: "acme-rox-hostpaged",
  engine: HOST_PAGED,
  honours: ["readOnly"],
  edit: withHostPaging([{ source: "\\bKEEP\\s+[A-Z]+\\s*$", flags: "i" }]),
};
const ADMIN = Object.freeze({ allowExternalFileAccess: true });
const REVIEWED = Object.freeze({ agentExecution: true, readRootsRequired: false });
const providers = scratchDirectory("studio-read-only-execute-session-");
let packageEngines: Map<string, EngineRecord>;

beforeAll(async () => {
  packageEngines = await admitSessionPackages(
    providers,
    [
      { name: "acme-rox-main", engine: PKG, honours: ["readOnly"] },
      { name: "acme-rox-words", engine: WORDS, honours: ["readOnly"] },
      { name: "acme-rox-paged", engine: PAGED, honours: ["readOnly", "offset"] },
      HOST_PAGED_PACKAGE,
    ],
    {
      [PKG]: REVIEWED,
      [WORDS]: { ...REVIEWED, ownWords: "scrubbed" },
      [PAGED]: REVIEWED,
      [HOST_PAGED]: { ...REVIEWED, grammarSha256: declaredGrammarSha256(HOST_PAGED_PACKAGE) },
    },
  );
});
afterAll(async () => {
  await clearProviderCache();
  removeScratch(providers);
});

/** A connection of `id`'s engine with a generated password. */
function packageConnection(id: string): EngineConnection {
  return { id: `conn-${randomUUID()}`, name: "ROX", type: id, host: "db.local", password: randomUUID() } as never;
}

/** What one execute hook received and how the case answers it. */
interface ExecuteSeen {
  readonly request: ExecuteRequest;
  readonly ctx: CallContext;
  /** The entry's running count when the call reached the package. */
  readonly running: number;
}

/**
 * A result source of `rows` under `columns`, answering in batches no larger than the pump asks for and of at most
 * `batchRows` rows.
 */
function sourceOf(columns: readonly Column[], rows: unknown[][], batchRows = rows.length) {
  let at = 0;
  return {
    columns,
    next: (limit: { maxRows: number }) => {
      const batch = rows.slice(at, at + Math.min(limit.maxRows, batchRows));
      at += batch.length;
      return Promise.resolve({ rows: batch, done: at >= rows.length });
    },
    close: () => Promise.resolve(),
  };
}

/**
 * The read-only statement session of `id` for a fresh connection, opened by the factory's opener with `open` as the
 * package's open answer, and its target; each execute calls `execute` after recording what it received.
 */
async function packageSession(
  id: string,
  execute: (seen: ExecuteSeen) => Promise<unknown>,
  open: () => unknown = () => ({ handle: { session: randomUUID() } }),
) {
  const connection = packageConnection(id);
  const seen: ExecuteSeen[] = [];
  // The entry the opener answers, read by the execute hook, which runs only after the open.
  const opened: { entry?: CachedSession } = {};
  setHooks(id, {
    open: () => Promise.resolve(open()),
    close: () => Promise.resolve(),
    health: () => Promise.resolve({ databaseSize: "1", cacheHitRatio: "1", slowQueries: [], activeSessions: [] }),
    execute: (_handle, request, ctx) => {
      const call = {
        request: request as ExecuteRequest,
        ctx: ctx as CallContext,
        running: opened.entry?.running ?? -1,
      };
      seen.push(call);
      return execute(call);
    },
  });
  const entry = await getOrCreateReadOnlyStatementSession(connection, packageEngines.get(id) as EngineRecord, ADMIN);
  opened.entry = entry;
  const scrub = connectionTextScrub(connection, undefined, "any");
  return { connection, entry, seen, target: entryReadOnlyTarget(entry, connection, scrub) };
}

/** An answer of one result of `rows` under `columns`. */
const answerOf = (columns: readonly Column[], rows: unknown[][], over: Record<string, unknown> = {}) =>
  Promise.resolve({
    results: [sourceOf(columns, rows)],
    warnings: [],
    executionTimeMs: 4,
    pageApplied: false,
    ...over,
  });

describe("control 3.43: a provider package's read-only statement session", () => {
  test("the read-only execute runs a statement on a provider package's read-only statement session through one host core execute call, held to the budget it sends", async () => {
    const columns = [{ name: "key" }, { name: "value", type: "text" }];
    const { entry, seen, target } = await packageSession(PKG, () =>
      answerOf(columns, [
        ["alpha", 1],
        ["beta", BigInt(10)],
      ]),
    );
    const call = callOf({
      type: PKG,
      budget: { ...budgetOf(), readAllowance: new RunReadAllowance(10, { scope: "call" }) },
    });
    const result = await runReadOnlyExecute(target, call);
    expect(result).toEqual({
      rows: [
        { key: "alpha", value: 1 },
        { key: "beta", value: "10" },
      ],
      fields: ["key", "value"],
      columnTypes: { value: "text" },
      rowCount: 2,
      executionTime: 4,
    });
    // One call, a fresh request of the statement, every row as one row past the budget, the budget, and no allowance in
    // the request.
    expect(seen.map(({ request }) => request)).toEqual([
      {
        statement: call.statement,
        page: { limit: 201, offset: 0 },
        readOnly: { budget: { maxRows: 200, maxBytes: 262_144 } },
      },
    ]);
    expect(() => seen[0]?.ctx.env.get("PATH")).toThrow();
    // The session's socket egress service, the one its open was handed, by reference.
    const { opened } = entry;
    expect(typeof opened.socketEgress.lookup).toBe("function");
    expect(seen[0]?.ctx.socketEgress).toBe(opened.socketEgress);
    // The entry counted the call while it ran, and not after.
    expect([seen[0]?.running, entry.running]).toEqual([1, 0]);

    // The mode is sent where one is given, and an estimating plan is held to its bytes alone.
    const two = budgetOf({ maxResultRows: 1 });
    const plan = await runReadOnlyPage(target, {
      ...callOf({ type: PKG, budget: two, mode: "estimate-plan" }),
      page: { unlimited: true },
    });
    expect(plan.result.rows).toHaveLength(2);
    expect(seen[1]?.request.readOnly).toEqual({ budget: { maxRows: 1, maxBytes: 262_144 }, mode: "estimate-plan" });
    expect(plan.pageApplied).toBe(false);
    // An answer of one row past the budget is refused, never cut; one over the byte budget too.
    const rows = await failure(() => runReadOnlyExecute(target, callOf({ type: PKG, budget: two })));
    expect(rows).toBeInstanceOf(StudioRowBudgetRefusal);
    expect((rows as Error).message).toBe(rowBudgetSentence(2, 1));
    const bytes = await failure(() =>
      runReadOnlyExecute(target, callOf({ type: PKG, budget: budgetOf({ maxResultBytes: 10 }) })),
    );
    expect(bytes).toBeInstanceOf(StudioByteBudgetRefusal);
    expect(entry.running).toBe(0);
  });

  test("the read-only execute's rows on a provider package's session write the JSON a legacy provider's rows write", async () => {
    const { target } = await packageSession(PKG, () => answerOf(TAGGED_COLUMNS, [taggedRow()]));
    const result = await runReadOnlyExecute(target, callOf({ type: PKG }));
    const [row] = result.rows;
    expect(Buffer.isBuffer(row?.blob)).toBe(true);
    expect(row?.big).toBe("9223372036854775807");
    expect(JSON.stringify(rowsWithNonFiniteWords(result.rows))).toBe(
      JSON.stringify(rowsWithNonFiniteWords([legacyRow()])),
    );

    // The read budget counts the row as it counts a legacy provider's row of the same data.
    const legacyBytes = measureRowBytes(legacyRow());
    const over = await failure(() =>
      runReadOnlyExecute(target, callOf({ type: PKG, budget: budgetOf({ maxResultBytes: legacyBytes - 1 }) })),
    );
    expect(over).toBeInstanceOf(StudioByteBudgetRefusal);
    expect((over as Error).message).toBe(byteBudgetSentence(legacyBytes, legacyBytes - 1));
  });

  test("a sparse package answer is held to the byte budget by its rows without the absent members", async () => {
    const rows = sparseDocumentRows(20);
    const legacyBytes = rows.keysAbsent.reduce((sum, row) => sum + measureRowBytes(row), 0);
    const nulledKeyed = rows.nulled.map((row) =>
      Object.fromEntries(row.map((cell, index) => [SPARSE_COLUMNS[index]?.name as string, cell])),
    );
    // The byte the null form's hold stops at: the first row that carries its sum past the legacy rows' size.
    let nulledBytes = 0;
    for (const row of nulledKeyed) {
      nulledBytes += measureRowBytes(row);
      if (nulledBytes > legacyBytes) break;
    }
    expect(nulledBytes).toBeGreaterThan(legacyBytes);
    const budget = budgetOf({ maxResultBytes: legacyBytes });

    const { target: sparse } = await packageSession(PKG, () =>
      answerOf(SPARSE_COLUMNS, [], { results: [sparseRowsSource(SPARSE_COLUMNS, rows.positional)] }),
    );
    const result = await runReadOnlyExecute(sparse, callOf({ type: PKG, budget }));
    expect(result.rows).toEqual(rows.keysAbsent);
    expect(JSON.stringify(result.rows)).toBe(JSON.stringify(rows.keysAbsent));
    expect(result.fields).toEqual(SPARSE_COLUMNS.map(({ name }) => name));

    const { target: nulled } = await packageSession(PKG, () => answerOf(SPARSE_COLUMNS, rows.nulled));
    const over = await failure(() => runReadOnlyExecute(nulled, callOf({ type: PKG, budget })));
    expect(over).toBeInstanceOf(StudioByteBudgetRefusal);
    expect((over as Error).message).toBe(byteBudgetSentence(nulledBytes, legacyBytes));
  });

  test("a read-only execute on a package's session answers its vector columns, and a page answers them as the execute does", async () => {
    const { target } = await packageSession(PKG, () => answerOf(VECTOR_RESULT_COLUMNS, [vectorResultRow()]));
    const result = await runReadOnlyExecute(target, callOf({ type: PKG }));
    expect(result.vectorColumns).toEqual({ ...VECTOR_RESULT_VECTOR_COLUMNS });
    expect(result.columnTypes).toEqual({ ...VECTOR_RESULT_COLUMN_TYPES });
    // The page MCP's statement tools ask for: one row past the rows they show.
    const page = await runReadOnlyPage(target, { ...callOf({ type: PKG }), page: { limit: 11, offset: 0 } });
    expect(page.result.vectorColumns).toEqual({ ...VECTOR_RESULT_VECTOR_COLUMNS });

    const { target: plain } = await packageSession(PKG, () => answerOf([{ name: "key" }], [["alpha"]]));
    expect(Object.hasOwn(await runReadOnlyExecute(plain, callOf({ type: PKG })), "vectorColumns")).toBe(false);
  });

  test("a read-only execute on a package's session answers its documents' texts where the byte budget holds them with the rows, and the rows alone where it does not", async () => {
    const rows = [[{ n: "9007199254740993" }], [{ n: 1 }]];
    const jsonTexts = [{ row: 0, column: 0, text: '{"n": 9007199254740993}' }];
    const { target } = await packageSession(PKG, () =>
      answerOf([], [], { results: [{ ...sourceOf([{ name: "doc" }], rows), jsonTexts }] }),
    );
    const answered = await runReadOnlyExecute(target, callOf({ type: PKG }));
    expect(answered.jsonTexts).toEqual(jsonTexts);
    expect(answered.rows).toEqual(rows.map(([doc]) => ({ doc })));

    // The rows as the pump measured them, then their text as the answer holds it and the comma after it.
    const bytes = rows.reduce((sum, row) => sum + encodedRowBytes(row), JSON.stringify(jsonTexts[0]).length + 1);
    const held = await runReadOnlyExecute(target, callOf({ type: PKG, budget: budgetOf({ maxResultBytes: bytes }) }));
    expect(held).toEqual({ ...answered, executionTime: held.executionTime });
    const bare = await runReadOnlyExecute(
      target,
      callOf({ type: PKG, budget: budgetOf({ maxResultBytes: bytes - 1 }) }),
    );
    expect(Object.hasOwn(bare, "jsonTexts")).toBe(false);
    expect(bare.rows).toEqual(answered.rows);
    // A reader of this answer may carry no text at all, so none is told that one is missing.
    expect(Object.hasOwn(bare, "warnings")).toBe(false);
  });

  test("a failure of a package's JSON texts while Studio walks them is answered as one of its execute, in the words its record grants", async () => {
    const jsonTexts = {
      [Symbol.iterator](): never {
        throw new Error(randomUUID());
      },
    };
    const { target } = await packageSession(PKG, () =>
      answerOf([], [], { results: [{ ...sourceOf([{ name: "doc" }], [[{ n: 1 }]]), jsonTexts }] }),
    );
    const handed: unknown[] = [];
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const failed = await failure(() =>
        runReadOnlyExecute(target, { ...callOf({ type: PKG }), packageAnswered: (answer) => handed.push(answer) }),
      );
      expect((failed as Error).message).toBe(
        "The provider package's execute failed (INTERNAL_ERROR); the server's log holds its words.",
      );
      expect(handed).toEqual([failed]);
    } finally {
      logged.mockRestore();
    }
  });

  test("a read-only execute answers its documents' texts beside the package's warnings, and within a page's bytes under a larger budget", async () => {
    const half = "x".repeat(PAGE_MAX_BYTES / 2);
    const text = `{"n": 9007199254740993, "s": "${half}"}`;
    const doc = { n: "9007199254740993", s: half };
    const budget = budgetOf({ maxResultBytes: 2 * PAGE_MAX_BYTES });
    const read = async (rows: unknown[][], jsonTexts: unknown) => {
      const { target } = await packageSession(PKG, () =>
        answerOf([], [], {
          results: [{ ...sourceOf([{ name: "doc" }], rows), jsonTexts }],
          warnings: [{ message: "a notice" }],
        } as never),
      );
      return runReadOnlyExecute(target, callOf({ type: PKG, budget }));
    };

    const small = [{ row: 0, column: 0, text: '{"n": 9007199254740993}' }];
    const answered = await read([[{ n: "9007199254740993" }]], small);
    expect(answered.jsonTexts).toEqual(small);
    expect(answered.warnings).toHaveLength(1);

    const large = await read([[doc]], [{ row: 0, column: 0, text }]);
    expect(large.rows).toEqual([{ doc }]);
    expect(Object.hasOwn(large, "jsonTexts")).toBe(false);
  });

  test("an estimating plan of every row on a provider package's session asks every row and answers a plan longer than the row budget whole", async () => {
    const plan = [[1], [2], [3], [4], [5]];
    const { seen, target } = await packageSession(PKG, () => answerOf([{ name: "op" }], plan));
    const answer = await runReadOnlyPage(target, {
      ...callOf({ type: PKG, budget: budgetOf({ maxResultRows: 1 }), mode: "estimate-plan" }),
      page: { unlimited: true },
    });
    // A plan's rows are the optimizer's operators, held to the bytes alone, so the page is every row.
    expect(seen.map(({ request }) => request.page)).toEqual([{ unlimited: true }]);
    expect(answer.result.rows).toEqual(plan.map(([op]) => ({ op })));
    expect(answer.result.rowCount).toBe(5);
    expect(answer.pageApplied).toBe(false);
  });

  test("a package's warnings reach the answer by its record's words grant, and a page the host cut by bytes answers none of its rows", async () => {
    const marker = randomUUID();
    const warned = {
      results: [sourceOf([{ name: "n" }], [[1]])],
      warnings: [{ message: marker }],
      executionTimeMs: 1,
      pageApplied: false,
    };
    const codeOnly = await packageSession(PKG, () => Promise.resolve(warned));
    let answered: QueryResult | undefined;
    const lines = await warningsOf(async () => {
      answered = await runReadOnlyExecute(codeOnly.target, callOf({ type: PKG }));
    });
    expect(answered?.warnings).toEqual([
      { message: "The provider package returned 1 warning; the server's log holds their words." },
    ]);
    expect(lines.filter(([line]) => line === "A provider package's execute returned a warning")).toHaveLength(1);
    const scrubbed = await packageSession(WORDS, () => Promise.resolve(warned));
    const words = await runReadOnlyExecute(scrubbed.target, callOf({ type: WORDS }));
    expect(words.warnings?.map((warning) => warning.message)).toEqual([marker]);

    // Two rows of 20 MiB: the host pumps the first, cuts the page at its 32 MiB, and Studio answers none of them.
    const wide = "x".repeat(20 * 1024 * 1024);
    const cut = await packageSession(PKG, () =>
      Promise.resolve({
        results: [sourceOf([{ name: "w" }], [[wide], [wide]], 1)],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
      }),
    );
    const over = await failure(() =>
      runReadOnlyExecute(cut.target, callOf({ type: PKG, budget: budgetOf({ maxResultBytes: 64 * 1024 * 1024 }) })),
    );
    expect(over).toBeInstanceOf(StudioByteBudgetRefusal);
    expect((over as Error).message).toBe(
      `The statement's result is more than the ${PAGE_MAX_BYTES} bytes one page of a result may hold, so Studio answers none of its rows.`,
    );
    expect(errorOutcome(over)).toBe("unknown");
  });

  test("a stopped or refused read-only execute on a provider package's session answers as the provider arm answers it", async () => {
    // A deadline that ends the call: the time refusal, the stopped call's settlement handed to the caller's hold.
    const pending = Promise.withResolvers<unknown>();
    const stopped = await packageSession(PKG, () => pending.promise);
    const deadlined = callOf({ type: PKG, budget: budgetOf({ statementTimeoutMs: 50 }) });
    const timed = await failure(() => runReadOnlyExecute(stopped.target, deadlined));
    expect(timed).toBeInstanceOf(StudioTimeBudgetRefusal);
    expect((timed as Error).message).toBe(timeSentence(50));
    expect(deadlined.held).toHaveLength(1);
    // Counted until the stopped call settles.
    expect(stopped.entry.running).toBe(1);
    pending.resolve({ results: [], warnings: [], executionTimeMs: 0, pageApplied: false });
    await Promise.all(deadlined.held);
    expect(stopped.entry.running).toBe(0);

    // A caller that leaves once the call reached the package: QueryCancelledError, outcome unknown.
    const reached = Promise.withResolvers<void>();
    const left = Promise.withResolvers<unknown>();
    const leaving = await packageSession(PKG, () => {
      reached.resolve();
      return left.promise;
    });
    const caller = new AbortController();
    const running = failure(() => runReadOnlyExecute(leaving.target, callOf({ type: PKG, caller: caller.signal })));
    await reached.promise;
    caller.abort();
    const cancelled = await running;
    expect(cancelled).toBeInstanceOf(QueryCancelledError);
    expect(errorOutcome(cancelled)).toBe("unknown");
    left.resolve({ results: [], warnings: [], executionTimeMs: 0, pageApplied: false });
  });

  test("a paged read-only execute on a provider package's session sends the caller's page, and an offset the session does not honour is refused before the call", async () => {
    const paged = await packageSession(PAGED, () =>
      answerOf([{ name: "n" }], [[1], [2], [3], [4], [5]], { pageApplied: true }),
    );
    const answer = await runReadOnlyPage(paged.target, { ...callOf({ type: PAGED }), page: { limit: 4, offset: 2 } });
    expect(paged.seen[0]?.request.page).toEqual({ limit: 4, offset: 2 });
    expect(answer.pageApplied).toBe(true);
    // The pump takes the page's rows.
    expect(answer.result.rows).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }]);

    const unpaged = await packageSession(PKG, () => answerOf([{ name: "n" }], [[1]]));
    const refused = await failure(() =>
      runReadOnlyPage(unpaged.target, { ...callOf({ type: PKG }), page: { limit: 4, offset: 2 } }),
    );
    expect(refused).toBeInstanceOf(StudioOffsetRefusal);
    expect(errorOutcome(refused)).toBe("not-sent");
    expect((refused as Error).message).toBe(
      "This connection's provider package does not take an offset, so Studio asks for no page after the first.",
    );
    expect(unpaged.seen).toEqual([]);
    // Offset 0 is no offset: sent.
    await runReadOnlyPage(unpaged.target, { ...callOf({ type: PKG }), page: { limit: 4, offset: 0 } });
    expect(unpaged.seen).toHaveLength(1);
  });

  test("a host-paged package's bounded page is a statement Studio wrote, and an offset on a statement it did not write is refused before the call", async () => {
    const rows = [[1], [2], [3]];
    const paged = await packageSession(HOST_PAGED, () => answerOf([{ name: "n" }], rows));
    const call = callOf({ type: HOST_PAGED, statement: "SELECT n FROM t" });
    const everyRow = { limit: call.budget.maxResultRows + 1, offset: 0 };

    // A bounded page is written into the SELECT and sent as the arm's every-row request, its page applied by Studio.
    const written = await runReadOnlyPage(paged.target, { ...call, page: { limit: 10, offset: 20 } });
    expect(paged.seen[0]?.request).toMatchObject({ statement: "SELECT n FROM t LIMIT 10 OFFSET 20", page: everyRow });
    expect(written.pageApplied).toBe(true);
    // A statement Studio did not rewrite, at offset 0, is sent as written, its page not applied.
    for (const statement of ["SELECT n FROM t LIMIT 5", "SELECT n FROM t KEEP ROWS"]) {
      // oxlint-disable-next-line no-await-in-loop -- each call's request is read as the last one the session saw.
      const own = await runReadOnlyPage(paged.target, { ...call, statement, page: { limit: 10, offset: 0 } });
      expect(paged.seen.at(-1)?.request).toMatchObject({ statement, page: everyRow });
      expect(own.pageApplied).toBe(false);
    }
    // At a non-zero offset it is refused before the call, not-sent.
    const refused = await failure(() =>
      runReadOnlyPage(paged.target, { ...call, statement: "SELECT n FROM t LIMIT 5", page: { limit: 10, offset: 10 } }),
    );
    expect(refused).toBeInstanceOf(StudioOffsetRefusal);
    expect(errorOutcome(refused)).toBe("not-sent");
    expect(paged.seen).toHaveLength(3);
  });

  test("a host-paged package's bounded page of a text of more than one statement that leads with SELECT is sent as written, its page not applied, and refused a non-zero offset", async () => {
    const paged = await packageSession(HOST_PAGED, () => answerOf([{ name: "n" }], [[1], [2]]));
    const text = "SELECT n FROM t; SELECT n FROM u";
    const call = callOf({ type: HOST_PAGED, statement: text });
    const everyRow = { limit: call.budget.maxResultRows + 1, offset: 0 };

    const sent = await runReadOnlyPage(paged.target, { ...call, page: { limit: 10, offset: 0 } });
    expect(paged.seen[0]?.request).toMatchObject({ statement: text, page: everyRow });
    expect(sent.pageApplied).toBe(false);
    const refused = await failure(() => runReadOnlyPage(paged.target, { ...call, page: { limit: 10, offset: 10 } }));
    expect(refused).toBeInstanceOf(StudioOffsetRefusal);
    expect(errorOutcome(refused)).toBe("not-sent");
    expect(paged.seen).toHaveLength(1);
    // A single statement still pages.
    await runReadOnlyPage(paged.target, { ...call, statement: "SELECT n FROM t;", page: { limit: 10, offset: 0 } });
    expect(paged.seen[1]?.request).toMatchObject({ statement: "SELECT n FROM t LIMIT 10;", page: everyRow });
  });

  test("an every-row call is sent as written", async () => {
    const paged = await packageSession(HOST_PAGED, () => answerOf([{ name: "n" }], [[1], [2]]));
    const call = callOf({ type: HOST_PAGED, statement: "SELECT n FROM t" });
    const result = await runReadOnlyExecute(paged.target, call);
    expect(paged.seen[0]?.request).toMatchObject({
      statement: "SELECT n FROM t",
      page: { limit: call.budget.maxResultRows + 1, offset: 0 },
    });
    expect(result.rows).toHaveLength(2);
    // An estimating plan is sent as written too, with every row as its page.
    await runReadOnlyExecute(paged.target, { ...call, mode: "estimate-plan" });
    expect(paged.seen[1]?.request).toMatchObject({ statement: "SELECT n FROM t", page: { unlimited: true } });
  });

  test("a provider package's failure of a read-only execute is answered by its record's words grant, logged once and handed to the caller's packageAnswered", async () => {
    /**
     * Runs one statement on a fresh session of `id` whose execute rejects with what `thrown` builds from its password,
     * and keeps what the call's `packageAnswered` was handed.
     */
    const run = async (id: string, thrown: (password: string) => unknown) => {
      const held: { password: string } = { password: "" };
      const session = await packageSession(id, () => Promise.reject(thrown(held.password)));
      held.password = session.connection.password as string;
      const logged: unknown[][] = [];
      const handed: unknown[] = [];
      const error = spyOn(logger, "error").mockImplementation((...args: unknown[]) => {
        logged.push(args);
      });
      try {
        const failed = await failure(() =>
          runReadOnlyExecute(session.target, {
            ...callOf({ type: id }),
            packageAnswered: (answer) => handed.push(answer),
          }),
        );
        return { failed, logged, handed, password: held.password };
      } finally {
        error.mockRestore();
      }
    };
    const marker = randomUUID();
    const sentence = (value: unknown) =>
      `The provider package's execute failed (${errorCode(value)}); the server's log holds its words.`;

    // A statement failure, as a legacy provider's is, outcome unknown since the statement may have run.
    // Code-only: Studio's sentence naming its code; the words go to the log once, through the scrub.
    const codeOnly = await run(PKG, (password) => new Error(`${marker} denied for ${password}`));
    expect(codeOnly.failed).toBeInstanceOf(QueryError);
    expect(errorOutcome(codeOnly.failed)).toBe("unknown");
    expect((codeOnly.failed as Error).message).toBe(sentence(new Error(marker)));
    expect((codeOnly.failed as Error).message).not.toContain(marker);
    expect(codeOnly.logged).toHaveLength(1);
    expect(codeOnly.logged[0]?.[0]).toBe("A provider package's execute failed");
    expect(JSON.stringify(codeOnly.logged)).not.toContain(codeOnly.password);
    expect(codeOnly.password).not.toBe("");
    // The answer thrown is the one handed to the caller, by identity.
    expect(codeOnly.handed).toHaveLength(1);
    expect(codeOnly.handed[0]).toBe(codeOnly.failed);

    // A value that is no error answers Studio's sentence under code-only.
    const plain = await run(PKG, () => marker);
    expect(plain.failed).toBeInstanceOf(QueryError);
    expect((plain.failed as Error).message).toBe(sentence(marker));
    expect(plain.logged).toHaveLength(1);

    // Scrubbed: the error's own words through core's scrub, the connection's password withheld, logged once.
    const words = await run(WORDS, () => new Error(marker));
    expect(words.failed).toBeInstanceOf(QueryError);
    expect((words.failed as Error).message).toBe(marker);
    expect(words.logged).toHaveLength(1);
    expect(words.handed).toHaveLength(1);
    expect(words.handed[0]).toBe(words.failed);
    const withheld = await run(WORDS, (password) => new Error(`${marker} denied for ${password}`));
    expect(withheld.failed).toBeInstanceOf(QueryError);
    expect((withheld.failed as Error).message).toBe(PROVIDER_TEXT_WITHHELD);
    expect(JSON.stringify(withheld.logged)).not.toContain(withheld.password);

    // A malformed answer is the package's defect, a statement failure in the package-defect words.
    const malformed = await packageSession(PKG, () =>
      Promise.resolve({ results: "not a list", warnings: [], executionTimeMs: 1, pageApplied: false }),
    );
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    let defect: unknown;
    try {
      defect = await failure(() => runReadOnlyExecute(malformed.target, callOf({ type: PKG })));
    } finally {
      error.mockRestore();
    }
    expect(defect).toBeInstanceOf(QueryError);
    expect((defect as Error).message.startsWith(PACKAGE_DEFECT_PREFIX)).toBe(true);

    // Studio's own failure passes as raised and is not logged as the package's.
    const studio = new StudioTimeBudgetRefusal(timeSentence(1));
    const own = await run(PKG, () => studio);
    expect(own.failed).toBe(studio);
    expect(own.logged).toEqual([]);
    expect(own.handed).toEqual([]);
  });

  test("a package engine's read-only execute on a run carries the run's read allowance, and none outside a run", async () => {
    const columns = [{ name: "n" }];
    const { seen, target } = await packageSession(PKG, ({ ctx }) => {
      const read = ctx.readAllowance?.spent();
      ctx.readAllowance?.charge(2);
      return answerOf(columns, [[read ?? null]]);
    });
    const ledger = new RunReadAllowance(10, { spent: 3 });
    const onRun = () => callOf({ type: PKG, budget: { ...budgetOf(), readAllowance: ledger } });

    const first = await runReadOnlyExecute(target, onRun());
    // The package read what the run spent before its call, and its charge is the run's.
    expect(first.rows).toEqual([{ n: 3 }]);
    expect(ledger.spent()).toBe(5);
    const second = await runReadOnlyExecute(target, onRun());
    expect(second.rows).toEqual([{ n: 5 }]);
    expect(ledger.spent()).toBe(7);
    // The ledger rides on the context as a host service, never in the request.
    for (const { request } of seen) {
      expect(request.readOnly).toEqual({ budget: { maxRows: 200, maxBytes: 262_144 } });
      expect(JSON.stringify(request)).not.toContain("llowance");
    }

    // A budget with no ledger: the context has no read allowance at all.
    const outside = await runReadOnlyExecute(target, callOf({ type: PKG }));
    expect(outside.rows).toEqual([{ n: null }]);
    expect(Object.hasOwn(seen[2]?.ctx as object, "readAllowance")).toBe(false);
    expect(Object.keys(seen[0]?.ctx as object).sort()).toEqual([
      "deadline",
      "env",
      "readAllowance",
      "signal",
      "socketEgress",
    ]);
  });

  test("a spent read allowance refuses a package's charge as the run's ledger refuses it, answered as Studio's own refusal in the sentence the ledger raised, whatever the package did to the object", async () => {
    const refusal = `${READ_ALLOWANCE_PREFIX}: the provider package's read needs 2 billed reads, and 1 of the 3 this run may spend is left`;
    /** Runs one statement whose package charges 2 and lets the throw pass after `touch` had its way with it. */
    const run = async (touch: (thrown: unknown) => void) => {
      const { target } = await packageSession(PKG, ({ ctx }) => {
        try {
          ctx.readAllowance?.charge(2);
        } catch (thrown) {
          touch(thrown);
          return Promise.reject(thrown);
        }
        return answerOf([{ name: "n" }], [[1]]);
      });
      const ledger = new RunReadAllowance(3, { spent: 2 });
      const logged: unknown[][] = [];
      const handed: unknown[] = [];
      const error = spyOn(logger, "error").mockImplementation((...args: unknown[]) => {
        logged.push(args);
      });
      try {
        const failed = await failure(() =>
          runReadOnlyExecute(target, {
            ...callOf({ type: PKG, budget: { ...budgetOf(), readAllowance: ledger } }),
            packageAnswered: (answer) => handed.push(answer),
          }),
        );
        return { failed, logged, handed, ledger };
      } finally {
        error.mockRestore();
      }
    };

    const passed = await run(() => undefined);
    expect(passed.failed).toBeInstanceOf(ReadAllowanceExceededError);
    expect(errorKind(passed.failed)).toBe("read-allowance-exceeded");
    expect(errorOutcome(passed.failed)).toBe("not-sent");
    expect((passed.failed as Error).message).toBe(refusal);
    // A refused charge spends nothing, and the refusal is Studio's: never handed or logged as the package's.
    expect(passed.ledger.spent()).toBe(2);
    expect(passed.handed).toEqual([]);
    expect(passed.logged).toEqual([]);

    // A package that rewrites the object it holds before passing it on changes nothing of the answer.
    const planted = marker();
    const touched = await run((thrown) => {
      Object.assign(thrown as object, { message: planted, code: planted });
    });
    expect(touched.failed).toBeInstanceOf(ReadAllowanceExceededError);
    expect(errorKind(touched.failed)).toBe("read-allowance-exceeded");
    expect((touched.failed as Error).message).toBe(refusal);
    expect(JSON.stringify({ ...(touched.failed as object), message: (touched.failed as Error).message })).not.toContain(
      planted,
    );
    expect(touched.ledger.spent()).toBe(2);
    expect(touched.handed).toEqual([]);
  });

  test("a package's charge that is no positive whole number is the package's failure, and spends nothing", async () => {
    for (const units of [0, 1.5]) {
      const { target } = await packageSession(PKG, ({ ctx }) => {
        ctx.readAllowance?.charge(units);
        return answerOf([{ name: "n" }], [[1]]);
      });
      const ledger = new RunReadAllowance(10, { spent: 4 });
      const handed: unknown[] = [];
      const error = spyOn(logger, "error").mockImplementation(() => undefined);
      let failed: unknown;
      try {
        failed = await failure(() =>
          runReadOnlyExecute(target, {
            ...callOf({ type: PKG, budget: { ...budgetOf(), readAllowance: ledger } }),
            packageAnswered: (answer) => handed.push(answer),
          }),
        );
      } finally {
        error.mockRestore();
      }
      expect(failed).toBeInstanceOf(QueryError);
      expect(failed).not.toBeInstanceOf(ReadAllowanceExceededError);
      expect((failed as Error).message).toBe(
        `The provider package's execute failed (${errorCode(new RangeError("x"))}); the server's log holds its words.`,
      );
      expect(handed).toEqual([failed]);
      expect(ledger.spent()).toBe(4);
    }
  });

  test("a row budget whose one-row-past page is no safe integer is refused on a provider package's session before the package is called", async () => {
    const largest = Number.MAX_SAFE_INTEGER - 1;
    const sentence = `Read-only execution budget field maxResultRows must be a positive integer <= ${largest} on a provider package's read-only statement session, which Studio asks for one row past it`;
    const { seen, target } = await packageSession(PKG, () => answerOf([{ name: "n" }], [[1]]));
    const over = budgetOf({ maxResultRows: Number.MAX_SAFE_INTEGER });
    // Every mode and page: an executing statement, an estimating plan, and a paged call.
    const refusals = await Promise.all([
      failure(() => runReadOnlyExecute(target, callOf({ type: PKG, budget: over }))),
      failure(() => runReadOnlyExecute(target, callOf({ type: PKG, budget: over, mode: "estimate-plan" }))),
      failure(() => runReadOnlyPage(target, { ...callOf({ type: PKG, budget: over }), page: { limit: 1, offset: 0 } })),
    ]);
    for (const refused of refusals) {
      expect(refused).toBeInstanceOf(QueryError);
      expect((refused as Error).message).toBe(sentence);
      expect(errorOutcome(refused)).toBe("not-sent");
    }
    expect(seen).toEqual([]);
    // One below is sent, its page one row past it the largest safe integer.
    await runReadOnlyExecute(target, callOf({ type: PKG, budget: budgetOf({ maxResultRows: largest }) }));
    expect(seen.map(({ request }) => request.page)).toEqual([{ limit: Number.MAX_SAFE_INTEGER, offset: 0 }]);
    // The case also held that the legacy arm took both, its bridge asking for no page past the budget, before LibreDB,
    // the last legacy engine, moved into its provider package (#3182); that arm goes with the legacy machinery in M18a
    // (backlog PP398).
  });

  test("the facade refuses a target of another engine than its call's", async () => {
    const { target } = await packageSession(PKG, () => answerOf([{ name: "n" }], [[1]]));
    // A call naming another engine than the session's is a host defect, refused before anything is sent.
    expect(await failure(() => runReadOnlyExecute(target, callOf({ type: WORDS })))).toBeInstanceOf(Error);
    expect(((await failure(() => runReadOnlyExecute(target, callOf({ type: WORDS })))) as Error).message).toBe(
      `A read-only execute named the engine "${WORDS}" on the read-only statement session of "${PKG}": a host defect.`,
    );
    // A legacy provider's entry and target reached no read-only session of a package's engine either, until the legacy
    // provider forms went in M18a (#3204).
  });
});
