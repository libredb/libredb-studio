/**
 * Redis's command redaction served from a provider package: a planted package engine whose function table exports
 * Redis's own reader (`REDIS_REDACTION_READER`, the function itself, so no copy can drift), whose manifest names it at
 * `sqlText.redaction.reader` and declares Redis's grammar facts and text that is not SQL, and whose register row reviews
 * that grammar and its statement language data and grants the command redaction and `readsSqlText: false`. Every Redis
 * vector of tests/fixtures/governance/redaction-vectors.json is kept by that engine exactly as by Redis's legacy record,
 * under `redacted` and under `full`, and the reader is called once per statement under `redacted` and never under
 * `full`. Redis's switch removes or moves tests/unit/db/redis/ whole and names this title in its case table.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ProviderFunction } from "@libredb/provider-sdk/calls";
import { REDIS_REDACTION_READER } from "@/lib/db/providers/keyvalue/redis-sql-grammar";
import { servedEngineRecord } from "@/lib/db/server-catalog";
import { maskRecordCredentials, redactRecordStatement } from "@/lib/query-events/redact";
import { declaredLanguageSha256, withStatementLanguageData } from "../../../helpers/package-catalog";
import { commandRedactionRecord } from "../../../helpers/planted-redaction-readers";
import { counting } from "../../../helpers/planted-request-readers";

interface RedactionVector {
  readonly name: string;
  readonly engine: string;
  readonly input: string;
  readonly statement: string;
  readonly statement_fingerprint: string;
}

const VECTORS: readonly RedactionVector[] = (
  JSON.parse(
    readFileSync(path.join(import.meta.dir, "../../../fixtures/governance/redaction-vectors.json"), "utf8"),
  ) as { vectors: RedactionVector[] }
).vectors;

describe("Redis's command redaction served from a package", () => {
  test("Redis's reader served from a planted package keeps every Redis vector as the legacy record does, under redacted and full", () => {
    const legacy = servedEngineRecord("redis");
    const legacySqlText = legacy.sqlText;
    if (legacySqlText === null) throw new Error("Redis's legacy record states no SQL text");
    const counted = counting(REDIS_REDACTION_READER as ProviderFunction);
    const planted = commandRedactionRecord("acmeredisparity", counted.reader as ProviderFunction, {
      edit: (engine) => {
        const sqlText = engine.sqlText as Record<string, unknown>;
        sqlText.grammar = structuredClone(legacySqlText.grammar);
        sqlText.readsSqlText = false;
        withStatementLanguageData(engine);
      },
      grants: (manifest) => ({ readsSqlText: false, languageSha256: declaredLanguageSha256(manifest) }),
    });
    expect([planted.grants.redaction, planted.grants.readsSqlText, planted.grants.reviewedGrammar]).toEqual([
      legacy.grants.redaction,
      false,
      true,
    ]);
    expect(legacy.grants.readsSqlText).toBe(false);

    const redis = VECTORS.filter((vector) => vector.engine === "redis");
    // Vacuity: the fixture holds the thirteen Redis vectors this parity is read over.
    expect(redis).toHaveLength(13);
    for (const vector of redis) {
      const kept = redactRecordStatement(vector.input, planted);
      expect({ name: vector.name, kept }).toEqual({
        name: vector.name,
        kept: { statement: vector.statement, statement_fingerprint: vector.statement_fingerprint },
      });
      expect({ name: vector.name, kept }).toEqual({
        name: vector.name,
        kept: redactRecordStatement(vector.input, legacy),
      });
    }
    expect(counted.calls).toHaveLength(13);
    for (const vector of redis) {
      expect({ name: vector.name, masked: maskRecordCredentials(vector.input, planted) }).toEqual({
        name: vector.name,
        masked: maskRecordCredentials(vector.input, legacy),
      });
    }
    expect(counted.calls).toHaveLength(13);
  });
});
