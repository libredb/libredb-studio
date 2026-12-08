/**
 * The Firebird provider's record over a stand-in driver (../helpers/fake-driver.ts): the open, and a statement's rows
 * read bounded and whole. The page is applied to the cursor, never to the statement's text: the source skips the
 * page's offset in batches it discards, then asks the driver for no more rows than the pull it answers asks for, and
 * sends no statement but the one it was handed. Every password is made at run time.
 *
 * The values of each type, the statement's end on an error and a cancel, and the transactions come with the session's
 * later stages, each with its own tests here.
 */
import { beforeAll, describe, expect, mock, test } from "bun:test";
import type { BatchLimit, Column, ExecuteAnswer, ResultSource } from "@libredb/provider-sdk/calls";
import { described, FAKE_VERSION, type FakeLog, type FakeResult, fakeDriver } from "../helpers/fake-driver";
import { openContext } from "../helpers/open-context";

const VARYING = 448;
const LONG = 496;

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
]);

let log: FakeLog;
let record: typeof import("../../src/index").default;

beforeAll(async () => {
  const fake = fakeDriver(RESULTS);
  log = fake.log;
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
