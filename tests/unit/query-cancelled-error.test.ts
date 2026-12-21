import "../setup";
import { describe, test, expect } from "bun:test";
import { DatabaseError, QueryCancelledError, isQueryCancelledError } from "@/lib/db/errors";

describe("QueryCancelledError", () => {
  test("has correct name, code, provider, and query", () => {
    const err = new QueryCancelledError("Query was cancelled", "postgres", "SELECT 1");
    expect(err.name).toBe("QueryCancelledError");
    expect(err.code).toBe("QUERY_CANCELLED");
    expect(err.provider).toBe("postgres");
    expect(err.query).toBe("SELECT 1");
    expect(err.message).toBe("Query was cancelled");
    expect(err).toBeInstanceOf(Error);
  });

  test("is an instance of DatabaseError", () => {
    const err = new QueryCancelledError("cancelled", "mysql");
    expect(err).toBeInstanceOf(DatabaseError);
  });
});

describe("isQueryCancelledError", () => {
  test("returns true for QueryCancelledError", () => {
    const err = new QueryCancelledError("cancelled", "postgres");
    expect(isQueryCancelledError(err)).toBe(true);
  });

  test("returns false for a generic Error", () => {
    expect(isQueryCancelledError(new Error("not cancelled"))).toBe(false);
  });

  test("returns false for a non-Error", () => {
    expect(isQueryCancelledError("string")).toBe(false);
    expect(isQueryCancelledError(null)).toBe(false);
    expect(isQueryCancelledError(undefined)).toBe(false);
  });
});
