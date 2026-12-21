/**
 * The statement timeout a connection runs under (src/lib/db/statement-timeout.ts): its own query timeout, Studio's
 * default where it states none, and a refusal by name, not-sent, of one that is no whole number of milliseconds in the
 * range a timer waits.
 */
import { describe, expect, test } from "bun:test";
import { errorOutcome } from "@/lib/db/error-record";
import { DatabaseConfigError } from "@/lib/db/errors";
import { connectionStatementTimeout } from "@/lib/db/statement-timeout";
import { DEFAULT_QUERY_TIMEOUT } from "@/lib/db/types";

const REFUSAL = "The connection's queryTimeout must be a whole number of milliseconds from 1 to 2147483647.";

describe("connectionStatementTimeout", () => {
  test("a connection's statement timeout is its query timeout, Studio's default where it states none, and one that is no whole number of milliseconds is refused by name, not-sent", () => {
    expect(connectionStatementTimeout({ queryTimeout: 5_000 })).toBe(5_000);
    expect(connectionStatementTimeout({ queryTimeout: 1 })).toBe(1);
    expect(connectionStatementTimeout({ queryTimeout: 2_147_483_647 })).toBe(2_147_483_647);
    expect(connectionStatementTimeout({ queryTimeout: undefined })).toBe(DEFAULT_QUERY_TIMEOUT);
    expect(connectionStatementTimeout({})).toBe(DEFAULT_QUERY_TIMEOUT);
    expect(connectionStatementTimeout({ queryTimeout: null })).toBe(DEFAULT_QUERY_TIMEOUT);

    for (const malformed of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648, "5000", true]) {
      let thrown: unknown;
      try {
        connectionStatementTimeout({ queryTimeout: malformed });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(DatabaseConfigError);
      expect((thrown as Error).message).toBe(REFUSAL);
      expect(errorOutcome(thrown)).toBe("not-sent");
    }
  });
});
