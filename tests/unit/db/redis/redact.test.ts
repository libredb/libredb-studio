/**
 * Redis's query event redaction: Redis's cases moved out of the shared test tests/unit/lib/query-events/redact.test.ts,
 * with Redis's 13 redaction vectors, which moved out of tests/fixtures/governance/redaction-vectors.json into
 * tests/fixtures/redis/redaction-vectors.json in the same shape. Under describe "redactStatement", "every redaction
 * vector produces its redacted text and fingerprint" and "each pinned fingerprint is the lowercase hex SHA-256 of its
 * statement" run here over Redis's vectors and there over the rest; "the vectors hold every literal form for postgres,
 * mysql, mssql and oracle, and MongoDB and Redis commands" became "... and MongoDB commands" there, and Redis's line is
 * "Redis's vectors hold its commands" here. Under describe "maskCredentials", Redis's line of "the userinfo of a URI in
 * a comment, a quoted run or a code run is masked" is split out under the same title, its password generated at run
 * time, and the row `["redis", 'SET password "hunter2"']` of "%s: %s names no secret and stays as written" became
 * "redis: SET password with a quoted word names no secret and stays as written", its word generated at run time. The
 * rules over every engine stay in that file. Redis's switch removes tests/unit/db/redis/ and tests/fixtures/redis/ whole
 * and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { maskCredentials, redactStatement } from "@/lib/query-events/redact";
import type { DatabaseType } from "@/lib/types";

interface RedactionVector {
  readonly name: string;
  readonly engine: DatabaseType;
  readonly form: string;
  readonly input: string;
  readonly statement: string;
  readonly statement_fingerprint: string;
}

const VECTORS: readonly RedactionVector[] = (
  JSON.parse(readFileSync(path.join(import.meta.dir, "../../../fixtures/redis/redaction-vectors.json"), "utf8")) as {
    vectors: RedactionVector[];
  }
).vectors;

describe("redactStatement", () => {
  test("every redaction vector produces its redacted text and fingerprint", () => {
    const produced = VECTORS.map((vector) => ({ name: vector.name, ...redactStatement(vector.input, vector.engine) }));
    const pinned = VECTORS.map((vector) => ({
      name: vector.name,
      statement: vector.statement,
      statement_fingerprint: vector.statement_fingerprint,
    }));
    expect(produced).toEqual(pinned);
  });

  test("each pinned fingerprint is the lowercase hex SHA-256 of its statement", () => {
    for (const vector of VECTORS) {
      expect(vector.statement_fingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(vector.statement_fingerprint).toBe(createHash("sha256").update(vector.statement, "utf8").digest("hex"));
    }
  });

  test("Redis's vectors hold its commands", () => {
    expect(VECTORS.length).toBeGreaterThan(0);
    expect(VECTORS.filter((vector) => vector.engine !== "redis")).toEqual([]);
  });
});

describe("maskCredentials", () => {
  test("the userinfo of a URI in a comment, a quoted run or a code run is masked", () => {
    const secret = randomUUID();
    expect(maskCredentials(`SET k redis://u:${secret}@h:6379`, "redis")).toBe("SET k redis://[REDACTED]@h:6379");
  });

  test("redis: SET password with a quoted word names no secret and stays as written", () => {
    // Password words are SQL syntax: a Redis statement is read for its URIs alone.
    const statement = `SET password "${randomUUID()}"`;
    expect(maskCredentials(statement, "redis")).toBe(statement);
  });
});
