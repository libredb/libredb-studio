/**
 * Redis's confirmation served from a provider package: a planted package engine whose statement language data names
 * the `package-function` reader with Redis's operations, not deciding alone and bounding no text, whose function table
 * exports Redis's own row served as a package's reader (`fromLegacyRow` over `REDIS_DESTRUCTIVE_VOCABULARY`, the row
 * itself, so no copy can drift), whose manifest declares Redis's grammar facts and text that is not SQL, and whose
 * register row reviews that grammar and that data and grants text-not-SQL but not decides-alone, as Redis's legacy row
 * does. Every Redis text of the corpus below (one command of each of Redis's operations, the Redis rows of the shared
 * gate tests and of the governance redaction vectors) gets the same refusal from the planted record as from Redis's
 * legacy record, and every text neither refuses the same verdict, the SQL keyword reading still in front of the
 * reader. A refused text's verdict is not compared: the planted row cannot tell what a refused text runs, so it would
 * ask, where the legacy row reads its first line, and neither is ever asked for, since the refusal comes first. Redis's switch removes or
 * moves tests/unit/db/redis/ whole and names this title in its case table.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ProviderFunction } from "@libredb/provider-sdk/calls";
import { servedEngineRecord } from "@/lib/db/server-catalog";
import { rowRefusal } from "@/lib/db/statement-language-row";
import { confirmationVerdict } from "@/lib/editor/statement-analysis";
import { REDIS_DESTRUCTIVE_VOCABULARY } from "@/lib/languages/rediscli/destructive";
import { readingOfRecord } from "@/lib/sql/dangerous-query";
import { confirmationCatalog, fromLegacyRow } from "../../../helpers/planted-confirmation-readers";
import { counting } from "../../../helpers/planted-request-readers";

/** The Redis rows of the shared gate tests, the backstop's named cases among them. */
const GATE_ROWS: readonly string[] = [
  "MGET update set",
  "FLUSHALL",
  "DEL k",
  "DEL session:1",
  '{"command":"DEL","args":["session:1"]}',
  '{"command":"GET","args":["k"]}',
  "{not json",
  "GET k",
  "GET a\nDEL b",
  'GETRANGE k "a\\"b" 0 1',
  "SCAN 0 MATCH session:* COUNT 50",
  "HGETALL user:1",
  "DROP TABLE users",
  "GET migration;drop table users",
  "CONFIG SET maxmemory 1mb",
  "SCRIPT FLUSH",
  "",
];

/** The inputs of the governance redaction vectors written for Redis. */
function redactionInputs(): readonly string[] {
  const vectors = (
    JSON.parse(
      readFileSync(path.join(import.meta.dir, "../../../fixtures/governance/redaction-vectors.json"), "utf8"),
    ) as { vectors: { engine: string; input: string }[] }
  ).vectors;
  return vectors.filter(({ engine }) => engine === "redis").map(({ input }) => input);
}

describe("Redis's confirmation served from a package", () => {
  test("Redis's row served as a planted package reader gives every corpus text the legacy verdict, the SQL backstop in front", () => {
    const legacy = servedEngineRecord("redis");
    const legacySqlText = legacy.sqlText;
    if (legacySqlText === null) throw new Error("Redis's legacy record states no SQL text");
    const declared = [...REDIS_DESTRUCTIVE_VOCABULARY.operations];
    const counted = counting(fromLegacyRow(REDIS_DESTRUCTIVE_VOCABULARY, declared) as ProviderFunction);
    const { record } = confirmationCatalog("acmeredisconfirm", counted.reader as ProviderFunction, {
      confirmation: { operations: declared, decidesAlone: false, safetyAnalysis: true, maxTextBytes: null },
      edit: (engine) => {
        (engine.sqlText as Record<string, unknown>).grammar = structuredClone(legacySqlText.grammar);
      },
    });
    expect([record.grants.decidesAlone, record.grants.readsSqlText, record.grants.reviewedGrammar]).toEqual([
      legacy.grants.decidesAlone,
      legacy.grants.readsSqlText,
      true,
    ]);

    const planted = readingOfRecord(record);
    const legacyReading = readingOfRecord(legacy);
    const texts = [...new Set([...declared.map((operation) => `${operation} k`), ...GATE_ROWS, ...redactionInputs()])];
    let refused = 0;
    for (const text of texts) {
      const refusal = rowRefusal(planted.row, text);
      expect({ text, refusal }).toEqual({ text, refusal: rowRefusal(legacyReading.row, text) });
      // A refused text is refused before any verdict is read, by the analysis and, for the planted engine, by the run
      // gate's own refusal step, so its verdict is never asked for.
      if (refusal !== undefined) {
        refused += 1;
        continue;
      }
      for (const environment of [undefined, "production"] as const) {
        expect({ text, environment, verdict: confirmationVerdict(text, planted, "Cache", environment) }).toEqual({
          text,
          environment,
          verdict: confirmationVerdict(text, legacyReading, "Cache", environment),
        });
      }
    }

    // The reader read each text once: the row keeps its last reading, so one text's refusal and verdicts share a call.
    expect(counted.calls).toHaveLength(texts.length);

    // The named cases: the SQL backstop asks in front of the reader, destructive commands ask, a read runs, and a
    // second command line is refused with Redis's own sentence.
    const decision = (text: string) => confirmationVerdict(text, planted, "Cache").decision;
    expect(["MGET update set", "FLUSHALL", "DEL k", "GET k"].map(decision)).toEqual([
      "confirm",
      "confirm",
      "confirm",
      "run",
    ]);
    expect(rowRefusal(planted.row, "GET a\nDEL b")).toStartWith("Line 2 holds a second command");
    // Vacuity: some texts are refused and most are not, and every one of Redis's operations is read.
    expect(refused).toBeGreaterThan(0);
    expect(texts.length - refused).toBeGreaterThan(75);
    expect(declared.length).toBeGreaterThanOrEqual(75);
  });
});
