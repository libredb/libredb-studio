/**
 * The query generators read an engine's catalog entry, never its type (#2677, part c1): a dialect engine's tree click
 * and Generate Query write its dialect's request templates, a package's included, and its SQL forms are never read; an
 * SQL engine's forms are composed once per entry from Studio's SQL generator function table under the engine's id,
 * which holds no package's functions, so an entry whose forms name one is refused by Studio's sentence where a request
 * needs them (docs/providers/CONTRACT.md, clauses C-106 and S-22); and an entry stating no forms writes the shared ones.
 *
 * Every engine is read from a browser's copy of a catalog (tests/helpers/generator-engine.ts), the bundled one or one
 * serving planted package engines whose ids are generated at run time, so this file names no engine.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { BUNDLED_SQL_GENERATORS } from "@/lib/db/engine-catalog/sql-generators.generated";
import { BUNDLED_QUERY_DIALECTS } from "@/lib/db/engine-catalog/query-editor.generated";
import { typeIdRow } from "@/lib/db/type-id";
import {
  composeSqlEngineGenerators,
  DIALECT_GENERATORS_REFUSED_SENTENCE,
  GeneratorRefusedError,
  dialectGeneratorRefusal,
  LANGUAGE_GENERATORS,
  requestWrittenOnServer,
  SQL_GENERATOR_FUNCTIONS,
  SQL_GENERATORS_REFUSED_SENTENCE,
  sqlFormsOf,
  sqlGeneratorRefusal,
} from "@/lib/db/query-generators";
import { writtenRequest } from "@/lib/db/query-generators/request-template";
import { offersCountQuery } from "@/lib/db/types";
import {
  containerSpellingOf,
  generateCountQuery,
  generateSelectQuery,
  generateTableQuery,
  generatorRefusalFor,
  quoteIdentifier,
  quoteObjectPath,
  quoteTypedName,
} from "@/lib/query-generators";
import type { ColumnSchema } from "@/lib/types";
import { bundledGeneratorCatalog, plantedSqlEngines } from "../../helpers/generator-engine";
import { PLANTED_REQUEST_FUNCTIONS, plantedEditorEngine } from "../../helpers/planted-editor-engine";

const ROOT = path.resolve(import.meta.dir, "../../..");

/** The paths a generator is handed: one segment, two, and a segment holding a quote. */
const PATHS: readonly (readonly string[])[] = [["orders"], ["c0", "orders"], ['or"ders']];

const ID: ColumnSchema = { name: "Id", type: "integer", nullable: false, isPrimary: true };

/** The error `call` raises, or a sentinel naming that it returned. */
function raisedBy(call: () => unknown): unknown {
  try {
    call();
  } catch (error) {
    return error;
  }
  return "returned";
}

