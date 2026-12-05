/**
 * Removing an engine's declaration from the admitted set gives exactly what a fresh build from the remaining set gives,
 * in every projection Studio makes of the declarations (docs/providers/CONTRACT.md, clauses M-70, M-71, M-72, M-74,
 * M-75, M-77, M-78, M-79, M-80, M-81, M-82 and M-85).
 *
 * A fixture engine, `acmefoo` (tests/helpers/fixture-engine-declaration.ts), is added to the committed declarations and
 * removed again; each projection built without it must equal a fresh build from the committed set and the committed
 * generated modules, and none may depend on the order the declarations are admitted in. What is kept on purpose is held
 * too: a stored connection of an engine the catalog no longer holds stays in the user's list, shown as Unavailable.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { compileManifestValidator } from "@libredb/provider-sdk/manifest";
import {
  admittedDeclarations,
  type BundledDeclaration,
  ENGINE_CATALOG_MODULE,
  ENGINE_CLAIMS_MODULE,
  ENGINE_CONNECTION_FLAGS_MODULE,
  ENGINE_CONNECTION_FORM_MODULE,
  ENGINE_CONNECTION_MODULE,
  ENGINE_CONNECTION_STRING_MODULE,
  ENGINE_EDITOR_MODULE,
  ENGINE_MIGRATION_DDL_MODULE,
  ENGINE_QUERY_EDITOR_MODULE,
  ENGINE_SQL_GENERATORS_MODULE,
  ENGINE_SQL_TEXT_MODULE,
  ENGINE_SQL_WRITING_MODULE,
  ENGINE_STATEMENT_LANGUAGE_MODULE,
  renderCatalog,
  renderClaimRequests,
  renderConnectionFlags,
  renderConnectionForms,
  renderConnectionStrings,
  renderConnectionTables,
  renderEditorFacts,
  renderMigrationDdl,
  renderQueryEditorFacts,
  renderSqlGenerators,
  renderSqlText,
  renderSqlWriting,
  renderStatementLanguageData,
} from "../../../scripts/generate-engine-catalog";
import {
  agentLanguageFiles,
  LEGACY_CLIENT_OVERLAYS_MODULE,
  LEGACY_ENGINE_FACETS_MODULE,
  LEGACY_MIGRATION_DDL_MODULE,
  LEGACY_PROVIDERS_MODULE,
  LEGACY_SERVER_OVERLAYS_MODULE,
  projectLegacyAgentOverlays,
  projectLegacyModules,
  projectLegacyProviders,
  providerFiles,
  renderLegacyClientOverlays,
  renderLegacyEngineFacets,
  renderLegacyMigrationDdl,
  renderLegacyProviders,
  renderLegacyServerOverlays,
} from "../../../scripts/legacy-module-index";
import { defaultConnection, savedConnectionNotice, shownConnection } from "@/lib/connection-availability";
import { readGrantRegister } from "@libredb/grant-register";
import { grantEngineClaims, legacyGrantRows, UNGRANTED_DENIED_FILE_ACCESS_SENTENCE } from "@/lib/db/claim-grants";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { CONNECTION_FORM_FUNCTIONS, composeConnectionForm } from "@/lib/db/connection-form";
import { CONNECTION_STRING_FUNCTIONS, composeConnectionString } from "@/lib/db/connection-string";
import {
  type ConnectionFormEntry,
  type ConnectionStringEntry,
  type ConnectionTables,
  projectCatalog,
  projectClaimRequests,
  projectConnectionForms,
  projectConnectionStrings,
  projectConnectionTables,
  projectEditorFacts,
  projectMigrationDdl,
  projectQueryEditorFacts,
  projectSqlGenerators,
  projectSqlText,
  projectSqlWriting,
  projectStatementLanguageData,
  type SqlTextEntry,
  type SqlWritingEntry,
} from "@/lib/db/engine-catalog/projection";
import { composeMigrationDdl, MIGRATION_DDL, MIGRATION_DDL_FUNCTIONS } from "@/lib/db/migration-ddl";
import {
  composeSqlEngineGenerators,
  GeneratorRefusedError,
  SQL_GENERATOR_FUNCTIONS,
  sqlFormsOf,
} from "@/lib/db/query-generators";
import { declaredLanguageDataRequest, declaredSqlTextRequest } from "@/lib/db/server-catalog-compose";
import { composeSqlGrammar, SQL_GRAMMAR_FUNCTIONS, sqlGrammarFor } from "@/lib/db/sql-grammar";
import { composeSqlWriting, SQL_WRITING_FUNCTIONS, sqlWritingFor } from "@/lib/db/sql-writing";
import { unknownTypeSentence } from "@/lib/db/type-id";
import type { DatabaseConnection, DatabaseType } from "@/lib/types";
import { servedEngine } from "@/lib/catalog/client-catalog";
import { bundledClientCatalog } from "../../helpers/engine-catalog";
import { publishedClientCatalog } from "../../helpers/planted-client-catalog";
import { fixtureEngineDeclaration } from "../../helpers/fixture-engine-declaration";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";

const ROOT = path.resolve(import.meta.dir, "../../..");
const SCHEMA_FILE = path.join(ROOT, "packages/provider-sdk/src/manifest/manifest.schema.json");

const ADMITTED: readonly BundledDeclaration[] = admittedDeclarations();
/**
 * The fixture's base: the embedded store's declaration with a password field, which the fixture's warning about a
 * connection with no secret names. PostgreSQL's declaration, the base before, left core with its move into its provider
 * package (#3177), and the legacy declarations leave in M18a (PP398), so no SQL reference declaration is committed.
 */
const BASE: BundledDeclaration = (() => {
  const libredb = ADMITTED.find((d) => d.id === "libredb") as BundledDeclaration;
  return { ...libredb, connection: { ...libredb.connection, fields: [...libredb.connection.fields, "password"] } };
})();
const FIXTURE = fixtureEngineDeclaration(BASE);

