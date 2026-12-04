/**
 * Prometheus's text under the confirmation gate: describe "a listed claim" > "the prometheus row is the whole answer",
 * moved out of the shared test tests/unit/sql/confirmation-claim-review-gate.test.ts with its title, describe path,
 * input and assertion kept. The rule over every engine, that a row its register row grants decides alone is the
 * gate's whole answer, stays in that file on the planted engine of "a row its register row grants decides alone is the
 * whole answer, and a write asks where the grant is withheld". The shared file's module mocks plant claims on Trino,
 * Druid, Databend and SQL Server, none of which this case reads, so none is copied. Prometheus's switch ports or
 * removes tests/unit/db/prometheus/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { isDangerousQuery } from "../../../helpers/browser-gate-by-type";

describe("a listed claim", () => {
  test("the prometheus row is the whole answer", () => {
    expect(isDangerousQuery("update", "prometheus")).toBe(false);
  });
});
