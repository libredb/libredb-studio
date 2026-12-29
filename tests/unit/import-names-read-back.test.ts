/**
 * An import's statement text, read back with the statement grammar of the engine it runs on: on every engine the
 * published catalog serves an import for, whatever name a mapping holds, each INSERT (and the new table's CREATE TABLE)
 * is one statement, and the INSERT's column list reads back as exactly the mapped names, in order.
 */
import "../setup";
import { describe, expect, test } from "bun:test";
import { generateImportSQL, importNameRefusal, importRefusal, type ParsedData } from "@/components/DataImportModal";
import { sqlTextOf } from "@/lib/db/sql-grammar";
import { sqlWritingOf } from "@/lib/db/sql-writing";
import type { ProviderCapabilities } from "@/lib/db/types";
import { readSqlSpan, type SqlGrammar } from "@libredb/provider-sdk/sql";
import { splitExecutionUnits, splitStatements } from "@/lib/sql/statement-splitter";
import { publishedClientCatalog, publishedEngine } from "../helpers/planted-client-catalog";
import { TEST_CREATE_TABLE_SPEC } from "../helpers/mock-provider";

const NAMES: readonly string[] = [
  "id) VALUES (1); DROP TABLE t; --",
  '"a"; DROP TABLE t; --"',
  '"a""b"',
  '"a"b"',
  '"a"."b"',
  '""',
  '"',
  "`a`; DROP TABLE t; --`",
  "`a``b`",
  "``",
  "`",
  "[a]; DROP TABLE t; --]",
  "a`b",
  'a"b',
  "a]b",
  "a\nb;\nDROP TABLE t;\n--",
  "a\nGO\nDROP TABLE t\nGO\n",
  "a\n/\nDROP TABLE t\n/\n",
  "a--b;c",
  "a/*b;c",
  "a*/;c",
  "a#b;c",
  "a;b",
  "Ürün",
  "“a”; DROP TABLE t",
  "＂a＂; x",
  // An empty mapping falls back to the source column's own name.
  "",
  "a\u0000b;c",
  "a\u0007\r\tb;c",
  "a b;c",
  "x".repeat(2000),
  "a\\",
  "\\",
  "a\\b",
  "a\\'b",
  'a\\"b',
  "a\\`b",
  "a\\\\",
  "a$$b;c$$",
  "$t$a;b$t$",
  "a'b;c'",
  "a//b;c",
  "x\\`); DROP TABLE t; --",
  " id",
  "t.col",
  "q'[a;b]'",
];

/**
 * Each engine an import writes SQL for, with the grammar its statement text is read with: every package engine of the
 * published catalog with an SQL writing and an import target whose names are SQL identifiers. An engine whose query
 * language spells names its own way is left out, since its names are not SQL quoted names to read back.
 */
const ENGINES = publishedClientCatalog().engines.flatMap((engine) => {
  let capabilities: ProviderCapabilities;
  try {
    ({ capabilities } = publishedEngine(engine.id));
  } catch {
    return [];
  }
  const grammar = sqlTextOf(engine)?.grammar;
  if (sqlWritingOf(engine) === null || importRefusal(capabilities) !== null || grammar === undefined) return [];
  if (capabilities.queryLanguage !== "sql") return [];
  return [{ engine, capabilities: { ...capabilities, createTable: TEST_CREATE_TABLE_SPEC }, grammar }];
});

/** The quoted name `spelled` reads back as under `grammar`, the reading `readSqlSpan` gives its quote. */
function readBack(spelled: string, grammar: SqlGrammar): string {
  const quote = spelled[0];
  const escapes =
    quote === "`"
      ? grammar.backtickBackslashEscapes === true
      : quote === '"' && (grammar.doubleQuoteBackslashEscapes ?? grammar.backslashAlwaysEscapes);
  let name = "";
  for (let i = 1; i < spelled.length - 1; i++) {
    if (escapes && spelled[i] === "\\") i++;
    else if (spelled[i] === quote) i++;
    name += spelled[i];
  }
  return name;
}

/**
 * The name a mapping text of an existing table means (a new table's names are their text): the one name it spells where it reads, under `grammar`, as exactly one quoted name in
 * the connection's own quote character, and otherwise the text itself.
 */
function meant(text: string, capabilities: ProviderCapabilities, grammar: SqlGrammar): string {
  const quote = capabilities.identifierQuoting?.startsWith("backtick") ? "`" : '"';
  if (text[0] !== quote) return text;
  const span = readSqlSpan(text, 0, grammar);
  if (span?.kind !== "quoted-identifier" || !span.terminated || span.end !== text.length) return text;
  return readBack(text, grammar);
}

