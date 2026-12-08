/**
 * The agent's read-only statement session over a stand-in driver (../helpers/fake-driver.ts): a session opened under
 * the read-only statement policy (`policy.readOnly` and `policy.sendsStatements`) runs each read-only execute on an
 * attachment of its own, never one the pool lends, in a transaction started read-only, rolled back and the attachment
 * ended after the answer, so nothing a statement left on the attachment outlives it. A result past the request's row
 * or byte budget is refused, never cut; a plain execute on such a session, and a read-only execute on any other, is
 * refused before anything is sent. A statement that runs until it is cancelled is waited on through the fake's
 * `reached` signal, never a timer. Every password is made at run time.
 */
import { beforeAll, describe, expect, mock, test } from "bun:test";
import type {
  CallContext,
  ExecuteAnswer,
  ExecuteRequest,
  OpenPolicy,
  ReadOnlyExecute,
  ResultSource,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { described, type FakeLog, type FakeResult, fakeDriver } from "../helpers/fake-driver";
import { openContext } from "../helpers/open-context";

const LONG = 496;

/** `count` rows of one INTEGER, numbered from 0. */
function numbered(count: number): unknown[][] {
  return Array.from({ length: count }, (_row, index) => [index]);
}

const RESULTS = new Map<string, FakeResult>([
  ["SELECT N FROM FIVE", { type: 1, output: [described("N", LONG)], rows: numbered(5) }],
  ["SELECT N FROM BIG", { type: 1, output: [described("N", LONG)], rows: numbered(3000) }],
  ["SELECT N FROM SLOW", { type: 1, output: [described("N", LONG)], rows: [], runsUntilCancelled: true }],
]);

const READ_ONLY_STATEMENTS: OpenPolicy = {
  readOnly: true,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

let log: FakeLog;
let reached: (statement: string) => Promise<void>;
let record: typeof import("../../src/index").default;

beforeAll(async () => {
  const fake = fakeDriver(RESULTS);
  log = fake.log;
  reached = fake.reached;
  mock.module("node-firebird", () => fake.module);
  record = (await import("../../src/index")).default;
});

/** A session opened under `policy`, the editor's where none is given. */
async function opened(policy?: OpenPolicy) {
  const connection = {
    host: "db.example.invalid",
    database: "employee",
    user: "AGENT",
    password: crypto.randomUUID(),
  };
  return (await record.impl.open(openContext(connection, policy === undefined ? {} : { policy }))).handle;
}

/** A read-only execute of `maxRows` rows and `maxBytes` bytes, its page one row past the row budget, as Studio sends. */
function readOnlyRequest(statement: string, maxRows: number, maxBytes = 1_000_000, mode?: "estimate-plan") {
  const readOnly: ReadOnlyExecute = { budget: { maxRows, maxBytes }, ...(mode === undefined ? {} : { mode }) };
  return { statement, page: { limit: maxRows + 1, offset: 0 }, readOnly } satisfies ExecuteRequest;
}

function execute(handle: unknown, request: ExecuteRequest, ctx: CallContext = openContext({})): Promise<ExecuteAnswer> {
  return record.impl.console.execute(handle, request, ctx) as Promise<ExecuteAnswer>;
}

/** Every row `source` answers, each row measured as one byte, and its close. */
async function drain(source: ResultSource): Promise<unknown[][]> {
  const rows: unknown[][] = [];
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- one pull at a time, as the host's pump pulls.
      const batch = await source.next({ maxRows: 100, maxBytes: Number.MAX_SAFE_INTEGER, measure: () => 1 });
      rows.push(...(batch.rows as unknown[][]));
      if (batch.done) return rows;
    }
  } finally {
    await source.close();
  }
}

/** The kind and engine code of what `promise` rejected with, read off the SDK's provider error. */
async function rejection(promise: Promise<unknown>): Promise<{ kind: string; engineCode?: string; message: string }> {
  const raised = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(raised).toBeInstanceOf(Error);
  const fields = (raised as Record<symbol, { kind: string; engineCode?: string }>)[PROVIDER_ERROR_KEY];
  return { ...fields, message: (raised as Error).message };
}

/** What the log holds past the marks `mark` took. */
function since(mark: ReturnType<typeof marks>) {
  return {
    attaches: log.attaches.slice(mark.attaches),
    starts: log.starts.slice(mark.starts),
    ends: log.ends.slice(mark.ends),
    endedOn: log.endedOn.slice(mark.ends),
    detaches: log.detaches.slice(mark.detaches),
    prepared: log.prepared.slice(mark.prepared),
  };
}

function marks() {
  return {
    attaches: log.attaches.length,
    starts: log.starts.length,
    ends: log.ends.length,
    detaches: log.detaches.length,
    prepared: log.prepared.length,
  };
}

