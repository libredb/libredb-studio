import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { errorKind } from "@/lib/db/error-record";
import { QueryError, StudioByteBudgetRefusal, StudioRowBudgetRefusal, StudioTimeBudgetRefusal } from "@/lib/db/errors";
import { byteBudgetSentence, measureRowBytes, rowBudgetSentence } from "@/lib/db/read-only-budget";
import type { ProviderTextScrub } from "@/lib/db/operations/provider-text";
import { holdReadOnlyRows } from "@/lib/db/operations/read-only-statement";
import type { DatabaseProvider, ReadOnlyStatementBudget } from "@/lib/db/types";
import type { QueryResult } from "@/lib/types";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { servingCommittedPackages } from "../../../helpers/committed-package-catalog";

// PostgreSQL is served from its provider package (#3177), as boot admits it: each case reads its engine from the
// package's committed manifest.
beforeAll(() => installServerCatalog(servingCommittedPackages("provider-postgres")));
afterAll(forgetServerCatalog);

/**
 * Core's row and byte hold of a read's answer (`holdReadOnlyRows`): core holds the provider's answer to the row and
 * byte budget it handed out, and a read whose rows are not data rows, as an estimating plan's, is held to the byte
 * budget only. The statement cases hold a stand-in's `queryReadOnly` answer (`readStatement`); the host core's
 * read-only execute and its deadline are held by tests/unit/lib/api/read-only-execute.test.ts, and its review-record
 * gate by tests/security/agent-mcp-statement-review.test.ts.
 */

const budget: ReadOnlyStatementBudget = { statementTimeoutMs: 5_000, maxResultRows: 10, maxResultBytes: 10_000 };

/** The scrub of a connection with no secret, for a case that is not about scrubbing. */
const noForms = (type: string): ProviderTextScrub => ({ type, forms: [] });

function answer(rows: Record<string, unknown>[]): QueryResult {
  return { rows, fields: Object.keys(rows[0] ?? {}), rowCount: rows.length, executionTime: 1 };
}

function providerAnswering(queryReadOnly: DatabaseProvider["queryReadOnly"]) {
  const query = mock(async () => answer([]));
  return { provider: { queryReadOnly, query } as unknown as DatabaseProvider, query };
}

/** One statement's answer on `provider`'s read-only path, held to its budget by `holdReadOnlyRows`. */
async function readStatement(
  provider: DatabaseProvider,
  call: {
    readonly type: string;
    readonly scrub: ProviderTextScrub;
    readonly statement: string;
    readonly budget: ReadOnlyStatementBudget;
    readonly maxRows?: number | null;
  },
): Promise<QueryResult> {
  const { maxRows, type, statement, budget: held } = call;
  const result = await (provider.queryReadOnly as NonNullable<DatabaseProvider["queryReadOnly"]>)(statement, held);
  holdReadOnlyRows(result.rows, {
    type,
    statement,
    maxRows: maxRows === undefined ? held.maxResultRows : maxRows,
    maxBytes: held.maxResultBytes,
  });
  return result;
}

/** A reading's answer, with the rows it serves held to `call` by `holdReadOnlyRows`. */
async function holdReading<T>(call: {
  readonly type: string;
  readonly statement: string;
  readonly budget: ReadOnlyStatementBudget;
  readonly read: () => Promise<T>;
  readonly servedRows: (answer: T) => readonly Record<string, unknown>[];
  readonly maxRows: number | null;
  readonly refuseRows?: (rows: number, allowed: number) => Error;
  readonly refuseBytes?: (bytes: number, allowed: number) => Error;
}): Promise<T> {
  const answer = await call.read();
  holdReadOnlyRows(call.servedRows(answer), {
    type: call.type,
    statement: call.statement,
    maxRows: call.maxRows,
    maxBytes: call.budget.maxResultBytes,
    ...(call.refuseRows === undefined ? {} : { refuseRows: call.refuseRows }),
    ...(call.refuseBytes === undefined ? {} : { refuseBytes: call.refuseBytes }),
  });
  return answer;
}

/** Settles `promise` as its value or its error, so a refusal is asserted after a plain await. */
function settled<T>(promise: Promise<T>): Promise<T | unknown> {
  return promise.then(
    (value) => value,
    (error: unknown) => error,
  );
}