/** `list` in a fixed shuffled order: every third declaration first, then the rest, both reversed. */
function shuffled<T>(list: readonly T[]): T[] {
  const first = list.filter((_, index) => index % 3 === 0).reverse();
  const rest = list.filter((_, index) => index % 3 !== 0).reverse();
  return [...first, ...rest];
}

describe("each projection of the admitted declarations, built with and without a fixture engine", () => {
  test("the fixture engine's declaration is admitted by the schema's engine declaration and its rules", () => {
    const verdict = compileManifestValidator(readFileSync(SCHEMA_FILE)).validateEngine(FIXTURE);

    expect(verdict.admitted).toBe(true);
  });

  test("the catalog built with the fixture engine holds it, and with it removed is exactly a fresh build from the remaining set and the committed catalog", () => {
    const withFixture = projectCatalog([...ADMITTED, FIXTURE]);
    // Its base's location, the embedded store's.
    expect(withFixture.acmefoo).toEqual({ location: "embedded", connectBudgetMs: 90_000 });
    expect(Object.keys(withFixture).length).toBe(ADMITTED.length + 1);

    const removed = projectCatalog([...ADMITTED, FIXTURE].filter((d) => d.id !== FIXTURE.id));
    expect(removed).toEqual(projectCatalog(ADMITTED));
    expect(Object.hasOwn(removed, FIXTURE.id)).toBe(false);
    expect(renderCatalog(removed) === readFileSync(path.join(ROOT, ENGINE_CATALOG_MODULE), "utf8")).toBe(true);
    expect(Object.keys(removed)).toEqual([...SHIPPED_DATABASE_TYPES]);
  });

  test("the catalog is the same whatever order the declarations are admitted in", () => {
    const set = [...ADMITTED, FIXTURE];
    const built = projectCatalog(set);

    for (const order of [[...set].reverse(), shuffled(set)]) {
      const catalog = projectCatalog(order);
      expect(catalog).toEqual(built);
      expect(Object.keys(catalog)).toEqual(Object.keys(built));
    }
    // Vacuity: the reversal moves declarations, so a projection keyed by admission order would differ. A shuffle of the
    // two left since PostgreSQL's and DuckDB's moves (#3177) may keep their order, so the reversal is the one read here.
    expect([...set].reverse().map((d) => d.id)).not.toEqual(set.map((d) => d.id));
  });

  test("the connection tables built with the fixture engine hold its rows, and with it removed are exactly a fresh build from the remaining set and the committed module", () => {
    const withFixture = projectConnectionTables([...ADMITTED, FIXTURE]);
    const tables = Object.keys(withFixture) as (keyof ConnectionTables)[];

    for (const table of tables) expect(Object.hasOwn(withFixture[table], FIXTURE.id)).toBe(true);
    expect(withFixture.fields.acmefoo).toEqual(BASE.connection.fields);
    expect(withFixture.seedOnly.acmefoo).toBeNull();
    expect(withFixture.refused.acmefoo).toEqual({ schema: FIXTURE.connection.refused[0]?.refusal });
    expect(withFixture.refused.acmefoo.schema).toContain("Acme Foo");
    expect(withFixture.credentialWarnings.acmefoo).toEqual([
      { kind: "no-secret", message: expect.stringContaining("Acme Foo") },
    ]);
    expect(withFixture.readsTrustMaterial.acmefoo).toBe(true);
    expect(withFixture.connectionStringAccepted.acmefoo).toBe(BASE.connection.connectionString.accepted);
    expect(withFixture.dialogOffersUri.acmefoo).toBe(true);

    const removed = projectConnectionTables([...ADMITTED, FIXTURE].filter((d) => d.id !== FIXTURE.id));
    const fresh = projectConnectionTables(ADMITTED);
    expect(removed).toEqual(fresh);
    for (const table of tables) {
      expect(Object.hasOwn(removed[table], FIXTURE.id)).toBe(false);
      expect(Object.keys(removed[table])).toEqual(Object.keys(fresh[table]));
    }
    expect(renderConnectionTables(removed) === readFileSync(path.join(ROOT, ENGINE_CONNECTION_MODULE), "utf8")).toBe(
      true,
    );
    expect(
      renderConnectionFlags(removed) === readFileSync(path.join(ROOT, ENGINE_CONNECTION_FLAGS_MODULE), "utf8"),
    ).toBe(true);
  });

  test("the connection tables are the same whatever order the declarations are admitted in", () => {
    const set = [...ADMITTED, FIXTURE];
    const built = projectConnectionTables(set);
    const tables = Object.keys(built) as (keyof ConnectionTables)[];

    for (const order of [[...set].reverse(), shuffled(set)]) {
      const projected = projectConnectionTables(order);
      expect(projected).toEqual(built);
      for (const table of tables) expect(Object.keys(projected[table])).toEqual(Object.keys(built[table]));
    }
  });

  test("the connection forms built with the fixture engine hold its entry, and with it removed are exactly a fresh build from the remaining set and the committed module", () => {
    const withFixture = projectConnectionForms([...ADMITTED, FIXTURE]);
    const entry = withFixture.acmefoo as ConnectionFormEntry;
    expect(entry.displayName).toBe("Acme Foo");
    expect(entry.dialog).toEqual(BASE.connection.dialog);
    expect(entry.tls).toEqual({ modes: ["verify-system", "verify-full"] });
    expect([entry.hostHint, entry.hostIdentity, entry.import]).toEqual([null, null, null]);
    expect(Object.keys(withFixture)).toHaveLength(ADMITTED.length + 1);
    // Its form composes with Studio's function table, which holds nothing for it, since it names no function.
    expect(composeConnectionForm(FIXTURE.id as BundledEngineId, entry, CONNECTION_FORM_FUNCTIONS, []).label).toBe(
      "Acme Foo",
    );

    const removed = projectConnectionForms([...ADMITTED, FIXTURE].filter((d) => d.id !== FIXTURE.id));
    expect(removed).toEqual(projectConnectionForms(ADMITTED));
    expect(Object.hasOwn(removed, FIXTURE.id)).toBe(false);
    expect(Object.keys(removed)).toEqual([...SHIPPED_DATABASE_TYPES]);
    expect(renderConnectionForms(removed)).toBe(readFileSync(path.join(ROOT, ENGINE_CONNECTION_FORM_MODULE), "utf8"));
  });

  test("the connection forms are the same whatever order the declarations are admitted in", () => {
    const set = [...ADMITTED, FIXTURE];
    const built = projectConnectionForms(set);

    for (const order of [[...set].reverse(), shuffled(set)]) {
      const forms = projectConnectionForms(order);
      expect(forms).toEqual(built);
      expect(Object.keys(forms)).toEqual(Object.keys(built));
    }
  });

  test("the connection strings built with the fixture engine hold its entry, and with it removed are exactly a fresh build from the remaining set and the committed module", () => {
    const withFixture = projectConnectionStrings([...ADMITTED, FIXTURE]);
    const entry = withFixture.acmefoo as ConnectionStringEntry;
    // The fixture names no connection string function, whatever its base names: no committed declaration names one since
    // PostgreSQL's, which named three, moved into its provider package (#3177).
    expect(entry).toEqual({ scheme: null, urlTls: null, paste: null, seedCheck: null });
    expect(Object.keys(withFixture)).toHaveLength(ADMITTED.length + 1);
    // Its connection string composes with Studio's function table, which holds nothing for it.
    expect(composeConnectionString(FIXTURE.id as BundledEngineId, entry, CONNECTION_STRING_FUNCTIONS)).toEqual({
      scheme: null,
      readTls: null,
      paste: null,
      validateSeed: null,
    });

    const removed = projectConnectionStrings([...ADMITTED, FIXTURE].filter((d) => d.id !== FIXTURE.id));
    expect(removed).toEqual(projectConnectionStrings(ADMITTED));
    expect(Object.hasOwn(removed, FIXTURE.id)).toBe(false);
    expect(Object.keys(removed)).toEqual([...SHIPPED_DATABASE_TYPES]);
    expect(renderConnectionStrings(removed)).toBe(
      readFileSync(path.join(ROOT, ENGINE_CONNECTION_STRING_MODULE), "utf8"),
    );
  });

  test("the connection strings are the same whatever order the declarations are admitted in", () => {
    const set = [...ADMITTED, FIXTURE];
    const built = projectConnectionStrings(set);

    for (const order of [[...set].reverse(), shuffled(set)]) {
      const strings = projectConnectionStrings(order);
      expect(strings).toEqual(built);
      expect(Object.keys(strings)).toEqual(Object.keys(built));
    }
  });

  test("the execution UI and the fence aliases built with the fixture engine hold its entries, and with it removed are exactly a fresh build from the remaining set and the committed module", () => {
    const withFixture = projectEditorFacts([...ADMITTED, FIXTURE]);
    expect(withFixture.executionUi.acmefoo).toEqual({
      commitKeyword: "APPLY",
      consentDeadline: FIXTURE.editor.consentDeadline,
    });
    expect(withFixture.fenceAliases.acmefooql).toBe("acmefoo");
    expect(Object.keys(withFixture.executionUi).length).toBe(ADMITTED.length + 1);
    // Its entries are ones no shipped engine has.
    const shipped = projectEditorFacts(ADMITTED);
    expect(Object.values(shipped.executionUi)).not.toContainEqual(withFixture.executionUi.acmefoo);
    expect(Object.keys(withFixture.fenceAliases)).toEqual(["acmefooql", ...Object.keys(shipped.fenceAliases)]);

    const removed = projectEditorFacts([...ADMITTED, FIXTURE].filter((d) => d.id !== FIXTURE.id));
    expect(removed).toEqual(shipped);
    expect(Object.hasOwn(removed.executionUi, FIXTURE.id)).toBe(false);
    expect(Object.values(removed.fenceAliases)).not.toContain(FIXTURE.id);
    expect(Object.keys(removed.executionUi)).toEqual([...SHIPPED_DATABASE_TYPES]);
    expect(renderEditorFacts(removed)).toBe(readFileSync(path.join(ROOT, ENGINE_EDITOR_MODULE), "utf8"));
  });

  test("the execution UI and the fence aliases are the same whatever order the declarations are admitted in", () => {
    const set = [...ADMITTED, FIXTURE];
    const built = projectEditorFacts(set);

    for (const order of [[...set].reverse(), shuffled(set)]) {
      const facts = projectEditorFacts(order);
      expect(facts).toEqual(built);
      expect(Object.keys(facts.executionUi)).toEqual(Object.keys(built.executionUi));
      expect(Object.keys(facts.fenceAliases)).toEqual(Object.keys(built.fenceAliases));
    }
  });

  test("the query dialects, the tab type editors and the editor languages built with the fixture engine are the committed module's, and with it or the only declaration of a dialect, tab type and language removed are exactly a fresh build from the remaining set", () => {
    const committed = readFileSync(path.join(ROOT, ENGINE_QUERY_EDITOR_MODULE), "utf8");
    const shipped = projectQueryEditorFacts(ADMITTED);
    // The fixture states its base's dialect and language, the embedded store's, so it adds no entry: within the
    // closed vocabularies every dialect, tab type and language is already stated, and a differing statement is refused.
    const withFixture = projectQueryEditorFacts([...ADMITTED, FIXTURE]);
    expect(withFixture).toEqual(shipped);
    expect(renderQueryEditorFacts(withFixture)).toBe(committed);

    const removed = projectQueryEditorFacts([...ADMITTED, FIXTURE].filter((d) => d.id !== FIXTURE.id));
    expect(removed).toEqual(shipped);
    expect(renderQueryEditorFacts(removed)).toBe(committed);

    // A planted declaration is the only one of its dialect, tab type and language: with it the build gains exactly its
    // three entries, and removing it gives exactly a fresh build from the remaining set, lacking those and nothing else.
    const only: BundledDeclaration = {
      ...structuredClone(FIXTURE),
      id: "acmeonly",
      editor: {
        ...structuredClone(FIXTURE.editor),
        dialect: {
          name: "acmeonly",
          offersColumnProfiling: false,
          offersCodeGeneration: false,
          offersCountQuery: false,
          offersSqlExport: false,
          historyMask: null,
          generators: null,
        },
        language: { queryLanguage: "json", monacoId: "acmeonly", accent: "border-hue-teal-alt/40", console: false },
      },
    };
    const withOnly = projectQueryEditorFacts([...ADMITTED, FIXTURE, only]);
    const remaining = [...ADMITTED, FIXTURE];
    const withoutOnly = projectQueryEditorFacts([...ADMITTED, FIXTURE, only].filter((d) => d.id !== only.id));
    expect(withoutOnly).toEqual(projectQueryEditorFacts(remaining));
    expect(withoutOnly).toEqual(shipped);
    const without = <Value>(record: Readonly<Record<string, Value>>, key: string): Record<string, Value> =>
      Object.fromEntries(Object.entries(record).filter(([entry]) => entry !== key));
    for (const table of ["queryDialects", "dialectEditors", "editorLanguages"] as const) {
      const withIt: Readonly<Record<string, unknown>> = withOnly[table];
      const withoutIt: Readonly<Record<string, unknown>> = withoutOnly[table];
      expect([table, Object.hasOwn(withIt, "acmeonly")]).toEqual([table, true]);
      expect(without(withIt, "acmeonly")).toEqual({ ...withoutIt });
      expect([table, Object.hasOwn(withoutIt, "acmeonly")]).toEqual([table, false]);
    }
  });

  test("the query dialects, the tab type editors and the editor languages are the same whatever order the declarations are admitted in", () => {
    const set = [...ADMITTED, FIXTURE];
    const built = projectQueryEditorFacts(set);

    for (const order of [[...set].reverse(), shuffled(set)]) {
      const facts = projectQueryEditorFacts(order);
      expect(facts).toEqual(built);
      expect(Object.keys(facts.queryDialects)).toEqual(Object.keys(built.queryDialects));
      expect(Object.keys(facts.dialectEditors)).toEqual(Object.keys(built.dialectEditors));
      expect(Object.keys(facts.editorLanguages)).toEqual(Object.keys(built.editorLanguages));
    }
  });

  test("the SQL text built with the fixture engine holds its entry, and with it removed is exactly a fresh build from the remaining set and the committed module", () => {
    const shipped = projectSqlText(ADMITTED);
    const withFixture = projectSqlText([...ADMITTED, FIXTURE]);
    const entry = withFixture.acmefoo as SqlTextEntry;
    // The fixture names no grammar function, whatever its base names: no committed declaration names one since
    // PostgreSQL's, which named both completion readers, moved into its provider package (#3177).
    expect(entry.completion).toEqual({ formatSegment: null, readQuotedQualifier: null });
    // Its own trailing clause after its base's, so its entry is one no shipped engine has.
    expect(entry.grammar.trailingLimitClauses.at(-1)).toEqual({
      source: String.raw`\s+WITH\s+ACME\s+HINT\s*$`,
      flags: "i",
    });
    expect(Object.values(shipped)).not.toContainEqual(entry);
    expect(Object.keys(withFixture)).toHaveLength(ADMITTED.length + 1);
    // Its row composes with Studio's grammar function table, which holds nothing for it.
    const row = composeSqlGrammar(FIXTURE.id as BundledEngineId, entry, SQL_GRAMMAR_FUNCTIONS);
    expect(row.grammar.trailingLimitClauses.at(-1)?.test("SELECT 1 WITH ACME HINT")).toBe(true);
    expect(row.completion).toEqual({ formatSegment: null, readQuotedQualifier: null });

    const removed = projectSqlText([...ADMITTED, FIXTURE].filter((d) => d.id !== FIXTURE.id));
    expect(removed).toEqual(shipped);
    expect(Object.hasOwn(removed, FIXTURE.id)).toBe(false);
    expect(Object.keys(removed)).toEqual([...SHIPPED_DATABASE_TYPES]);
    expect(renderSqlText(removed)).toBe(readFileSync(path.join(ROOT, ENGINE_SQL_TEXT_MODULE), "utf8"));
    // Nothing is kept on purpose: the grammar composed from the committed module refuses the fixture's id by name.
    expect(() => sqlGrammarFor(FIXTURE.id)).toThrow(unknownTypeSentence(FIXTURE.id));
  });

  test("the SQL text is the same whatever order the declarations are admitted in", () => {
    const set = [...ADMITTED, FIXTURE];
    const built = projectSqlText(set);

    for (const order of [[...set].reverse(), shuffled(set)]) {
      const texts = projectSqlText(order);
      expect(texts).toEqual(built);
      expect(Object.keys(texts)).toEqual(Object.keys(built));
      expect(JSON.stringify(texts)).toBe(JSON.stringify(built));
    }
  });

  test("the SQL writing built with the fixture engine holds its entry, and with it removed is exactly a fresh build from the remaining set and the committed module", () => {
    const shipped = projectSqlWriting(ADMITTED);
    const withFixture = projectSqlWriting([...ADMITTED, FIXTURE]);
    const entry = withFixture.acmefoo as SqlWritingEntry;
    // Its own DDL text type and its own standing-alone name, so its entry is one no shipped engine has.
    expect(entry.export.ddlTypes.text).toBe("ACMETEXT");
    expect(entry.export.standsAlone).toEqual(["acmetext"]);
    expect(Object.values(shipped)).not.toContainEqual(entry);
    expect(Object.keys(withFixture)).toHaveLength(ADMITTED.length + 1);
    // Its shared functions bind by their vocabulary names, with no engine, and its own typed literal is named by its
    // slot's own name, which Studio's SQL writing function table holds for no fixture engine, so composing its row is
    // refused by name there.
    // Its base names no typed literal since PostgreSQL's declaration, which did, moved into its provider package
    // (#3177), so the name is planted on a copy, as the fixture's docblock says a test that needs one does.
    expect(entry.escapeLiteral).toBe("literalStandard");
    const naming = { ...entry, export: { ...entry.export, typedLiteral: "typedLiteral" } };
    expect(() => composeSqlWriting(FIXTURE.id, naming, SQL_WRITING_FUNCTIONS)).toThrow(
      'acmefoo names the function "typedLiteral", which Studio holds no function for.',
    );

    const removed = projectSqlWriting([...ADMITTED, FIXTURE].filter((d) => d.id !== FIXTURE.id));
    expect(removed).toEqual(shipped);
    expect(Object.hasOwn(removed, FIXTURE.id)).toBe(false);
    expect(Object.keys(removed)).toEqual([...SHIPPED_DATABASE_TYPES]);
    expect(renderSqlWriting(removed)).toBe(readFileSync(path.join(ROOT, ENGINE_SQL_WRITING_MODULE), "utf8"));
    // Nothing is kept on purpose: the SQL writing composed from the committed module refuses the fixture's id by name.
    expect(() => sqlWritingFor(FIXTURE.id)).toThrow(unknownTypeSentence(FIXTURE.id));
  });

  test("the SQL writing is the same whatever order the declarations are admitted in", () => {
    const set = [...ADMITTED, FIXTURE];
    const built = projectSqlWriting(set);

    for (const order of [[...set].reverse(), shuffled(set)]) {
      const writings = projectSqlWriting(order);
      expect(writings).toEqual(built);
      expect(Object.keys(writings)).toEqual(Object.keys(built));
      expect(JSON.stringify(writings)).toBe(JSON.stringify(built));
    }
  });

  test("the migration DDL built with the fixture engine holds its entry, and with it removed is exactly a fresh build from the remaining set and the committed module", () => {
    const shipped = projectMigrationDdl(ADMITTED);
    const withFixture = projectMigrationDdl([...ADMITTED, FIXTURE]);
    const entry = withFixture.acmefoo;
    if (entry?.tableDdl !== "refused") throw new Error("the fixture engine's migration DDL writes table DDL");
    // Its own refusal line and reason, so its entry is one no shipped engine has.
    expect(entry.refusal).toBe(`-- Acme Foo: Cannot generate table DDL. ${entry.reasons[0]}`);
    expect(Object.values(shipped)).not.toContainEqual(entry);
    expect(Object.keys(withFixture)).toHaveLength(ADMITTED.length + 1);
    // A refused form names no function, so its row composes with Studio's migration DDL function table, which holds
    // nothing for it.
    expect(composeMigrationDdl(FIXTURE.id as BundledEngineId, entry, MIGRATION_DDL_FUNCTIONS)).toEqual({
      tableDdl: "refused",
      refusal: entry.refusal,
      transactionWrapper: null,
      reasons: [...entry.reasons],
    });

    const removed = projectMigrationDdl([...ADMITTED, FIXTURE].filter((d) => d.id !== FIXTURE.id));
    expect(removed).toEqual(shipped);
    expect(Object.hasOwn(removed, FIXTURE.id)).toBe(false);
    expect(Object.keys(removed)).toEqual([...SHIPPED_DATABASE_TYPES]);
    expect(renderMigrationDdl(removed)).toBe(readFileSync(path.join(ROOT, ENGINE_MIGRATION_DDL_MODULE), "utf8"));
    // Nothing is kept on purpose: the migration DDL composed from the committed module holds no row of the fixture's id.
    expect(Object.hasOwn(MIGRATION_DDL, FIXTURE.id)).toBe(false);
  });

  test("the migration DDL is the same whatever order the declarations are admitted in", () => {
    const set = [...ADMITTED, FIXTURE];
    const built = projectMigrationDdl(set);

    for (const order of [[...set].reverse(), shuffled(set)]) {
      const ddls = projectMigrationDdl(order);
      expect(ddls).toEqual(built);
      expect(Object.keys(ddls)).toEqual(Object.keys(built));
      expect(JSON.stringify(ddls)).toBe(JSON.stringify(built));
    }
  });

  test("the legacy module index built with the fixture engine holds its modules, and with it removed is exactly a fresh build from the remaining set and the committed modules", () => {
    const files = providerFiles(ROOT);
    // The fixture's modules, planted in the file listing only: the index reads paths, never a file's text.
    const planted = [
      "src/lib/db/providers/sql/acmefoo/engine-facets.ts",
      "src/lib/db/providers/sql/acmefoo/migration-ddl.ts",
    ];
    // The fixture as an engine naming a migration DDL function of its own, so it adds a row there too: its written
    // entry is the one PostgreSQL's provider package serves, since no committed declaration's base of the fixture writes
    // table DDL once PostgreSQL's moved into its package (#3177).
    const written = publishedClientCatalog().engines.find(({ id }) => id === "postgres")?.client.migrationDdl;
    if (written === undefined || written === null || written.tableDdl !== "written") {
      throw new Error("the published catalog serves no written PostgreSQL migration DDL");
    }
    const fixture: BundledDeclaration = {
      ...FIXTURE,
      migrationDdl: { ...written, dropTable: "dropTable" },
    };
    const shipped = projectLegacyModules(ADMITTED, files);
    const withFixture = projectLegacyModules([...ADMITTED, fixture], [...files, ...planted]);

    expect(withFixture.engineFacets.find(({ id }) => id === "acmefoo")).toEqual({
      id: "acmefoo",
      path: planted[0],
      specifier: "@/lib/db/providers/sql/acmefoo/engine-facets",
      exportName: "ACMEFOO_ENGINE_FACETS",
    });
    expect(withFixture.engineFacets).toHaveLength(ADMITTED.length + 1);
    expect(withFixture.migrationDdl.dropTable.find(({ id }) => id === "acmefoo")?.exportName).toBe(
      "ACMEFOO_DROP_TABLE",
    );
    expect(renderLegacyEngineFacets(withFixture)).toContain("acmefoo: ACMEFOO_ENGINE_FACETS,");
    expect(renderLegacyMigrationDdl(withFixture)).toContain("acmefoo: ACMEFOO_DROP_TABLE,");

    const removed = projectLegacyModules(
      [...ADMITTED, fixture].filter((d) => d.id !== FIXTURE.id),
      [...files, ...planted].filter((file) => !planted.includes(file)),
    );
    expect(removed).toEqual(shipped);
    expect(renderLegacyEngineFacets(removed)).toBe(readFileSync(path.join(ROOT, LEGACY_ENGINE_FACETS_MODULE), "utf8"));
    expect(renderLegacyMigrationDdl(removed)).toBe(readFileSync(path.join(ROOT, LEGACY_MIGRATION_DDL_MODULE), "utf8"));
  });

  test("the legacy module index is the same whatever order the declarations and the provider files are given in", () => {
    const files = providerFiles(ROOT);
    const built = projectLegacyModules(ADMITTED, files);

    for (const [declarations, listing] of [
      [[...ADMITTED].reverse(), [...files].reverse()],
      [shuffled(ADMITTED), shuffled(files)],
    ] as const) {
      const index = projectLegacyModules(declarations, listing);
      expect(index).toEqual(built);
      expect(JSON.stringify(index)).toBe(JSON.stringify(built));
      expect(renderLegacyEngineFacets(index)).toBe(renderLegacyEngineFacets(built));
      expect(renderLegacyMigrationDdl(index)).toBe(renderLegacyMigrationDdl(built));
    }
  });

  test("the legacy provider index built with the fixture engine holds its entry module, and with it removed is exactly a fresh build from the remaining set and the committed module", () => {
    const files = providerFiles(ROOT);
    // The fixture's entry module, planted in the file listing only: the index reads paths, never a file's text.
    const entry = "src/lib/db/providers/sql/acmefoo.ts";
    const shipped = projectLegacyProviders(ADMITTED, files);
    const withFixture = projectLegacyProviders([...ADMITTED, FIXTURE], [...files, entry]);

    expect(withFixture.find(({ id }) => id === "acmefoo")).toEqual({
      id: "acmefoo",
      path: entry,
      specifier: "@/lib/db/providers/sql/acmefoo",
      exportName: "ACMEFOO_LEGACY_PROVIDER",
    });
    expect(withFixture).toHaveLength(ADMITTED.length + 1);
    expect(renderLegacyProviders(withFixture)).toContain(
      '  acmefoo: () => import("@/lib/db/providers/sql/acmefoo").then((loaded) => loaded.ACMEFOO_LEGACY_PROVIDER),',
    );

    const removed = projectLegacyProviders(
      [...ADMITTED, FIXTURE].filter((d) => d.id !== FIXTURE.id),
      [...files, entry].filter((file) => file !== entry),
    );
    expect(removed).toEqual(shipped);
    expect(renderLegacyProviders(removed)).toBe(readFileSync(path.join(ROOT, LEGACY_PROVIDERS_MODULE), "utf8"));
  });

  test("the legacy provider index is the same whatever order the declarations and the provider files are given in", () => {
    const files = providerFiles(ROOT);
    const built = projectLegacyProviders(ADMITTED, files);

    for (const [declarations, listing] of [
      [[...ADMITTED].reverse(), [...files].reverse()],
      [shuffled(ADMITTED), shuffled(files)],
    ] as const) {
      const rows = projectLegacyProviders(declarations, listing);
      expect(rows).toEqual(built);
      expect(renderLegacyProviders(rows)).toBe(renderLegacyProviders(built));
    }
  });

  test("the legacy agent overlay index built with the fixture engine holds its leg and client row, and with it removed is exactly a fresh build from the remaining set and the committed modules", () => {
    const files = agentLanguageFiles(ROOT);
    // The fixture's agent leg, planted in the file listing only: the index reads paths, never a file's text. Its
    // overlay is its base's, the embedded store's, copied by the fixture declaration.
    const leg = "src/lib/agent/languages/libredbkv/engines/acmefoo.ts";
    const shipped = projectLegacyAgentOverlays(ADMITTED, files);
    const withFixture = projectLegacyAgentOverlays([...ADMITTED, FIXTURE], [...files, leg]);

    expect(withFixture.server.find(({ id }) => id === "acmefoo")).toEqual({
      id: "acmefoo",
      path: leg,
      specifier: "@/lib/agent/languages/libredbkv/engines/acmefoo",
      exportName: "ACMEFOO_SERVER_OVERLAY",
    });
    const libredb = shipped.client.find(({ id }) => id === "libredb");
    if (libredb === undefined) throw new Error("the agent overlay index holds no libredb row");
    expect(withFixture.client.find(({ id }) => id === "acmefoo")).toEqual({ ...libredb, id: "acmefoo" });
    expect(withFixture.server).toHaveLength(shipped.server.length + 1);
    expect(renderLegacyServerOverlays(withFixture)).toContain("acmefoo: Object.freeze({ ...ACMEFOO_SERVER_OVERLAY }),");

    const removed = projectLegacyAgentOverlays(
      [...ADMITTED, FIXTURE].filter((d) => d.id !== FIXTURE.id),
      [...files, leg].filter((file) => file !== leg),
    );
    expect(removed).toEqual(shipped);
    expect(renderLegacyServerOverlays(removed)).toBe(
      readFileSync(path.join(ROOT, LEGACY_SERVER_OVERLAYS_MODULE), "utf8"),
    );
    expect(renderLegacyClientOverlays(removed)).toBe(
      readFileSync(path.join(ROOT, LEGACY_CLIENT_OVERLAYS_MODULE), "utf8"),
    );
  });

  test("the legacy agent overlay index is the same whatever order the declarations and the agent files are given in", () => {
    const files = agentLanguageFiles(ROOT);
    const built = projectLegacyAgentOverlays(ADMITTED, files);

    for (const [declarations, listing] of [
      [[...ADMITTED].reverse(), [...files].reverse()],
      [shuffled(ADMITTED), shuffled(files)],
    ] as const) {
      const index = projectLegacyAgentOverlays(declarations, listing);
      expect(index).toEqual(built);
      expect(JSON.stringify(index)).toBe(JSON.stringify(built));
      expect(renderLegacyServerOverlays(index)).toBe(renderLegacyServerOverlays(built));
      expect(renderLegacyClientOverlays(index)).toBe(renderLegacyClientOverlays(built));
    }
  });

  test("the SQL generator forms built with the fixture engine hold its entry, and with it removed are exactly a fresh build from the remaining set and the committed module", () => {
    const shipped = projectSqlGenerators(ADMITTED);
    const withFixture = projectSqlGenerators([...ADMITTED, FIXTURE]);
    const entry = withFixture.acmefoo;
    if (entry === null || entry === undefined) throw new Error("the fixture engine states no SQL generator forms");
    // Its own count expression with only its quoting named, so its entry is one no shipped engine has.
    expect(entry).toEqual({
      quote: "generatorQuote",
      table: null,
      select: null,
      selectList: null,
      countExpression: "COUNT_BIG(*)",
    });
    expect(Object.values(shipped)).not.toContainEqual(entry);
    expect(Object.keys(withFixture)).toHaveLength(ADMITTED.length + 1);
    // Its quoting is named by its slot's name, which Studio's SQL generator function table holds for no fixture engine,
    // so composing its row is refused by name: the answer a package's declaration gets until a package fills a slot.
    expect(() => composeSqlEngineGenerators(FIXTURE.id as DatabaseType, entry, SQL_GENERATOR_FUNCTIONS)).toThrow(
      'acmefoo names the function "generatorQuote", which Studio holds no function for.',
    );

    const removed = projectSqlGenerators([...ADMITTED, FIXTURE].filter((d) => d.id !== FIXTURE.id));
    expect(removed).toEqual(shipped);
    expect(Object.hasOwn(removed, FIXTURE.id)).toBe(false);
    expect(Object.keys(removed)).toEqual([...SHIPPED_DATABASE_TYPES]);
    expect(renderSqlGenerators(removed)).toBe(readFileSync(path.join(ROOT, ENGINE_SQL_GENERATORS_MODULE), "utf8"));
    // Nothing is kept on purpose: the catalog composed from the committed modules serves no engine of the fixture's id,
    // so it is refused by name before any form is read, and its stated forms are refused where they would be read.
    expect(() => servedEngine(bundledClientCatalog(), FIXTURE.id)).toThrow(unknownTypeSentence(FIXTURE.id));
    expect(() =>
      sqlFormsOf({ id: FIXTURE.id, client: { sqlGenerators: entry, editor: { queryDialect: null, dialect: null } } }),
    ).toThrow(GeneratorRefusedError);
  });

  test("the SQL generator forms are the same whatever order the declarations are admitted in", () => {
    const set = [...ADMITTED, FIXTURE];
    const built = projectSqlGenerators(set);

    for (const order of [[...set].reverse(), shuffled(set)]) {
      const forms = projectSqlGenerators(order);
      expect(forms).toEqual(built);
      expect(Object.keys(forms)).toEqual(Object.keys(built));
      expect(JSON.stringify(forms)).toBe(JSON.stringify(built));
    }
  });

  test("the claim requests built with the fixture engine hold its entry, and with it removed are exactly a fresh build from the remaining set and the committed module", () => {
    const shipped = projectClaimRequests(ADMITTED);
    const withFixture = projectClaimRequests([...ADMITTED, FIXTURE]);
    // The fixture states its base's requests, so its entry is its base's under its own id.
    expect(withFixture.acmefoo).toEqual({
      policy: BASE.policy,
      mcp: BASE.mcp,
      connection: {
        sshTunnel: BASE.connection.sshTunnel,
        hostPathFields: BASE.connection.hostPathFields,
        opensLocalFile: BASE.connection.opensLocalFile,
        serverLevelWithoutDatabase: BASE.connection.serverLevelWithoutDatabase,
        agentCredential: BASE.connection.agentCredential,
      },
      facets: { agentReadings: BASE.facets.agentReadings },
      agent: { statementLanguage: BASE.agent.statementLanguage, catalogReadCommandShaped: false },
    });
    expect(Object.keys(withFixture)).toHaveLength(ADMITTED.length + 1);

    const removed = projectClaimRequests([...ADMITTED, FIXTURE].filter((d) => d.id !== FIXTURE.id));
    expect(removed).toEqual(shipped);
    expect(Object.hasOwn(removed, FIXTURE.id)).toBe(false);
    expect(Object.keys(removed)).toEqual([...SHIPPED_DATABASE_TYPES]);
    expect(renderClaimRequests(removed)).toBe(readFileSync(path.join(ROOT, ENGINE_CLAIMS_MODULE), "utf8"));
  });

  test("the claim requests are the same whatever order the declarations are admitted in", () => {
    const set = [...ADMITTED, FIXTURE];
    const built = projectClaimRequests(set);

    for (const order of [[...set].reverse(), shuffled(set)]) {
      const requests = projectClaimRequests(order);
      expect(requests).toEqual(built);
      expect(Object.keys(requests)).toEqual(Object.keys(built));
      expect(JSON.stringify(requests)).toBe(JSON.stringify(built));
    }
  });

  test("the statement language data built with the fixture engine hold its entry, and with it removed are exactly a fresh build from the remaining set and the committed module", () => {
    const shipped = projectStatementLanguageData(ADMITTED);
    const withFixture = projectStatementLanguageData([...ADMITTED, FIXTURE]);
    expect(Object.hasOwn(withFixture, FIXTURE.id)).toBe(true);
    expect(withFixture[FIXTURE.id]).toEqual(FIXTURE.statementLanguageData);
    expect(Object.keys(withFixture)).toHaveLength(ADMITTED.length + 1);

    const removed = projectStatementLanguageData([...ADMITTED, FIXTURE].filter((d) => d.id !== FIXTURE.id));
    expect(removed).toEqual(shipped);
    expect(Object.hasOwn(removed, FIXTURE.id)).toBe(false);
    expect(Object.keys(removed)).toEqual([...SHIPPED_DATABASE_TYPES]);
    expect(renderStatementLanguageData(removed)).toBe(
      readFileSync(path.join(ROOT, ENGINE_STATEMENT_LANGUAGE_MODULE), "utf8"),
    );
    // The same answer whatever order the declarations are admitted in.
    for (const order of [[...ADMITTED, FIXTURE].reverse(), shuffled([...ADMITTED, FIXTURE])]) {
      expect(JSON.stringify(projectStatementLanguageData(order))).toBe(JSON.stringify(withFixture));
    }
  });

  test("the grants built with the fixture engine read each of its claims at the restrictive value, and with it removed are exactly a fresh build from the remaining set", () => {
    // Each engine is granted against its legacy row of the grant register, or none for the fixture, with the SQL text
    // and language data requests its declaration states, as the server catalog's composer makes a package's.
    const legacyRows = legacyGrantRows(readGrantRegister(SHIPPED_DATABASE_TYPES), SHIPPED_DATABASE_TYPES);
    const grantsOf = (set: readonly BundledDeclaration[]) => {
      const requests = projectClaimRequests(set);
      const declared = new Map(set.map((declaration) => [declaration.id, declaration]));
      return Object.fromEntries(
        Object.entries(requests).map(([id, requested]) => [
          id,
          grantEngineClaims(
            id,
            requested,
            declaredSqlTextRequest(declared.get(id) as BundledDeclaration),
            declaredLanguageDataRequest(declared.get(id) as BundledDeclaration),
            { declaredFields: [] },
            Object.hasOwn(legacyRows, id) ? legacyRows[id] : null,
            { stated: false, shipped: true },
          ),
        ]),
      );
    };
    const shipped = grantsOf(ADMITTED);
    const withFixture = grantsOf([...ADMITTED, FIXTURE]);
    const fixtureRow = withFixture[FIXTURE.id];

    // Its base's requests, the embedded store's, which the grant register holds no row of under the fixture's id: a
    // tunnel refused by its own sentence, a single-writer file, no server level and its own statement language.
    expect(FIXTURE.policy).toEqual(BASE.policy);
    expect(FIXTURE.mcp).toEqual(BASE.mcp);
    expect(FIXTURE.connection.seedOnly).toBeNull();
    const tunnel = FIXTURE.connection.sshTunnel;
    if (tunnel.offered) throw new Error("the fixture's base offers a tunnel");
    expect(FIXTURE.connection.serverLevelWithoutDatabase).toBe(false);
    expect(FIXTURE.agent.statementLanguage).toBe("libredbkv");
    expect(FIXTURE.facets.agentReadings.length).toBeGreaterThan(0);
    expect(fixtureRow).toEqual({
      writeReach: "open",
      readsFileAccessPosture: true,
      deniedFileAccessRefusal: UNGRANTED_DENIED_FILE_ACCESS_SENTENCE,
      singleWriterFile: false,
      readRootsRequired: true,
      agentCredentialForm: "none",
      maskingExemptColumns: null,
      exposable: false,
      statementRead: false,
      metadataReadChangesState: true,
      agentCredentialRequired: true,
      readOnlyEnforced: false,
      ungrantedRefusals:
        "Studio opens no connection of this engine because its request for how many handles one file may hold is not the one Studio granted, and a second read-write handle on one file can lose committed rows",
      opensLocalFile: true,
      hostPathFields: [],
      serverLevelAtAdmission: true,
      serverLevelAtCatalogChoice: false,
      sshTunnel: tunnel.refusal,
      agentCredential: null,
      connectionFieldClasses: [],
      statementLanguage: null,
      agentReadings: [],
      ownWords: "code-only",
      servesOneSession: null,
      agentExecution: false,
      requestsStatementLanguage: true,
      catalogReadCommandShaped: false,
      redaction: { kind: "none" },
      readsSqlText: true,
      confirmExemptForms: [],
      decidesAlone: false,
      reviewedGrammar: false,
      reviewedLanguage: false,
    });
    // Every shipped engine's declared grammar is the one its row reviewed.
    expect(SHIPPED_DATABASE_TYPES.filter((id) => !shipped[id]?.reviewedGrammar)).toEqual([]);

    const removed = grantsOf([...ADMITTED, FIXTURE].filter((d) => d.id !== FIXTURE.id));
    expect(removed).toEqual(shipped);
    expect(Object.hasOwn(removed, FIXTURE.id)).toBe(false);
    expect(Object.keys(removed)).toEqual([...SHIPPED_DATABASE_TYPES]);
  });

  test("a stored connection of an engine the catalog no longer holds is kept and shown as Unavailable", () => {
    // The embedded store's, a bundled engine: PostgreSQL, which stood here, is served from its provider package (#3177).
    const libredb: DatabaseConnection = {
      id: "store",
      name: "Orders",
      type: "libredb",
      createdAt: new Date("2026-11-24T10:00:00.000Z"),
    };
    const removed = { ...libredb, id: "acme", name: "Acme Store", type: FIXTURE.id } as unknown as DatabaseConnection;
    const list = [libredb, removed];

    expect(SHIPPED_DATABASE_TYPES as readonly string[]).not.toContain(FIXTURE.id);
    expect(shownConnection(bundledClientCatalog(), list, removed.id, removed.id)).toBe(removed);
    expect(defaultConnection(bundledClientCatalog(), list, removed.id)).toBe(libredb);
    expect(savedConnectionNotice(bundledClientCatalog(), list, removed.id)).toEqual({
      title: "Connection unavailable",
      description: `Acme Store: ${unknownTypeSentence("acmefoo")}`,
    });
  });
});