describe("the generators read the engine's catalog entry", () => {
  test("Generate Query writes a package dialect's template from its entry", () => {
    const { engine, capabilities } = plantedEditorEngine();
    const row = engine.client.editor.dialect;
    if (row === null || row.generators === null) throw new Error("the planted engine states no request templates");
    // Vacuity: the planted engine's own forms name functions Studio does not run, so a read of them would refuse.
    expect(sqlGeneratorRefusal(engine)).toBe(SQL_GENERATORS_REFUSED_SENTENCE);
    expect(capabilities.queryDialect as string | undefined).toBe(engine.client.editor.queryDialect ?? "");
    for (const at of PATHS) {
      expect(generateTableQuery(at, engine, capabilities)).toBe(writtenRequest(row.generators.table, at));
      expect(generateSelectQuery(at, [ID], engine, capabilities)).toBe(writtenRequest(row.generators.select, at));
    }
    expect(generatorRefusalFor(engine, capabilities)).toBeNull();
    // Its language's quoting answers before any SQL form.
    const language = LANGUAGE_GENERATORS[capabilities.queryLanguage as keyof typeof LANGUAGE_GENERATORS];
    expect(quoteIdentifier("Or ders", engine, capabilities)).toBe(language.quote?.("Or ders") as string);
    expect(quoteObjectPath(["c0", "Or ders"], engine, capabilities)).toBe(
      language.quotePath?.(["c0", "Or ders"]) as string,
    );
  });

  test("the dialect arm reads the engine's entry, whatever dialect the capabilities name", () => {
    const { engine, capabilities } = plantedEditorEngine();
    const row = engine.client.editor.dialect;
    if (row === null || row.generators === null) throw new Error("the planted engine states no request templates");
    // Capabilities naming a dialect Studio's bundled records hold, read at run time: the entry's own row still writes.
    const named = { ...capabilities, queryDialect: Object.keys(BUNDLED_QUERY_DIALECTS)[0] as never };
    for (const at of PATHS) {
      expect(generateTableQuery(at, engine, named)).toBe(writtenRequest(row.generators.table, at));
      expect(generateSelectQuery(at, [ID], engine, named)).toBe(writtenRequest(row.generators.select, at));
    }
    // The planted row offers no count, so none is written, whatever the capabilities name.
    expect(generateCountQuery(["orders"], engine, named)).toBeNull();
    expect(generatorRefusalFor(engine, named)).toBeNull();

    // An engine whose entry states no dialect, beside JSON capabilities naming one: its language's own arm answers.
    const plain = bundledGeneratorCatalog().engines.find(
      ({ client }) => client.editor.queryLanguage === "json" && client.editor.dialect === null,
    );
    if (plain === undefined) throw new Error("no bundled engine speaks json with no dialect");
    const language = LANGUAGE_GENERATORS.json;
    expect(generateTableQuery(["orders"], plain, named)).toBe(language.table(["orders"], undefined, named));
    expect(generateSelectQuery(["orders"], [ID], plain, named)).toBe(language.select(["orders"], [ID], named));
  });

  test("a dialect row stating request templates offers no count, whatever its offersCountQuery states", () => {
    // A template writes a tree click's request and Generate Query's, and no count: a row that also offers the count
    // would draw Generate Count Query that no generator writes, so the offer and the writer both answer none.
    const { engine, capabilities } = plantedEditorEngine({ offers: { offersCountQuery: true } });
    const row = engine.client.editor.dialect;
    if (row === null || row.generators === null) throw new Error("the planted engine states no request templates");
    expect(row.offersCountQuery).toBe(true);
    expect(offersCountQuery(capabilities, row)).toBe(false);
    expect(generateCountQuery(["orders"], engine, capabilities)).toBeNull();
    expect(generatorRefusalFor(engine, capabilities)).toBeNull();
  });

  test("an own dialect stating no request templates writes nothing, by Studio's sentence", () => {
    const { engine, capabilities } = plantedEditorEngine({ templates: false });
    expect(engine.client.editor.dialect?.generators).toBeNull();
    expect(DIALECT_GENERATORS_REFUSED_SENTENCE).not.toContain(engine.client.editor.queryDialect ?? "");
    expect(generatorRefusalFor(engine, capabilities)).toBe(DIALECT_GENERATORS_REFUSED_SENTENCE);
    const calls: readonly (readonly [string, () => unknown])[] = [
      ["generateTableQuery", () => generateTableQuery(["orders"], engine, capabilities)],
      ["generateSelectQuery", () => generateSelectQuery(["orders"], [ID], engine, capabilities)],
    ];
    for (const [name, call] of calls) {
      const error = raisedBy(call);
      expect([name, error instanceof GeneratorRefusedError]).toEqual([name, true]);
      expect([name, (error as Error).message]).toEqual([name, DIALECT_GENERATORS_REFUSED_SENTENCE]);
    }
    // Its row offers no count, so the count is withheld before any generator is read.
    expect(generateCountQuery(["orders"], engine, capabilities)).toBeNull();
  });

  test("a row naming request functions is written on the server, and the browser's writers refuse it as a caller defect", () => {
    const { engine, capabilities } = plantedEditorEngine({ requests: { table: () => "walk", select: () => "walk" } });
    const row = engine.client.editor.dialect;
    expect(row?.generators).toBeNull();
    expect(row?.requestFunctions).toEqual(PLANTED_REQUEST_FUNCTIONS);
    expect(requestWrittenOnServer(engine)).toBe(true);
    expect(dialectGeneratorRefusal(engine)).toBeNull();
    expect(generatorRefusalFor(engine, capabilities)).toBeNull();
    const calls: readonly (readonly [string, () => unknown])[] = [
      ["generateTableQuery", () => generateTableQuery(["orders"], engine, capabilities)],
      ["generateSelectQuery", () => generateSelectQuery(["orders"], [ID], engine, capabilities)],
    ];
    for (const [name, call] of calls) {
      const error = raisedBy(call);
      expect([name, error instanceof Error, error instanceof GeneratorRefusedError]).toEqual([name, true, false]);
      expect([name, (error as Error).message]).toEqual([
        name,
        `The query dialect ${JSON.stringify(engine.client.editor.queryDialect)} is written by its provider package on Studio's server: ask requestWrittenOnServer first.`,
      ]);
    }
    // Its row offers no count, so the count is withheld before any generator is read.
    expect(generateCountQuery(["orders"], engine, capabilities)).toBeNull();
    // Every other engine is written in the browser: a template row, a row with neither, and no dialect at all.
    expect(requestWrittenOnServer(plantedEditorEngine().engine)).toBe(false);
    expect(requestWrittenOnServer(plantedEditorEngine({ templates: false }).engine)).toBe(false);
    expect(requestWrittenOnServer(undefined)).toBe(false);
  });

  test("every bundled dialect row states no request functions", () => {
    for (const [dialect, row] of Object.entries(BUNDLED_QUERY_DIALECTS)) {
      expect({ dialect, states: Object.hasOwn(row, "requestFunctions") }).toEqual({ dialect, states: false });
    }
    for (const engine of bundledGeneratorCatalog().engines) {
      expect({ id: engine.id, server: requestWrittenOnServer(engine) }).toEqual({ id: engine.id, server: false });
    }
  });

  test("an entry with no generator offers none, by name", () => {
    const { named, shared } = plantedSqlEngines();
    expect(SQL_GENERATORS_REFUSED_SENTENCE).toBe(
      "Studio writes no statement for this engine's objects: its provider names SQL generator functions of its own, which Studio does not run.",
    );
    expect(named.capabilities.queryLanguage).toBe("sql");
    expect(named.capabilities.queryDialect).toBeUndefined();
    expect(generatorRefusalFor(named.engine, named.capabilities)).toBe(SQL_GENERATORS_REFUSED_SENTENCE);
    const calls: readonly (readonly [string, () => unknown])[] = [
      ["generateTableQuery", () => generateTableQuery(["Orders"], named.engine, named.capabilities)],
      ["generateSelectQuery", () => generateSelectQuery(["Orders"], [ID], named.engine, named.capabilities)],
      ["generateCountQuery", () => generateCountQuery(["Orders"], named.engine, named.capabilities)],
      ["quoteIdentifier", () => quoteIdentifier("Orders", named.engine, named.capabilities)],
      ["quoteTypedName", () => quoteTypedName("Ürün", named.engine, named.capabilities)],
      ["quoteObjectPath", () => quoteObjectPath(["Orders"], named.engine, named.capabilities)],
    ];
    for (const [name, call] of calls) {
      const error = raisedBy(call);
      expect([name, error instanceof GeneratorRefusedError]).toEqual([name, true]);
      expect([name, (error as Error).message]).toEqual([name, SQL_GENERATORS_REFUSED_SENTENCE]);
      expect((error as Error).name).toBe("GeneratorRefusedError");
    }
    // No container spelling is declared, so none is read: the forms are not either.
    expect(containerSpellingOf(named.engine, named.capabilities)).toBeUndefined();

    // An entry stating no forms writes the shared ones with Studio's default quoting, and is refused nothing.
    expect(sqlGeneratorRefusal(shared.engine)).toBeNull();
    expect(generatorRefusalFor(shared.engine, shared.capabilities)).toBeNull();
    expect(sqlFormsOf(shared.engine)).toBeUndefined();
    expect(generateTableQuery(["Orders"], shared.engine, shared.capabilities)).toBe('SELECT * FROM "Orders";');
    expect(generateSelectQuery(["Orders"], [ID], shared.engine, shared.capabilities)).toBe(
      'SELECT\n  "Id"\nFROM "Orders"\nWHERE 1=1\nLIMIT 100;',
    );
    expect(quoteIdentifier("Orders", shared.engine, shared.capabilities)).toBe('"Orders"');
    // No engine and no capabilities is no connection: nothing is refused.
    expect(generatorRefusalFor(null, shared.capabilities)).toBeNull();
    expect(generatorRefusalFor(named.engine, undefined)).toBeNull();
  });

  test("every bundled engine's SQL forms from its entry are its composed row", () => {
    const catalog = bundledGeneratorCatalog();
    expect(catalog.engines.map(({ id }) => id).sort()).toEqual(Object.keys(BUNDLED_SQL_GENERATORS).sort());
    let stated = 0;
    for (const engine of catalog.engines) {
      const declared = typeIdRow(BUNDLED_SQL_GENERATORS, engine.id);
      expect([engine.id, sqlGeneratorRefusal(engine)]).toEqual([engine.id, null]);
      expect([engine.id, engine.client.sqlGenerators]).toEqual([engine.id, declared]);
      const forms = sqlFormsOf(engine);
      if (declared === null) {
        expect([engine.id, forms]).toEqual([engine.id, undefined]);
        continue;
      }
      stated++;
      const row = composeSqlEngineGenerators(engine.id, declared, SQL_GENERATOR_FUNCTIONS);
      expect([engine.id, Object.keys(forms ?? {})]).toEqual([engine.id, Object.keys(row)]);
      for (const member of ["quote", "table", "select", "selectList"] as const) {
        expect([engine.id, member, forms?.[member] === row[member]]).toEqual([engine.id, member, true]);
      }
      expect([engine.id, forms?.countExpression]).toEqual([engine.id, row.countExpression]);
    }
    // Vacuity: some bundled engines state forms of their own, and some state none.
    expect(stated).toBeGreaterThan(0);
    expect(stated).toBeLessThan(catalog.engines.length);

    // A crafted copy renaming one engine's quoting to a name Studio holds no function for is refused.
    const source = catalog.engines.find(({ client }) => client.sqlGenerators !== null) as ClientEngine;
    const crafted = structuredClone(source) as { -readonly [K in keyof ClientEngine]: ClientEngine[K] } & {
      client: { sqlGenerators: { quote: string } };
    };
    crafted.client.sqlGenerators.quote = "generatorQuoteRenamed";
    expect(sqlGeneratorRefusal(crafted)).toBe(SQL_GENERATORS_REFUSED_SENTENCE);
    expect(raisedBy(() => sqlFormsOf(crafted))).toBeInstanceOf(GeneratorRefusedError);
  });

  test("an entry's SQL forms are composed once and frozen", () => {
    const catalog = bundledGeneratorCatalog();
    const engine = catalog.engines.find(({ client }) => client.sqlGenerators !== null) as ClientEngine;
    const first = sqlFormsOf(engine);
    expect(first).toBeDefined();
    expect(sqlFormsOf(engine)).toBe(first);
    expect(Object.isFrozen(first)).toBe(true);
    // A copy of the entry is another entry: its row is composed anew, equal member by member.
    const copy = structuredClone(engine);
    const again = sqlFormsOf(copy);
    expect(again).not.toBe(first);
    expect(again?.quote).toBe(first?.quote as NonNullable<typeof first>["quote"]);
    expect(again?.countExpression).toBe(first?.countExpression);
    // An entry stating no forms composes nothing.
    const none = catalog.engines.find(({ client }) => client.sqlGenerators === null) as ClientEngine;
    expect(sqlFormsOf(none)).toBeUndefined();
  });
});

