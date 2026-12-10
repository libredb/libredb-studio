/**
 * What PostgreSQL's grammar asks Studio's confirmation gate to read beside the shared dangerous keywords, read with the
 * SDK readers the gate reads with (`compileConfirmForms`, `formOperates`): the statements that rewrite a whole table.
 *
 * `VACUUM FULL` "rewrites the entire contents of the table into a new disk file" and "requires an ACCESS EXCLUSIVE lock
 * on each table while it is being processed", and `CLUSTER` acquires the same lock for as long as it runs (PostgreSQL
 * manual, "VACUUM" and "CLUSTER"), so every read and every write of the table waits behind either. `REPACK`, new in
 * PostgreSQL 19, rewrites the table the same way; the readiness sweep that reported these statements measured it on
 * 19.0 (#2323). None of them changes a row, and each of them ran from the editor with no confirmation.
 *
 * `REPACK` and `CLUSTER` ask in every form, with or without a table, an index or options. `VACUUM` asks only where the
 * word `FULL` is in its code, the keyword spelling (`VACUUM FULL t`) and the option list (`VACUUM (FULL) t`) alike,
 * stated as one conditional form. A plain `VACUUM` and an `ANALYZE` take no such lock and state no form. The form reads
 * the word and not its value, so `VACUUM (FULL false) t`, which rewrites nothing, asks too: one confirmation too many
 * rather than a table locked unasked.
 *
 * The grammar below is the manifest's grammar facts compiled by the SDK's `grammarFromFacts`, as Studio compiles it.
 */
import { describe, expect, test } from "bun:test";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import {
  compileConfirmForms,
  formOperates,
  grammarFromFacts,
  readOperativeKeyword,
  type SqlGrammar,
} from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };

const [engine] = (manifestJson as unknown as ProviderManifest).engines;
const facts = engine?.sqlText?.grammar;
if (facts === undefined || facts === null) throw new Error("The manifest states no SQL grammar.");
/** PostgreSQL's grammar, compiled from its manifest's facts as Studio compiles it. */
const GRAMMAR: SqlGrammar = grammarFromFacts(facts);

/** Whether a confirm form of the grammar operates the statement `text`, read at its operative keyword. */
function confirmFormOperates(text: string): boolean {
  const operative = readOperativeKeyword(text, GRAMMAR);
  if (operative === null) return false;
  return formOperates(compileConfirmForms(GRAMMAR).operating, operative.keyword, text, operative.end, GRAMMAR);
}

/** `statement` as written, in lower case, and behind a line comment and a block comment. */
function spellings(statement: string): readonly string[] {
  return [statement, statement.toLowerCase(), `-- c\n${statement}`, `/* c */ ${statement}`];
}

describe("the statements that rewrite a table", () => {
  test("the manifest states REPACK and CLUSTER as confirm forms and VACUUM as one that asks where FULL is written", () => {
    expect(facts.confirmForms).toEqual([["REPACK"], ["CLUSTER"]]);
    expect(facts.confirmFormsWhen).toEqual([{ form: ["VACUUM"], when: "FULL" }]);
  });

  test("REPACK and CLUSTER operate a statement in every form, also in lower case and behind comments", () => {
    const texts = [
      "REPACK t",
      "REPACK (CONCURRENTLY) t",
      "CLUSTER t USING t_pkey",
      "CLUSTER (VERBOSE) t",
      "CLUSTER",
    ].flatMap(spellings);
    expect(texts.map((text) => [text, confirmFormOperates(text)])).toEqual(texts.map((text) => [text, true]));
  });

  test("VACUUM operates a statement where FULL is written, as a keyword or in the option list", () => {
    const texts = [
      "VACUUM FULL t",
      "VACUUM FULL",
      "VACUUM FULL VERBOSE ANALYZE t",
      "VACUUM (FULL) t",
      "VACUUM (FULL true) t",
      "VACUUM (ANALYZE, FULL) t",
      "VACUUM (VERBOSE, FULL on, ANALYZE) public.t",
      "VACUUM /* c */ ( -- c\n FULL ) t",
    ].flatMap(spellings);
    expect(texts.map((text) => [text, confirmFormOperates(text)])).toEqual(texts.map((text) => [text, true]));
  });

  test("a VACUUM without FULL and an ANALYZE state no form", () => {
    const texts = [
      "VACUUM",
      "VACUUM t",
      "VACUUM ANALYZE t",
      "VACUUM (ANALYZE) t",
      "VACUUM (VERBOSE, ANALYZE, FREEZE) t",
      "VACUUM full_history",
      'VACUUM "FULL"',
      "VACUUM t -- full",
      "VACUUM /* full */ t",
      "ANALYZE t",
      "REINDEX TABLE t",
    ];
    expect(texts.map((text) => [text, confirmFormOperates(text)])).toEqual(texts.map((text) => [text, false]));
  });

  test("a statement that only names one of the words operates no form", () => {
    const texts = [
      "SELECT cluster FROM t",
      "SELECT 1 AS repack",
      "SELECT 'VACUUM FULL'",
      "CREATE TABLE cluster_log (repack int)",
      "COMMENT ON TABLE t IS 'cluster'",
    ];
    expect(texts.map((text) => [text, confirmFormOperates(text)])).toEqual(texts.map((text) => [text, false]));
  });

  test("the form reads the word and not its value, so a VACUUM whose FULL is switched off asks too", () => {
    const texts = ["VACUUM (FULL false) t", "VACUUM (FULL off) t", "VACUUM (FULL 0) t"];
    expect(texts.map((text) => [text, confirmFormOperates(text)])).toEqual(texts.map((text) => [text, true]));
  });
});
