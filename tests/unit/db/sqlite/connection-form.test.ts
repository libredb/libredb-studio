/**
 * SQLite's connection form: a file opened by path has no port, so the form offers none. The case was SQLite's row of
 * tests/unit/lib/db-ui-config.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { getDBConfig } from "@/lib/db-ui-config";

describe("SQLite's connection form", () => {
  test("SQLite's form has no default port", () => {
    expect(getDBConfig("sqlite").defaultPort).toBe("");
  });
});
