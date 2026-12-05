/**
 * The `pg` driver's error row, read by the package's classifier: the words of PostgreSQL's own messages, which the
 * PostgreSQL cases of Studio's driver error tests (tests/unit/db/driver-errors.test.ts and tests/unit/db/errors.test.ts
 * at 704cd08d5) answered through the shared mapping.
 */
import { describe, expect, test } from "bun:test";
import { POSTGRES_DRIVER_ERRORS } from "../../src/driver-errors";

describe("POSTGRES_DRIVER_ERRORS", () => {
  test("names the pg driver, and the row is frozen", () => {
    expect(POSTGRES_DRIVER_ERRORS.driver).toBe("pg");
    expect(Object.isFrozen(POSTGRES_DRIVER_ERRORS)).toBe(true);
  });

  test("a statement or lock timeout is the engine's own timeout report; an operator cancel is not", () => {
    expect(POSTGRES_DRIVER_ERRORS.timeout("canceling statement due to statement timeout")).toBe(true);
    expect(POSTGRES_DRIVER_ERRORS.timeout("canceling statement due to lock timeout")).toBe(true);
    expect(POSTGRES_DRIVER_ERRORS.timeout("canceling statement due to user request")).toBe(false);
  });

  test("every canceling statement is a cancel, so the timeout must be read before it", () => {
    expect(POSTGRES_DRIVER_ERRORS.cancelled("canceling statement due to user request")).toBe(true);
    expect(POSTGRES_DRIVER_ERRORS.cancelled("canceling statement due to statement timeout")).toBe(true);
    expect(POSTGRES_DRIVER_ERRORS.cancelled("query was cancelled")).toBe(false);
  });

  test("the late statement words answer the query kind with the engine's message and its position kept", () => {
    const error = new Error('Syntax error at or near "SELEC"');
    expect(POSTGRES_DRIVER_ERRORS.late(error.message.toLowerCase(), error)).toEqual({
      kind: "query",
      message: 'Syntax error at or near "SELEC"',
      keepsPosition: true,
    });
    for (const message of ['column "x" does not exist', 'relation "y" does not exist']) {
      expect(POSTGRES_DRIVER_ERRORS.late(message, new Error(message))?.kind).toBe("query");
    }
    expect(POSTGRES_DRIVER_ERRORS.late("something else entirely", new Error("x"))).toBeUndefined();
  });
});
