/**
 * The Firebird provider's record over a stand-in driver (../helpers/fake-driver.ts): the open; a statement's rows read
 * bounded, exact and whole; the refusals raised before a statement is executed; the statement's end on every path;
 * and the transactions, the cancel and the call's deadline.
 *
 * The page is applied to the cursor, never to the statement's text: the source skips the page's offset in batches it
 * discards, then asks the driver for no more rows than the pull it answers asks for, and sends no statement but the
 * one it was handed. A statement that runs until it is cancelled is waited on through the fake's `reached` signal,
 * never a timer. Every password is made at run time.
 */
import { beforeAll, describe, expect, mock, test } from "bun:test";
import type {
  BatchLimit,
  CallContext,
  Column,
  ExecuteAnswer,
  ExecuteRequest,
  ResultSource,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import type { FirebirdSession } from "../../src/session";
import { SQL_TYPE_CODES as T } from "../../src/values";
import { blob, described, FAKE_VERSION, type FakeLog, type FakeResult, fakeDriver } from "../helpers/fake-driver";
import { openContext } from "../helpers/open-context";

const VARYING = 448;
const LONG = 496;

/** The Date node-firebird decodes a zoneless TIMESTAMP of wall time `wall` into (`SQLVarTimeStamp.decode`). */
function decodedTimestamp(wall: string): Date {
  const decoded = new Date(0);
  decoded.setMilliseconds(Date.parse(`${wall}Z`) + decoded.getTimezoneOffset() * 60_000);
  return decoded;
}

const INSTANT = new Date(Date.UTC(2024, 6, 15, 9, 34, 56, 789));
const BYTES = Buffer.from("0123456789abcdefghij");

/** `count` rows of one INTEGER, numbered from 0. */
function numbered(count: number): unknown[][] {
  return Array.from({ length: count }, (_row, index) => [index]);
}

const RESULTS = new Map<string, FakeResult>([
  ["SELECT N FROM BIG", { type: 1, output: [described("N", LONG)], rows: numbered(3000) }],
  ["SELECT N FROM NONE", { type: 1, output: [described("N", LONG), described("NAME", VARYING)], rows: [] }],
  [
    "SELECT A.ID, B.ID FROM A JOIN B ON A.ID = B.ID",
    { type: 1, output: [described("ID", LONG), described("ID", VARYING)], rows: [[1, "one"]] },
  ],
  ["INSERT INTO T VALUES (?)", { type: 2, output: [], rows: [] }],
  [
    "SELECT * FROM VALS",
    {
      type: 1,
      output: [
        described("AMOUNT", LONG, { subType: 1, scale: -2 }),
        described("BIG", T.SQL_INT64),
        described("AT", T.SQL_TIMESTAMP),
        described("AT_TZ", T.SQL_TIMESTAMP_TZ),
        described("NOTE", T.SQL_BLOB, { subType: 1 }),
        described("DATA", T.SQL_BLOB),
      ],
      rows: [
        [123.45, "9007199254740993", decodedTimestamp("2024-07-15T12:34:56.789"), INSTANT, blob("a note"), blob(BYTES)],
      ],
    },
  ],
  ["SELECT DATA FROM BLOBS", { type: 1, output: [described("DATA", T.SQL_BLOB)], rows: [[blob(BYTES)]] }],
  [
    "EXECUTE PROCEDURE READ_NOTE",
    { type: 8, output: [described("NOTE", T.SQL_BLOB, { subType: 1 })], rows: [[blob("from a procedure")]] },
  ],
  ["SELECT PRICE FROM DEC", { type: 1, output: [described("PRICE", T.SQL_DEC16)], rows: [] }],
  [
    "UPDATE T SET AT = ? WHERE ID = ?",
    { type: 3, output: [], input: [described("", T.SQL_TIMESTAMP_TZ), described("", LONG)], rows: [] },
  ],
  ["COMMIT", { type: 10, output: [], rows: [] }],
  ["SELECT N FROM BROKEN", { type: 1, output: [described("N", LONG)], rows: numbered(3), failsAtEndWith: 335544321 }],
  ["SELECT N FROM SLOW", { type: 1, output: [described("N", LONG)], rows: [], runsUntilCancelled: true }],
]);

let log: FakeLog;
let reached: (statement: string) => Promise<void>;
let endAttachment: (attachment: number) => void;
let record: typeof import("../../src/index").default;

beforeAll(async () => {
  const fake = fakeDriver(RESULTS);
  log = fake.log;
  reached = fake.reached;
  endAttachment = fake.endAttachment;
  mock.module("node-firebird", () => fake.module);
  record = (await import("../../src/index")).default;
});

const PULL = 100;

/** A pull of at most `maxRows` rows, each measured as one byte. */
function pull(maxRows = PULL): BatchLimit {
  return { maxRows, maxBytes: Number.MAX_SAFE_INTEGER, measure: () => 1 };
}

/** Every row `source` answers, pulled as the host's pump pulls, and its close. */
async function drain(source: ResultSource, maxRows = PULL): Promise<unknown[][]> {
  const rows: unknown[][] = [];
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- one pull at a time, as the host's pump pulls.
      const batch = await source.next(pull(maxRows));
      rows.push(...(batch.rows as unknown[][]));
      if (batch.done) return rows;
    }
  } finally {
    await source.close();
  }
}

