/**
 * Redis's text under the confirmation gate: Redis's assertion split out of the shared test
 * tests/unit/sql/confirmation-claim-review-gate.test.ts, whose title "mongodb and redis text is not read as SQL" became
 * "mongodb text is not read as SQL" there, kept here as "redis text is not read as SQL" under the same describe path "a
 * listed claim", with its input and assertion kept. The shared file's module mocks plant claims on Trino, Druid,
 * Databend and SQL Server, none of which this case reads, so none is copied. Redis's switch removes
 * tests/unit/db/redis/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { isDangerousQuery } from "../../../helpers/browser-gate-by-type";

describe("a listed claim", () => {
  test("redis text is not read as SQL", () => {
    expect(isDangerousQuery("MGET a b", "redis")).toBe(false);
  });
});
