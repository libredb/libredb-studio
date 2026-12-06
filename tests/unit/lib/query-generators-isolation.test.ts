/**
 * The query generators name no engine. `src/lib/query-generators.ts` is the engine-agnostic dispatcher: every text one
 * engine writes reaches it through the registry in `src/lib/db/query-generators/index.ts`, a dialect's request
 * templates its row states (docs/providers/CONTRACT.md, clause M-50), a dialect's or a language's row declared beside
 * its provider and keyed by what the declaration says, its query dialect or its query language, or an SQL engine's own
 * forms read from the engine's catalog entry, composed from the forms its declaration states with Studio's SQL
 * generator function table (clause M-81). The dispatcher imports no provider module, no
 * string or identifier in it names an engine, a dialect or a language other than SQL, and it reads no declaration's
 * port. MongoDB's JSON documents are the `json` language's row.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { DIALECT_GENERATORS, LANGUAGE_GENERATORS, sqlFormsOf } from "@/lib/db/query-generators";

import { bundledGeneratorCatalog } from "../../helpers/generator-engine";
import { shippedEngines } from "../../helpers/shipped-engines";
import { publishedEngineIds } from "../../helpers/served-subjects";

const ROOT = join(import.meta.dir, "..", "..", "..");
const DISPATCHER = "src/lib/query-generators.ts";
const REGISTRY = "src/lib/db/query-generators/index.ts";

const parse = (file: string): ts.SourceFile =>
  ts.createSourceFile(file, readFileSync(join(ROOT, file), "utf8"), ts.ScriptTarget.Latest, true);

/** Every import specifier of `file`, or only those that load a module at run time. */
function importsOf(file: string, { valuesOnly = false }: { valuesOnly?: boolean } = {}): string[] {
  return parse(file)
    .statements.filter(ts.isImportDeclaration)
    .filter((statement) => !valuesOnly || statement.importClause?.isTypeOnly !== true)
    .map((statement) => (statement.moduleSpecifier as ts.StringLiteral).text);
}

/** The words an engine's own text would carry: its type id, its dialect, its language, or a product name. */
const ENGINE_WORDS: readonly string[] = [
  ...publishedEngineIds(),
  ...Object.keys(LANGUAGE_GENERATORS),
  "couchbase",
  "druid",
  "oracle",
  "mssql",
  "mysql",
  "postgres",
  "sqlite",
  "etcd",
  "kubectl",
  "opc",
  "cypher",
  "influx",
  "prom",
  "json",
  "mongo",
];

/** Every name and string of `file` that names an engine, read from the syntax tree, so comments never count. */
function engineMentions(file: string): string[] {
  const words = new RegExp(ENGINE_WORDS.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "i");
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) return;
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && words.test(node.text)) found.push(node.text);
    if (ts.isTemplateExpression(node)) {
      for (const part of [node.head, ...node.templateSpans.map((span) => span.literal)]) {
        if (words.test(part.text)) found.push(part.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(file));
  return found;
}

describe("the query generators' dispatcher", () => {
  test("imports no provider module: every engine's text reaches it through the registry", () => {
    const imports = importsOf(DISPATCHER);
    expect(imports).toContain("@/lib/db/query-generators");
    expect(imports.filter((specifier) => /providers|graph/.test(specifier))).toEqual([]);
  });

  test("names no engine, dialect or engine language in a name or a string", () => {
    expect(engineMentions(DISPATCHER)).toEqual([]);
  });

  test("the scan reads real code: the registry's own module names engines", () => {
    expect(engineMentions(REGISTRY).length).toBeGreaterThan(0);
  });

  test("reads no declaration's port: an SQL engine's forms follow its type id", () => {
    // Any mention of the field in the syntax tree, a property read or a destructured name alike; comments never count.
    const portReads = (file: string): string[] => {
      const found: string[] = [];
      const visit = (node: ts.Node): void => {
        if (ts.isIdentifier(node) && node.text === "defaultPort") found.push(`${file} ${node.text}`);
        ts.forEachChild(node, visit);
      };
      visit(parse(file));
      return found;
    };
    expect([...portReads(DISPATCHER), ...portReads(REGISTRY)]).toEqual([]);
  });
});

describe("the generator registry", () => {
  test("holds no dialect row, since every dialect is a package's, and one row per language Studio writes itself", () => {
    expect(DIALECT_GENERATORS).toEqual({});
    expect(Object.isFrozen(DIALECT_GENERATORS)).toBe(true);
    // The value imports that are not a row: the template writer a package dialect's request templates are composed
    // through, and the function table helpers the SQL engine rows are composed through from an engine's catalog entry.
    const imports = importsOf(REGISTRY, { valuesOnly: true });
    const core = ["@/lib/db/function-table", "@/lib/db/query-generators/request-template"];
    expect(imports.filter((specifier) => core.includes(specifier)).sort()).toEqual(core);
    const rows = imports.filter((specifier) => !core.includes(specifier));
    expect(rows.length).toBe(Object.keys(LANGUAGE_GENERATORS).length);
    // The JSON language's naming is the language's own and no engine's.
    expect(rows).toEqual(["@/lib/db/query-generators/json-naming"]);
  });

  test("holds a row for each query language an engine writes its own text in, and no other", () => {
    // Read from the shipped declarations: the query language of every engine stating a dialect that Studio writes in
    // the browser, whose row's quoting is read through its language's row, less SQL, whose forms are the SQL engines'
    // own rows. A dialect whose row names request functions
    // has its text written by its package on Studio's server, so its language needs no row of Studio's.
    const languages = new Set(
      shippedEngines()
        .filter(
          ({ declaration }) =>
            declaration.editor.dialect != null && declaration.editor.dialect.requestFunctions === undefined,
        )
        .map(({ declaration }) => declaration.editor.language.queryLanguage)
        .filter((language) => language !== "sql"),
    );
    expect(languages.size).toBeGreaterThan(0);
    expect(Object.keys(LANGUAGE_GENERATORS).sort()).toEqual([...languages].sort());
    expect(Object.isFrozen(LANGUAGE_GENERATORS)).toBe(true);
  });

  test("holds a row for each SQL engine that writes forms of its own, read from its catalog entry", () => {
    const rows = Object.fromEntries(
      bundledGeneratorCatalog().engines.flatMap((engine) => {
        const row = sqlFormsOf(engine);
        return row === undefined ? [] : [[engine.id, row]];
      }),
    );
    // No legacy SQL engine writes forms of its own since MySQL's and Oracle's moves into their provider packages
    // (backlog PP395).
    expect(rows).toEqual({});
  });
});
