/**
 * etcd's confirmation served from a provider package: a planted package engine whose statement language data names
 * the `package-function` reader with etcd's three operations, deciding alone, out of the safety analysis and bounding no
 * text, whose function table exports etcd's own row served as a package's reader (`fromLegacyRow` over
 * `ETCD_DESTRUCTIVE_VOCABULARY`, the row itself, so no copy can drift), whose manifest declares etcd's grammar facts and
 * text that is not SQL, and whose register row reviews that grammar and that data and grants decides-alone. Every text
 * of etcd's confirmation corpus (the grammar corpus of tests/fixtures/etcd/grammar-corpus.ts, and the Gate column rows
 * of the shared and guard tests) gets the same verdict from the planted record as from etcd's legacy record, typed ask
 * included, with no environment and on production, and the reader is called once per text. etcd's switch removes or
 * moves tests/unit/db/etcd/ whole and names this title in its case table.
 */
import { describe, expect, test } from "bun:test";
import type { ProviderFunction } from "@libredb/provider-sdk/calls";
import { ETCD_DESTRUCTIVE_VOCABULARY } from "@/lib/db/providers/keyvalue/etcd/destructive";
import { servedEngineRecord } from "@/lib/db/server-catalog";
import { confirmationVerdict } from "@/lib/editor/statement-analysis";
import { readingOfRecord } from "@/lib/sql/dangerous-query";
import { GRAMMAR_CORPUS } from "../../../fixtures/etcd/grammar-corpus";
import { confirmationCatalog, fromLegacyRow } from "../../../helpers/planted-confirmation-readers";
import { counting } from "../../../helpers/planted-request-readers";

/** The Gate column rows of the shared test's "the etcd row" and of the guard test, read by the same gate. */
const GATE_ROWS: readonly string[] = [
  "get /app/ --prefix",
  "get /update/drop --prefix",
  "get DELETE FROM users",
  "get /drop/table --prefix",
  "watch /app/ --prefix",
  "lease grant 60",
  "lease keep-alive --once 694d8147df1dc4c8",
  'txn\nmod("/app/cfg") > "0"\n\nget /app/cfg\n\n',
  "compaction 5",
  "",
  "put /app/cfg value",
  "put /app/cfg --ignore-value",
  "del /app/cfg",
  'txn\nmod("/app/cfg") > "0"\n\nput /app/cfg v\n\n',
  "txn\n\ndel /app/a\ndel /app/b\n\n",
  "del /App/ --prefix",
  "del /app/a --from-key",
  "del --range /a /b",
  "del ' a' --prefix",
  'del "it\'s/" --prefix',
  "del --prefix -- -dash/",
  "lease revoke 694d8147df1dc4c8",
  "lease revoke 0x694D8147DF1DC4C8",
  "del '' --prefix",
  "del '' --from-key",
  'del "" --prefix',
  "txn\n\ndel /app/ --prefix\ndel /cfg/ --prefix\n\n",
  'txn\n\ndel "/a b/" --prefix\ndel "/c d" "/c e"\n\ndel "/f g" --from-key',
  "member list",
  "user get reader --detail",
];

describe("etcd's confirmation served from a package", () => {
  test("etcd's row served as a planted package reader gives every corpus text the legacy verdict, typed ask included", () => {
    const legacy = servedEngineRecord("etcd");
    const legacySqlText = legacy.sqlText;
    if (legacySqlText === null) throw new Error("etcd's legacy record states no SQL text");
    const declared = [...ETCD_DESTRUCTIVE_VOCABULARY.operations];
    const counted = counting(fromLegacyRow(ETCD_DESTRUCTIVE_VOCABULARY, declared) as ProviderFunction);
    const { record } = confirmationCatalog("acmeetcdparity", counted.reader as ProviderFunction, {
      confirmation: { operations: declared, decidesAlone: true, safetyAnalysis: false, maxTextBytes: null },
      edit: (engine) => {
        (engine.sqlText as Record<string, unknown>).grammar = structuredClone(legacySqlText.grammar);
      },
    });
    expect([record.grants.decidesAlone, record.grants.readsSqlText, record.grants.reviewedLanguage]).toEqual([
      legacy.grants.decidesAlone,
      legacy.grants.readsSqlText,
      true,
    ]);

    const planted = readingOfRecord(record);
    const legacyReading = readingOfRecord(legacy);
    const texts = [...new Set([...GRAMMAR_CORPUS.map(({ text }) => text), ...GATE_ROWS])];
    const kinds = new Set<string>();
    for (const text of texts) {
      for (const environment of [undefined, "production"] as const) {
        const verdict = confirmationVerdict(text, planted, "Keys", environment);
        expect({ text, environment, verdict }).toEqual({
          text,
          environment,
          verdict: confirmationVerdict(text, legacyReading, "Keys", environment),
        });
        if (environment === undefined) {
          const typed = verdict.decision === "confirm" ? verdict.typedConfirmation : null;
          kinds.add(
            verdict.decision !== "confirm"
              ? verdict.decision
              : typed === null
                ? "one click"
                : typed.type === "text"
                  ? "typed text"
                  : typed.targets.includes("every key")
                    ? "every key"
                    : "typed name",
          );
        }
      }
    }
    // Vacuity: the corpus is read whole, it holds each kind of verdict, and the reader read each text once.
    expect(texts.length).toBeGreaterThanOrEqual(80);
    expect([...kinds].sort()).toEqual(["every key", "one click", "run", "typed name", "typed text"]);
    expect(counted.calls).toHaveLength(texts.length);
  });
});
