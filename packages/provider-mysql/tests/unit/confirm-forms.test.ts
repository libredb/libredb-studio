/**
 * What MySQL's grammar asks Studio's confirmation gate to read, read with the SDK readers the gate reads with: the
 * statement an `ANALYZE` runs (`executingKeywords`, read by `readExecutedStatement`) and the `CREATE OR REPLACE` forms
 * of MariaDB, which connects through this type id (`confirmForms`, read by `compileConfirmForms` and `formOperates`).
 *
 * MariaDB's `ANALYZE` of a statement runs that statement and reports its plan with what the run measured, so an
 * `ANALYZE DELETE` deletes the rows (MariaDB reference, "ANALYZE Statement"); `FORMAT=JSON` may stand between the two.
 * `ANALYZE TABLE` collects a table's statistics and writes no row. `CREATE OR REPLACE DATABASE` and its `SCHEMA`
 * synonym drop the database and every table in it before creating it anew (MariaDB reference, "CREATE DATABASE").
 * Each grammar below is the manifest's grammar facts compiled by the SDK's `grammarFromFacts`, as Studio compiles it.
 */
import { describe, expect, test } from "bun:test";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import {
  compileConfirmForms,
  formOperates,
  grammarFromFacts,
  readExecutedStatement,
  readOperativeKeyword,
  type SqlGrammar,
} from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };

const [engine] = (manifestJson as unknown as ProviderManifest).engines;
const facts = engine?.sqlText?.grammar;
if (facts === undefined || facts === null) throw new Error("The manifest states no SQL grammar.");
/** MySQL's grammar, compiled from its manifest's facts as Studio compiles it. */
const GRAMMAR: SqlGrammar = grammarFromFacts(facts);

/** `statement` after `ANALYZE`, plain and with `FORMAT=JSON` between, each also behind `#`, `-- ` and block comments. */
function analyzed(statement: string): readonly string[] {
  return [
    `ANALYZE ${statement}`,
    `ANALYZE FORMAT=JSON ${statement}`,
    `# c\nANALYZE # c\n${statement}`,
    `# c\nANALYZE # c\nFORMAT # c\n= # c\nJSON # c\n${statement}`,
    `-- c\nANALYZE -- c\n${statement}`,
    `-- c\nANALYZE -- c\nFORMAT = JSON -- c\n${statement}`,
    `/* c */ ANALYZE /* c */ ${statement}`,
    `/* c */ ANALYZE /* c */ FORMAT /* c */ = /* c */ JSON /* c */ ${statement}`,
  ];
}

/** The keyword the `ANALYZE` of `text` runs, as written in `text`, upper-cased, or null where it runs none. */
function executedKeyword(text: string): string | null {
  const executed = readExecutedStatement(text, GRAMMAR);
  return executed === null ? null : text.slice(executed.start, executed.end).toUpperCase();
}

/** Whether a confirm form of the grammar operates the statement `text`, read at its operative keyword. */
function confirmFormOperates(text: string): boolean {
  const operative = readOperativeKeyword(text, GRAMMAR);
  if (operative === null) return false;
  return formOperates(compileConfirmForms(GRAMMAR).operating, operative.keyword, text, operative.end, GRAMMAR);
}

describe("the statement an ANALYZE runs", () => {
  test("an ANALYZE of a DELETE, an INSERT, a REPLACE or an UPDATE is read as running that statement, with or without FORMAT=JSON and behind comments", () => {
    const writes: readonly (readonly [string, string])[] = [
      ["DELETE", "DELETE FROM t WHERE id = 1"],
      ["INSERT", "INSERT INTO t VALUES (1)"],
      ["REPLACE", "REPLACE INTO t VALUES (1)"],
      ["UPDATE", "UPDATE t SET a = 1"],
    ];
    const texts = writes.flatMap(([keyword, statement]) => analyzed(statement).map((text) => [text, keyword] as const));
    expect(texts.map(([text]) => [text, executedKeyword(text)])).toEqual(
      texts.map(([text, keyword]) => [text, keyword]),
    );

    // The REPLACE the ANALYZE runs is the statement the grammar's own REPLACE form asks about, read where it is written.
    const forms = compileConfirmForms(GRAMMAR).operating;
    for (const text of analyzed("REPLACE INTO t VALUES (1)")) {
      const executed = readExecutedStatement(text, GRAMMAR);
      expect([text, executed !== null && formOperates(forms, executed.keyword, text, executed.end, GRAMMAR)]).toEqual([
        text,
        true,
      ]);
    }
  });

  test("ANALYZE TABLE and an ANALYZE of a SELECT run no write", () => {
    const reads: readonly (readonly [string, string])[] = [
      ["ANALYZE TABLE t", "TABLE"],
      ["ANALYZE NO_WRITE_TO_BINLOG TABLE t", "NO_WRITE_TO_BINLOG"],
      ["ANALYZE SELECT * FROM t", "SELECT"],
      ["ANALYZE FORMAT=JSON SELECT * FROM t", "SELECT"],
    ];
    expect(reads.map(([text]) => [text, executedKeyword(text)])).toEqual(
      reads.map(([text, keyword]) => [text, keyword]),
    );
  });
});

describe("the CREATE OR REPLACE forms", () => {
  /** `words` joined plainly, in lower case, and with a `#`, a `-- ` and a block comment between every word. */
  const spellings = (words: readonly string[], tail: string): readonly string[] => [
    `${words.join(" ")} ${tail}`,
    `${words.join(" ").toLowerCase()} ${tail}`,
    `# c\n${words.join(" # c\n")} ${tail}`,
    `-- c\n${words.join(" -- c\n")} ${tail}`,
    `/* c */ ${words.join(" /* c */ ")} ${tail}`,
  ];

  test("CREATE OR REPLACE DATABASE and CREATE OR REPLACE SCHEMA operate a statement as confirm forms, also behind comments", () => {
    const texts = [
      ...spellings(["CREATE", "OR", "REPLACE", "DATABASE"], "d"),
      ...spellings(["CREATE", "OR", "REPLACE", "SCHEMA"], "d"),
    ];
    expect(texts.map((text) => [text, confirmFormOperates(text)])).toEqual(texts.map((text) => [text, true]));
  });

  test("CREATE DATABASE and CREATE OR REPLACE VIEW state no form", () => {
    const texts = ["CREATE DATABASE d", "CREATE SCHEMA d", "CREATE OR REPLACE VIEW v AS SELECT 1"];
    expect(texts.map((text) => [text, confirmFormOperates(text)])).toEqual(texts.map((text) => [text, false]));
  });
});
