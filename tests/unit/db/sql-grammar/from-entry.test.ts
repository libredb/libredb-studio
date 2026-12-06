/**
 * The browser reads an engine's SQL text from its catalog entry, never its type: `sqlTextOf` composes the entry's
 * served declared SQL text once per entry under the engine's id with Studio's grammar function table, so a bundled
 * engine's row is its row of Studio's grammar table, and a package engine's row holds the grammar the server composes
 * its record's statement grammar from (docs/providers/CONTRACT.md, clause C-116). No connection reads Studio's
 * no-connection grammar, an entry serving none has none, and a completion reader Studio holds no function for under
 * the engine's id is refused by name.
 *
 * Every engine is read from a browser's copy of a catalog, the canonical text parsed back: the bundled one
 * (tests/helpers/generator-engine.ts) or one serving a planted package engine whose id is generated at run time
 * (tests/helpers/planted-sql-engine.ts).
 */
import { describe, expect, test } from "bun:test";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { grammarFromFacts, SQL_GRAMMAR, sqlTextOf } from "@/lib/db/sql-grammar";
import { NO_CONNECTION_SQL_GRAMMAR } from "@/lib/db/sql-grammar/no-connection";
import type { SqlGrammarSpec } from "@/lib/db/sql-grammar/types";
import { bundledGeneratorCatalog, generatorEngine } from "../../../helpers/generator-engine";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";

/** Every function `value` holds, with its path, in member order: a clause, a set and a list of words hold none. */
function functionsOf(value: unknown, at = "row"): [string, unknown][] {
  if (typeof value === "function") return [[at, value]];
  if (typeof value !== "object" || value === null || value instanceof RegExp || value instanceof Set) return [];
  return Object.entries(value).flatMap(([member, inner]) => functionsOf(inner, `${at}.${member}`));
}

/** `actual` equals `expected` in content, and each function it holds is the same function at the same path. */
function expectSameRow(actual: SqlGrammarSpec | null, expected: SqlGrammarSpec, id: string): void {
  expect([id, actual]).toEqual([id, expected]);
  const want = functionsOf(expected);
  const got = functionsOf(actual);
  expect([id, got.map(([at]) => at)]).toEqual([id, want.map(([at]) => at)]);
  for (const [index, [at, fn]] of want.entries()) expect([id, at, got[index]?.[1] === fn]).toEqual([id, at, true]);
}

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
  test("every bundled engine's SQL text from its entry is its row of Studio's grammar table", () => {
    const engines = bundledGeneratorCatalog().engines;
    expect(engines.length).toBe(Object.keys(SQL_GRAMMAR).length);
    for (const engine of engines) {
      const row = (SQL_GRAMMAR as Readonly<Record<string, SqlGrammarSpec>>)[engine.id];
      if (row === undefined) throw new Error(`Studio's grammar table holds no ${engine.id}`);
      expectSameRow(sqlTextOf(engine), row, engine.id);
    }
    // No bundled row binds a completion reader since PostgreSQL's completion quoting, the last, left with PostgreSQL
    // for its provider package (#3177), so the function comparison reads none.
    expect(engines.some((engine) => functionsOf(sqlTextOf(engine)).length > 0)).toBe(false);
  });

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

  test("an entry naming a completion reader Studio does not hold is refused by name", () => {
    const { engine } = plantedSqlEngine();
    // The slot's own name, which Studio held only under PostgreSQL until its move into its provider package (#3177)
    // and holds under no engine now, and a name it never held.
    const name = "formatSegment";
    expect(() => sqlTextOf(withCompletion(engine, { formatSegment: name, readQuotedQualifier: null }))).toThrow(
      `${engine.id} names the function ${JSON.stringify(name)}, which Studio holds no function for.`,
    );
    expect(() =>
      sqlTextOf(withCompletion(engine, { formatSegment: null, readQuotedQualifier: "acmeReadQualifier" })),
    ).toThrow(`${engine.id} names the function "acmeReadQualifier", which Studio holds no function for.`);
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
