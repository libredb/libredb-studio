/**
 * A transport failure as the error it is to Studio (`mapClickHouseError`), and the error as the record throws it
 * (`toThrown`): its contract kind, its words, and a profile refusal's deny code.
 *
 * The code-keyed cases are ported by title from the error mapping of Studio's
 * tests/integration/db/clickhouse-provider.test.ts at the parent of the move (4ea90e7c0), which ran each through a
 * statement on the legacy provider. The exceptions are ClickHouse 26.7.1.1315's own, with the codes read back from its
 * numbering.
 */
import { describe, expect, test } from "bun:test";
import { PROVIDER_ERROR_KEY, type ProviderErrorRecord } from "@libredb/provider-sdk/errors";
import { ClickHouseProfileError, mapClickHouseError, toThrown } from "../../src/errors";
import { ClickHouseTransportError } from "../../src/transport";

/** The record and the words of a failure as the record throws it after the mapping. */
function thrownAs(error: unknown): { record: ProviderErrorRecord; message: string } {
  const thrown = toThrown(mapClickHouseError(error)) as Error & { [PROVIDER_ERROR_KEY]?: ProviderErrorRecord };
  const record = thrown[PROVIDER_ERROR_KEY];
  if (record === undefined) throw new Error("the failure was not thrown as a provider error");
  return { record, message: thrown.message };
}

/** A server exception as the response reader raises it. */
function exception(code: number, name: string, message: string): ClickHouseTransportError {
  return new ClickHouseTransportError(`Code: ${code}. DB::Exception: ${message}. (${name})`, code, name);
}

describe("ClickHouse error mapping", () => {
  test("a missing grant becomes an AuthenticationError even though its prose says neither denied nor permission", () => {
    const { record } = thrownAs(
      exception(
        497,
        "ACCESS_DENIED",
        "libredb: Not enough privileges. To execute this query, it's necessary to have grant SELECT",
      ),
    );

    expect(record.kind).toBe("authentication");
  });

  test("bad credentials become an AuthenticationError", () => {
    expect(thrownAs(exception(516, "AUTHENTICATION_FAILED", "Authentication failed")).record.kind).toBe(
      "authentication",
    );
  });

  test("a syntax error becomes a QueryError carrying the statement", () => {
    // The package's record carries the engine's words; Studio's host keeps the statement beside it.
    const { record, message } = thrownAs(exception(62, "SYNTAX_ERROR", "Syntax error: failed at position 1"));

    expect(record.kind).toBe("query");
    expect(message).toContain("Syntax error");
  });

  test("an unknown table becomes a QueryError", () => {
    expect(thrownAs(exception(60, "UNKNOWN_TABLE", "Unknown table expression identifier")).record.kind).toBe("query");
  });

  test("a bare UPDATE surfaces the server's own explanation of why it is unsupported", () => {
    const { record, message } = thrownAs(
      exception(
        48,
        "NOT_IMPLEMENTED",
        "Lightweight updates are not supported. Lightweight updates are supported only for tables with materialized _block_number column",
      ),
    );

    expect(record.kind).toBe("query");
    expect(message).toContain("Lightweight updates are not supported");
  });

  test("an exceeded deadline becomes a TimeoutError", () => {
    expect(thrownAs(exception(159, "TIMEOUT_EXCEEDED", "Timeout exceeded: elapsed 60s")).record.kind).toBe("timeout");
    expect(thrownAs(exception(209, "SOCKET_TIMEOUT", "Timeout exceeded while reading from socket")).record.kind).toBe(
      "timeout",
    );
  });

  test("a killed query becomes a QueryCancelledError", () => {
    expect(thrownAs(exception(394, "QUERY_WAS_CANCELLED", "Query was cancelled")).record.kind).toBe("cancelled");
  });

  test("a server-side network fault becomes a ConnectionError", () => {
    expect(thrownAs(exception(210, "NETWORK_ERROR", "All connection tries failed")).record.kind).toBe("connection");
  });

  test("a failure that never reached the server is classified from the socket error", () => {
    // The request names how a request that got no answer failed; each such kind is a connection problem.
    for (const failure of ["refused", "not-found", "reset", "tls"] as const) {
      const { record, message } = thrownAs(
        new ClickHouseTransportError("ClickHouse request failed: connection refused", 0, undefined, failure),
      );
      expect(record.kind).toBe("connection");
      expect(message).toBe("ClickHouse request failed: connection refused");
    }
  });

  test("a client-side abort with no server code still surfaces as a database error", () => {
    const { record, message } = thrownAs(new ClickHouseTransportError("The operation was aborted", 0));

    expect(record.kind).toBe("database");
    expect(message).toMatch(/aborted/);
  });

  test("a connection that never opened stays a ConnectionError naming the address (#1431)", () => {
    const { record, message } = thrownAs(
      new ClickHouseTransportError(
        `ClickHouse request failed: connect to ch.example.test:8123 timed out`,
        0,
        undefined,
        "timed-out",
      ),
    );

    expect(record.kind).toBe("connection");
    expect(message).toContain("ch.example.test:8123");
  });

  test("a failure that is not the seam's passes as it is, never dressed up as the server's answer", () => {
    const refusal = new Error("Studio's egress rule refused the address");

    expect(mapClickHouseError(refusal)).toBe(refusal);
    expect(toThrown(refusal)).toBe(refusal);
  });

  test("a profile refusal is thrown with its deny code, and carries the package's error as its cause", () => {
    const error = new ClickHouseProfileError("refused", "PROFILE_PRIVILEGES_TOO_BROAD");
    const thrown = toThrown(error) as Error & { [PROVIDER_ERROR_KEY]?: ProviderErrorRecord };

    expect(thrown[PROVIDER_ERROR_KEY]).toEqual({
      kind: "execution-profile",
      reasonCode: "PROFILE_PRIVILEGES_TOO_BROAD",
    });
    expect(thrown.cause).toBe(error);
    expect(Object.getOwnPropertyDescriptor(thrown, "cause")?.enumerable).toBe(false);
  });
});
