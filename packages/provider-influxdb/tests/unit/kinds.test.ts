/**
 * The package's failure classes: a query error carries the query kind, or the kind of one of the three budget refusals
 * that extend it, and no other kind. A timeout, a cancel or a refused configuration is a class of its own, so a query
 * error raised with such a kind would be read by Studio as that kind while every branch that asks for the class reads
 * it as a query error. The narrowing is held at compile time: the typecheck fails on the marked line once a query error
 * accepts any other kind.
 */
import { describe, expect, test } from "bun:test";
import { ByteBudgetRefusal, QueryError, RowBudgetRefusal, TimeBudgetRefusal } from "../../src/kinds";

describe("the query error's kinds", () => {
  test("a query error carries the query kind, or one of the three budget refusals' kinds, and no other", () => {
    expect(new QueryError("refused").kind).toBe("query");
    expect(new RowBudgetRefusal("rows").kind).toBe("row-budget-refusal");
    expect(new ByteBudgetRefusal("bytes").kind).toBe("byte-budget-refusal");
    expect(new TimeBudgetRefusal("time").kind).toBe("time-budget-refusal");
    // @ts-expect-error -- a timeout is its own class (`TimeoutError`), never a query error's kind.
    expect(new QueryError("late", "timeout").kind).toBe("timeout");
  });
});
