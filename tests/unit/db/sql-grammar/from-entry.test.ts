/**
 * The browser reads an engine's SQL text from its catalog entry, never its type: `sqlTextOf` composes the entry's
 * served declared SQL text once per entry under the engine's id, so a package engine's row holds the grammar the server
 * composes its record's statement grammar from (docs/providers/CONTRACT.md, clause C-116). No connection reads Studio's
 * no-connection grammar, an entry serving none has none, and a completion reader named as text is refused naming the
 * engine and the slot.
 *
 * Every engine is read from a browser's copy of a catalog, the canonical text parsed back: the published one
 * (tests/helpers/generator-engine.ts) or one serving a planted package engine whose id is generated at run time
 * (tests/helpers/planted-sql-engine.ts).
 */
import { describe, expect, test } from "bun:test";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { grammarFromFacts, sqlTextOf } from "@/lib/db/sql-grammar";
import { NO_CONNECTION_SQL_GRAMMAR } from "@/lib/db/sql-grammar/no-connection";
import type { SqlGrammarSpec } from "@/lib/db/sql-grammar/types";
import { generatorEngine } from "../../../helpers/generator-engine";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";

/** `engine` with its served SQL text's completion readers replaced by `completion`, as a later catalog serves. */
function withCompletion(
  engine: ClientEngine,
  completion: NonNullable<ClientEngine["sqlText"]>["declared"]["completion"],
): ClientEngine {
  const sqlText = engine.sqlText;
  if (sqlText === null) throw new Error(`${engine.id} is served no SQL text`);
  return { ...engine, sqlText: { ...sqlText, declared: { ...sqlText.declared, completion } } };
}

describe("an engine's SQL text from its catalog entry", () => {
  test("an entry's SQL text is composed once", () => {
    // LibreDB's entry of the published catalog: a bundled entry stood here until it moved into its provider package
    // (#3182).
    const engine = generatorEngine("libredb");
    const row = sqlTextOf(engine);
    expect(sqlTextOf(engine)).toBe(row);
    // A later catalog's entry, a new object stating the same facts, is composed anew to an equal row.
    const later: ClientEngine = JSON.parse(JSON.stringify(engine));
    const again = sqlTextOf(later);
    expect(again).not.toBe(row);
    expect(again).toEqual(row as SqlGrammarSpec);
    expect(sqlTextOf(later)).toBe(again);
  });

  test("no connection reads Studio's no-connection grammar, and an entry serving none has none", () => {
    expect(sqlTextOf(undefined)).toBe(NO_CONNECTION_SQL_GRAMMAR);
    const { engine } = plantedSqlEngine({ reviewed: false });
    expect(engine.sqlText).toBeNull();
    expect(sqlTextOf(engine)).toBeNull();
  });

  test("a package engine's served SQL text is composed from its entry as the server composes its record's grammar", () => {
    const { engine, record } = plantedSqlEngine();
    const row = sqlTextOf(engine);
    if (row === null || record.sqlText === null || record.statementGrammar === null) {
      throw new Error("the reviewed planted engine is served no SQL text");
    }
    expect(row.grammar).toEqual(record.statementGrammar);
    expect(row.grammar).toEqual(grammarFromFacts(record.sqlText.grammar));
    expect(row.readsSqlText).toBe(record.sqlText.readsSqlText);
    expect([...row.updateTarget.extraQueryOpeners]).toEqual([...record.sqlText.updateTarget.extraQueryOpeners]);
    expect([...row.updateTarget.extraSetOperators]).toEqual([...record.sqlText.updateTarget.extraSetOperators]);
    expect(row.completion).toEqual({ formatSegment: null, readQuotedQualifier: null });
  });

  test("an entry naming a completion reader as text is refused naming the engine and the slot", () => {
    const { engine } = plantedSqlEngine();
    // Admission refuses a completion function a package's engine names, so only a planted entry reaches these arms:
    // each slot's own name, and a name Studio never held.
    expect(() =>
      sqlTextOf(withCompletion(engine, { formatSegment: "formatSegment", readQuotedQualifier: null })),
    ).toThrow(
      `${engine.id} names the function "formatSegment" at sqlText.completion.formatSegment, which Studio never binds: admission refuses a completion function a package's engine names.`,
    );
    expect(() =>
      sqlTextOf(withCompletion(engine, { formatSegment: null, readQuotedQualifier: "acmeReadQualifier" })),
    ).toThrow(
      `${engine.id} names the function "acmeReadQualifier" at sqlText.completion.readQuotedQualifier, which Studio never binds: admission refuses a completion function a package's engine names.`,
    );
  });

  test("completion quoting stated as data quotes a segment its bare name pattern or quoted words refuse, and reads a quoted qualifier back", () => {
    const { engine } = plantedSqlEngine();
    const row = sqlTextOf(
      withCompletion(engine, {
        formatSegment: { quote: '"', bareName: "^[a-z_][a-z0-9_]*$", quotedWords: ["user"] },
        readQuotedQualifier: { quote: '"' },
      }),
    );
    const format = row?.completion.formatSegment;
    const read = row?.completion.readQuotedQualifier;
    if (typeof format !== "function" || typeof read !== "function") throw new Error("no completion quoting composed");
    expect(["orders", "_x1", "user", "Orders", "name$1", 'odd"name', "1st"].map(format)).toEqual([
      "orders",
      "_x1",
      '"user"',
      '"Orders"',
      '"name$1"',
      '"odd""name"',
      '"1st"',
    ]);
    // The qualifier before the dot, when it is written in the quote, with its doubled quotes undone; none otherwise.
    expect(read('SELECT "Odd""Name".')).toBe('Odd"Name');
    expect(read('SELECT "public"."users".')).toBe("users");
    expect(read("SELECT users.")).toBeUndefined();
    expect(read('SELECT "users"')).toBeUndefined();
  });
});