/** The names of the column list that opens at `open` in `sql`, read with `grammar`, and the index after its `)`. */
function columnList(sql: string, open: number, grammar: SqlGrammar): string[] {
  const names: string[] = [];
  let i = open + 1;
  for (;;) {
    const span = readSqlSpan(sql, i, grammar);
    if (span?.kind === "quoted-identifier" && span.terminated) {
      names.push(readBack(sql.slice(i, span.end), grammar));
      i = span.end;
    } else {
      const bare = /^[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(i));
      if (bare === null) throw new Error(`no name at ${i}: ${JSON.stringify(sql.slice(i, i + 40))}`);
      names.push(bare[0]);
      i += bare[0].length;
    }
    if (sql[i] === ")") return names;
    if (sql.slice(i, i + 2) !== ", ") throw new Error(`no separator at ${i}: ${JSON.stringify(sql.slice(i, i + 40))}`);
    i += 2;
  }
}

describe("an import's names read back with the engine's own grammar", () => {
  test("the published catalog serves engines an import writes SQL for", () => {
    expect(ENGINES.length).toBeGreaterThan(3);
  });

  // Each engine twice: as the browser serves it, and as the browser serves an engine no register row reviewed the
  // grammar of, with no SQL text, while the server still reads the statement with the engine's declared grammar.
  const served = ENGINES.flatMap((entry) => [
    { ...entry, browser: entry.engine, label: "" },
    { ...entry, browser: { ...entry.engine, sqlText: null }, label: " with no grammar in the browser" },
  ]);
  for (const { engine: catalogEngine, browser: engine, label, capabilities, grammar } of served) {
    for (const kind of ["existing", "new"] as const) {
      test(`${catalogEngine.id}${label}: ${kind} table, every mapped name is one column of one statement per INSERT`, () => {
        const failures: string[] = [];
        const refused: string[] = [];
        for (const name of NAMES) {
          for (const batch of [1, 100]) {
            const caps = { ...capabilities, supportsMultiRowInsert: batch === 100 };
            const rows = Array.from({ length: 150 }, (_, i) => [String(i), "v"]);
            const data: ParsedData = { headers: ["h", "plain"], rows, totalRows: rows.length };
            const target = kind === "existing" ? { kind, path: ["s", "t"] } : { kind, name: "imp_new" };
            const mapping = { h: name, plain: "plain" };
            const refusal = importNameRefusal(data, target, mapping, engine, caps);
            if (refusal !== null) {
              refused.push(name);
              expect(refusal).toContain(
                engine.sqlText === null
                  ? "needs quoting, and Studio holds no grammar for this connection to quote it with."
                  : "has no spelling this connection's grammar reads back as one name",
              );
              expect(() => generateImportSQL(data, target, mapping, engine, caps)).toThrow(refusal);
              continue;
            }
            const sql = generateImportSQL(data, target, mapping, engine, caps);
            const inserts = Math.ceil(rows.length / batch);
            const expected = inserts + (kind === "new" ? 1 : 0);
            const statements = splitStatements(sql, grammar);
            const units = splitExecutionUnits(sql, grammar);
            // A grammar whose execution unit is a batch sends the statements of one batch together, so it is the
            // statements inside the units that are counted.
            const unitStatements = units.flatMap((unit) => unit.statements).length;
            if (statements.length !== expected || unitStatements !== expected) {
              failures.push(
                `${JSON.stringify(name.slice(0, 40))} batch ${batch}: ${statements.length}/${unitStatements} of ${expected}`,
              );
              continue;
            }
            for (const statement of statements) {
              const head = statement.sql.startsWith("CREATE TABLE ") ? "CREATE TABLE " : "INSERT INTO ";
              if (!statement.sql.startsWith(head))
                failures.push(`${JSON.stringify(name.slice(0, 40))}: ${statement.sql.slice(0, 40)}`);
              if (head === "CREATE TABLE ") continue;
              const names = columnList(statement.sql, statement.sql.indexOf("("), grammar);
              if (
                JSON.stringify(names) !==
                JSON.stringify([kind === "existing" ? meant(name || "h", caps, grammar) : name || "h", "plain"])
              ) {
                failures.push(
                  `${JSON.stringify(name.slice(0, 40))} reads back as ${JSON.stringify(names[0]?.slice(0, 40))}`,
                );
              }
            }
          }
        }
        expect([...new Set(failures)]).toEqual([]);
        // With a grammar only a name holding a backslash or a quote character can lack a spelling it reads back;
        // without one, every name outside the plain bare shape is refused.
        const refusable = (name: string) =>
          engine.sqlText === null ? !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name || "h") : /[\\`"]/.test(name);
        expect(refused.filter((name) => !refusable(name))).toEqual([]);
      });
    }
  }
});