describe("control 3.4: a statement's answer held by holdReadOnlyRows", () => {
  test("refuses an answer with more rows than the budget, in the row sentence every provider uses", async () => {
    const { provider } = providerAnswering(async () => answer([{ id: 1 }, { id: 2 }, { id: 3 }]));
    const error = await settled(
      readStatement(provider, {
        type: "postgres",
        scrub: noForms("postgres"),
        statement: "SELECT id FROM t",
        budget: { ...budget, maxResultRows: 2 },
      }),
    );
    expect(error).toBeInstanceOf(QueryError);
    expect((error as QueryError).message).toBe(rowBudgetSentence(3, 2));
    expect((error as QueryError).provider).toBe("postgres");
  });

  test("refuses an answer whose rows carry more UTF-8 JSON bytes than the budget, in the byte sentence every provider uses", async () => {
    const rows = [{ text: "a".repeat(60) }, { text: "b".repeat(60) }];
    const { provider } = providerAnswering(async () => answer(rows));
    const first = measureRowBytes(rows[0]);
    const error = await settled(
      readStatement(provider, {
        type: "postgres",
        scrub: noForms("postgres"),
        statement: "SELECT text FROM t",
        budget: { ...budget, maxResultBytes: first + 10 },
      }),
    );
    expect(error).toBeInstanceOf(QueryError);
    expect((error as QueryError).message).toBe(byteBudgetSentence(first + measureRowBytes(rows[1]), first + 10));
  });

  test("holds a read whose rows are not data rows to the byte budget only, as an estimating plan's are the optimizer's operators", async () => {
    const rows = [{ op: "Scan" }, { op: "Sort" }, { op: "Top" }];
    const served = answer(rows);
    const { provider } = providerAnswering(async () => served);
    const result = await readStatement(provider, {
      type: "postgres",
      scrub: noForms("postgres"),
      statement: "SELECT TOP 10 * FROM v",
      budget: { ...budget, maxResultRows: 2 },
      maxRows: null,
    });
    expect(result).toBe(served);
    const first = measureRowBytes(rows[0]);
    const error = await settled(
      readStatement(provider, {
        type: "postgres",
        scrub: noForms("postgres"),
        statement: "SELECT TOP 10 * FROM v",
        budget: { ...budget, maxResultRows: 2, maxResultBytes: first },
        maxRows: null,
      }),
    );
    expect((error as QueryError).message).toBe(byteBudgetSentence(first + measureRowBytes(rows[1]), first));
  });

  test("holds an executed statement's answer to the row budget", async () => {
    const { provider } = providerAnswering(async () => answer([{ id: 1 }, { id: 2 }, { id: 3 }]));
    const error = await settled(
      readStatement(provider, {
        type: "postgres",
        scrub: noForms("postgres"),
        statement: "SELECT id FROM t",
        budget: { ...budget, maxResultRows: 2 },
      }),
    );
    expect((error as QueryError).message).toBe(rowBudgetSentence(3, 2));
  });

  test("stops summing bytes at the row that carries the sum past the budget, and never serialises a later row", async () => {
    const later = mock(() => {
      throw new Error("a row after the crossing row was serialised");
    });
    const rows: Record<string, unknown>[] = [{ text: "a".repeat(60) }, { text: "b".repeat(60) }, { toJSON: later }];
    const { provider } = providerAnswering(async () => answer(rows));
    const first = measureRowBytes(rows[0]);
    const error = await settled(
      readStatement(provider, {
        type: "postgres",
        scrub: noForms("postgres"),
        statement: "SELECT text FROM t",
        budget: { ...budget, maxResultBytes: first + 10 },
      }),
    );
    expect((error as QueryError).message).toBe(byteBudgetSentence(first + measureRowBytes(rows[1]), first + 10));
    expect(later).not.toHaveBeenCalled();
  });

  test("counts UTF-8 bytes, so a row that a UTF-16 length would admit is refused", async () => {
    const row = { text: "é".repeat(40) };
    const utf16 = JSON.stringify(row).length;
    const utf8 = measureRowBytes(row);
    expect(utf8).toBeGreaterThan(utf16);
    const { provider } = providerAnswering(async () => answer([row]));
    const error = await settled(
      readStatement(provider, {
        type: "postgres",
        scrub: noForms("postgres"),
        statement: "SELECT text FROM t",
        budget: { ...budget, maxResultBytes: utf16 },
      }),
    );
    expect((error as QueryError).message).toBe(byteBudgetSentence(utf8, utf16));
  });

  test("counts a bigint cell as its decimal text", async () => {
    const row = { n: BigInt("12345678901234567890") };
    const bytes = Buffer.byteLength(JSON.stringify({ n: "12345678901234567890" }));
    const { provider } = providerAnswering(async () => answer([row]));
    const admitted = await readStatement(provider, {
      type: "postgres",
      scrub: noForms("postgres"),
      statement: "SELECT n FROM t",
      budget: { ...budget, maxResultBytes: bytes },
    });
    expect(admitted.rows).toEqual([row]);
    const error = await settled(
      readStatement(provider, {
        type: "postgres",
        scrub: noForms("postgres"),
        statement: "SELECT n FROM t",
        budget: { ...budget, maxResultBytes: bytes - 1 },
      }),
    );
    expect((error as QueryError).message).toBe(byteBudgetSentence(bytes, bytes - 1));
  });

  test("admits an answer at exactly the row and byte budget", async () => {
    const rows = [{ id: 1 }, { id: 2 }];
    const bytes = rows.reduce((sum, row) => sum + measureRowBytes(row), 0);
    const served = answer(rows);
    const { provider } = providerAnswering(async () => served);
    const result = await readStatement(provider, {
      type: "postgres",
      scrub: noForms("postgres"),
      statement: "SELECT id FROM t",
      budget: { ...budget, maxResultRows: 2, maxResultBytes: bytes },
    });
    expect(result).toBe(served);
  });

  test("never refuses an answer that a provider measuring the whole result as one JSON array admitted", async () => {
    const rows = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const served = answer(rows);
    const { provider } = providerAnswering(async () => served);
    const result = await readStatement(provider, {
      type: "postgres",
      scrub: noForms("postgres"),
      statement: "SELECT id FROM t",
      budget: { ...budget, maxResultBytes: Buffer.byteLength(JSON.stringify(rows)) },
    });
    expect(result).toBe(served);
  });
});

