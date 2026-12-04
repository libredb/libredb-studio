/**
 * Prometheus's query event redaction: Prometheus's redaction vector, which moved out of
 * tests/fixtures/governance/redaction-vectors.json into tests/fixtures/prometheus/redaction-vectors.json in the same
 * shape. Under describe "redactStatement", "every redaction vector produces its redacted text and fingerprint" and "each
 * pinned fingerprint is the lowercase hex SHA-256 of its statement" run here over Prometheus's vector and in the shared
 * test tests/unit/lib/query-events/redact.test.ts over the rest, with their titles, inputs and assertions kept. The rule
 * over every engine, that an engine whose record holds no grammar keeps nothing of a statement, stays on the opaque
 * vectors of that file and on "an engine whose record holds no grammar keeps no statement and no error text and reads
 * its kind as OTHER, and grants that say a row reviewed its grammar are a host defect" in
 * tests/unit/lib/query-events/build.test.ts. Prometheus's switch ports or removes tests/unit/db/prometheus/ and the
 * vector file and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { redactStatement } from "@/lib/query-events/redact";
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
  JSON.parse(
    readFileSync(path.join(import.meta.dir, "../../../fixtures/prometheus/redaction-vectors.json"), "utf8"),
  ) as { vectors: RedactionVector[] }
).vectors;

describe("redactStatement", () => {
  test("every redaction vector produces its redacted text and fingerprint", () => {
    const produced = VECTORS.map((vector) => ({ name: vector.name, ...redactStatement(vector.input, vector.engine) }));
    const pinned = VECTORS.map((vector) => ({
      name: vector.name,
      statement: vector.statement,
      statement_fingerprint: vector.statement_fingerprint,
    }));
    expect(VECTORS.length).toBeGreaterThan(0);
    expect(produced).toEqual(pinned);
  });

  test("each pinned fingerprint is the lowercase hex SHA-256 of its statement", () => {
    for (const vector of VECTORS) {
      expect(vector.statement_fingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(vector.statement_fingerprint).toBe(createHash("sha256").update(vector.statement, "utf8").digest("hex"));
    }
  });
});
