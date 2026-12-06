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
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import type { SqlStatements } from "@libredb/provider-sdk/manifest";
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
  LANGUAGE_GENERATORS_REFUSED_SENTENCE,
  languageGeneratorRefusal,
  languageWriters,
  requestFunctionNamed,
  requestWrittenOnServer,
  SQL_GENERATOR_FUNCTIONS,
  SQL_GENERATORS_REFUSED_SENTENCE,
  sqlFormsOf,
  sqlGeneratorRefusal,
} from "@/lib/db/query-generators";
import { writtenRequest } from "@/lib/db/query-generators/request-template";
import { offersCountQuery, type ProviderCapabilities } from "@/lib/db/types";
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
import { bundledGeneratorCatalog, composedCapabilities, plantedSqlEngines } from "../../helpers/generator-engine";
import { withSqlStatements } from "../../helpers/package-catalog";
import { publishedServerCatalog } from "../../helpers/planted-client-catalog";
import { plantedSqlEngine } from "../../helpers/planted-sql-engine";
import {
  PLANTED_REQUEST_FUNCTIONS,
  PLANTED_ROW_ACTION_FUNCTION,
  PLANTED_ROW_ACTION_MODEL,
  plantedEditorEngine,
} from "../../helpers/planted-editor-engine";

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
    if (language === undefined) throw new Error(`no language row holds ${capabilities.queryLanguage}`);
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

    // An engine whose entry states no dialect, beside JSON capabilities naming one: no dialect row is read, and its
    // language's own arm answers, the refusal of a language whose row of Studio's is its naming alone.
    const plain = plantedSqlEngines().shared.engine;
    expect(plain.client.editor.dialect).toBeNull();
    expect(named.queryLanguage).toBe("json");
    expect(languageWriters(named)).toBeUndefined();
    for (const call of [
      () => generateTableQuery(["orders"], plain, named),
      () => generateSelectQuery(["orders"], [ID], plain, named),
    ]) {
      expect((raisedBy(call) as Error).message).toBe(LANGUAGE_GENERATORS_REFUSED_SENTENCE);
    }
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

  test("a row naming a row action function carries its name in the catalog entry, as the manifest states it", () => {
    const rowAction = () => "inspect";
    const { engine } = plantedEditorEngine({
      model: PLANTED_ROW_ACTION_MODEL,
      requests: { table: () => "walk", select: () => "walk", rowAction },
    });
    expect(engine.client.editor.dialect?.requestFunctions).toEqual({
      ...PLANTED_REQUEST_FUNCTIONS,
      rowAction: PLANTED_ROW_ACTION_FUNCTION,
    });
    expect(requestWrittenOnServer(engine)).toBe(true);
    // A row naming the two functions alone states no row action member.
    const { engine: plain } = plantedEditorEngine({ requests: { table: () => "walk", select: () => "walk" } });
    expect(Object.keys(plain.client.editor.dialect?.requestFunctions ?? {}).sort()).toEqual(["select", "table"]);
  });

  test("every bundled dialect row states no request functions", () => {
    for (const [dialect, row] of Object.entries(BUNDLED_QUERY_DIALECTS as Readonly<Record<string, object>>)) {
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

  test("a query language other than SQL that no dialect or row of Studio's writes is refused by Studio's sentence, never written as SQL", () => {
    const { shared } = plantedSqlEngines();
    // A language name generated at run time, so no shipped language and no row of Studio's can hold it.
    const planted = { ...shared.capabilities, queryLanguage: `planted-${randomUUID()}` as never };
    expect(Object.hasOwn(LANGUAGE_GENERATORS, planted.queryLanguage)).toBe(false);
    // Vacuity: the same engine speaking SQL writes the shared SQL forms, so the refusal is the language's alone.
    expect(shared.engine.client.editor.dialect).toBeNull();
    expect(generateTableQuery(["Orders"], shared.engine, shared.capabilities)).toBe('SELECT * FROM "Orders";');
    expect(LANGUAGE_GENERATORS_REFUSED_SENTENCE).toBe(
      "Studio writes no statement for this engine's objects: its query language is not SQL, and neither its query dialect nor Studio writes text in it.",
    );
    expect(languageGeneratorRefusal(planted)).toBe(LANGUAGE_GENERATORS_REFUSED_SENTENCE);
    expect(languageGeneratorRefusal(shared.capabilities)).toBeNull();
    expect(generatorRefusalFor(shared.engine, planted)).toBe(LANGUAGE_GENERATORS_REFUSED_SENTENCE);
    const calls: readonly (readonly [string, () => unknown])[] = [
      ["generateTableQuery", () => generateTableQuery(["Orders"], shared.engine, planted)],
      ["generateSelectQuery", () => generateSelectQuery(["Orders"], [ID], shared.engine, planted)],
      ["generateTableQuery with no engine", () => generateTableQuery(["Orders"], undefined, planted)],
      ["generateSelectQuery with no engine", () => generateSelectQuery(["Orders"], [ID], undefined, planted)],
    ];
    for (const [name, call] of calls) {
      const error = raisedBy(call);
      expect([name, error instanceof GeneratorRefusedError]).toEqual([name, true]);
      expect([name, (error as Error).message]).toEqual([name, LANGUAGE_GENERATORS_REFUSED_SENTENCE]);
    }
    // A count is offered only in SQL and JSON, so it is withheld before any generator is read.
    expect(generateCountQuery(["Orders"], shared.engine, planted)).toBeNull();
    // Every language whose row of Studio's writes text is refused nothing, and a row stating its naming alone is
    // refused like a language with no row.
    for (const language of Object.keys(LANGUAGE_GENERATORS)) {
      const caps = { queryLanguage: language as never };
      const expected = languageWriters(caps) === undefined ? LANGUAGE_GENERATORS_REFUSED_SENTENCE : null;
      expect([language, languageGeneratorRefusal(caps)]).toEqual([language, expected]);
    }
  });

  test("a capability set that states no query language is written as SQL, as before", () => {
    const { shared } = plantedSqlEngines();
    // A capability set built by hand with no queryLanguage key, as callers outside the catalog build one.
    const capabilities = { ...shared.capabilities };
    delete (capabilities as { queryLanguage?: unknown }).queryLanguage;
    expect(Object.hasOwn(capabilities, "queryLanguage")).toBe(false);
    expect(languageGeneratorRefusal(capabilities)).toBeNull();
    expect(generatorRefusalFor(shared.engine, capabilities)).toBe(
      generatorRefusalFor(shared.engine, shared.capabilities),
    );
    const pairs: readonly (readonly [string, (caps: typeof capabilities) => unknown])[] = [
      ["generateTableQuery", (caps) => generateTableQuery(["Orders"], shared.engine, caps)],
      ["generateSelectQuery", (caps) => generateSelectQuery(["Orders"], [ID], shared.engine, caps)],
      ["generateTableQuery with no engine", (caps) => generateTableQuery(["Orders"], undefined, caps)],
      ["generateSelectQuery with no engine", (caps) => generateSelectQuery(["Orders"], [ID], undefined, caps)],
    ];
    for (const [name, call] of pairs) {
      expect([name, call(capabilities)]).toEqual([name, call(shared.capabilities)]);
    }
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
    // No bundled engine is left since LibreDB, the last, moved into its provider package (#3182), so the floor that some
    // stated none left with it (backlog PP395, PP398).
    expect(stated).toBe(0);

    // A crafted copy stating a quoting by a name Studio holds no function for is refused: a planted SQL package
    // engine's, since no bundled engine speaks SQL after PostgreSQL's and DuckDB's moves (#3177).
    const source: ClientEngine = plantedSqlEngines().shared.engine;
    const crafted = structuredClone(source) as { -readonly [K in keyof ClientEngine]: ClientEngine[K] } & {
      client: { sqlGenerators: unknown };
    };
    crafted.client.sqlGenerators = {
      quote: "generatorQuoteRenamed",
      table: null,
      select: null,
      selectList: null,
      countExpression: "COUNT(*)",
    };
    expect(sqlGeneratorRefusal(crafted)).toBe(SQL_GENERATORS_REFUSED_SENTENCE);
    expect(raisedBy(() => sqlFormsOf(crafted))).toBeInstanceOf(GeneratorRefusedError);
  });
});

describe("a package SQL engine's stated statement facts", () => {
  /** A window in neutral words: a column and a bound no engine of Studio's writes. */
  const WINDOW: NonNullable<SqlStatements["previewTimeWindow"]> = {
    column: "acme_at",
    since: "acme_now() - 7",
    note: "Reads the newest window of the table.",
    examples: ["SELECT {column} FROM {table}", "Widen the window with acme_now() - 30."],
  };
  /** Every fact at its none value, which an engine stating one fact changes. */
  const NONE: SqlStatements = {
    identifierQuoting: null,
    terminator: "semicolon",
    previewTimeWindow: null,
    writtenIn: null,
    selectRowBound: "limit",
    constantPredicate: true,
    multiRowInsert: true,
    countExpression: "COUNT(*)",
    requestFunctions: null,
  };
  /** The paths a preview is written for: a bare lower-case name, an upper-case one and one holding a `$`. */
  const PREVIEW_PATHS: readonly (readonly string[])[] = [["cpu"], ["CPU"], ["a$b"]];
  /** A legacy provider's capabilities stating `members`, as no engine's entry reads them: the declared reading. */
  const legacy = (members: Partial<ProviderCapabilities>): ProviderCapabilities =>
    ({ queryLanguage: "sql", ...members }) as ProviderCapabilities;

  test("a package SQL engine's preview is written with its stated quoting, terminator and window", () => {
    const planted = plantedSqlEngine({
      edit: withSqlStatements({
        ...NONE,
        identifierQuoting: "double-always",
        terminator: "none",
        previewTimeWindow: WINDOW,
      }),
    });
    const declared = legacy({
      identifierQuoting: "double-always",
      statementTerminator: "none",
      previewTimeWindow: WINDOW,
    });
    const columns: ColumnSchema[] = [{ name: "reading", type: "float", nullable: true, isPrimary: false }];
    for (const at of PREVIEW_PATHS) {
      const table = `"${at[0]}"`;
      const preview = `-- ${WINDOW.note}\nSELECT * FROM ${table} WHERE "acme_at" >= acme_now() - 7 ORDER BY "acme_at" DESC`;
      expect(generateTableQuery(at, planted.engine, planted.capabilities)).toBe(preview);
      expect(generateTableQuery(at, planted.engine, planted.capabilities)).toBe(
        generateTableQuery(at, undefined, declared),
      );
      const query = [preview, `-- SELECT "reading" FROM ${table}`, "-- Widen the window with acme_now() - 30."].join(
        "\n",
      );
      expect(generateSelectQuery(at, columns, planted.engine, planted.capabilities)).toBe(query);
      expect(generateSelectQuery(at, columns, planted.engine, planted.capabilities)).toBe(
        generateSelectQuery(at, columns, undefined, declared),
      );
      // Count stays unwindowed, and quotes and ends as the engine states.
      expect(generateCountQuery(at, planted.engine, planted.capabilities)).toBe(
        `SELECT COUNT(*) AS row_count\nFROM ${table}`,
      );
    }
  });

  test("an SQL engine whose statement facts name request functions is written on the server", () => {
    const browserRan = () => {
      throw new Error("a package's function ran in the browser");
    };
    const both = plantedSqlEngine({
      edit: withSqlStatements({
        ...NONE,
        requestFunctions: { table: "acmeTreeClick", select: "acmeGenerateQuery" },
      }),
      functions: { acmeTreeClick: browserRan, acmeGenerateQuery: browserRan },
    });
    expect(both.engine.client.sqlRequestFunctions).toEqual({ table: "acmeTreeClick", select: "acmeGenerateQuery" });
    expect(requestWrittenOnServer(both.engine)).toBe(true);
    expect((["table", "select", "count"] as const).map((form) => requestFunctionNamed(both.engine, form))).toEqual([
      true,
      true,
      false,
    ]);
    // The browser's writers refuse a form the package writes as a caller's defect, never a refusal the user reads.
    const calls: readonly (readonly [string, () => unknown])[] = [
      ["generateTableQuery", () => generateTableQuery(["orders"], both.engine, both.capabilities)],
      ["generateSelectQuery", () => generateSelectQuery(["orders"], [ID], both.engine, both.capabilities)],
    ];
    for (const [name, call] of calls) {
      const error = raisedBy(call);
      expect([name, error instanceof Error, error instanceof GeneratorRefusedError]).toEqual([name, true, false]);
      expect([name, (error as Error).message]).toEqual([
        name,
        `The SQL engine ${both.engine.id} has this request written by its provider package on Studio's server: ask requestWrittenOnServer first.`,
      ]);
    }
    // Generate Count Query stays Studio's, from the count expression.
    expect(generateCountQuery(["orders"], both.engine, both.capabilities)).toBe(
      "SELECT COUNT(*) AS row_count\nFROM orders;",
    );

    // An engine whose facts name none is written in the browser.
    const none = plantedSqlEngine({ edit: withSqlStatements({ ...NONE, terminator: "none" }) });
    expect(none.engine.client.sqlRequestFunctions).toBeNull();
    expect(requestWrittenOnServer(none.engine)).toBe(false);
  });

  test("a package SQL engine stating each quoting quotes a name as a declaration stating it does", () => {
    const quotings = ["double", "backtick", "double-always", "backtick-always"] as const;
    const names = ["orders", "Orders", 'or"ders', "a`b", "a$b"];
    const answers = new Set<string>();
    for (const quoting of quotings) {
      const planted = plantedSqlEngine({ edit: withSqlStatements({ ...NONE, identifierQuoting: quoting }) });
      const declared = legacy({ identifierQuoting: quoting });
      for (const name of names) {
        const quoted = quoteIdentifier(name, planted.engine, planted.capabilities);
        expect([quoting, name, quoted]).toEqual([quoting, name, quoteIdentifier(name, undefined, declared)]);
        answers.add(`${name} ${quoted}`);
      }
      expect(generateTableQuery(["Orders"], planted.engine, planted.capabilities)).toBe(
        generateTableQuery(["Orders"], undefined, declared),
      );
    }
    // Vacuity: the four quotings answer differently, so a quoting read from anywhere else would fail a name.
    expect(answers.size).toBeGreaterThan(names.length * 2);
  });

  test("a package SQL engine stating one statement fact writes the others as an engine stating none does", () => {
    const unterminated = plantedSqlEngine({ edit: withSqlStatements({ ...NONE, terminator: "none" }) });
    expect(generateTableQuery(["cpu"], unterminated.engine, unterminated.capabilities)).toBe("SELECT * FROM cpu");
    expect(generateTableQuery(["CPU"], unterminated.engine, unterminated.capabilities)).toBe('SELECT * FROM "CPU"');
    expect(generateCountQuery(["cpu"], unterminated.engine, unterminated.capabilities)).toBe(
      "SELECT COUNT(*) AS row_count\nFROM cpu",
    );
    const windowed = plantedSqlEngine({ edit: withSqlStatements({ ...NONE, previewTimeWindow: WINDOW }) });
    expect(generateTableQuery(["cpu"], windowed.engine, windowed.capabilities)).toBe(
      `-- ${WINDOW.note}\nSELECT * FROM cpu WHERE acme_at >= acme_now() - 7 ORDER BY acme_at DESC;`,
    );
  });

  test("an engine whose SQL statement facts state a TOP row bound writes Generate Query's bound at the head", () => {
    const columns: ColumnSchema[] = [ID, { name: "Line Total", type: "decimal", nullable: true, isPrimary: false }];
    const top = plantedSqlEngine({ edit: withSqlStatements({ ...NONE, selectRowBound: "top" }) });
    expect(top.capabilities.selectRowBound).toBe("top");
    expect(generateSelectQuery(["c0", "orders"], columns, top.engine, top.capabilities)).toBe(
      'SELECT TOP 100\n  "Id",\n  "Line Total"\nFROM c0.orders\nWHERE 1=1;',
    );
    expect(generateSelectQuery(["c0", "orders"], columns, top.engine, top.capabilities)).toBe(
      generateSelectQuery(["c0", "orders"], columns, undefined, legacy({ selectRowBound: "top" })),
    );
    // The bound at the head keeps the engine's terminator, and writes no WHERE where the grammar takes none.
    const unterminated = plantedSqlEngine({
      edit: withSqlStatements({ ...NONE, terminator: "none", selectRowBound: "top" }),
    });
    expect(generateSelectQuery(["orders"], [], unterminated.engine, unterminated.capabilities)).toBe(
      "SELECT TOP 100\n  *\nFROM orders\nWHERE 1=1",
    );
    expect(
      generateSelectQuery(
        ["orders"],
        [],
        undefined,
        legacy({ selectRowBound: "top", supportsConstantPredicate: false }),
      ),
    ).toBe("SELECT TOP 100\n  *\nFROM orders;");
    // A bound after the WHERE is the none value: it composes no member and writes the shared LIMIT.
    const limit = plantedSqlEngine({
      edit: withSqlStatements({ ...NONE, terminator: "none", selectRowBound: "limit" }),
    });
    expect(Object.hasOwn(limit.capabilities, "selectRowBound")).toBe(false);
    expect(generateSelectQuery(["orders"], [], limit.engine, limit.capabilities)).toBe(
      "SELECT\n  *\nFROM orders\nWHERE 1=1\nLIMIT 100",
    );
  });

  test("an engine whose SQL statement facts state no constant predicate writes Generate Query with no WHERE clause", () => {
    const columns: ColumnSchema[] = [ID];
    const bare = plantedSqlEngine({ edit: withSqlStatements({ ...NONE, constantPredicate: false }) });
    expect(bare.capabilities.supportsConstantPredicate).toBe(false);
    expect(generateSelectQuery(["c0", "orders"], columns, bare.engine, bare.capabilities)).toBe(
      'SELECT\n  "Id"\nFROM c0.orders\nLIMIT 100;',
    );
    expect(generateSelectQuery(["c0", "orders"], columns, bare.engine, bare.capabilities)).toBe(
      generateSelectQuery(["c0", "orders"], columns, undefined, legacy({ supportsConstantPredicate: false })),
    );
    // A grammar taking a constant predicate is the none value: it composes no member and writes WHERE 1=1.
    const predicate = plantedSqlEngine({ edit: withSqlStatements({ ...NONE, terminator: "none" }) });
    expect(Object.hasOwn(predicate.capabilities, "supportsConstantPredicate")).toBe(false);
    expect(generateSelectQuery(["c0", "orders"], columns, predicate.engine, predicate.capabilities)).toBe(
      'SELECT\n  "Id"\nFROM c0.orders\nWHERE 1=1\nLIMIT 100',
    );
  });

  test("an engine whose SQL statement facts state a FETCH FIRST row bound writes Generate Query's bound after the WHERE", () => {
    const columns: ColumnSchema[] = [ID, { name: "Line Total", type: "decimal", nullable: true, isPrimary: false }];
    const first = plantedSqlEngine({
      edit: withSqlStatements({ ...NONE, terminator: "none", selectRowBound: "fetch-first" }),
    });
    expect(first.capabilities.selectRowBound).toBe("fetch-first");
    expect(generateSelectQuery(["c0", "orders"], columns, first.engine, first.capabilities)).toBe(
      'SELECT\n  "Id",\n  "Line Total"\nFROM c0.orders\nWHERE 1=1\nFETCH FIRST 100 ROWS ONLY',
    );
    expect(generateSelectQuery(["c0", "orders"], columns, first.engine, first.capabilities)).toBe(
      generateSelectQuery(
        ["c0", "orders"],
        columns,
        undefined,
        legacy({ statementTerminator: "none", selectRowBound: "fetch-first" }),
      ),
    );
    // The bound keeps the engine's terminator after it, and follows the FROM where the grammar takes no WHERE.
    const terminated = plantedSqlEngine({ edit: withSqlStatements({ ...NONE, selectRowBound: "fetch-first" }) });
    expect(generateSelectQuery(["orders"], [], terminated.engine, terminated.capabilities)).toBe(
      "SELECT\n  *\nFROM orders\nWHERE 1=1\nFETCH FIRST 100 ROWS ONLY;",
    );
    expect(
      generateSelectQuery(
        ["orders"],
        [],
        undefined,
        legacy({ selectRowBound: "fetch-first", supportsConstantPredicate: false }),
      ),
    ).toBe("SELECT\n  *\nFROM orders\nFETCH FIRST 100 ROWS ONLY;");
  });

  test("every served package SQL engine that states its statement facts has its preview written in them", () => {
    // The packages this build serves, read from their published manifests: each that states SQL statement facts is
    // written as a declaration stating the same facts is, through the record and the capabilities the route composes,
    // but a request its facts name a function for, which its package writes on Studio's server.
    const stating = [...publishedServerCatalog().engines.values()].filter(
      (record) => record.source.package !== null && record.sqlStatements !== null,
    );
    expect(stating.length).toBeGreaterThan(0);
    const columns: ColumnSchema[] = [{ name: "reading", type: "float", nullable: true, isPrimary: false }];
    for (const record of stating) {
      const facts = record.sqlStatements as SqlStatements;
      const capabilities = composedCapabilities(record);
      const declared = legacy({
        ...(facts.identifierQuoting === null ? {} : { identifierQuoting: facts.identifierQuoting }),
        ...(facts.terminator === "none" ? { statementTerminator: "none" as const } : {}),
        ...(facts.previewTimeWindow === null ? {} : { previewTimeWindow: facts.previewTimeWindow }),
        ...(facts.selectRowBound === "limit" ? {} : { selectRowBound: facts.selectRowBound }),
        ...(facts.constantPredicate ? {} : { supportsConstantPredicate: false }),
        ...(facts.multiRowInsert ? {} : { supportsMultiRowInsert: false }),
        ...(facts.countExpression === "COUNT(*)" ? {} : { countExpression: facts.countExpression }),
      });
      for (const at of PREVIEW_PATHS) {
        if (!requestFunctionNamed(record, "table")) {
          const preview = generateTableQuery(at, record, capabilities);
          expect([record.id, at, preview]).toEqual([record.id, at, generateTableQuery(at, undefined, declared)]);
          expect([record.id, preview.endsWith(";")]).toEqual([record.id, facts.terminator === "semicolon"]);
          if (facts.previewTimeWindow !== null) expect(preview).toContain(`>= ${facts.previewTimeWindow.since}`);
        }
        if (!requestFunctionNamed(record, "select")) {
          expect(generateSelectQuery(at, columns, record, capabilities)).toBe(
            generateSelectQuery(at, columns, undefined, declared),
          );
        }
        expect(generateCountQuery(at, record, capabilities)).toBe(generateCountQuery(at, undefined, declared));
        expect(quoteIdentifier(at[0], record, capabilities)).toBe(quoteIdentifier(at[0], undefined, declared));
      }
    }
  });

  test("a served package SQL engine stating a TOP row bound writes Generate Query's bound at the head, from its statement facts", () => {
    const topped = [...publishedServerCatalog().engines.values()].filter(
      (record) => record.source.package !== null && record.sqlStatements?.selectRowBound === "top",
    );
    expect(topped.length).toBeGreaterThan(0);
    const columns: ColumnSchema[] = [ID];
    for (const record of topped) {
      const capabilities = composedCapabilities(record);
      expect([record.id, capabilities.selectRowBound]).toEqual([record.id, "top"]);
      const written = generateSelectQuery(["c0", "orders"], columns, record, capabilities);
      expect([record.id, written.startsWith("SELECT TOP 100\n"), written.includes("LIMIT")]).toEqual([
        record.id,
        true,
        false,
      ]);
    }
  });

  test("a served package SQL engine stating a FETCH FIRST row bound writes Generate Query's bound from its statement facts", () => {
    const fetching = [...publishedServerCatalog().engines.values()].filter(
      (record) => record.source.package !== null && record.sqlStatements?.selectRowBound === "fetch-first",
    );
    expect(fetching.length).toBeGreaterThan(0);
    const columns: ColumnSchema[] = [ID];
    for (const record of fetching) {
      const capabilities = composedCapabilities(record);
      expect([record.id, capabilities.selectRowBound]).toEqual([record.id, "fetch-first"]);
      const written = generateSelectQuery(["c0", "orders"], columns, record, capabilities);
      expect([record.id, /\nFETCH FIRST 100 ROWS ONLY;?$/.test(written), written.includes("LIMIT")]).toEqual([
        record.id,
        true,
        false,
      ]);
    }
  });

  test("a package SQL engine stating no statement facts writes the shared forms with Studio's default quoting and a terminator", () => {
    const { shared } = plantedSqlEngines();
    expect(generateTableQuery(["cpu"], shared.engine, shared.capabilities)).toBe("SELECT * FROM cpu;");
    expect(generateTableQuery(["CPU"], shared.engine, shared.capabilities)).toBe('SELECT * FROM "CPU";');
    expect(generateTableQuery(["a$b"], shared.engine, shared.capabilities)).toBe("SELECT * FROM a$b;");
    expect(generateCountQuery(["cpu"], shared.engine, shared.capabilities)).toBe(
      "SELECT COUNT(*) AS row_count\nFROM cpu;",
    );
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