/**
 * The same hold for a read whose answer is not a `QueryResult`: the caller names the rows it serves from one, and those
 * rows are what core holds to the budget.
 */
describe("a reading's served rows held by holdReadOnlyRows", () => {
  interface Reading {
    readonly listed: readonly Record<string, unknown>[];
  }

  const reading = (count: number, row: (index: number) => Record<string, unknown> = (index) => ({ index })) => ({
    listed: Array.from({ length: count }, (_, index) => row(index)),
  });

  const call = (read: () => Promise<Reading>, overrides: Record<string, unknown> = {}) => ({
    type: "postgres" as const,
    scrub: noForms("postgres"),
    statement: '{"object":"orders"}',
    budget,
    read,
    servedRows: (answer: Reading) => answer.listed,
    maxRows: budget.maxResultRows,
    ...overrides,
  });

  test("refuses served rows past the row bound the caller names, in the row sentence every provider uses", async () => {
    const error = await settled(holdReading(call(async () => reading(4), { maxRows: 3 })));
    expect(error).toBeInstanceOf(QueryError);
    expect((error as QueryError).message).toBe(rowBudgetSentence(4, 3));
    expect((error as QueryError).provider).toBe("postgres");
  });

  test("holds the served rows to a row bound of the read's own above the budget's, where the caller names one", async () => {
    const served = reading(budget.maxResultRows + 5);
    expect(await holdReading(call(async () => served, { maxRows: budget.maxResultRows + 5 }))).toBe(served);
    const error = await settled(
      holdReading(call(async () => reading(budget.maxResultRows + 6), { maxRows: budget.maxResultRows + 5 })),
    );
    expect((error as QueryError).message).toBe(rowBudgetSentence(budget.maxResultRows + 6, budget.maxResultRows + 5));
  });

  test("refuses served rows whose UTF-8 JSON bytes, summed per row, pass the budget, in the byte sentence", async () => {
    // Each row's UTF-16 length is under its UTF-8 size: only a byte measure refuses them.
    const row = (index: number) => ({ name: `${"é".repeat(1_000)}${index}` });
    const served = reading(6, row);
    const crossing = served.listed.findIndex(
      (_, index) =>
        served.listed.slice(0, index + 1).reduce((sum, each) => sum + measureRowBytes(each), 0) > budget.maxResultBytes,
    );
    const sum = served.listed.slice(0, crossing + 1).reduce((total, each) => total + measureRowBytes(each), 0);
    expect(JSON.stringify(served.listed).length).toBeLessThan(budget.maxResultBytes);
    const error = await settled(holdReading(call(async () => served)));
    expect(error).toBeInstanceOf(QueryError);
    expect((error as QueryError).message).toBe(byteBudgetSentence(sum, budget.maxResultBytes));
  });

  test("refuses in the read's own sentences where the caller names them", async () => {
    const refuseRows = mock((rows: number, allowed: number) => new Error(`rows ${rows} of ${allowed}`));
    const refuseBytes = mock((bytes: number, allowed: number) => new Error(`bytes ${bytes} of ${allowed}`));
    const rows = await settled(holdReading(call(async () => reading(4), { maxRows: 3, refuseRows, refuseBytes })));
    expect((rows as Error).message).toBe("rows 4 of 3");
    const wide = { name: "w".repeat(budget.maxResultBytes) };
    const bytes = await settled(holdReading(call(async () => reading(1, () => wide), { refuseRows, refuseBytes })));
    expect((bytes as Error).message).toBe(`bytes ${measureRowBytes(wide)} of ${budget.maxResultBytes}`);
  });
});

