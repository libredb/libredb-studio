/**
 * The sql entry, `@libredb/provider-sdk/sql`, carries the declared column types collector, `declaredColumnTypes`, and its
 * answer type, `DeclaredColumnTypes`, the collector re-exported by the package root; and Studio's SQL span and word
 * readers with the grammar compiler, `grammarFromFacts`, and the canonical JSON text it compares facts by; and Studio's
 * statement splitter with its leading and operative keyword readers and the parenthesised run reader; and the
 * confirmation forms reader, which compiles a grammar's confirmation forms and finds them in a statement's code.
 * No name the entry exports holds an engine id, as the isolation ratchet defines one: a reader of one engine's driver
 * answer stays in that engine's code, never in the SDK.
 * The entry's names are read from its source text with the TypeScript parser, so its type names count beside its
 * run-time ones; the parser reads LF and CRLF alike and the test compares no path, so it reaches the same step on
 * Linux, macOS and Windows.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as packageRoot from "@libredb/provider-sdk";
import * as sql from "@libredb/provider-sdk/sql";
import ts from "typescript";
import { engineIds } from "../helpers/engine-ids";

const ENTRY = path.join(import.meta.dir, "../../src/sql/index.ts");

/** Every name the entry's export declarations list, and whether each declaration is a named list. */
function entryExports(): { names: string[]; everyDeclarationNamed: boolean } {
  const source = ts.createSourceFile(ENTRY, readFileSync(ENTRY, "utf8"), ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  let everyDeclarationNamed = true;
  for (const statement of source.statements) {
    if (!ts.isExportDeclaration(statement)) continue;
    const clause = statement.exportClause;
    if (clause === undefined || !ts.isNamedExports(clause)) {
      everyDeclarationNamed = false;
      continue;
    }
    for (const element of clause.elements) names.push(element.name.text);
  }
  return { names, everyDeclarationNamed };
}

/** The names that hold one of the ids, compared lower-cased. */
function namesHoldingAnId(names: readonly string[], ids: ReadonlySet<string>): string[] {
  return names.filter((name) => [...ids].some((id) => name.toLowerCase().includes(id.toLowerCase())));
}

describe("the sql entry", () => {
  test("the sql entry exports the declared column types reader and names no engine", () => {
    expect({
      type: typeof sql.declaredColumnTypes,
      sameAtRoot: sql.declaredColumnTypes === packageRoot.declaredColumnTypes,
    }).toEqual({
      type: "function",
      sameAtRoot: true,
    });

    const { names, everyDeclarationNamed } = entryExports();
    expect(everyDeclarationNamed).toBe(true);
    expect(names).toContain("declaredColumnTypes");
    expect(names).toContain("DeclaredColumnTypes");
    expect(Object.keys(sql).filter((name) => !names.includes(name))).toEqual([]);

    const ids = engineIds();
    expect(ids.size).toBeGreaterThan(40);
    expect(namesHoldingAnId(names, ids)).toEqual([]);
  });

  test("the sql entry exports the span and word readers and the grammar compiler, and names no engine", () => {
    const readers = [
      "IDENTIFIER_PART",
      "IDENTIFIER_START",
      "SPAN_GRAMMAR_FACTS",
      "canonicalJsonText",
      "findCodeWord",
      "grammarFromFacts",
      "hasCodeCharacter",
      "hasLoneCarriageReturnInLineComment",
      "hasUnterminatedSpan",
      "indexCodeWords",
      "readSqlSpan",
      "readSqlWord",
      "spanGrammarOf",
    ];
    const types = ["CodeWord", "CodeWordIndex", "CodeWordQuery", "SqlSpan", "SqlSpanGrammar", "SqlSpanKind", "SqlWord"];
    expect(readers.map((name) => [name, typeof (sql as Record<string, unknown>)[name]])).toEqual([
      ["IDENTIFIER_PART", "object"],
      ["IDENTIFIER_START", "object"],
      ["SPAN_GRAMMAR_FACTS", "object"],
      ["canonicalJsonText", "function"],
      ["findCodeWord", "function"],
      ["grammarFromFacts", "function"],
      ["hasCodeCharacter", "function"],
      ["hasLoneCarriageReturnInLineComment", "function"],
      ["hasUnterminatedSpan", "function"],
      ["indexCodeWords", "function"],
      ["readSqlSpan", "function"],
      ["readSqlWord", "function"],
      ["spanGrammarOf", "function"],
    ]);

    const { names, everyDeclarationNamed } = entryExports();
    expect(everyDeclarationNamed).toBe(true);
    for (const name of [...readers, ...types])
      expect({ name, listed: names.includes(name) }).toEqual({ name, listed: true });
    expect(Object.keys(sql).filter((name) => !names.includes(name))).toEqual([]);
    expect(namesHoldingAnId(names, engineIds())).toEqual([]);
  });

  test("the /sql entry splits a statement list and reads its leading keyword", () => {
    const readers = [
      "ParenthesisedRuns",
      "countCodeStatements",
      "cteListRuns",
      "isMultiStatement",
      "readCteBodyWrite",
      "readExecutedStatement",
      "readLeadingKeyword",
      "readOperativeKeyword",
      "readOperativeKeywordAt",
      "splitCursorTargets",
      "splitExecutionUnits",
      "splitStatements",
      "unitIsModuleBody",
    ];
    const types = ["CteListRuns", "ExecutionUnit", "LeadingKeyword", "RunWalk", "SplitStatement"];
    expect(readers.map((name) => [name, typeof (sql as Record<string, unknown>)[name]])).toEqual(
      readers.map((name) => [name, "function"]),
    );

    expect(sql.splitStatements("SELECT 1; SELECT 2").map((statement) => statement.sql)).toEqual([
      "SELECT 1",
      "SELECT 2",
    ]);
    expect(sql.readLeadingKeyword("/* note */ select 1")?.keyword).toBe("SELECT");
    expect({
      splitStatements: packageRoot.splitStatements === sql.splitStatements,
      readLeadingKeyword: packageRoot.readLeadingKeyword === sql.readLeadingKeyword,
    }).toEqual({ splitStatements: true, readLeadingKeyword: true });

    const { names, everyDeclarationNamed } = entryExports();
    expect(everyDeclarationNamed).toBe(true);
    for (const name of [...readers, ...types])
      expect({ name, listed: names.includes(name) }).toEqual({ name, listed: true });
    expect(Object.keys(sql).filter((name) => !names.includes(name))).toEqual([]);
    expect(namesHoldingAnId(names, engineIds())).toEqual([]);
  });

  test("the sql entry exports the query prefix reader and its write screen, each re-exported by the root", () => {
    const readers = ["classifySelectPrefix", "hasDataModifyingStatement"];
    expect(readers.map((name) => [name, typeof (sql as Record<string, unknown>)[name]])).toEqual(
      readers.map((name) => [name, "function"]),
    );
    expect(sql.classifySelectPrefix("-- note\nWITH t AS (SELECT 1) SELECT * FROM t")).toBe("with");
    expect({
      classifySelectPrefix: packageRoot.classifySelectPrefix === sql.classifySelectPrefix,
      hasDataModifyingStatement: packageRoot.hasDataModifyingStatement === sql.hasDataModifyingStatement,
    }).toEqual({ classifySelectPrefix: true, hasDataModifyingStatement: true });

    const { names, everyDeclarationNamed } = entryExports();
    expect(everyDeclarationNamed).toBe(true);
    for (const name of [...readers, "SelectPrefix"])
      expect({ name, listed: names.includes(name) }).toEqual({ name, listed: true });
    expect(Object.keys(sql).filter((name) => !names.includes(name))).toEqual([]);
    expect(namesHoldingAnId(names, engineIds())).toEqual([]);
  });

  test("the sql entry exports the confirmation forms reader, and names no engine", () => {
    const readers = ["compileConfirmForms", "formInCode", "formOperates", "hasConfirmCodeForm"];
    expect(readers.map((name) => [name, typeof (sql as Record<string, unknown>)[name]])).toEqual(
      readers.map((name) => [name, "function"]),
    );
    expect({
      compileConfirmForms: packageRoot.compileConfirmForms === sql.compileConfirmForms,
      hasConfirmCodeForm: packageRoot.hasConfirmCodeForm === sql.hasConfirmCodeForm,
    }).toEqual({ compileConfirmForms: true, hasConfirmCodeForm: true });
    const grammar = { ...sql.DEFAULT_SQL_GRAMMAR, confirmCodeForms: [{ dollarQuoted: true } as const] };
    expect(sql.hasConfirmCodeForm("SELECT $$x$$", grammar)).toBe(true);
    expect(sql.hasConfirmCodeForm("SELECT '$$x$$'", grammar)).toBe(false);

    const { names, everyDeclarationNamed } = entryExports();
    expect(everyDeclarationNamed).toBe(true);
    for (const name of [...readers, "ConfirmForms", "FormTree"])
      expect({ name, listed: names.includes(name) }).toEqual({ name, listed: true });
    expect(Object.keys(sql).filter((name) => !names.includes(name))).toEqual([]);
    expect(namesHoldingAnId(names, engineIds())).toEqual([]);
  });

  test("a name that holds an engine id is reported in any case, and one that holds none is not", () => {
    const ids = engineIds();
    const id = [...ids].sort()[0] as string;
    const capitalised = `${id.charAt(0).toUpperCase()}${id.slice(1)}`;
    const planted = [`${id}ColumnTypes`, `${capitalised}ColumnMetadata`, "declaredColumnTypes"];

    expect(namesHoldingAnId(planted, ids)).toEqual([`${id}ColumnTypes`, `${capitalised}ColumnMetadata`]);
  });
});