describe("the read-only statement session", () => {
  test("a read-only execute runs on an attachment of its own in a read-only transaction, rolled back and ended after its answer", async () => {
    const handle = await opened(READ_ONLY_STATEMENTS);
    const mark = marks();
    const answer = await execute(handle, readOnlyRequest("SELECT N FROM FIVE", 10));
    expect(answer.pageApplied).toBe(true);
    expect(await drain(answer.results[0] as ResultSource)).toEqual(numbered(5));
    const seen = since(mark);
    expect(seen.attaches).toHaveLength(1);
    const own = seen.attaches[0];
    // The attachment's options are the checked address, as the pool's are.
    expect(log.options.at(-1)?.host).toBe("127.0.0.1");
    expect(seen.starts).toEqual([{ attachment: own, readOnly: true }]);
    expect(seen.prepared).toEqual(["SELECT N FROM FIVE"]);
    expect([seen.ends, seen.endedOn, seen.detaches]).toEqual([["rollback"], [own], [own]]);
  });

  test("each read-only execute has an attachment of its own, never one an earlier statement used", async () => {
    const handle = await opened(READ_ONLY_STATEMENTS);
    const mark = marks();
    await drain((await execute(handle, readOnlyRequest("SELECT N FROM FIVE", 10))).results[0] as ResultSource);
    await drain((await execute(handle, readOnlyRequest("SELECT N FROM FIVE", 10))).results[0] as ResultSource);
    const { attaches, detaches } = since(mark);
    expect(attaches).toHaveLength(2);
    expect(new Set(attaches).size).toBe(2);
    expect(detaches).toEqual(attaches);
  });

  test("a result past the row budget is refused, never cut, and its transaction rolled back", async () => {
    const handle = await opened(READ_ONLY_STATEMENTS);
    const mark = marks();
    const answer = await execute(handle, readOnlyRequest("SELECT N FROM BIG", 10));
    const refused = await rejection(drain(answer.results[0] as ResultSource));
    expect(refused).toMatchObject({
      kind: "row-budget-refusal",
      message: "Read-only execution exceeded the row budget: 11 rows > 10 allowed",
    });
    const seen = since(mark);
    expect([seen.ends, seen.detaches]).toEqual([["rollback"], seen.attaches]);
  });

  test("a result past the byte budget is refused, never cut", async () => {
    const handle = await opened(READ_ONLY_STATEMENTS);
    const mark = marks();
    const answer = await execute(handle, readOnlyRequest("SELECT N FROM FIVE", 10, 3));
    expect(await rejection(drain(answer.results[0] as ResultSource))).toMatchObject({
      kind: "byte-budget-refusal",
      message: "Read-only execution exceeded the byte budget: 5 bytes > 3 allowed",
    });
    expect(since(mark).ends).toEqual(["rollback"]);
  });

  test("a result within both budgets is answered whole", async () => {
    const handle = await opened(READ_ONLY_STATEMENTS);
    const answer = await execute(handle, readOnlyRequest("SELECT N FROM FIVE", 5, 5));
    expect(await drain(answer.results[0] as ResultSource)).toEqual(numbered(5));
  });

  test("a plain execute on the read-only statement session is refused before anything is sent", async () => {
    const handle = await opened(READ_ONLY_STATEMENTS);
    const mark = marks();
    expect(
      await rejection(execute(handle, { statement: "SELECT N FROM FIVE", page: { limit: 10, offset: 0 } })),
    ).toEqual({
      kind: "query",
      message:
        "This Firebird session was opened for the agent's read-only statements, so it runs only a read-only execute.",
    });
    expect(since(mark)).toMatchObject({ attaches: [], starts: [], prepared: [] });
  });

  test("a read-only execute on a session not opened for read-only statements is refused before anything is sent", async () => {
    const handle = await opened();
    const mark = marks();
    expect(await rejection(execute(handle, readOnlyRequest("SELECT N FROM FIVE", 10)))).toEqual({
      kind: "query",
      message:
        "Firebird runs a read-only execute only on a session opened under the agent's read-only profile, which this session was not.",
    });
    expect(since(mark)).toMatchObject({ attaches: [], starts: [], prepared: [] });
  });

  test("the estimating plan mode is refused before anything is sent: Firebird composes no plan", async () => {
    const handle = await opened(READ_ONLY_STATEMENTS);
    const mark = marks();
    expect(await rejection(execute(handle, readOnlyRequest("SELECT N FROM FIVE", 10, 1000, "estimate-plan")))).toEqual({
      kind: "query",
      message:
        "Firebird answers no estimated plan: node-firebird's public interface cannot ask the server for one, so the agent's plan estimate is refused.",
    });
    expect(since(mark)).toMatchObject({ attaches: [], prepared: [] });
  });

  test("a deadline already passed is refused as the time budget before anything is dialled", async () => {
    const handle = await opened(READ_ONLY_STATEMENTS);
    const mark = marks();
    const passed = openContext({}, { deadline: Date.now() - 1 });
    expect(await rejection(execute(handle, readOnlyRequest("SELECT N FROM FIVE", 10), passed))).toEqual({
      kind: "time-budget-refusal",
      message:
        "Read-only execution exceeded its time budget. The call's deadline passed before Firebird was sent the statement.",
    });
    expect(since(mark).attaches).toEqual([]);
  });

  test("a deadline that passes while the statement runs cancels it and answers the time budget, the attachment ended", async () => {
    const handle = await opened(READ_ONLY_STATEMENTS);
    const mark = marks();
    const caller = new AbortController();
    const running = execute(
      handle,
      readOnlyRequest("SELECT N FROM SLOW", 10),
      openContext({}, { signal: caller.signal }),
    );
    await reached("SELECT N FROM SLOW");
    caller.abort(new DOMException("The call's deadline has passed.", "TimeoutError"));
    const refused = await rejection(running);
    expect(refused.kind).toBe("time-budget-refusal");
    expect(refused.message).toStartWith("Read-only execution exceeded its time budget. ");
    const seen = since(mark);
    expect(log.cancels.at(-1)).toBe(seen.attaches[0]);
    expect([seen.ends, seen.detaches]).toEqual([["rollback"], seen.attaches]);
  });

  test("every transaction of its own the session starts is read-only, the version the open reads included", async () => {
    const mark = marks();
    await opened(READ_ONLY_STATEMENTS);
    const { starts } = since(mark);
    expect(starts.length).toBeGreaterThan(0);
    expect(starts.every((start) => start.readOnly)).toBe(true);
  });
});
