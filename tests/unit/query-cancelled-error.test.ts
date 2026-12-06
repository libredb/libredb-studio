import "../setup";
import { describe, test, expect } from "bun:test";
import { DatabaseError, QueryCancelledError, isQueryCancelledError, TimeoutError } from "@/lib/db/errors";
import { mapDatabaseError } from "@/lib/db/map-database-error";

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

describe("mapDatabaseError — cancellation patterns", () => {
  // PostgreSQL's "canceling statement due to user request" is classified by its provider package's driver errors since
  // it moved there (#3177), and its tests moved with it.

  test('returns QueryCancelledError for "query was cancelled" message', () => {
    const native = new Error("The query was cancelled by the user");
    const mapped = mapDatabaseError(native, "postgres");
    expect(mapped).toBeInstanceOf(QueryCancelledError);
  });

  test('returns TimeoutError for "timeout" (not cancelled)', () => {
    const native = new Error("Connection timeout expired");
    const mapped = mapDatabaseError(native, "postgres");
    expect(mapped).toBeInstanceOf(TimeoutError);
    expect(mapped).not.toBeInstanceOf(QueryCancelledError);
    expect(mapped.message).toContain("timeout");
  });

  test('returns TimeoutError for "timed out" (not cancelled)', () => {
    const native = new Error("Query timed out after 30s");
    const mapped = mapDatabaseError(native, "mysql");
    expect(mapped).toBeInstanceOf(TimeoutError);
    expect(mapped).not.toBeInstanceOf(QueryCancelledError);
  });
});

describe("mapDatabaseError — PostgreSQL timeout is a timeout, not a cancel (#1145)", () => {
  // PostgreSQL reports statement_timeout and lock_timeout preemption with the same
  // "canceling statement due to …" prefix an operator cancel uses. Both are TIMEOUTS —
  // a time budget elapsed and the statement did not run to completion — so they must
  // map to TimeoutError carrying the engine's own text, while only the operator cancel
  // (pg_cancel_backend) stays a QueryCancelledError.
  test('"canceling statement due to statement timeout" maps to TimeoutError, not QueryCancelledError', () => {
    const native = new Error("canceling statement due to statement timeout");
    const mapped = mapDatabaseError(native, "postgres", "SELECT pg_sleep(5)");
    expect(mapped).toBeInstanceOf(TimeoutError);
    expect(mapped).not.toBeInstanceOf(QueryCancelledError);
    expect(mapped.code).toBe("TIMEOUT_ERROR");
    // The engine's own wording is preserved rather than collapsed to "Query was cancelled".
    expect(mapped.message).toContain("statement timeout");
    expect(mapped.query).toBe("SELECT pg_sleep(5)");
  });

  test('"canceling statement due to lock timeout" maps to TimeoutError (a lock_timeout is a timeout)', () => {
    const native = new Error("canceling statement due to lock timeout");
    const mapped = mapDatabaseError(native, "postgres");
    expect(mapped).toBeInstanceOf(TimeoutError);
    expect(mapped).not.toBeInstanceOf(QueryCancelledError);
    expect(mapped.message).toContain("lock timeout");
  });
});
