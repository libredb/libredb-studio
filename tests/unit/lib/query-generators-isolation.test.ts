/**
 * The query generators name no engine. `src/lib/query-generators.ts` is the engine-agnostic dispatcher: every text one
 * engine writes reaches it through the registry in `src/lib/db/query-generators/index.ts`, a dialect's request
 * templates its row states, a dialect's or a language's row declared beside its provider and keyed by what the
 * declaration says, its query dialect or its query language, or an SQL engine's own forms read from the engine's
 * catalog entry, composed from the forms its declaration states with Studio's SQL generator function table. The
 * dispatcher imports no provider module, no string or identifier in it names an engine, a dialect or a language other
 * than SQL, and it reads no declaration's port. MongoDB's JSON documents are the `json` language's row.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { LANGUAGE_GENERATORS } from "@/lib/db/query-generators";

import { parseSources } from "../../../scripts/typescript-syntax.mjs";
import { shippedEngines } from "../../helpers/shipped-engines";
import { publishedEngineIds } from "../../helpers/served-subjects";

const ROOT = join(import.meta.dir, "..", "..", "..");
const DISPATCHER = "src/lib/query-generators.ts";
const REGISTRY = "src/lib/db/query-generators/index.ts";

const parse = async (file: string): Promise<ts.SourceFile> =>
  (await parseSources([{ path: file, text: readFileSync(join(ROOT, file), "utf8") }]))[0];

/** Every import specifier of `file`, or only those that load a module at run time. */
async function importsOf(file: string, { valuesOnly = false }: { valuesOnly?: boolean } = {}): Promise<string[]> {
  return (await parse(file)).statements
    .filter(ts.isImportDeclaration)
    .filter((statement) => !valuesOnly || statement.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword)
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
async function engineMentions(file: string): Promise<string[]> {
  const words = new RegExp(ENGINE_WORDS.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "i");
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) return;
    if ((ts.isIdentifier(node) || ts.isStringLiteralLikeNode(node)) && words.test(node.text)) found.push(node.text);
    if (ts.isTemplateExpression(node)) {
      for (const part of [node.head, ...node.templateSpans.map((span) => span.literal)]) {
        if (words.test(part.text)) found.push(part.text);
      }
    }
    node.forEachChild(visit);
  };
  visit(await parse(file));
  return found;
}

describe("the query generators' dispatcher", () => {
  test("imports no provider module: every engine's text reaches it through the registry", async () => {
    const imports = await importsOf(DISPATCHER);
    expect(imports).toContain("@/lib/db/query-generators");
    expect(imports.filter((specifier) => /providers|graph/.test(specifier))).toEqual([]);
  });

  test("names no engine, dialect or engine language in a name or a string", async () => {
    expect(await engineMentions(DISPATCHER)).toEqual([]);
  });

  test("the scan reads real code: the registry's own module names engines", async () => {
    expect((await engineMentions(REGISTRY)).length).toBeGreaterThan(0);
  });

  test("reads no declaration's port: an SQL engine's forms follow its type id", async () => {
    // Any mention of the field in the syntax tree, a property read or a destructured name alike; comments never count.
    const portReads = async (file: string): Promise<string[]> => {
      const found: string[] = [];
      const visit = (node: ts.Node): void => {
        if (ts.isIdentifier(node) && node.text === "defaultPort") found.push(`${file} ${node.text}`);
        node.forEachChild(visit);
      };
      visit(await parse(file));
      return found;
    };
    expect([...(await portReads(DISPATCHER)), ...(await portReads(REGISTRY))]).toEqual([]);
  });
});

describe("the generator registry", () => {
  test("holds no dialect row, since every dialect is a package's, and one row per language Studio writes itself", async () => {
    // The value import that is not a row: the template writer a package dialect's request templates are composed
    // through.
    const imports = await importsOf(REGISTRY, { valuesOnly: true });
    const core = ["@/lib/db/query-generators/request-template"];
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
});