async function opened() {
  const answer = await record.impl.open(
    openContext({
      host: "db.example.invalid",
      database: "employee",
      user: " SYSDBA ",
      password: crypto.randomUUID(),
    }),
  );
  return answer;
}

async function executed(statement: string, page: { limit: number; offset: number }, params: unknown[] = []) {
  const { handle } = await opened();
  const answer = (await record.impl.console.execute(
    handle,
    { statement, params, page },
    openContext({}),
  )) as ExecuteAnswer;
  return { answer, source: answer.results[0] as ResultSource };
}

/** `request` run on `handle` under `ctx`. */
function execute(handle: unknown, request: ExecuteRequest, ctx: CallContext = openContext({})): Promise<ExecuteAnswer> {
  return record.impl.console.execute(handle, request, ctx) as Promise<ExecuteAnswer>;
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

const PAGE = { limit: 10, offset: 0 };

/** The fetch counts the driver was asked for `statement`, from the log's `from`-th fetch on. */
function fetchesOf(statement: string, from: number): number[] {
  return log.fetches
    .slice(from)
    .filter((fetch) => fetch.statement === statement)
    .map((fetch) => fetch.count);
}

describe("the open", () => {
  test("the open reads the server's version on an attachment and answers the user it signs in as", async () => {
    const answer = await opened();
    expect(answer.serverVersion).toBe(FAKE_VERSION);
    expect(answer.engineUser).toBe("SYSDBA");
    // The driver is handed the checked address, never the name.
    expect(log.options.at(-1)?.host).toBe("127.0.0.1");
    await record.impl.close(answer.handle, openContext({}));
  });
});

describe("the page", () => {
  test("a page of 501 rows at offset 0 asks the driver for no more rows than each pull takes", async () => {
    const from = log.fetches.length;
    const { answer, source } = await executed("SELECT N FROM BIG", { limit: 501, offset: 0 });
    expect(answer.pageApplied).toBe(true);
    const rows = await drain(source);
    expect(rows).toEqual(numbered(501));
    const counts = fetchesOf("SELECT N FROM BIG", from);
    expect(counts).toEqual([100, 100, 100, 100, 100, 1]);
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(501);
  });

  test("offset 1,000 skips 1,000 rows in batches it discards and sends no other statement", async () => {
    const from = log.fetches.length;
    const preparedFrom = log.prepared.length;
    const { source } = await executed("SELECT N FROM BIG", { limit: 10, offset: 1000 });
    expect(await drain(source)).toEqual(numbered(1010).slice(1000));
    expect(fetchesOf("SELECT N FROM BIG", from)).toEqual([500, 500, 10]);
    expect(log.prepared.slice(preparedFrom).filter((text) => text !== log.prepared[0])).toEqual(["SELECT N FROM BIG"]);
  });

  test("an offset past the last row answers no row and reads the cursor to its end once", async () => {
    const from = log.fetches.length;
    const { source } = await executed("SELECT N FROM BIG", { limit: 10, offset: 5000 });
    expect(await drain(source)).toEqual([]);
    expect(fetchesOf("SELECT N FROM BIG", from)).toEqual([500, 500, 500, 500, 500, 500]);
  });

  test("an empty result answers its columns and no row", async () => {
    const { source } = await executed("SELECT N FROM NONE", { limit: 10, offset: 0 });
    expect(source.columns as Column[]).toEqual([
      { name: "N", type: "INTEGER" },
      { name: "NAME", type: "VARCHAR" },
    ]);
    expect(await drain(source)).toEqual([]);
  });

  test("two columns of one name answer two cells", async () => {
    const { source } = await executed("SELECT A.ID, B.ID FROM A JOIN B ON A.ID = B.ID", { limit: 10, offset: 0 });
    expect(source.columns.map((column) => column.name)).toEqual(["ID", "ID"]);
    expect(await drain(source)).toEqual([[1, "one"]]);
  });

  test("the cursor's statement is dropped and its transaction committed when the source closes after a full read", async () => {
    const big = () => log.drops.filter((statement) => statement === "SELECT N FROM BIG").length;
    const { source } = await executed("SELECT N FROM BIG", { limit: 3, offset: 0 });
    const drops = big();
    const ends = log.ends.length;
    await drain(source);
    expect(big()).toBe(drops + 1);
    expect(log.ends.slice(ends)).toEqual(["commit"]);
  });

  test("a statement that opens no cursor binds its parameters, commits at once and applies no page", async () => {
    const ends = log.ends.length;
    const { answer, source } = await executed("INSERT INTO T VALUES (?)", { limit: 10, offset: 0 }, [7]);
    expect(answer.pageApplied).toBe(false);
    expect(log.params.at(-1)).toEqual([7]);
    expect(log.ends.slice(ends).at(-1)).toBe("commit");
    expect(await drain(source)).toEqual([]);
  });

  test("a statement the server refuses is raised by its code after its transaction is rolled back", async () => {
    const ends = log.ends.length;
    const raised = await executed("SELECT * FROM MISSING", { limit: 10, offset: 0 }).catch((error: unknown) => error);
    expect(raised).toBeInstanceOf(Error);
    expect((raised as Error).message).toBe("Table unknown: SELECT * FROM MISSING");
    const kind = (raised as Record<symbol, { kind: string; engineCode: string }>)[Symbol.for("libredb.provider-error")];
    expect(kind).toEqual({ kind: "query", engineCode: "335544580" });
    expect(log.ends.slice(ends).at(-1)).toBe("rollback");
  });
});

describe("the values", () => {
  test("each value reads exact, and each BLOB through its reader in the cursor's own transaction", async () => {
    const reads = log.blobReads.length;
    const { source } = await executed("SELECT * FROM VALS", PAGE);
    expect(source.columns.map((column) => column.type)).toEqual([
      "NUMERIC",
      "BIGINT",
      "TIMESTAMP",
      "TIMESTAMP WITH TIME ZONE",
      "BLOB SUB_TYPE TEXT",
      "BLOB",
    ]);
    expect(await drain(source)).toEqual([
      ["123.45", "9007199254740993", "2024-07-15 12:34:56.789", INSTANT, "a note", BYTES],
    ]);
    expect(log.blobReads.slice(reads)).toEqual([true, true]);
  });

  test("a binary BLOB larger than the pull's byte limit is refused naming its column, and the run rolled back", async () => {
    const { handle } = await opened();
    const ends = log.ends.length;
    const source = (await execute(handle, { statement: "SELECT DATA FROM BLOBS", page: PAGE }))
      .results[0] as ResultSource;
    const raised = await rejection(source.next({ maxRows: 10, maxBytes: 8, measure: () => 1 }));
    expect(raised).toMatchObject({
      kind: "query",
      message:
        "The BLOB in column DATA holds more than the 8 bytes one page of this result may hold, so it was not read. Select a part of it instead, with SUBSTRING(DATA FROM 1 FOR 8).",
    });
    expect(log.ends.slice(ends)).toEqual(["rollback"]);
    await source.close();
    expect(log.ends.slice(ends)).toEqual(["rollback"]);
  });

  test("a procedure's output reads its BLOB in the procedure's transaction, committed when the source closes", async () => {
    const { handle } = await opened();
    const ends = log.ends.length;
    const reads = log.blobReads.length;
    const answer = await execute(handle, { statement: "EXECUTE PROCEDURE READ_NOTE", page: PAGE });
    const source = answer.results[0] as ResultSource;
    expect(answer.pageApplied).toBe(false);
    expect(log.ends.slice(ends)).toEqual([]);
    expect(await drain(source)).toEqual([["from a procedure"]]);
    expect(log.blobReads.slice(reads)).toEqual([true]);
    expect(log.ends.slice(ends)).toEqual(["commit"]);
  });
});

describe("the refusals before the execute", () => {
  test("a result holding a DECFLOAT column is refused before it is executed, and its transaction rolled back", async () => {
    const { handle } = await opened();
    const params = log.params.length;
    const ends = log.ends.length;
    const raised = await rejection(execute(handle, { statement: "SELECT PRICE FROM DEC", page: PAGE }));
    expect(raised.kind).toBe("query");
    expect(raised.message).toContain("column PRICE is DECFLOAT(16)");
    expect(log.params.length).toBe(params);
    expect(log.drops.at(-1)).toBe("SELECT PRICE FROM DEC");
    expect(log.ends.slice(ends)).toEqual(["rollback"]);
  });

  test("a value bound to a TIMESTAMP WITH TIME ZONE parameter is refused before the execute, and a null is sent", async () => {
    const { handle } = await opened();
    const params = log.params.length;
    const update = "UPDATE T SET AT = ? WHERE ID = ?";
    const raised = await rejection(execute(handle, { statement: update, params: [INSTANT, 1], page: PAGE }));
    expect(raised.message).toContain("TIMESTAMP WITH TIME ZONE parameter");
    expect(log.params.length).toBe(params);
    await execute(handle, { statement: update, params: [null, 1], page: PAGE });
    expect(log.params.at(-1)).toEqual([null, 1]);
  });

  test("a COMMIT sent as a statement is refused before it is executed", async () => {
    const { handle } = await opened();
    const params = log.params.length;
    const raised = await rejection(execute(handle, { statement: "COMMIT", page: PAGE }));
    expect(raised.message).toContain("Firebird runs COMMIT on the transaction Studio holds for the statement");
    expect(log.params.length).toBe(params);
  });
});

describe("the statement's end", () => {
  test("the statement is dropped and its transaction committed when the source closes before its last row", async () => {
    const { handle } = await opened();
    const drops = log.drops.length;
    const ends = log.ends.length;
    const answer = await execute(handle, { statement: "SELECT N FROM BIG", page: { limit: 100, offset: 0 } });
    const source = answer.results[0] as ResultSource;
    await source.next(pull(10));
    await source.close();
    expect(log.drops.slice(drops)).toEqual(["SELECT N FROM BIG"]);
    expect(log.ends.slice(ends)).toEqual(["commit"]);
  });

  test("a fetch the server fails ends the run, rolled back, and raises the failure by its code", async () => {
    const { handle } = await opened();
    const drops = log.drops.length;
    const ends = log.ends.length;
    const detaches = log.detaches.length;
    const source = (await execute(handle, { statement: "SELECT N FROM BROKEN", page: PAGE }))
      .results[0] as ResultSource;
    const raised = await rejection(drain(source, 2));
    expect(raised).toMatchObject({ kind: "query", engineCode: "335544321" });
    expect(log.drops.slice(drops)).toEqual(["SELECT N FROM BROKEN"]);
    expect(log.ends.slice(ends)).toEqual(["rollback"]);
    expect(log.detaches.length).toBe(detaches + 1);
  });
});

describe("the transactions", () => {
  test("begin, a statement with transaction, commit and rollback run on one attachment and answer the session state", async () => {
    const { handle } = await opened();
    const transaction = record.impl.console.transaction;
    expect(transaction).toBeDefined();
    const run = (action: "begin" | "commit" | "rollback" | "state") =>
      (transaction as NonNullable<typeof transaction>)(handle, { action }, openContext({}));

    expect(await run("begin")).toEqual({ sessionState: "in-transaction", stateReported: true });
    const held = log.starts.at(-1)?.attachment;
    const ends = log.ends.length;
    const answer = await execute(handle, {
      statement: "INSERT INTO T VALUES (?)",
      params: [1],
      page: PAGE,
      transaction: true,
    });
    expect(answer.sessionState).toBe("in-transaction");
    const read = await execute(handle, { statement: "SELECT N FROM BIG", page: PAGE, transaction: true });
    expect(read.sessionState).toBe("in-transaction");
    expect(await drain(read.results[0] as ResultSource)).toEqual(numbered(10));
    expect(log.ends.slice(ends)).toEqual([]);
    expect(log.starts.at(-1)?.attachment).toBe(held);
    expect(await run("state")).toEqual({ sessionState: "in-transaction" });

    expect(await run("commit")).toEqual({ sessionState: "not-in-transaction" });
    expect([log.ends.at(-1), log.endedOn.at(-1)]).toEqual(["commit", held]);
    expect(log.detaches.at(-1)).toBe(held);

    await run("begin");
    const next = log.starts.at(-1)?.attachment;
    await execute(handle, { statement: "INSERT INTO T VALUES (?)", params: [2], page: PAGE, transaction: true });
    expect(await run("rollback")).toEqual({ sessionState: "not-in-transaction" });
    expect([log.ends.at(-1), log.endedOn.at(-1)]).toEqual(["rollback", next]);
    expect(await run("state")).toEqual({ sessionState: "not-in-transaction" });
    await record.impl.close(handle, openContext({}));
  });

  test("a statement outside the facet's transaction commits its own on another attachment", async () => {
    const { handle } = await opened();
    const transaction = record.impl.console.transaction as NonNullable<typeof record.impl.console.transaction>;
    await transaction(handle, { action: "begin" }, openContext({}));
    const held = log.starts.at(-1)?.attachment;
    const answer = await execute(handle, { statement: "INSERT INTO T VALUES (?)", params: [3], page: PAGE });
    expect(answer.sessionState).toBeUndefined();
    expect(log.ends.at(-1)).toBe("commit");
    expect(log.endedOn.at(-1)).not.toBe(held);
    await transaction(handle, { action: "rollback" }, openContext({}));
  });

  test("a statement with transaction, a commit and a rollback are refused with no open transaction, a begin with one", async () => {
    const { handle } = await opened();
    const transaction = record.impl.console.transaction as NonNullable<typeof record.impl.console.transaction>;
    const refused = await Promise.all(
      [
        execute(handle, { statement: "INSERT INTO T VALUES (?)", params: [4], page: PAGE, transaction: true }),
        transaction(handle, { action: "commit" }, openContext({})),
        transaction(handle, { action: "rollback" }, openContext({})),
      ].map(rejection),
    );
    for (const raised of refused) expect(raised).toMatchObject({ kind: "query", message: "No active transaction" });
    await transaction(handle, { action: "begin" }, openContext({}));
    expect(await rejection(transaction(handle, { action: "begin" }, openContext({})))).toMatchObject({
      kind: "query",
      message: "A transaction is already open on this session; commit it or roll it back first.",
    });
    await transaction(handle, { action: "rollback" }, openContext({}));
  });

  test("close rolls an open transaction back and hands its attachment back", async () => {
    const { handle } = await opened();
    const transaction = record.impl.console.transaction as NonNullable<typeof record.impl.console.transaction>;
    await transaction(handle, { action: "begin" }, openContext({}));
    const held = log.starts.at(-1)?.attachment;
    await record.impl.close(handle as FirebirdSession, openContext({}));
    expect([log.ends.at(-1), log.endedOn.at(-1), log.detaches.at(-1)]).toEqual(["rollback", held, held]);
  });
});

describe("the close", () => {
  /** A call's context whose deadline passes in `ms`. */
  function within(ms: number): CallContext {
    return { ...openContext({}), deadline: Date.now() + ms, signal: AbortSignal.timeout(ms) };
  }

  /** A session one of whose pool's idle attachments the server ended, as an administrator's kill ends one. */
  async function withEndedAttachment() {
    const { handle } = await opened();
    await execute(handle, { statement: "INSERT INTO T VALUES (?)", params: [5], page: PAGE });
    endAttachment(log.starts.at(-1)?.attachment as number);
    return handle;
  }

  test("a close the driver never answers raises the deadline as kind timeout, within the call's deadline", async () => {
    const handle = await withEndedAttachment();
    const raised = await rejection(record.impl.close(handle, within(50)));
    expect(raised.kind).toBe("timeout");
    expect(raised.message).toContain("did not answer the end of this session's attachments");
  });

  test("a close the driver never answers raises a caller gone as kind cancelled", async () => {
    const handle = await withEndedAttachment();
    const caller = new AbortController();
    const closing = record.impl.close(handle, { ...openContext({}), signal: caller.signal });
    caller.abort();
    expect((await rejection(closing)).kind).toBe("cancelled");
  });
});

describe("the cancel and the deadline", () => {
  test("cancel answers cancelled: true, and the run ends with kind cancelled, rolled back and handed back", async () => {
    const { handle } = await opened();
    const cancel = record.impl.console.cancel as NonNullable<typeof record.impl.console.cancel>;
    const running = execute(handle, { statement: "SELECT N FROM SLOW", runId: "run-1", page: PAGE });
    await reached("SELECT N FROM SLOW");
    const attachment = log.starts.at(-1)?.attachment;
    expect(await cancel(handle, { runId: "run-1" }, openContext({}))).toEqual({ cancelled: true });
    expect(await rejection(running)).toMatchObject({ kind: "cancelled", engineCode: "335544794" });
    expect(log.cancels.at(-1)).toBe(attachment);
    expect([log.ends.at(-1), log.endedOn.at(-1), log.detaches.at(-1)]).toEqual(["rollback", attachment, attachment]);
    expect(await cancel(handle, { runId: "run-1" }, openContext({}))).toEqual({ cancelled: false });
  });

  test("a cancel of a run no statement is running under answers cancelled: false", async () => {
    const { handle } = await opened();
    const cancel = record.impl.console.cancel as NonNullable<typeof record.impl.console.cancel>;
    const cancels = log.cancels.length;
    expect(await cancel(handle, { runId: "never-started" }, openContext({}))).toEqual({ cancelled: false });
    expect(log.cancels.length).toBe(cancels);
  });

  test("a passed deadline cancels the running statement and answers a timeout", async () => {
    const { handle } = await opened();
    const caller = new AbortController();
    const running = execute(
      handle,
      { statement: "SELECT N FROM SLOW", page: PAGE },
      openContext({}, { signal: caller.signal }),
    );
    await reached("SELECT N FROM SLOW");
    const attachment = log.starts.at(-1)?.attachment;
    caller.abort(new DOMException("The call's deadline has passed.", "TimeoutError"));
    const raised = await rejection(running);
    expect(raised.kind).toBe("timeout");
    expect(raised.message).toBe(
      "Firebird cancelled the statement when the call's deadline passed: operation was cancelled",
    );
    expect(log.cancels.at(-1)).toBe(attachment);
  });

  test("a call whose deadline passed before the statement was sent is refused as a timeout, sending nothing", async () => {
    const { handle } = await opened();
    const prepared = log.prepared.length;
    const raised = await rejection(
      execute(
        handle,
        { statement: "SELECT N FROM BIG", page: PAGE },
        openContext({}, { signal: AbortSignal.abort(new DOMException("passed", "TimeoutError")) }),
      ),
    );
    expect(raised).toMatchObject({
      kind: "timeout",
      message: "The call's deadline passed before Firebird was sent the statement.",
    });
    expect(log.prepared.length).toBe(prepared);
  });
});