describe("Studio's own class for core's refusals of an answer", () => {
  // Core's row, byte and time refusals carry the same sentences a provider raises, so a class of their own is what
  // tells Studio's sentence apart; their name stays QueryError, so no log line or error body reading a name moves.
  test("a result past the row budget is refused with Studio's own class, named QueryError, in the row sentence", async () => {
    const { provider } = providerAnswering(async () => answer([{ id: 1 }, { id: 2 }, { id: 3 }]));
    const error = await settled(
      readStatement(provider, {
        type: "postgres",
        scrub: noForms("postgres"),
        statement: "SELECT id FROM t",
        budget: { ...budget, maxResultRows: 2 },
      }),
    );
    expect(error).toBeInstanceOf(StudioRowBudgetRefusal);
    expect(errorKind(error)).toBe("studio-row-budget-refusal");
    expect((error as StudioRowBudgetRefusal).name).toBe("QueryError");
    expect((error as StudioRowBudgetRefusal).message).toBe(rowBudgetSentence(3, 2));
    expect((error as StudioRowBudgetRefusal).provider).toBe("postgres");
    expect((error as StudioRowBudgetRefusal).query).toBe("SELECT id FROM t");
  });

  test("a result past the byte budget is refused with Studio's own class, named QueryError, in the byte sentence", async () => {
    const rows = [{ text: "a".repeat(60) }, { text: "b".repeat(60) }];
    const { provider } = providerAnswering(async () => answer(rows));
    const first = measureRowBytes(rows[0]);
    const error = await settled(
      readStatement(provider, {
        type: "postgres",
        scrub: noForms("postgres"),
        statement: "SELECT text FROM t",
        budget: { ...budget, maxResultBytes: first + 10 },
      }),
    );
    expect(error).toBeInstanceOf(StudioByteBudgetRefusal);
    expect(errorKind(error)).toBe("studio-byte-budget-refusal");
    expect((error as StudioByteBudgetRefusal).name).toBe("QueryError");
    expect((error as StudioByteBudgetRefusal).message).toBe(
      byteBudgetSentence(first + measureRowBytes(rows[1]), first + 10),
    );
  });

  test("a reading's caller-named refusals are the caller's, not Studio's core class", async () => {
    const refuseRows = (rows: number, allowed: number) => new QueryError(`rows ${rows} of ${allowed}`, "postgres");
    const error = await settled(
      holdReading({
        type: "postgres",
        statement: '{"object":"orders"}',
        budget,
        read: async () => [{ a: 1 }, { a: 2 }],
        servedRows: (rows: Record<string, unknown>[]) => rows,
        maxRows: 1,
        refuseRows,
      }),
    );
    expect(error).toBeInstanceOf(QueryError);
    for (const Class of [StudioRowBudgetRefusal, StudioByteBudgetRefusal, StudioTimeBudgetRefusal]) {
      expect(error, Class.name).not.toBeInstanceOf(Class);
    }
    expect(errorKind(error)).toBe("query");
  });
});