/** The seven generators that take an engine, each with the position of its engine argument. */
const ENGINE_ARGUMENT: Readonly<Record<string, number>> = {
  quoteIdentifier: 1,
  quoteTypedName: 1,
  quoteObjectPath: 1,
  containerSpellingOf: 0,
  generateTableQuery: 1,
  generateSelectQuery: 2,
  generateCountQuery: 1,
};

/** An engine argument that reads a type: a string literal, a `type` member, a `databaseType` or a `dialect`. */
const TYPE_ARGUMENT = /^(?:["'`][^]*["'`]|[^]*\.type|databaseType|dialect)$/;

/** Each call in `text` of a generator imported from the dispatcher whose engine argument reads a type. */
function typedGeneratorCalls(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const imported = new Set<string>();
  for (const statement of source.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text === "@/lib/query-generators"
    ) {
      const bindings = statement.importClause?.namedBindings;
      if (bindings !== undefined && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          if (Object.hasOwn(ENGINE_ARGUMENT, element.name.text)) imported.add(element.name.text);
        }
      }
    }
  }
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && imported.has(node.expression.text)) {
      const argument = node.arguments[ENGINE_ARGUMENT[node.expression.text] as number];
      if (argument !== undefined && TYPE_ARGUMENT.test(argument.getText(source))) {
        found.push(`${file}: ${node.getText(source)}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Every TypeScript source under `directory`, relative to the repository root. */
function sourcesUnder(directory: string): string[] {
  return readdirSync(path.join(ROOT, directory)).flatMap((entry) => {
    const relative = path.join(directory, entry);
    if (statSync(path.join(ROOT, relative)).isDirectory()) return sourcesUnder(relative);
    return /\.tsx?$/.test(entry) ? [relative] : [];
  });
}

describe("no caller hands a generator a type", () => {
  test("no module calls a generator with a type id", () => {
    // Vacuity: the scan finds each way a by-type call was written.
    const planted = [
      'import { generateTableQuery, quoteIdentifier } from "@/lib/query-generators";',
      "generateTableQuery(path, activeConnection?.type, capabilities);",
      "quoteIdentifier(name, databaseType, capabilities);",
      'quoteIdentifier(name, "postgres", capabilities);',
      "generateTableQuery(path, engine, capabilities);",
    ].join("\n");
    expect(typedGeneratorCalls("planted.ts", planted)).toHaveLength(3);

    const files = [...sourcesUnder("src"), ...sourcesUnder("vscode-extension/src")];
    expect(files.length).toBeGreaterThan(100);
    const found = files.flatMap((file) => typedGeneratorCalls(file, readFileSync(path.join(ROOT, file), "utf8")));
    expect(found).toEqual([]);
  }, 60_000);
});
