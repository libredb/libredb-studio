/**
 * The server's engine catalog (src/lib/db/server-catalog.ts) and its composition (src/lib/db/server-catalog-compose.ts):
 * one engine record for every engine, the legacy adapter's records of Studio's bundled engines beside the records of
 * the admitted provider packages' engines, composed once at boot, read through one accessor keyed by one Map, with the
 * set rules over the whole set refusing every admitted claimant whatever the order.
 *
 * Every package here is built in memory (tests/helpers/package-catalog.ts): no file is written and nothing is imported,
 * so each case installs a catalog of its own and forgets it after.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { type GrantRegister, parseGrantRegister, type RegisterGrants, type RegisterRow } from "@libredb/grant-register";
import { DEFAULT_STATEMENT_LANGUAGE } from "@/lib/agent/languages/client";
import { MODULE_MCP_TOOLS } from "@/lib/agent/languages/mcp";
import {
  type EngineGrants,
  STUDIO_GRANT_REGISTER,
  UNGRANTED_DENIED_FILE_ACCESS_SENTENCE,
  UNGRANTED_SINGLE_WRITER_FILE_SENTENCE,
  UNGRANTED_SSH_TUNNEL_SENTENCE,
  UNGRANTED_STATE_DIRECTORY_SENTENCE,
} from "@/lib/db/claim-grants";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { connectionFieldRefusal } from "@/lib/db/connection-field-rules";
import { CONNECTION_FORM } from "@/lib/db/connection-form";
import { CONNECTION_STRING_PASTES, ENGINE_URI_SCHEMES } from "@/lib/db/connection-string";
import { ENGINE_FACETS } from "@/lib/db/engine-facets";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { BUNDLED_FENCE_ALIASES } from "@/lib/db/engine-catalog/editor.generated";
import { QUERY_LANGUAGE_TAB_TYPES } from "@/lib/db/engine-catalog/projection";
import { HELD_EDITOR_LANGUAGES } from "@/lib/db/held-editor-languages";
import {
  BUNDLED_DIALECT_EDITORS,
  BUNDLED_EDITOR_LANGUAGES,
  BUNDLED_QUERY_DIALECTS,
} from "@/lib/db/engine-catalog/query-editor.generated";
import { BUNDLED_SQL_TEXT } from "@/lib/db/engine-catalog/sql-text.generated";
import { BUNDLED_STATEMENT_LANGUAGE_DATA } from "@/lib/db/engine-catalog/statement-language.generated";
import { grammarSha256 } from "@/lib/db/grammar-digest";
import {
  DatabaseConfigError,
  PackageEngineUnsupportedError,
  ProviderUnavailableError,
  UnknownProviderError,
} from "@/lib/db/errors";
import {
  beginServerCatalogBoot,
  endServerCatalogBootUnfinished,
  type EngineConnection,
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
  legacyConnection,
  legacyProviderEngine,
  legacyProviderType,
  offersLegacyProvider,
  serverCatalogBooting,
  serverCatalogBootUnfinished,
  serverCatalogInstalled,
  servedEngineRecord,
  servedEngineRefusal,
  servedEngines,
  servedPackage,
  serverEngine,
  declaredSessionModel,
  unavailableEngines,
} from "@/lib/db/server-catalog";
import {
  type AdmittedForCatalog,
  catalogConflicts,
  composeServerCatalog,
  declaredSqlTextRequest,
  loosenedClaims,
  moduleMcpToolConflicts,
  type RefusedForCatalog,
} from "@/lib/db/server-catalog-compose";
import { languageDataSha256 } from "@/lib/db/language-digest";
import { logger } from "@/lib/logger";
import { assertDatabaseType, isDatabaseType, typeIdRefusal, typeIdRow } from "@/lib/db/type-id";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import { catalogConflictRefusal } from "@/lib/provider-host/provider-refusals";
import type { DatabaseConnection, DatabaseType } from "@/lib/types";
import type {
  ConsoleData,
  EditorCompletion,
  EditorTokenizer,
  EngineDeclaration,
  GrammarFacts,
  StatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import {
  codeStatementLanguageRow,
  consoleTextByteLimit,
  engineStatementLanguageRow,
} from "@/lib/db/destructive-commands";
import { rowRefusal, rowTextByteLimit, rowTypedAsk } from "@/lib/db/statement-language-row";
import { READ_QUERY_FORMS } from "@/lib/sql/read-query-forms";
import { MONACO_OWN_LANGUAGES } from "@/lib/editor/monaco-languages.generated";
import { readingOfEngine, readingOfRecord, statementAsks, unreadableRun } from "@/lib/sql/dangerous-query";
import { servedEngine } from "@/lib/catalog/client-catalog";
import { recordCapabilities } from "@/lib/db/client-capabilities";
import { bundledClientCatalog } from "../../../helpers/bundled-client-catalog";
import { CONSOLE_ROUTE_DATA } from "../../../helpers/console-route-engine";
import { grammarFromFacts } from "@/lib/db/sql-grammar";
import { SHARED_SQL_WRITING_FUNCTIONS } from "@libredb/provider-sdk/sql";
import { BUNDLED_SQL_WRITING } from "@/lib/db/engine-catalog/sql-writing.generated";
import { sqlWritingFor } from "@/lib/db/sql-writing";
import type { SqlWritingSpec } from "@/lib/db/sql-writing/types";
import ts from "typescript";
import {
  admittedFor,
  admittedManifest,
  ACME_LANGUAGE_DATA,
  declaredLanguageSha256,
  type EditableEngine,
  type EditableManifest,
  generatedDigest,
  hostPathGrants,
  packageRow,
  PLANTED_HOST_PATH_FIELDS,
  PLANTED_TEXT_DIALOG,
  plantedPresentation,
  presenting,
  rawManifest,
  VALIDATOR,
  withFieldRules,
  withLegacyProviderOffers,
  withLoosestClaims,
  withDeclaredFields,
  withDeclaredRelative,
  withHostPaging,
  PLANTED_HOST_ENDPOINT_SCHEMES,
  withHostEndpoint,
  withHostPathFields,
  withReadQueryForms,
  withSchemaRefresh,
  withStateDirectory,
  withPlan,
  providerMarkerPlanFormat,
  withStatementLanguageData,
  withUrlForm,
} from "../../../helpers/package-catalog";
import { acmereadData, acmereadReadingData } from "../../../helpers/declared-agent-language";
import { heldDialect } from "../../../helpers/package-engine-capabilities";
import { AGENT_LANGUAGE_COPY, agentRailOfRecords } from "../../../helpers/bundled-agent-registry";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { BUNDLED_DECLARED_FIELDS } from "@/lib/db/engine-catalog/connection.generated";
import { legacyEngineIds, shippedEngines } from "../../../helpers/shipped-engines";
import {
  PLANTED_COMPLETION_MODEL,
  statementCompletion,
  statementTokenizer,
} from "../../../helpers/planted-completions";

const ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..");
/** The SDK's tokenizer fixture: a command language's tokenizer stated as data. */
const TOKENIZER_FIXTURE_FILE = path.join(ROOT, "packages/provider-sdk/tests/fixtures/tokenizer/command-words.json");

/** Every member of an engine record, legacy or package. */
const RECORD_KEYS = [
  "catalog",
  "client",
  "connection",
  "displayName",
  "explainReading",
  "fieldRules",
  "grants",
  "id",
  "implicitCommit",
  "maintenance",
  "offers",
  "paging",
  "presentation",
  "readQueryForms",
  "relatives",
  "schemaRefreshPattern",
  "source",
  "sqlStatements",
  "sqlText",
  "sqlWriting",
  "stateDirectory",
  "statementGrammar",
  "statementLanguageData",
  "statementLanguageRow",
];

/** Every offer of an engine record. */
const OFFER_KEYS = [
  "catalog",
  "columnProfile",
  "connectionDeclarations",
  "database",
  "editorStatements",
  "executionProfiles",
  "explain",
  "hostFiles",
  "keyScan",
  "legacyProvider",
  "objectEdit",
  "readOnlyStatements",
  "sshTunnel",
  "testCautions",
  "unboundedPage",
];

/** The ids of Studio's committed declarations, read from their files. */
function declaredIds(): string[] {
  return readdirSync(path.join(ROOT, "src/lib/db/engine-declarations"))
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -".json".length))
    .sort();
}

/** The root package.json's version, read from the file. */
function rootVersion(): string {
  return (JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { version: string }).version;
}

/** The names `module` (repository-relative) imports by value from `specifier`, read with the TypeScript compiler. */
function valueNamesImported(module: string, specifier: string): string[] {
  const file = path.join(ROOT, module);
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const names: string[] = [];
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (statement.moduleSpecifier.text !== specifier) continue;
    const clause = statement.importClause;
    if (clause === undefined || clause.isTypeOnly) continue;
    const bindings = clause.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) throw new Error(`${module} imports ${specifier} whole`);
    for (const element of bindings.elements) if (!element.isTypeOnly) names.push(element.name.text);
  }
  return names.sort();
}

afterEach(() => {
  forgetServerCatalog();
});

/** The sentence a field rule naming a check answers for a field holding a value. */
const unboundCheck = (field: string): string =>
  `This LibreDB Studio cannot run the check the provider package declares for the field ${field}, so it does not send this connection.`;

/** A connection of type `type` with `fields`. */
function connectionOf(type: string, fields: Record<string, unknown>): DatabaseConnection {
  return { id: randomUUID(), name: "c", type, ...fields } as unknown as DatabaseConnection;
}

/** The error `run` throws. */
function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("nothing was thrown");
}

/** The record `serverEngine` answers for `id`, which must be served. */
function servedRecord(id: string): EngineRecord {
  const answer = serverEngine(id);
  if (answer.kind !== "served") throw new Error(`answered ${answer.kind}`);
  return answer.engine;
}

describe("the accessor", () => {
  test("an admitted engine is a known type to the server and its connection fields come from its declaration", () => {
    const manifest = admittedManifest("acmeserved", withFieldRules);
    const pkg = admittedFor("acme-served", manifest);
    installServerCatalog(composeServerCatalog([pkg], [], STUDIO_GRANT_REGISTER));

    const engine = servedRecord("acmeserved");
    expect<string>(engine.id).toBe("acmeserved");
    expect([engine.source.name, engine.source.version]).toEqual(["acme-served", "1.0.0"]);
    expect(servedPackage(engine)).toMatchObject({ name: "acme-served", version: "1.0.0", directory: pkg.directory });
    expect(servedPackage(engine).manifest).toBe(manifest);
    expect(servedPackage(engine).record).toBe(pkg.record);
    expect(engine.catalog).toEqual({ location: "external", connectBudgetMs: null });
    expect(engine.connection.fields).toEqual(["host", "port", "user", "password", "database"]);
    // The field rules are the declaration's, in its field order, each pattern compiled once.
    expect(engine.fieldRules.connectionFields).toEqual(["host", "user", "password", "database"]);
    expect(engine.fieldRules.fieldShownWhen).toEqual({ database: { field: "user", equals: "reader" } });
    expect(engine.fieldRules.fieldDefaults).toEqual({ user: "reader" });
    const rules = engine.fieldRules;
    const refuse = (fields: Record<string, unknown>) =>
      connectionFieldRefusal(rules, connectionOf("acmeserved", fields));
    expect(refuse({ database: "d" })).toBe("Enter the host. Nothing was sent.");
    expect(refuse({ host: "Bad Host", database: "d" })).toBe("Host is letters, digits, dots and hyphens.");
    expect(refuse({ host: "db.local", user: "ab" })).toBe("User is 3 to 16 characters.");
    expect(refuse({ host: "db.local" })).toBe("Enter the database. Nothing was sent.");
    // A user other than reader hides the database, so its rule is not read.
    expect(refuse({ host: "db.local", user: "writer" })).toBeUndefined();
    expect(refuse({ host: "db.local", user: "reader", database: "d" })).toBeUndefined();
    // The engine's record offers no legacy provider: the factory's legacy entry points refuse it by name.
    const open = thrown(() => legacyProviderEngine("acmeserved"));
    expect(open).toBeInstanceOf(PackageEngineUnsupportedError);
    expect((open as Error).message).toBe(
      "LibreDB Studio's provider factory builds no provider for an engine of a provider package; that engine's session opens through its package, and this caller does not serve one.",
    );
    expect((open as PackageEngineUnsupportedError).code).toBe("PACKAGE_ENGINE_UNSUPPORTED");
    expect((open as PackageEngineUnsupportedError).typeId).toBe("acmeserved");
    expect(open).not.toBeInstanceOf(DatabaseConfigError);
  });

  test("the library's DatabaseType guard is unchanged", () => {
    installServerCatalog(
      composeServerCatalog([admittedFor("acme-guard", admittedManifest("acmeguard"))], [], STUDIO_GRANT_REGISTER),
    );
    expect(isDatabaseType("acmeguard")).toBe(false);
    expect(typeIdRefusal("acmeguard")).toEqual({
      reason: "unknown",
      typeId: "acmeguard",
      sentence: 'No provider for the connection type "acmeguard" is installed in this LibreDB Studio.',
    });
    expect(() => assertDatabaseType("acmeguard")).toThrow(UnknownProviderError);
    forgetServerCatalog();

    // With nothing installed, the server-side check answers every value that is no type id exactly as the guard does.
    for (const value of [undefined, null, "", 7, ["postgres"], "acmenone", "Postgres", " postgres"]) {
      const expected = thrown(() => assertDatabaseType(value)) as UnknownProviderError;
      const actual = thrown(() => legacyProviderEngine(value)) as UnknownProviderError;
      expect(actual).toBeInstanceOf(UnknownProviderError);
      expect([actual.name, actual.message, actual.code, actual.reason, actual.typeId]).toEqual([
        expected.name,
        expected.message,
        expected.code,
        expected.reason,
        expected.typeId,
      ]);
    }
    for (const id of SHIPPED_DATABASE_TYPES) {
      expect(servedRecord(id).id as string).toBe(id);
      expect(legacyProviderEngine(id)).toBe(servedRecord(id));
    }
  });

  test("a refused package's engine is unavailable naming every code that refused it, and a bundled id stays bundled", () => {
    const bundled = SHIPPED_DATABASE_TYPES[0] as string;
    const refused: RefusedForCatalog[] = [
      { name: "acme-two", version: "2.0.0", engines: ["acmegone", "acmelost"], code: "PROVIDER_LOAD_FAILED" },
      { name: "acme-one", version: "1.0.0", engines: ["acmegone", bundled], code: "PROVIDER_DIGEST_MISMATCH" },
      { name: "acme-three", version: "1.0.0", engines: ["acmegone"], code: "PROVIDER_LOAD_FAILED" },
    ];
    installServerCatalog(composeServerCatalog([], refused, STUDIO_GRANT_REGISTER));

    expect<unknown>(serverEngine("acmegone")).toEqual({
      kind: "unavailable",
      id: "acmegone",
      codes: ["PROVIDER_DIGEST_MISMATCH", "PROVIDER_LOAD_FAILED"],
    });
    expect<unknown>(serverEngine("acmelost")).toEqual({
      kind: "unavailable",
      id: "acmelost",
      codes: ["PROVIDER_LOAD_FAILED"],
    });
    expect(servedRecord(bundled).source.package).toBeNull();
    expect<unknown>(serverEngine("acmeunnamed")).toEqual({ kind: "refused", refusal: typeIdRefusal("acmeunnamed") });

    const error = thrown(() => legacyProviderEngine("acmegone")) as ProviderUnavailableError;
    expect(error).toBeInstanceOf(ProviderUnavailableError);
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect([error.code, error.typeId, error.codes]).toEqual([
      "PROVIDER_UNAVAILABLE",
      "acmegone",
      ["PROVIDER_DIGEST_MISMATCH", "PROVIDER_LOAD_FAILED"],
    ]);
    expect(error.message).toBe(
      'The connection type "acmegone" is served by a provider package this LibreDB Studio refused when it started (PROVIDER_DIGEST_MISMATCH, PROVIDER_LOAD_FAILED), so no provider can open it; the server\'s log names the package and why.',
    );
    // Never the package's name or version: a user who is not the operator learns neither.
    expect(error.message).not.toContain("acme-");
  });

  test("a type a client sends that is an Object.prototype key is unknown, never an inherited member", () => {
    installServerCatalog(
      composeServerCatalog(
        [admittedFor("acme-proto", admittedManifest("acmeproto"))],
        [{ name: "acme-gone", version: "1.0.0", engines: ["acmegoneproto"], code: "PROVIDER_LOAD_FAILED" }],
        STUDIO_GRANT_REGISTER,
      ),
    );
    for (const key of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
      expect<unknown>(serverEngine(key)).toEqual({ kind: "refused", refusal: typeIdRefusal(key) });
      expect(thrown(() => legacyProviderEngine(key))).toBeInstanceOf(UnknownProviderError);
    }
  });

  test("the catalog composes once: a second install is refused by name, and nothing installed answers the bundled catalog", () => {
    expect(serverCatalogInstalled()).toBe(false);
    expect<unknown>(serverEngine("acmeonce")).toEqual({ kind: "refused", refusal: typeIdRefusal("acmeonce") });
    const first = composeServerCatalog(
      [admittedFor("acme-once", admittedManifest("acmeonce"))],
      [],
      STUDIO_GRANT_REGISTER,
    );
    installServerCatalog(first);
    expect(serverCatalogInstalled()).toBe(true);
    expect(() => installServerCatalog(composeServerCatalog([], [], STUDIO_GRANT_REGISTER))).toThrow(
      "The server's engine catalog is already installed in this process: boot composes it once.",
    );
    expect<unknown>(serverEngine("acmeonce").kind).toBe("served");
    forgetServerCatalog();
    expect(serverCatalogInstalled()).toBe(false);
    expect<unknown>(serverEngine("acmeonce").kind).toBe("refused");
  });

  test("a boot that has begun is told apart from a process that installs no catalog, and its install or a forget ends it", () => {
    // A process that runs no boot: nothing installed, no boot begun.
    expect([serverCatalogInstalled(), serverCatalogBooting()]).toEqual([false, false]);
    beginServerCatalogBoot();
    expect([serverCatalogInstalled(), serverCatalogBooting()]).toEqual([false, true]);
    // Every lookup answers from the legacy records while the boot is pending, as with nothing installed.
    expect(servedEngines()).toBe(LEGACY_ENGINES);
    expect(serverEngine("postgres").kind).toBe("served");
    expect(() => beginServerCatalogBoot()).toThrow(
      "The server's engine catalog's boot has begun in this process already: boot composes the catalog once.",
    );
    installServerCatalog(composeServerCatalog([], [], STUDIO_GRANT_REGISTER));
    expect([serverCatalogInstalled(), serverCatalogBooting()]).toEqual([true, false]);
    expect(() => beginServerCatalogBoot()).toThrow(
      "The server's engine catalog is already installed in this process: boot composes it once.",
    );
    forgetServerCatalog();
    beginServerCatalogBoot();
    forgetServerCatalog();
    expect([serverCatalogInstalled(), serverCatalogBooting()]).toEqual([false, false]);
  });

  test("a boot that ended by an error before its install stays unfinished, told apart from a pending boot", () => {
    expect(() => endServerCatalogBootUnfinished()).toThrow(
      "The server's engine catalog's boot was ended unfinished while no boot had begun in this process.",
    );
    beginServerCatalogBoot();
    expect([serverCatalogBooting(), serverCatalogBootUnfinished()]).toEqual([true, false]);
    endServerCatalogBootUnfinished();
    expect([serverCatalogInstalled(), serverCatalogBooting(), serverCatalogBootUnfinished()]).toEqual([
      false,
      false,
      true,
    ]);
    // Every lookup still answers from the legacy records, as with nothing installed.
    expect(servedEngines()).toBe(LEGACY_ENGINES);
    expect(() => endServerCatalogBootUnfinished()).toThrow(
      "The server's engine catalog's boot was ended unfinished while no boot had begun in this process.",
    );
    expect(() => beginServerCatalogBoot()).toThrow(
      "The server's engine catalog's boot began in this process and ended by an error before it installed the catalog: boot composes the catalog once.",
    );
    forgetServerCatalog();
    expect([serverCatalogBooting(), serverCatalogBootUnfinished()]).toEqual([false, false]);
  });

  test("servedEngines answers every record in catalog order, the legacy records alone with nothing installed", () => {
    expect(servedEngines()).toBe(LEGACY_ENGINES);
    expect([...servedEngines().keys()]).toEqual([...SHIPPED_DATABASE_TYPES]);
    const composed = composeServerCatalog(
      [
        admittedFor("acme-served-b", admittedManifest("acmeservedb")),
        admittedFor("acme-served-a", admittedManifest("acmeserveda")),
      ],
      [],
      STUDIO_GRANT_REGISTER,
    );
    installServerCatalog(composed);
    expect(servedEngines()).toBe(composed.engines);
    expect([...servedEngines().keys()]).toEqual([...composed.engines.keys()]);
    expect([...servedEngines().keys()].slice(0, SHIPPED_DATABASE_TYPES.length)).toEqual([...SHIPPED_DATABASE_TYPES]);
    expect([...servedEngines().keys()].slice(SHIPPED_DATABASE_TYPES.length).sort()).toEqual([
      "acmeserveda",
      "acmeservedb",
    ]);
    // Every legacy record offers the execution profiles, and no package record does.
    for (const engine of servedEngines().values()) {
      expect([engine.id, engine.offers.executionProfiles]).toEqual([engine.id, engine.source.package === null]);
    }
    forgetServerCatalog();
    expect(servedEngines()).toBe(LEGACY_ENGINES);
  });

  test("the ids only refused packages name are answered with their codes, and none with nothing installed", () => {
    expect([...unavailableEngines()]).toEqual([]);
    const refused: RefusedForCatalog[] = [
      { name: "acme-two", version: "2.0.0", engines: ["acmegone", "acmelost"], code: "PROVIDER_LOAD_FAILED" },
      { name: "acme-one", version: "1.0.0", engines: ["acmegone"], code: "PROVIDER_DIGEST_MISMATCH" },
    ];
    const composed = composeServerCatalog([], refused, STUDIO_GRANT_REGISTER);
    installServerCatalog(composed);
    expect(unavailableEngines()).toBe(composed.unavailable);
    expect([...unavailableEngines()]).toEqual([
      ["acmegone", ["PROVIDER_DIGEST_MISMATCH", "PROVIDER_LOAD_FAILED"]],
      ["acmelost", ["PROVIDER_LOAD_FAILED"]],
    ]);
    forgetServerCatalog();
    expect([...unavailableEngines()]).toEqual([]);
  });

  test("an engine record's display name is its connection form's label for a legacy engine and its declaration's for a package's", () => {
    for (const id of SHIPPED_DATABASE_TYPES)
      expect([id, servedRecord(id).displayName]).toEqual([id, CONNECTION_FORM[id].label]);
    const named = admittedFor("acme-named", admittedManifest("acmenamed"));
    installServerCatalog(composeServerCatalog([named], [], STUDIO_GRANT_REGISTER));
    const declared = named.manifest.engines[0]?.displayName;
    expect(typeof declared).toBe("string");
    expect(servedRecord("acmenamed").displayName).toBe(declared as string);
  });
});

describe("one engine record for every engine", () => {
  test("with nothing installed, serverEngine answers a served record for each declared id, each with the legacy identity @libredb/studio at the root package.json's version", () => {
    expect(serverCatalogInstalled()).toBe(false);
    const ids = declaredIds();
    expect(ids).toHaveLength(legacyEngineIds().length);
    const version = rootVersion();
    for (const id of ids) {
      const engine = servedRecord(id);
      expect(engine.id as string).toBe(id);
      expect(engine.source).toEqual({ name: "@libredb/studio", version, digest: null, package: null });
    }
  });

  test("a legacy engine and an admitted package's engine answer the same record shape, told apart by no kind", () => {
    installServerCatalog(
      composeServerCatalog([admittedFor("acme-shape", admittedManifest("acmeshape"))], [], STUDIO_GRANT_REGISTER),
    );
    const legacy = serverEngine(SHIPPED_DATABASE_TYPES[0]);
    const packaged = serverEngine("acmeshape");
    expect([legacy.kind, packaged.kind]).toEqual(["served", "served"]);
    if (legacy.kind !== "served" || packaged.kind !== "served") throw new Error("not served");
    expect(Object.keys(legacy.engine).sort()).toEqual(RECORD_KEYS);
    expect(Object.keys(packaged.engine).sort()).toEqual(RECORD_KEYS);
    expect(Object.keys(legacy.engine.offers).sort()).toEqual(OFFER_KEYS);
    expect(Object.keys(packaged.engine.offers).sort()).toEqual(OFFER_KEYS);
    expect(Object.keys(legacy.engine.source).sort()).toEqual(Object.keys(packaged.engine.source).sort());
  });

  test("a record states its engine's maintenance list and whether a provider built without connecting answers its per-connection facts: a legacy engine's facets row and true, a package's declaration and false", () => {
    for (const id of SHIPPED_DATABASE_TYPES) {
      const engine = servedRecord(id);
      expect([id, engine.maintenance, engine.offers.connectionDeclarations]).toEqual([
        id,
        ENGINE_FACETS[id].maintenance,
        true,
      ]);
      expect([id, Object.isFrozen(engine.maintenance)]).toEqual([id, true]);
    }
    // Vacuity: a legacy engine offers maintenance, and one offers none.
    expect(SHIPPED_DATABASE_TYPES.some((id) => servedRecord(id).maintenance.length > 0)).toBe(true);
    expect(SHIPPED_DATABASE_TYPES.some((id) => servedRecord(id).maintenance.length === 0)).toBe(true);

    const raw = rawManifest("acmemaintlist");
    (raw.calls as { maintenance: Record<string, string> }).maintenance.run = "offered";
    const declared = raw.engines[0] as EditableEngine;
    declared.facets.maintenance = ["vacuum", "kill"];
    declared.facets.maintenanceSpecs = [
      { operation: "vacuum", label: "Vacuum", perEntity: false, global: true },
      { operation: "kill", label: "End", perEntity: false, global: false },
    ].map((spec) => ({ title: null, description: null, confirmation: null, preview: false, kinds: null, ...spec }));
    const verdict = VALIDATOR.validate(raw);
    if (!verdict.admitted) throw new Error(JSON.stringify(verdict.refusals.slice(0, 3)));
    installServerCatalog(
      composeServerCatalog([admittedFor("acme-maintlist", verdict.manifest)], [], STUDIO_GRANT_REGISTER),
    );
    const packaged = servedRecord("acmemaintlist");
    expect(packaged.maintenance).toEqual(["vacuum", "kill"]);
    expect(packaged.maintenance as readonly string[]).toBe(
      verdict.manifest.engines[0]?.facets.maintenance as readonly string[],
    );
    expect(packaged.offers.connectionDeclarations).toBe(false);
  });

  test("every record carries the statement language data its declaration states, by reference: a legacy engine's projected data, a package's admitted data, null where none is stated", () => {
    // The engines whose declaration or manifest states statement language data, over every shipped engine.
    const stating = shippedEngines().filter(({ declaration }) => declaration.statementLanguageData !== null);
    expect(stating.length).toBeGreaterThan(0);
    const legacyStating: string[] = [];
    for (const [id, engine] of LEGACY_ENGINES) {
      const projected = typeIdRow(BUNDLED_STATEMENT_LANGUAGE_DATA, id);
      expect([id, engine.statementLanguageData === projected]).toEqual([id, true]);
      if (projected !== null) legacyStating.push(id);
    }
    // The legacy records state data exactly where the shipped list's legacy declarations do.
    expect(legacyStating).toEqual(stating.filter(({ layout }) => layout === "legacy").map(({ id }) => id));

    const declaring = admittedManifest("acmedatarecord", (engine) => withStatementLanguageData(engine));
    const silent = admittedManifest("acmenodatarecord");
    installServerCatalog(
      composeServerCatalog(
        [admittedFor("acme-datarecord", declaring), admittedFor("acme-nodatarecord", silent)],
        [],
        STUDIO_GRANT_REGISTER,
      ),
    );
    const stated = declaring.engines[0]?.statementLanguageData;
    if (stated === null || stated === undefined) throw new Error("the fixture declares no statement language data");
    expect(servedRecord("acmedatarecord").statementLanguageData).toBe(stated);
    expect(servedRecord("acmenodatarecord").statementLanguageData).toBeNull();
    for (const id of LEGACY_ENGINES.keys()) {
      expect(servedRecord(id).statementLanguageData).toBe(LEGACY_ENGINES.get(id)?.statementLanguageData ?? null);
    }
  });

  test("a record states its declaration's SQL text without the redaction: a package's from its manifest, a legacy engine's from its generated entry, and none where the declaration states none", () => {
    for (const [id, engine] of LEGACY_ENGINES) {
      expect([id, engine.sqlText === typeIdRow(BUNDLED_SQL_TEXT, id)]).toEqual([id, true]);
    }
    const stating = admittedManifest("acmesqltextrecord");
    const silent = admittedManifest("acmenosqltextrecord", (engine) => {
      const members = engine as Record<string, unknown>;
      members.sqlText = null;
      members.sqlWriting = null;
      members.migrationDdl = null;
    });
    installServerCatalog(
      composeServerCatalog(
        [admittedFor("acme-sqltextrecord", stating), admittedFor("acme-nosqltextrecord", silent)],
        [],
        STUDIO_GRANT_REGISTER,
      ),
    );
    const declared = stating.engines[0]?.sqlText;
    if (declared === null || declared === undefined) throw new Error("the fixture manifest states no SQL text");
    const record = servedRecord("acmesqltextrecord").sqlText;
    expect(Object.keys(record ?? {})).toEqual(["readsSqlText", "grammar", "updateTarget", "completion"]);
    // Each member by reference, the redaction, a claim, left out.
    expect(record?.grammar).toBe(declared.grammar);
    expect(record?.updateTarget).toBe(declared.updateTarget);
    expect(record?.completion).toBe(declared.completion);
    expect(record?.readsSqlText).toBe(declared.readsSqlText);
    expect(Object.isFrozen(record)).toBe(true);
    expect(servedRecord("acmenosqltextrecord").sqlText).toBeNull();
  });

  test("an engine record offers no statementVocabulary and no consoleTextBound; its console bound is its statement language row's", () => {
    // A legacy record holds its type's row, compiled from its declared data or Studio's code row of its id, and the
    // browser reads the engine's catalog entry as the record: a code row by identity, a compiled row with the same
    // answers, the same grammar, the same gate grants and the same explain reading.
    const catalog = bundledClientCatalog();
    for (const id of declaredIds()) {
      assertDatabaseType(id);
      const type: DatabaseType = id;
      const engine = servedRecord(id);
      const entry = servedEngine(catalog, id);
      expect(engine.offers).not.toHaveProperty("statementVocabulary");
      expect(engine.offers).not.toHaveProperty("consoleTextBound");
      const browserRow = engineStatementLanguageRow(entry);
      if (codeStatementLanguageRow(type) !== null) {
        expect(engine.statementLanguageRow).toBe(browserRow);
      }
      expect([id, engine.statementLanguageRow === null]).toEqual([id, browserRow === null]);
      expect([id, rowTextByteLimit(engine.statementLanguageRow)]).toEqual([id, consoleTextByteLimit(entry)]);
      expect(engine.explainReading).toBe("declared");
      const byRecord = readingOfRecord(engine);
      const byEntry = readingOfEngine(entry);
      expect(Object.keys(byRecord).sort()).toEqual(Object.keys(byEntry).sort());
      expect([id, byEntry.engine, byEntry.explainReading]).toEqual([id, byRecord.engine, byRecord.explainReading]);
      // The browser's grammar is composed from the entry's served SQL text, so it equals the record's in content.
      expect([id, byEntry.grammar]).toEqual([id, byRecord.grammar]);
      for (const member of ["reviewedGrammar", "readsSqlText", "confirmExemptForms", "decidesAlone"] as const) {
        expect([id, member, byEntry.grants[member]]).toEqual([id, member, byRecord.grants[member]]);
      }
      for (const statement of ["SELECT 1", "DELETE FROM t", "SELECT 'abc", "", "x".repeat(70_000)]) {
        const at = [id, statement.slice(0, 20)];
        expect([...at, statementAsks(statement, byEntry)]).toEqual([...at, statementAsks(statement, byRecord)]);
        expect([...at, unreadableRun(statement, byEntry)]).toEqual([...at, unreadableRun(statement, byRecord)]);
        expect([...at, rowTypedAsk(byEntry.row, statement)]).toEqual([...at, rowTypedAsk(byRecord.row, statement)]);
        expect([...at, rowRefusal(byEntry.row, statement)]).toEqual([...at, rowRefusal(byRecord.row, statement)]);
      }
    }

    // A package's record holds the row compiled from the data it declares, frozen, and reads its explain claim under
    // either value; one that declares no data holds none.
    const declaring = admittedManifest("acmerowdata", (engine) => withStatementLanguageData(engine));
    installServerCatalog(
      composeServerCatalog(
        [admittedFor("acme-rowdata", declaring), admittedFor("acme-rownone", admittedManifest("acmerownone"))],
        [],
        STUDIO_GRANT_REGISTER,
      ),
    );
    const data = servedRecord("acmerowdata");
    const row = data.statementLanguageRow;
    if (row === null) throw new Error("a package that declares statement language data holds no row");
    expect(Object.isFrozen(row)).toBe(true);
    expect(Object.isFrozen(row.operations)).toBe(true);
    expect([[...row.operations], row.read("DELETE FROM t"), row.decidesAlone, row.safetyAnalysis]).toEqual([
      [],
      [],
      true,
      false,
    ]);
    expect(rowTextByteLimit(row)).toBe(4096);
    expect(data.explainReading).toBe("either");
    const none = servedRecord("acmerownone");
    expect([none.statementLanguageRow, none.explainReading]).toEqual([null, "either"]);
    expect(readingOfRecord(none)).toEqual({
      engine: "acmerownone",
      row: null,
      grammar: none.statementGrammar,
      grants: none.grants,
      explainReading: "either",
    });
  });

  test("serverEngine reads no isDatabaseType: an id outside the catalog's map is refused with typeIdRefusal's answer, unchanged", () => {
    expect(valueNamesImported("src/lib/db/server-catalog.ts", "./type-id")).toEqual(["quoteTypeId", "typeIdRefusal"]);
    const values: unknown[] = [undefined, null, "", 5, ["postgres"], "constructor", "__proto__", "acmenosuch"];
    for (const value of values) {
      expect<unknown>(serverEngine(value)).toEqual({ kind: "refused", refusal: typeIdRefusal(value) });
    }
    // The check reads the record's offer, which the install holds to the id: a package's record offers no legacy
    // provider and is refused, and a legacy record offers one and passes.
    const legacyId = SHIPPED_DATABASE_TYPES[0] as string;
    installServerCatalog(
      composeServerCatalog([admittedFor("acme-offer", admittedManifest("acmeoffer"))], [], STUDIO_GRANT_REGISTER),
    );
    const refused = thrown(() => legacyProviderEngine("acmeoffer")) as PackageEngineUnsupportedError;
    expect(refused).toBeInstanceOf(PackageEngineUnsupportedError);
    expect([refused.code, refused.typeId]).toEqual(["PACKAGE_ENGINE_UNSUPPORTED", "acmeoffer"]);
    expect(refused.message).toBe(
      "LibreDB Studio's provider factory builds no provider for an engine of a provider package; that engine's session opens through its package, and this caller does not serve one.",
    );
    expect(legacyProviderEngine(legacyId)).toBe(servedRecord(legacyId));
  });

  test("a legacy record offers the legacy provider surface, explain, database, catalog and unbounded pages, and a package record offers none of them", () => {
    installServerCatalog(
      composeServerCatalog([admittedFor("acme-offers", admittedManifest("acmeoffers"))], [], STUDIO_GRANT_REGISTER),
    );
    const surface = (engine: EngineRecord) => {
      const { legacyProvider, explain, database, catalog, unboundedPage } = engine.offers;
      return { legacyProvider, explain, database, catalog, unboundedPage };
    };
    for (const id of SHIPPED_DATABASE_TYPES) {
      expect(surface(servedRecord(id))).toEqual({
        legacyProvider: true,
        explain: true,
        database: true,
        catalog: true,
        unboundedPage: true,
      });
    }
    expect(surface(servedRecord("acmeoffers"))).toEqual({
      legacyProvider: false,
      explain: false,
      database: false,
      catalog: false,
      unboundedPage: false,
    });
  });

  test("a package engine offers a read-only statement session exactly where its package's console execute honours readOnly", () => {
    /** A package of the engines `ids` whose console execute honours `honours`, admitted by the SDK's validator. */
    const packageOf = (name: string, ids: readonly string[], honours: readonly string[]) => {
      const raw = rawManifest(ids[0] as string);
      const engines = raw.engines as Record<string, unknown>[];
      const compatibility = raw.compatibility as Record<string, unknown>[];
      for (const id of ids.slice(1)) {
        engines.push({ ...structuredClone(engines[0]), id });
        compatibility.push({ ...structuredClone(compatibility[0]), engine: id });
      }
      ((raw.calls as Record<string, Record<string, unknown>>).console as Record<string, unknown>).execute = {
        honours: [...honours],
      };
      const verdict = VALIDATOR.validate(raw);
      if (!verdict.admitted) throw new Error(`the manifest of ${name} is refused: ${JSON.stringify(verdict.refusals)}`);
      return admittedFor(name, verdict.manifest);
    };
    installServerCatalog(
      composeServerCatalog(
        [
          packageOf("acme-ro-both", ["acmeroone", "acmerotwo"], ["readOnly"]),
          packageOf("acme-ro-all", ["acmeroall"], ["params", "offset", "readOnly"]),
          packageOf("acme-ro-none", ["acmeronone"], []),
          packageOf("acme-ro-paged", ["acmeropaged"], ["params", "offset"]),
        ],
        [],
        STUDIO_GRANT_REGISTER,
      ),
    );
    const offered = (id: string) => servedRecord(id).offers.readOnlyStatements;
    expect(["acmeroone", "acmerotwo", "acmeroall", "acmeronone", "acmeropaged"].map(offered)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
    // Two engines of one package share one offers object, as every engine of a package did before the member.
    expect(servedRecord("acmeroone").offers).toBe(servedRecord("acmerotwo").offers);
    // The member is the only offer the honour changes.
    expect({ ...servedRecord("acmeroone").offers, readOnlyStatements: false }).toEqual(
      servedRecord("acmeronone").offers,
    );
    // Every legacy record offers it: its statements go through the execution-profile acquisition.
    for (const id of SHIPPED_DATABASE_TYPES) expect([id, offered(id)]).toEqual([id, true]);
  });

  test("a package engine offers an SSH tunnel exactly where its declaration offers one and its composed grant takes it", () => {
    const rowSentence = `This engine takes no tunnel here: ${randomUUID()}.`;
    const declarationSentence = `This engine refuses a tunnel: ${randomUUID()}.`;
    const refusing = (engine: EditableEngine) => {
      (engine.connection as Record<string, unknown>).sshTunnel = { offered: false, refusal: declarationSentence };
    };
    const granted = admittedFor("acme-tunnel-granted", admittedManifest("acmetunnelgranted"));
    const ungranted = admittedFor("acme-tunnel-ungranted", admittedManifest("acmetunnelungranted"));
    const rowRefused = admittedFor("acme-tunnel-row", admittedManifest("acmetunnelrow"));
    const declared = admittedFor("acme-tunnel-declared", admittedManifest("acmetunneldeclared", refusing));
    const readOnly = admittedFor(
      "acme-tunnel-ro",
      admittedManifest("acmetunnelro", () => undefined, ["readOnly"]),
    );
    installServerCatalog(
      composeServerCatalog(
        [granted, ungranted, rowRefused, declared, readOnly],
        [],
        STUDIO_GRANT_REGISTER.withPackageRows([
          packageRow(granted, "acmetunnelgranted", { sshTunnel: null }),
          packageRow(rowRefused, "acmetunnelrow", { sshTunnel: rowSentence }),
          packageRow(declared, "acmetunneldeclared", { sshTunnel: null }),
          packageRow(readOnly, "acmetunnelro", { sshTunnel: null }),
        ]),
      ),
    );
    const tunnel = (id: string) => {
      const engine = servedRecord(id);
      return [engine.offers.sshTunnel, engine.grants.sshTunnel];
    };
    expect(tunnel("acmetunnelgranted")).toEqual([true, null]);
    expect(tunnel("acmetunnelungranted")).toEqual([false, UNGRANTED_SSH_TUNNEL_SENTENCE]);
    expect(tunnel("acmetunnelrow")).toEqual([false, rowSentence]);
    // The declaration's refusal stands under a row that would grant the tunnel.
    expect(tunnel("acmetunneldeclared")).toEqual([false, declarationSentence]);
    expect(tunnel("acmetunnelro")).toEqual([true, null]);
    // The tunnel is the only offer the grant changes, and a read-only execute keeps its read-only statement session.
    const others = (id: string) => ({ ...servedRecord(id).offers, sshTunnel: false });
    for (const id of ["acmetunnelgranted", "acmetunnelrow", "acmetunneldeclared"]) {
      expect(others(id)).toEqual(servedRecord("acmetunnelungranted").offers);
    }
    expect(servedRecord("acmetunnelro").offers.readOnlyStatements).toBe(true);
    expect(others("acmetunnelro")).toEqual({ ...servedRecord("acmetunnelungranted").offers, readOnlyStatements: true });
  });

  test("a package engine offers the key scan exactly where its package offers objects.keyScan", () => {
    /** A package of the engine `id` that offers objects.keyScan with a decimal-cursor prefix walk where `walks`, admitted. */
    const packageOf = (name: string, id: string, walks: boolean, honours: readonly string[] = []) => {
      const raw = rawManifest(id);
      const calls = raw.calls as Record<string, Record<string, unknown>>;
      (calls.console as Record<string, unknown>).execute = { honours: [...honours] };
      if (walks) {
        (calls.objects as Record<string, unknown>).keyScan = "offered";
        const engine = (raw.engines as Record<string, unknown>[])[0] as Record<string, unknown>;
        engine.objects = {
          containerLevels: [],
          containerPathShapes: "exact",
          containerNameSpelling: null,
          objectKinds: [],
          rowActions: [],
          containersNameKinds: false,
          tablesNeedContainer: false,
          tablesAreDerivedGroupings: false,
          agentWalkScope: null,
          schemaDiffScope: null,
          maskedNameKinds: [],
          keyScan: {
            defaultCount: 1_000,
            maxCount: 10_000,
            separator: "/",
            cursor: "decimal",
            pattern: "prefix",
            totalScope: "none",
          },
        };
      }
      const verdict = VALIDATOR.validate(raw);
      if (!verdict.admitted) throw new Error(`the manifest of ${name} is refused: ${JSON.stringify(verdict.refusals)}`);
      return admittedFor(name, verdict.manifest);
    };
    installServerCatalog(
      composeServerCatalog(
        [
          packageOf("acme-walk", "acmewalk", true),
          packageOf("acme-walk-ro", "acmewalkro", true, ["readOnly"]),
          packageOf("acme-nowalk", "acmenowalk", false),
          packageOf("acme-nowalk-ro", "acmenowalkro", false, ["readOnly"]),
        ],
        [],
        STUDIO_GRANT_REGISTER,
      ),
    );
    const offered = (id: string) => servedRecord(id).offers.keyScan;
    expect(["acmewalk", "acmewalkro", "acmenowalk", "acmenowalkro"].map(offered)).toEqual([true, true, false, false]);
    // The member is the only offer the facet changes, and each record's offers are frozen.
    expect({ ...servedRecord("acmewalk").offers, keyScan: false }).toEqual(servedRecord("acmenowalk").offers);
    expect({ ...servedRecord("acmewalkro").offers, keyScan: false }).toEqual(servedRecord("acmenowalkro").offers);
    expect(Object.isFrozen(servedRecord("acmewalk").offers)).toBe(true);
    // Every legacy record offers it, as before: its walk is its provider's.
    for (const id of SHIPPED_DATABASE_TYPES) expect([id, offered(id)]).toEqual([id, true]);
  });

  /**
   * A package of the engine `id` offering objects.keyScan, its model one container level, its walk a glob walk with a
   * database total, naming a numbered database where `numbered`, admitted by the SDK's validator.
   */
  const numberedWalkPackage = (name: string, id: string, numbered: boolean) => {
    const raw = rawManifest(id);
    const calls = raw.calls as Record<string, Record<string, unknown>>;
    (calls.objects as Record<string, unknown>).keyScan = "offered";
    const engine = (raw.engines as Record<string, unknown>[])[0] as Record<string, unknown>;
    engine.objects = {
      containerLevels: [{ id: "catalog", label: "Store", labelPlural: "Stores" }],
      containerPathShapes: "exact",
      containerNameSpelling: null,
      objectKinds: [],
      rowActions: [],
      containersNameKinds: false,
      tablesNeedContainer: false,
      tablesAreDerivedGroupings: false,
      agentWalkScope: null,
      schemaDiffScope: null,
      maskedNameKinds: [],
      keyScan: {
        defaultCount: 1_000,
        maxCount: 10_000,
        separator: ":",
        cursor: "decimal",
        pattern: "glob",
        totalScope: "database",
        ...(numbered ? { database: "numbered" } : {}),
      },
    };
    const verdict = VALIDATOR.validate(raw);
    if (!verdict.admitted) throw new Error(`the manifest of ${name} is refused: ${JSON.stringify(verdict.refusals)}`);
    return admittedFor(name, verdict.manifest);
  };

  test("a package engine offers database exactly where its key scan names a numbered database and its grant opens no local file", () => {
    const numbered = numberedWalkPackage("acme-numbered", "acmenumbered", true);
    const unnumbered = numberedWalkPackage("acme-unnumbered", "acmeunnumbered", false);
    // Both rows grant that the connection opens no local file, so only the walk's own shape tells them apart.
    const register = parseGrantRegister(
      [
        packageRow(numbered, "acmenumbered", { opensLocalFile: false }),
        packageRow(unnumbered, "acmeunnumbered", { opensLocalFile: false }),
      ],
      LEGACY_ENGINE_IDS,
    );
    installServerCatalog(composeServerCatalog([numbered, unnumbered], [], register));
    const offered = (id: string) => servedRecord(id).offers.database;
    expect(["acmenumbered", "acmeunnumbered"].map(offered)).toEqual([true, false]);
    expect(servedRecord("acmenumbered").grants.opensLocalFile).toBe(false);
    // The member is the only offer the shape changes, and each record's offers are frozen.
    expect({ ...servedRecord("acmenumbered").offers, database: false }).toEqual(servedRecord("acmeunnumbered").offers);
    expect(Object.isFrozen(servedRecord("acmenumbered").offers)).toBe(true);
    // Every legacy record offers it, as before: its provider's declarations decide at the route.
    for (const id of SHIPPED_DATABASE_TYPES) expect([id, offered(id)]).toEqual([id, true]);
  });

  test("a package engine that states a numbered database under a grant that opens a local file is not offered it, and the composition logs why once", () => {
    const numbered = numberedWalkPackage("acme-numbered-file", "acmenumberedfile", true);
    const unnumbered = numberedWalkPackage("acme-unnumbered-file", "acmeunnumberedfile", false);
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      // No register row: the grant reads its restrictive value, a connection that opens a local file.
      installServerCatalog(composeServerCatalog([numbered, unnumbered], [], STUDIO_GRANT_REGISTER));
      expect(servedRecord("acmenumberedfile").grants.opensLocalFile).toBe(true);
      expect(["acmenumberedfile", "acmeunnumberedfile"].map((id) => servedRecord(id).offers.database)).toEqual([
        false,
        false,
      ]);
      const lines = warn.mock.calls.filter(([line]) => String(line).includes("objects.keyScan.database"));
      expect(lines).toEqual([
        [
          "A provider package's engine states objects.keyScan.database, and Studio offers its editor statements no database: its grant opens a local file, which a connection's database names",
          { route: "server-catalog", package: `${numbered.name} ${numbered.version}`, engine: "acmenumberedfile" },
        ],
      ]);
      forgetServerCatalog();

      // A row granting that the connection opens no local file offers it, and nothing is logged.
      warn.mockClear();
      const register = parseGrantRegister(
        [packageRow(numbered, "acmenumberedfile", { opensLocalFile: false })],
        LEGACY_ENGINE_IDS,
      );
      installServerCatalog(composeServerCatalog([numbered], [], register));
      expect(servedRecord("acmenumberedfile").offers.database).toBe(true);
      expect(warn.mock.calls.filter(([line]) => String(line).includes("objects.keyScan.database"))).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  test("a package engine's record offers the object edit exactly where its package offers objects.edit", () => {
    /** A package of the engine `id` with one editable kind and objects.source, offering objects.edit where `edits`. */
    const packageOf = (name: string, id: string, edits: boolean) => {
      const raw = rawManifest(id);
      const calls = raw.calls as Record<string, Record<string, unknown>>;
      (calls.objects as Record<string, unknown>).source = "offered";
      if (edits) (calls.objects as Record<string, unknown>).edit = "offered";
      const engine = (raw.engines as Record<string, unknown>[])[0] as Record<string, unknown>;
      engine.objects = {
        containerLevels: [],
        containerPathShapes: "exact",
        containerNameSpelling: null,
        objectKinds: [
          {
            id: "routine",
            role: "routine",
            label: "Routine",
            labelPlural: "Routines",
            hasSource: true,
            sourceLanguage: "plaintext",
            hasColumns: false,
            acceptsSourceEdits: true,
            childKinds: [],
            attachedTo: null,
            acceptsRowWrites: false,
            enumeratedBy: null,
            countIsListing: false,
            machineNames: null,
            group: null,
          },
        ],
        rowActions: [],
        containersNameKinds: false,
        tablesNeedContainer: false,
        tablesAreDerivedGroupings: false,
        agentWalkScope: null,
        schemaDiffScope: null,
        maskedNameKinds: [],
      };
      const verdict = VALIDATOR.validate(raw);
      if (!verdict.admitted) throw new Error(`the manifest of ${name} is refused: ${JSON.stringify(verdict.refusals)}`);
      return admittedFor(name, verdict.manifest);
    };
    installServerCatalog(
      composeServerCatalog(
        [packageOf("acme-edit", "acmeedit", true), packageOf("acme-noedit", "acmenoedit", false)],
        [],
        STUDIO_GRANT_REGISTER,
      ),
    );
    expect(["acmeedit", "acmenoedit"].map((id) => servedRecord(id).offers.objectEdit)).toEqual([true, false]);
    // The member is the only offer the facet changes, and each record's offers are frozen.
    expect({ ...servedRecord("acmeedit").offers, objectEdit: false }).toEqual(servedRecord("acmenoedit").offers);
    expect(Object.isFrozen(servedRecord("acmeedit").offers)).toBe(true);
  });

  test("a package engine offers Test Connection's cautions exactly where its declaration states one", () => {
    const cautions = [{ id: "quiet-plant", sentence: "The plant was quiet." }];
    const stating = (engine: EditableEngine) => {
      engine.cautions = cautions as unknown as Record<string, unknown>;
    };
    installServerCatalog(
      composeServerCatalog(
        [
          admittedFor("acme-caution", admittedManifest("acmecaution", stating)),
          admittedFor("acme-caution-two", admittedManifest("acmecautiontwo", stating)),
          admittedFor("acme-plain", admittedManifest("acmeplain")),
        ],
        [],
        STUDIO_GRANT_REGISTER,
      ),
    );
    const offered = (id: string) => servedRecord(id).offers.testCautions;
    expect(["acmecaution", "acmecautiontwo", "acmeplain"].map(offered)).toEqual([true, true, false]);
    // The member is the only offer the declaration changes, and engines with the same facets share one offers object.
    expect({ ...servedRecord("acmecaution").offers, testCautions: false }).toEqual(servedRecord("acmeplain").offers);
    expect(servedRecord("acmecaution").offers).toBe(servedRecord("acmecautiontwo").offers);
    expect(Object.isFrozen(servedRecord("acmecaution").offers)).toBe(true);
    // The declared session holds the declaration's cautions, which the host core reads an open's against.
    const session = servedRecord("acmecaution").source.package?.session;
    expect(session?.cautions).toEqual(cautions);
    expect(session?.cautions).toBe(servedRecord("acmecaution").source.package?.manifest.engines[0]?.cautions);
    expect("cautions" in (servedRecord("acmeplain").source.package?.session ?? {})).toBe(false);
    // Every legacy record offers them, as before: they are its provider's connectWarnings and test-only probes.
    for (const id of SHIPPED_DATABASE_TYPES) expect([id, offered(id)]).toEqual([id, true]);
  });

  test("a package engine offers Test Connection's cautions where its declaration states cautions or its package offers the check", () => {
    const stating = (engine: EditableEngine) => {
      engine.cautions = [{ id: "quiet-plant", sentence: "The plant was quiet." }] as unknown as Record<string, unknown>;
    };
    const checking = (offer: string) => (manifest: Record<string, unknown>) => {
      (manifest.calls as Record<string, unknown>).testConnection = { check: offer };
    };
    installServerCatalog(
      composeServerCatalog(
        [
          admittedFor("acme-stated", admittedManifest("acmestated", stating)),
          admittedFor("acme-checked", admittedManifest("acmechecked", undefined, [], checking("offered"))),
          admittedFor("acme-both", admittedManifest("acmeboth", stating, [], checking("offered"))),
          admittedFor("acme-unchecked", admittedManifest("acmeunchecked", undefined, [], checking("not-offered"))),
          admittedFor("acme-neither", admittedManifest("acmeneither")),
        ],
        [],
        STUDIO_GRANT_REGISTER,
      ),
    );
    const offered = (id: string) => servedRecord(id).offers.testCautions;
    expect(["acmestated", "acmechecked", "acmeboth", "acmeunchecked", "acmeneither"].map(offered)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
    // The check changes no other offer: a checking engine's offers are a stating one's.
    expect(servedRecord("acmechecked").offers).toBe(servedRecord("acmestated").offers);
    expect(servedRecord("acmeunchecked").offers).toBe(servedRecord("acmeneither").offers);
  });

  test("a package engine offers the editor statement exactly where its execute serves the editor's session", () => {
    /** A package of the engine `id` whose execute honours `honours` and states `sessions` where one is given, admitted. */
    const packageOf = (name: string, id: string, honours: readonly string[], sessions?: readonly string[]) => {
      const raw = rawManifest(id);
      ((raw.calls as Record<string, Record<string, unknown>>).console as Record<string, unknown>).execute = {
        honours: [...honours],
        ...(sessions === undefined ? {} : { sessions: [...sessions] }),
      };
      const verdict = VALIDATOR.validate(raw);
      if (!verdict.admitted) throw new Error(`the manifest of ${name} is refused: ${JSON.stringify(verdict.refusals)}`);
      return admittedFor(name, verdict.manifest);
    };
    installServerCatalog(
      composeServerCatalog(
        [
          packageOf("acme-es-unstated", "acmesunstated", ["readOnly"]),
          packageOf("acme-es-editor", "acmeseditor", [], ["editor"]),
          packageOf("acme-es-both", "acmesboth", ["readOnly"], ["editor", "readOnly"]),
          packageOf("acme-es-ro", "acmesro", ["readOnly"], ["readOnly"]),
          packageOf("acme-es-none", "acmesnone", []),
        ],
        [],
        STUDIO_GRANT_REGISTER,
      ),
    );
    const offered = (id: string) => servedRecord(id).offers.editorStatements;
    expect(["acmesunstated", "acmeseditor", "acmesboth", "acmesro", "acmesnone"].map(offered)).toEqual([
      true,
      true,
      true,
      false,
      true,
    ]);
    // The member is the only offer the statement sessions change, and each record's offers are frozen.
    expect({ ...servedRecord("acmesro").offers, editorStatements: true }).toEqual(servedRecord("acmesunstated").offers);
    expect(servedRecord("acmesboth").offers).toBe(servedRecord("acmesunstated").offers);
    expect(servedRecord("acmeseditor").offers).toBe(servedRecord("acmesnone").offers);
    expect(Object.isFrozen(servedRecord("acmesro").offers)).toBe(true);
    // Every legacy record offers it: the editor runs its statements through its provider.
    for (const id of SHIPPED_DATABASE_TYPES) expect([id, offered(id)]).toEqual([id, true]);
  });

  test("a package engine's record holds its manifest's relatives, the entries whose product is not its display name, and a legacy record holds none", () => {
    const raw = rawManifest("acmerelone");
    (raw.engines as Record<string, unknown>[]).push({ ...structuredClone(raw.engines[0]), id: "acmereltwo" });
    (raw.compatibility as Record<string, unknown>[]).push({
      ...structuredClone((raw.compatibility as Record<string, unknown>[])[0]),
      engine: "acmereltwo",
    });
    const notes = [`a note ${randomUUID()}`, `another note ${randomUUID()}`];
    withDeclaredRelative(raw, "acmerelone", { product: "Acme Relative A", tested: ["1.0", "1.1"], notes });
    withDeclaredRelative(raw, "acmerelone", { product: "Acme Relative B", tested: ["2.0"] });
    const verdict = VALIDATOR.validate(raw);
    if (!verdict.admitted) throw new Error(`the manifest is refused: ${JSON.stringify(verdict.refusals)}`);
    installServerCatalog(composeServerCatalog([admittedFor("acme-rel", verdict.manifest)], [], STUDIO_GRANT_REGISTER));

    const relatives = servedRecord("acmerelone").relatives;
    expect(relatives).toEqual([
      { product: "Acme Relative A", tested: ["1.0", "1.1"], notes },
      { product: "Acme Relative B", tested: ["2.0"], notes: [] },
    ]);
    expect(Object.isFrozen(relatives)).toBe(true);
    for (const relative of relatives) {
      expect(Object.isFrozen(relative)).toBe(true);
      expect(Object.isFrozen(relative.tested)).toBe(true);
      expect(Object.isFrozen(relative.notes)).toBe(true);
    }
    expect(servedRecord("acmereltwo").relatives).toEqual([]);
    for (const id of SHIPPED_DATABASE_TYPES) {
      expect([id, servedRecord(id).relatives]).toEqual([id, []]);
      expect(Object.isFrozen(servedRecord(id).relatives)).toBe(true);
    }
  });

  test("a package record holds its declaration's presentation frozen, and a legacy record none", () => {
    const presentation = plantedPresentation("hue-pink-alt");
    installServerCatalog(
      composeServerCatalog(
        [
          admittedFor("acme-pres", admittedManifest("acmepresone", presenting(presentation))),
          admittedFor("acme-plain", admittedManifest("acmepresnone")),
        ],
        [],
        STUDIO_GRANT_REGISTER,
      ),
    );

    const declared = servedRecord("acmepresone").presentation;
    expect(declared).toEqual(presentation);
    const pending: unknown[] = [declared];
    while (pending.length > 0) {
      const next = pending.pop();
      if (typeof next !== "object" || next === null) continue;
      expect(Object.isFrozen(next)).toBe(true);
      pending.push(...Object.values(next));
    }
    expect(servedRecord("acmepresnone").presentation).toBeNull();
    for (const id of SHIPPED_DATABASE_TYPES) expect([id, servedRecord(id).presentation]).toEqual([id, null]);
  });

  test("the composed catalog holds every legacy record by identity, then the admitted engines", () => {
    const pkg = admittedFor("acme-order", admittedManifest("acmeorder"));
    const composed = composeServerCatalog([pkg], [], STUDIO_GRANT_REGISTER);
    const nothingInstalled = SHIPPED_DATABASE_TYPES.map((id) => servedRecord(id));
    expect([...composed.engines.keys()]).toEqual([...SHIPPED_DATABASE_TYPES, "acmeorder"]);
    SHIPPED_DATABASE_TYPES.forEach((id, index) => {
      expect(composed.engines.get(id)).toBe(nothingInstalled[index] as EngineRecord);
    });
    installServerCatalog(composed);
    for (const id of SHIPPED_DATABASE_TYPES) expect(servedRecord(id)).toBe(composed.engines.get(id) as EngineRecord);
  });

  test("installing a catalog that lacks a legacy engine's record is a host defect, named", () => {
    const composed = composeServerCatalog([], [], STUDIO_GRANT_REGISTER);
    const missing = SHIPPED_DATABASE_TYPES[1] as string;
    const engines = new Map(composed.engines);
    engines.delete(missing);
    expect(() => installServerCatalog({ engines, unavailable: composed.unavailable })).toThrow(
      `The server's engine catalog holds no record of the legacy engine ${JSON.stringify(missing)}: every composed catalog holds every legacy record.`,
    );
    expect(serverCatalogInstalled()).toBe(false);
  });

  test("installing a catalog whose record offers a legacy provider for an id the legacy adapter does not serve, or none for one it serves, is a host defect, named", () => {
    // `legacyProviderType` reads a record's id as a `DatabaseType` from the record's offer, so the install holds the offer to
    // the id: a record offers a legacy provider exactly when its id is a legacy engine's.
    const composed = composeServerCatalog(
      [admittedFor("acme-claim", admittedManifest("acmeclaim"))],
      [],
      STUDIO_GRANT_REGISTER,
    );
    expect(() => installServerCatalog(withLegacyProviderOffers(composed, { acmeclaim: true }))).toThrow(
      `The server's engine catalog's record of ${JSON.stringify("acmeclaim")} offers a legacy provider, and the legacy adapter serves no engine of that id: a record offers a legacy provider exactly when its engine is a legacy engine.`,
    );
    expect(serverCatalogInstalled()).toBe(false);
    const legacyId = SHIPPED_DATABASE_TYPES[2] as string;
    expect(() => installServerCatalog(withLegacyProviderOffers(composed, { [legacyId]: false }))).toThrow(
      `The server's engine catalog's record of the legacy engine ${JSON.stringify(legacyId)} offers no legacy provider: a record offers a legacy provider exactly when its engine is a legacy engine.`,
    );
    expect(serverCatalogInstalled()).toBe(false);
    installServerCatalog(composed);
    expect(serverCatalogInstalled()).toBe(true);
  });

  test("servedPackage answers a package record's package with its declared session, and a legacy record's is a host defect", () => {
    const manifest = admittedManifest("acmesession");
    installServerCatalog(composeServerCatalog([admittedFor("acme-session", manifest)], [], STUDIO_GRANT_REGISTER));
    const served = servedPackage(servedRecord("acmesession"));
    expect(served.session.calls).toBe(manifest.calls);
    expect(served.session.panels).toBe(manifest.engines[0]?.facets.monitoring as never);
    const legacyId = SHIPPED_DATABASE_TYPES[0] as string;
    expect(() => servedPackage(servedRecord(legacyId))).toThrow(
      `The engine ${JSON.stringify(legacyId)} is served by LibreDB Studio's legacy adapter, which serves no provider package: a caller that reads a package of it is a host defect.`,
    );
  });

  test("a package engine's declared session carries its curated readings only where its grant names its statement language data", () => {
    /** Package `name` serving `engine`, stating `data` and offering the agent reading where `data` states readings. */
    const stating = (name: string, engine: string, data: NonNullable<StatementLanguageData>) => {
      const manifest = admittedManifest(
        engine,
        (declared) => {
          declared.agent = { statementLanguage: data.name, overlay: { dialect: null, grounding: null } };
          withStatementLanguageData(declared, data);
        },
        [],
        (raw) => {
          if (data.agent?.readings !== undefined) (raw.calls as Record<string, unknown>).agent = { reading: "offered" };
        },
      );
      return { pkg: admittedFor(name, manifest), manifest };
    };
    const granted = stating(
      "acme-readings-granted",
      "acmereadingsgranted",
      acmereadReadingData("acmereadingsa", "run_acmereadingsa_read"),
    );
    const ungranted = stating(
      "acme-readings-ungranted",
      "acmereadingsungranted",
      acmereadReadingData("acmereadingsb", "run_acmereadingsb_read"),
    );
    const unstated = stating(
      "acme-readings-unstated",
      "acmereadingsunstated",
      acmereadData("acmereadingsc", "run_acmereadingsc_read"),
    );
    const grant = ({ pkg, manifest }: ReturnType<typeof stating>, engine: string) =>
      packageRow(pkg, engine, {
        statementLanguage: manifest.engines[0]?.statementLanguageData?.name ?? null,
        languageSha256: declaredLanguageSha256(manifest),
      });
    const register = parseGrantRegister(
      [
        grant(granted, "acmereadingsgranted"),
        // Its row reviews other data, so it grants no statement language.
        packageRow(ungranted.pkg, "acmereadingsungranted", {
          statementLanguage: "acmereadingsb",
          languageSha256: declaredLanguageSha256(unstated.manifest),
        }),
        grant(unstated, "acmereadingsunstated"),
      ],
      LEGACY_ENGINE_IDS,
    );
    installServerCatalog(composeServerCatalog([granted.pkg, ungranted.pkg, unstated.pkg], [], register));
    const sessionOf = (id: string) => servedPackage(servedRecord(id)).session;

    expect(servedRecord("acmereadingsgranted").grants.statementLanguage).toBe("acmereadingsa");
    expect(sessionOf("acmereadingsgranted").readings).toBe(
      granted.manifest.engines[0]?.statementLanguageData?.agent?.readings as never,
    );
    expect(servedRecord("acmereadingsungranted").grants.statementLanguage).toBeNull();
    expect(Object.hasOwn(sessionOf("acmereadingsungranted"), "readings")).toBe(false);
    expect(servedRecord("acmereadingsunstated").grants.statementLanguage).toBe("acmereadingsc");
    expect(Object.hasOwn(sessionOf("acmereadingsunstated"), "readings")).toBe(false);
  });

  test("a record states whether a provider built without connecting answers its per-connection facts: true for a legacy engine, false for a package's, and every legacy record offers a column profile", () => {
    installServerCatalog(
      composeServerCatalog([admittedFor("acme-readers", admittedManifest("acmereaders"))], [], STUDIO_GRANT_REGISTER),
    );
    const readers = ({ offers }: EngineRecord) => [offers.connectionDeclarations, offers.columnProfile];
    for (const id of SHIPPED_DATABASE_TYPES) expect([id, readers(servedRecord(id))]).toEqual([id, [true, true]]);
    expect(servedRecord("acmereaders").offers.connectionDeclarations).toBe(false);
  });

  test("the declared session model reader answers a package's declared model, null without one, and refuses a legacy record as a host defect", () => {
    const modelled = admittedManifest("acmemodelled", (engine) => {
      (engine as Record<string, unknown>).objects = {
        containerLevels: [{ id: "schema", label: "Folder", labelPlural: "Folders" }],
        containerPathShapes: "exact",
        containerNameSpelling: null,
        objectKinds: [
          {
            id: "item",
            role: "relation",
            label: "Item",
            labelPlural: "Items",
            hasSource: false,
            sourceLanguage: null,
            hasColumns: true,
            acceptsSourceEdits: false,
            childKinds: [],
            attachedTo: null,
            acceptsRowWrites: false,
            enumeratedBy: null,
            countIsListing: false,
            machineNames: null,
            group: null,
          },
        ],
        rowActions: [],
        containersNameKinds: false,
        tablesNeedContainer: false,
        tablesAreDerivedGroupings: false,
        agentWalkScope: null,
        schemaDiffScope: null,
        maskedNameKinds: [],
      };
    });
    installServerCatalog(
      composeServerCatalog(
        [admittedFor("acme-modelled", modelled), admittedFor("acme-unmodelled", admittedManifest("acmeunmodelled"))],
        [],
        STUDIO_GRANT_REGISTER,
      ),
    );
    const declared = modelled.engines[0]?.objects;
    expect(declared).toBeDefined();
    // By reference: the model the declaration states, which the record's declared session holds.
    expect(declaredSessionModel(servedRecord("acmemodelled"))).toBe(declared as never);
    expect(declaredSessionModel(servedRecord("acmeunmodelled"))).toBeNull();
    const legacyId = SHIPPED_DATABASE_TYPES[0] as string;
    expect(() => declaredSessionModel(servedRecord(legacyId))).toThrow(
      `The engine ${JSON.stringify(legacyId)} is served by LibreDB Studio's legacy adapter, which serves no provider package: a caller that reads a package of it is a host defect.`,
    );
  });

  test("legacyProviderEngine answers the record of an engine whose record offers a legacy provider, refuses a package's engine by name, and every other value as servedEngineRecord does", () => {
    const legacyId = SHIPPED_DATABASE_TYPES[0] as string;
    expect(legacyProviderEngine(legacyId)).toBe(servedRecord(legacyId));
    installServerCatalog(
      composeServerCatalog([admittedFor("acme-lpe", admittedManifest("acmelpe"))], [], STUDIO_GRANT_REGISTER),
    );
    expect(legacyProviderEngine(legacyId)).toBe(servedRecord(legacyId));
    const unsupported = thrown(() => legacyProviderEngine("acmelpe"));
    expect(unsupported).toBeInstanceOf(PackageEngineUnsupportedError);
    expect((unsupported as PackageEngineUnsupportedError).typeId).toBe("acmelpe");
    const values: unknown[] = [undefined, null, "", 5, "constructor", "acmenosuch"];
    for (const value of values) {
      const expected = thrown(() => servedEngineRecord(value)) as Error;
      const answered = thrown(() => legacyProviderEngine(value)) as Error;
      expect(answered.constructor).toBe(expected.constructor);
      expect(answered.message).toBe(expected.message);
    }
  });

  test("servedEngineRecord answers the record of every engine the catalog serves, and refuses every other value as legacyProviderEngine does", () => {
    installServerCatalog(
      composeServerCatalog(
        [admittedFor("acme-ser", admittedManifest("acmeser"))],
        [{ name: "acme-sergone", version: "1.0.0", engines: ["acmesergone"], code: "PROVIDER_LOAD_FAILED" }],
        STUDIO_GRANT_REGISTER,
      ),
    );
    const legacyId = SHIPPED_DATABASE_TYPES[0] as string;
    expect(servedEngineRecord(legacyId)).toBe(servedRecord(legacyId));
    expect(servedEngineRecord("acmeser")).toBe(servedRecord("acmeser"));
    for (const value of [undefined, null, "", 5, "constructor", "acmenosuch", "acmesergone"]) {
      const expected = thrown(() => legacyProviderEngine(value)) as Error;
      const answered = thrown(() => servedEngineRecord(value)) as Error;
      expect(answered.constructor).toBe(expected.constructor);
      expect(answered.message).toBe(expected.message);
    }
  });

  test("servedEngineRefusal answers null for every served record and refuses every other value as servedEngineRecord throws", () => {
    installServerCatalog(
      composeServerCatalog(
        [admittedFor("acme-sref", admittedManifest("acmesref"))],
        [{ name: "acme-srefgone", version: "1.0.0", engines: ["acmesrefgone"], code: "PROVIDER_LOAD_FAILED" }],
        STUDIO_GRANT_REGISTER,
      ),
    );
    for (const id of [...SHIPPED_DATABASE_TYPES, "acmesref"]) expect(servedEngineRefusal(id)).toBeNull();
    const gone = servedEngineRefusal("acmesrefgone");
    expect(gone).toBeInstanceOf(ProviderUnavailableError);
    expect([(gone as ProviderUnavailableError).typeId, (gone as ProviderUnavailableError).codes]).toEqual([
      "acmesrefgone",
      ["PROVIDER_LOAD_FAILED"],
    ]);
    for (const value of [undefined, null, "", 5, "constructor", "acmenosuch"]) {
      const refusal = servedEngineRefusal(value);
      expect(refusal).toBeInstanceOf(UnknownProviderError);
      expect(refusal?.message).toBe(typeIdRefusal(value)?.sentence as string);
    }
    for (const value of [undefined, null, "", 5, "constructor", "acmenosuch", "acmesrefgone"]) {
      const expected = thrown(() => servedEngineRecord(value)) as Error;
      const answered = servedEngineRefusal(value) as Error;
      expect(answered.constructor).toBe(expected.constructor);
      expect(answered.message).toBe(expected.message);
    }
  });

  test("legacyConnection answers a legacy record's connection as itself, and a package record's is a host defect", () => {
    installServerCatalog(
      composeServerCatalog([admittedFor("acme-lc", admittedManifest("acmelc"))], [], STUDIO_GRANT_REGISTER),
    );
    const legacyId = SHIPPED_DATABASE_TYPES[0] as string;
    const legacy: EngineConnection = { id: "c", name: "C", type: legacyId, createdAt: new Date() };
    expect(offersLegacyProvider(servedRecord(legacyId), legacy)).toBe(true);
    expect(legacyConnection(servedRecord(legacyId), legacy)).toBe(legacy as never);
    const packaged: EngineConnection = { id: "c", name: "C", type: "acmelc", createdAt: new Date() };
    expect(offersLegacyProvider(servedRecord("acmelc"), packaged)).toBe(false);
    expect(() => legacyConnection(servedRecord("acmelc"), packaged)).toThrow(
      'The engine "acmelc" offers no legacy provider, and this caller reads its connection as a legacy provider\'s: a host defect.',
    );
  });

  test("legacyProviderType answers a legacy record's id and nothing for a package record's", () => {
    installServerCatalog(
      composeServerCatalog([admittedFor("acme-lpt", admittedManifest("acmelpt"))], [], STUDIO_GRANT_REGISTER),
    );
    for (const id of SHIPPED_DATABASE_TYPES) expect(legacyProviderType(servedRecord(id))).toBe(id);
    expect(legacyProviderType(servedRecord("acmelpt"))).toBeUndefined();
  });
});

describe("what the catalog composes", () => {
  test("a package engine's record declares its manifest's state directory only where Studio's distribution ships the package", () => {
    const STATED = { name: "acme-state", environment: "ACME_STATE_ROOT" };
    /** A manifest of the engines `ids`, one package stating the planted state directory, each changed by `edit`. */
    const stating = (ids: readonly string[], edit: (engine: EditableEngine) => void = () => undefined) =>
      admittedManifest(ids[0] as string, edit, [], (manifest) => {
        withStateDirectory(STATED.name, STATED.environment)(manifest);
        const compatibility = manifest.compatibility as Record<string, unknown>[];
        for (const id of ids.slice(1)) {
          manifest.engines.push({ ...structuredClone(manifest.engines[0] as EditableEngine), id } as EditableEngine);
          compatibility.push({ ...structuredClone(compatibility[0]), engine: id });
        }
      });
    /** The record of each engine of `pkg`, composed alone. */
    const recordsOf = (pkg: AdmittedForCatalog): EngineRecord[] => {
      const { engines } = composeServerCatalog([pkg], [], STUDIO_GRANT_REGISTER);
      return pkg.manifest.engines.map(({ id }) => engines.get(id) as EngineRecord);
    };

    // Studio's distribution ships it: the bundled providers directory's package, and the library's composed one.
    const shipped = admittedFor("acme-stated", stating(["acmestated", "acmestatedtwo"]), { bundled: true });
    const library = admittedFor("acme-stated-library", stating(["acmestatedlib"]), { bundled: true, directory: null });
    for (const pkg of [shipped, library]) {
      for (const record of recordsOf(pkg)) {
        expect(record.stateDirectory).toEqual(STATED);
        expect(Object.isFrozen(record.stateDirectory)).toBe(true);
        expect(record.grants.ungrantedRefusals).toBeNull();
      }
    }
    expect(recordsOf(shipped)).toHaveLength(2);

    // An operator's package that states one declares none, and every open of its engine is refused by its grants.
    const [operator] = recordsOf(admittedFor("acme-stated-operator", stating(["acmestatedop"])));
    expect(operator?.stateDirectory).toBeNull();
    expect(operator?.grants.ungrantedRefusals).toBe(UNGRANTED_STATE_DIRECTORY_SENTENCE);

    // A package that states none declares none and is refused nothing, shipped or not.
    for (const bundled of [true, false]) {
      const [quiet] = recordsOf(admittedFor("acme-quiet", admittedManifest("acmequiet"), { bundled }));
      expect(quiet?.stateDirectory).toBeNull();
      expect(quiet?.grants.ungrantedRefusals).toBeNull();
    }

    // A single-writer claim Studio did not grant keeps its own sentence first.
    const writer = stating(["acmestatedwriter"], (engine) => {
      engine.policy.singleWriterFile = true;
    });
    const [refusedTwice] = recordsOf(admittedFor("acme-stated-writer", writer));
    expect(refusedTwice?.grants.ungrantedRefusals).toBe(UNGRANTED_SINGLE_WRITER_FILE_SENTENCE);
  });

  test("the composed catalog holds no engine knowledge the declaration did not state: only its SQL writing in shared names, no grammar or generator row, and its connection form, connection string and migration DDL only as its declared client facts", () => {
    installServerCatalog(
      composeServerCatalog([admittedFor("acme-keys", admittedManifest("acmekeys"))], [], STUDIO_GRANT_REGISTER),
    );
    const engine = servedRecord("acmekeys");
    expect(Object.keys(engine).sort()).toEqual(RECORD_KEYS);
    // No state directory: its manifest states none.
    expect(engine.stateDirectory).toBeNull();
    // Its migration DDL is its declaration's, as declared data the browser composes, never a composed row.
    expect(engine.client.migrationDdl).toStrictEqual(admittedManifest("acmekeys").engines[0].migrationDdl);
    expect(Object.keys(engine.fieldRules).sort()).toEqual(["connectionFields"]);
    expect(Object.keys(engine.connection).sort()).toEqual([
      "agentIdentityFields",
      "billedCompute",
      "cacheKeyFields",
      "connectionStringAccepted",
      "credentialWarnings",
      "dialogOffersUri",
      "fields",
      "fingerprintFields",
      "hostEndpoint",
      "operatorOnlyFields",
      "readsTrustMaterial",
      "refused",
      "resolvableFields",
      "seedOnly",
      "tlsModes",
    ]);
    expect(Object.keys(engine.source).sort()).toEqual(["digest", "name", "package", "version"]);
    const served = servedPackage(engine);
    expect(Object.keys(served).sort()).toEqual([
      "bundled",
      "digest",
      "directory",
      "manifest",
      "name",
      "record",
      "session",
      "version",
    ]);
    for (const value of [
      engine,
      engine.source,
      served,
      engine.catalog,
      engine.connection,
      engine.fieldRules,
      engine.grants,
      engine.offers,
    ]) {
      expect(Object.isFrozen(value)).toBe(true);
    }
  });

  test("a package record holds the host endpoint its declaration states, frozen, and null where it states none, as every legacy record does", () => {
    const catalog = composeServerCatalog(
      [
        admittedFor("acme-endpoint", admittedManifest("acmeendpoint", withHostEndpoint())),
        admittedFor("acme-bare", admittedManifest("acmebare")),
      ],
      [],
      STUDIO_GRANT_REGISTER,
    );
    const stated = (catalog.engines.get("acmeendpoint") as EngineRecord).connection.hostEndpoint;

    expect(stated).toEqual({ schemes: [...PLANTED_HOST_ENDPOINT_SCHEMES] });
    expect(Object.isFrozen(stated)).toBe(true);
    expect(Object.isFrozen(stated?.schemes)).toBe(true);
    for (const scheme of stated?.schemes ?? []) expect(Object.isFrozen(scheme)).toBe(true);
    expect((catalog.engines.get("acmebare") as EngineRecord).connection.hostEndpoint).toBeNull();
    for (const engine of LEGACY_ENGINES.values()) {
      expect({ id: engine.id, hostEndpoint: engine.connection.hostEndpoint }).toEqual({
        id: engine.id,
        hostEndpoint: null,
      });
    }
  });

  test("a package naming shared blocks gets their composed SQL writing", () => {
    // Every committed declaration whose SQL writing names only Studio's shared functions, found at run time.
    const sharedAt = (slot: keyof typeof SHARED_SQL_WRITING_FUNCTIONS, name: string | null) =>
      name === null || (SHARED_SQL_WRITING_FUNCTIONS[slot] as readonly string[]).includes(name);
    const sharedOnly = (Object.keys(BUNDLED_SQL_WRITING) as BundledEngineId[]).filter((id) => {
      const w = BUNDLED_SQL_WRITING[id];
      return (
        sharedAt("escapeLiteral", w.escapeLiteral) &&
        sharedAt("unescapeLiteral", w.unescapeLiteral) &&
        sharedAt("quoteIdentifier", w.quoteIdentifier) &&
        sharedAt("placeholder", w.placeholder) &&
        sharedAt("temporalLiteral", w.temporalLiteral) &&
        sharedAt("insertDocuments", w.insertDocuments) &&
        sharedAt("boundEdit", w.inlineEdit.boundEdit) &&
        sharedAt("binaryLiteral", w.export.binaryLiteral) &&
        sharedAt("rewriteDeclared", w.export.rewriteDeclared) &&
        sharedAt("declareFromSample", w.export.declareFromSample) &&
        sharedAt("typedLiteral", w.export.typedLiteral) &&
        sharedAt("columnWriters", w.export.columnWriters) &&
        sharedAt("createTableKeyClause", w.export.createTableKey?.clause ?? null)
      );
    });
    // Vacuity: the walk below plants at least one engine that names shared blocks only, and one of them states a
    // placeholder. No share of the fleet is held: it falls each time such an engine moves into a package.
    expect(sharedOnly.length).toBeGreaterThan(0);
    expect(sharedOnly.some((id) => BUNDLED_SQL_WRITING[id].placeholder !== null)).toBe(true);
    const planted = sharedOnly.map((id, index) => {
      const engineId = `acmewriting${index}`;
      const manifest = admittedManifest(engineId, (engine) => {
        engine.sqlWriting = structuredClone(BUNDLED_SQL_WRITING[id]) as unknown as Record<string, unknown>;
      });
      return { id, engineId, pkg: admittedFor(`acme-writing-${index}`, manifest) };
    });
    const unwritten = admittedManifest("acmenowriting", (engine) => {
      (engine as Record<string, unknown>).sqlWriting = null;
      (engine as Record<string, unknown>).migrationDdl = null;
    });
    installServerCatalog(
      composeServerCatalog(
        [...planted.map(({ pkg }) => pkg), admittedFor("acme-no-writing", unwritten)],
        [],
        STUDIO_GRANT_REGISTER,
      ),
    );
    const functionsOf = (w: SqlWritingSpec) => [
      w.escapeLiteral,
      w.unescapeLiteral,
      w.quoteIdentifier,
      w.placeholder,
      w.temporalLiteral,
      w.insertDocuments,
      w.inlineEdit.boundEdit,
      w.export.binaryLiteral,
      w.export.rewriteDeclared,
      w.export.declareFromSample,
      w.export.typedLiteral,
      w.export.columnWriters,
      w.export.createTableKey?.clause,
    ];
    for (const { id, engineId } of planted) {
      const composed = servedRecord(engineId).sqlWriting;
      const legacy = servedRecord(id).sqlWriting;
      if (composed === null || legacy === null) throw new Error(`no SQL writing for ${engineId} or its legacy engine`);
      // The same function at every slot as the legacy engine's composition of the same names, by identity, and the
      // same data, composed once and frozen.
      const same = functionsOf(composed).every((fn, slot) => fn === functionsOf(legacy)[slot]);
      expect({ engineId, same }).toEqual({ engineId, same: true });
      expect(composed).toEqual(legacy);
      expect(composed).not.toBe(legacy);
      expect(Object.isFrozen(composed) && Object.isFrozen(composed.export)).toBe(true);
      expect(servedRecord(engineId).sqlWriting).toBe(composed);
    }
    // A package whose engine states no SQL writing gets none.
    expect(servedRecord("acmenowriting").sqlWriting).toBeNull();
    // Every legacy record holds its row of Studio's SQL writing by reference.
    for (const id of LEGACY_ENGINE_IDS) {
      expect({ id, same: servedRecord(id).sqlWriting === sqlWritingFor(id) }).toEqual({ id, same: true });
    }
  });

  test("a package naming a SQL writing function outside the shared vocabulary is refused by its slot", () => {
    // The SDK's validator reads a name for its form only, so such a manifest reaches the composer only past admission,
    // which refuses it: the composer raises it as a host defect, naming the engine, the name and the slot.
    const own = `own${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const cases: [(writing: Record<string, Record<string, unknown>>) => void, string, string][] = [
      [
        (w) => ((w as Record<string, unknown>).escapeLiteral = "escapeLiteral"),
        "escapeLiteral",
        "sqlWriting.escapeLiteral",
      ],
      [(w) => ((w.export as Record<string, unknown>).typedLiteral = own), own, "sqlWriting.export.typedLiteral"],
      [
        (w) => ((w as Record<string, unknown>).quoteIdentifier = "binaryStandardHex"),
        "binaryStandardHex",
        "sqlWriting.quoteIdentifier",
      ],
    ];
    for (const [change, name, slot] of cases) {
      const manifest = admittedManifest("acmeunshared", (engine) => {
        const writing = structuredClone(engine.sqlWriting) as Record<string, Record<string, unknown>>;
        change(writing);
        engine.sqlWriting = writing;
      });
      expect(() => composeServerCatalog([admittedFor("acme-unshared", manifest)], [], STUDIO_GRANT_REGISTER)).toThrow(
        `acmeunshared names the SQL writing function ${JSON.stringify(name)} at ${slot}, which is none of Studio's shared SQL writing functions.`,
      );
    }
  });

  test("a package engine's statement grammar is its declaration's facts, composed once, each trailing clause compiled once", () => {
    const manifest = admittedManifest("acmegrammar", (engine) => {
      const grammar = (engine.sqlText as { grammar: Record<string, unknown> }).grammar;
      grammar.trailingLimitClauses = [{ source: "\\s+FORMAT\\s+\\w+\\s*$", flags: "i" }];
      grammar.confirmExemptForms = [["ALTER", "SESSION", "SET"]];
      grammar.dollarTags = false;
    });
    installServerCatalog(composeServerCatalog([admittedFor("acme-grammar", manifest)], [], STUDIO_GRANT_REGISTER));
    const { statementGrammar } = servedRecord("acmegrammar");
    if (statementGrammar === null) throw new Error("the record of acmegrammar holds no grammar, which it declares");
    const declared = (manifest.engines[0] as { sqlText: { grammar: GrammarFacts } }).sqlText.grammar;
    // The same record Studio composes its own engines' grammars with, from the package's facts as declared: the gate
    // keeps only the exempt forms the record grants when it reads them (statementAsks), so the record keeps the
    // declared forms as data.
    expect(statementGrammar).toEqual(grammarFromFacts(declared));
    expect(statementGrammar.confirmExemptForms).toEqual([["ALTER", "SESSION", "SET"]]);
    expect(statementGrammar.dollarTags).toBe(false);
    expect(Object.isFrozen(statementGrammar)).toBe(true);
    // Compiled at composition, once: every read of the record answers the same expression.
    const [clause] = statementGrammar.trailingLimitClauses ?? [];
    expect(clause).toBeInstanceOf(RegExp);
    expect([clause?.source, clause?.flags]).toEqual(["\\s+FORMAT\\s+\\w+\\s*$", "i"]);
    expect(servedRecord("acmegrammar").statementGrammar?.trailingLimitClauses?.[0]).toBe(clause as RegExp);
  });

  test("composing a set that still conflicts, or an engine both served and unavailable, is a host defect", () => {
    const one = admittedFor("acme-dup-a", admittedManifest("acmedup"));
    const two = admittedFor("acme-dup-b", admittedManifest("acmedup"));
    expect(() => composeServerCatalog([one, two], [], STUDIO_GRANT_REGISTER)).toThrow(
      "composeServerCatalog: the admitted packages still conflict (acme-dup-a 1.0.0 engine-id, acme-dup-b 1.0.0 engine-id): boot refuses every claimant before it composes",
    );
    expect(() =>
      composeServerCatalog(
        [one],
        [{ name: "acme-x", version: "1.0.0", engines: ["acmedup"], code: "PROVIDER_LOAD_FAILED" }],
        STUDIO_GRANT_REGISTER,
      ),
    ).toThrow("composeServerCatalog: an engine of an admitted package is also named by a refused package's lock entry");
  });

  test("a field rule naming a check refuses a value with core's sentence naming the field, and passes an empty field", () => {
    installServerCatalog(
      composeServerCatalog(
        [admittedFor("acme-check", admittedManifest("acmecheck", withFieldRules))],
        [],
        STUDIO_GRANT_REGISTER,
      ),
    );
    const rules = servedRecord("acmecheck").fieldRules;
    const base = { host: "db.local", user: "writer" };
    expect(connectionFieldRefusal(rules, connectionOf("acmecheck", { ...base, password: randomUUID() }))).toBe(
      unboundCheck("password"),
    );
    for (const password of [undefined, null, ""]) {
      expect(connectionFieldRefusal(rules, connectionOf("acmecheck", { ...base, password }))).toBeUndefined();
    }
  });
});

describe("the set rules", () => {
  /** Every order of `items`. */
  function permutations<T>(items: readonly T[]): T[][] {
    if (items.length <= 1) return [[...items]];
    return items.flatMap((item, index) =>
      permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item].concat(rest)),
    );
  }

  /** `name version rule` of each conflict, the set read against `register` (Studio's own unless named). */
  const named = (packages: readonly AdmittedForCatalog[], register: GrantRegister = STUDIO_GRANT_REGISTER) =>
    catalogConflicts(packages, register).map(({ name, version, rule }) => `${name} ${version} ${rule}`);

  test("a fence alias or an engine id two claimants state refuses every admitted claimant, whatever their order", () => {
    const bundledAlias = admittedFor(
      "acme-alias-bundled",
      admittedManifest("acmealiasa", (engine) => {
        (engine.editor as Record<string, unknown>).fenceAliases = [SHIPPED_DATABASE_TYPES[0]];
      }),
    );
    const sharedA = admittedFor(
      "acme-alias-shared-a",
      admittedManifest("acmealiasb", (engine) => {
        (engine.editor as Record<string, unknown>).fenceAliases = ["acmeshared"];
      }),
    );
    const sharedB = admittedFor(
      "acme-alias-shared-b",
      admittedManifest("acmealiasc", (engine) => {
        (engine.editor as Record<string, unknown>).fenceAliases = ["acmeshared"];
      }),
    );
    const namesOther = admittedFor(
      "acme-alias-names",
      admittedManifest("acmealiasd", (engine) => {
        (engine.editor as Record<string, unknown>).fenceAliases = ["acmealiase"];
      }),
    );
    const named_ = admittedFor("acme-alias-named", admittedManifest("acmealiase"));
    const sameId = admittedFor("acme-same-id", admittedManifest("acmealiasa"));
    const quiet = admittedFor("acme-quiet", admittedManifest("acmequiet"));
    const expected = [
      "acme-alias-bundled 1.0.0 engine-id",
      "acme-alias-bundled 1.0.0 fence-alias",
      "acme-alias-named 1.0.0 fence-alias",
      "acme-alias-names 1.0.0 fence-alias",
      "acme-alias-shared-a 1.0.0 fence-alias",
      "acme-alias-shared-b 1.0.0 fence-alias",
      "acme-same-id 1.0.0 engine-id",
    ];
    const all = [bundledAlias, sharedA, sharedB, namesOther, named_, sameId, quiet];
    expect(named(all)).toEqual(expected);
    for (const order of permutations([sharedA, sharedB, sameId])) {
      expect(named([...order, bundledAlias, namesOther, named_, quiet])).toEqual(expected);
    }
    for (const order of permutations([bundledAlias, namesOther, named_])) {
      expect(named([...order, sharedA, sharedB, sameId, quiet])).toEqual(expected);
    }
    // An alias that is a bundled engine id refuses the package, and so does a bundled alias.
    const bundledAliasOnly = admittedFor(
      "acme-bundled-alias",
      admittedManifest("acmebundledalias", (engine) => {
        (engine.editor as Record<string, unknown>).fenceAliases = ["pgsql"];
      }),
    );
    expect(named([bundledAliasOnly, quiet])).toEqual(["acme-bundled-alias 1.0.0 fence-alias"]);
    expect(named([quiet])).toEqual([]);
  });

  test("an engine id that is a bundled fence alias refuses the admitted claimant, so no fence tag names two engines", () => {
    const quiet = admittedFor("acme-quiet", admittedManifest("acmequiet"));
    const aliases = Object.keys(BUNDLED_FENCE_ALIASES);
    expect(aliases.length).toBeGreaterThan(0);
    for (const alias of aliases) {
      const claimant = admittedFor("acme-alias-id", admittedManifest(alias));
      expect(named([claimant, quiet])).toEqual(["acme-alias-id 1.0.0 engine-id"]);
      expect(() => composeServerCatalog([claimant], [], STUDIO_GRANT_REGISTER)).toThrow(
        "the admitted packages still conflict",
      );
    }
  });

  test("an editor fact stated otherwise than Studio's catalog refuses the admitted claimant, and one two packages state differently refuses both", () => {
    const language = (monacoId: string, accent: string) => (engine: EditableEngine) => {
      (engine.editor as Record<string, unknown>).language = {
        queryLanguage: "sql",
        monacoId,
        accent,
        console: false,
      };
    };
    // The sql tab type renders in Monaco's sql in Studio's catalog; sql's accent is blue there.
    const otherTab = admittedFor("acme-tab", admittedManifest("acmetab", language("json", "border-hue-cyan/40")));
    const otherAccent = admittedFor(
      "acme-accent",
      admittedManifest("acmeaccent", language("sql", "border-hue-red/40")),
    );
    const same = admittedFor("acme-same", admittedManifest("acmesame", language("sql", "border-hue-blue/40")));
    expect(named([otherTab, otherAccent, same])).toEqual([
      "acme-accent 1.0.0 editor-language",
      "acme-tab 1.0.0 tab-type",
    ]);
    // A dialect Studio's catalog states is read against its row there: a package stating it with another row is
    // refused, and one stating Studio's row is not, whatever another package states. A dialect Studio's catalog does
    // not state is read against the other packages stating it instead.
    // The dialect is the first one Studio's catalog states (`heldDialect`), with Studio's tab editor and editor
    // language for it; `offersCountQuery` is Studio's value, or its negation for a package stating another row.
    const held = heldDialect();
    const { monacoId } = BUNDLED_DIALECT_EDITORS[held.name];
    const heldLanguage = BUNDLED_EDITOR_LANGUAGES[monacoId as keyof typeof BUNDLED_EDITOR_LANGUAGES];
    const stating = (offersCountQuery: boolean) => (engine: EditableEngine) => {
      (engine.editor as Record<string, unknown>).dialect = {
        name: held.name,
        offersColumnProfiling: held.row.offersColumnProfiling,
        offersCodeGeneration: held.row.offersCodeGeneration,
        offersCountQuery,
        offersSqlExport: held.row.offersSqlExport,
        historyMask: held.row.historyMask,
        generators: held.row.generators,
      };
      (engine.editor as Record<string, unknown>).language = {
        queryLanguage: "json",
        monacoId,
        accent: heldLanguage.accent,
        console: heldLanguage.console,
      };
    };
    const studioRow = admittedFor(
      "acme-dialect-a",
      admittedManifest("acmedialecta", stating(held.row.offersCountQuery)),
    );
    const otherRow = admittedFor(
      "acme-dialect-b",
      admittedManifest("acmedialectb", stating(!held.row.offersCountQuery)),
    );
    const otherRowToo = admittedFor(
      "acme-dialect-c",
      admittedManifest("acmedialectc", stating(!held.row.offersCountQuery)),
    );
    expect(named([studioRow, otherRow, otherRowToo])).toEqual([
      "acme-dialect-b 1.0.0 query-dialect",
      "acme-dialect-c 1.0.0 query-dialect",
    ]);
    expect(named([studioRow])).toEqual([]);
  });

  test("a package engine's console stated as data reaches its client entry, and a bundled language stated with console data under its Monaco id is refused as editor-language", () => {
    // A language this build bundles that is none of the installed editor's own, read from the bundled rows rather than
    // named. No bundled language is a console since the last console engine moved into its provider package, so the
    // package that states the bundled row alike states it as it is, and the other states console data under its id.
    const bundled = Object.entries<{
      readonly accent: string;
      readonly console: boolean;
      readonly consoleData?: ConsoleData;
    }>(BUNDLED_EDITOR_LANGUAGES).find(([id]) => !MONACO_OWN_LANGUAGES.includes(id));
    if (bundled === undefined) throw new Error("this build bundles no language of its own");
    const [bundledId, bundledLanguage] = bundled;
    const bundledData = bundledLanguage.consoleData;
    const consoleOf =
      (monacoId: string, accent: string, consoleData: ConsoleData | undefined, statesConsole = true) =>
      (engine: EditableEngine) => {
        (engine.editor as Record<string, unknown>).dialect = {
          name: `${engine.id}tab`,
          offersColumnProfiling: false,
          offersCodeGeneration: false,
          offersCountQuery: false,
          offersSqlExport: false,
          historyMask: null,
          generators: null,
        };
        (engine.editor as Record<string, unknown>).language = {
          queryLanguage: "json",
          monacoId,
          accent,
          console: statesConsole,
          ...(consoleData === undefined ? {} : { consoleData: structuredClone(consoleData) }),
        };
        (engine as Record<string, unknown>).sqlText = null;
        (engine as Record<string, unknown>).sqlWriting = null;
        (engine as Record<string, unknown>).migrationDdl = null;
      };
    const alike = admittedFor(
      "acme-alike",
      admittedManifest("acmealike", consoleOf(bundledId, bundledLanguage.accent, bundledData, bundledLanguage.console)),
    );
    const other = admittedFor(
      "acme-other",
      admittedManifest("acmeother", consoleOf(bundledId, bundledLanguage.accent, CONSOLE_ROUTE_DATA)),
    );
    const own = admittedFor(
      "acme-own",
      admittedManifest("acmeown", consoleOf("acme-console", "border-hue-teal/40", CONSOLE_ROUTE_DATA)),
    );

    expect(named([alike, other, own])).toEqual(["acme-other 1.0.0 editor-language"]);
    const served = composeServerCatalog([alike, own], [], STUDIO_GRANT_REGISTER).engines;
    expect(served.get("acmeown")?.client.editor.language).toEqual({
      accent: "border-hue-teal/40",
      console: true,
      consoleData: CONSOLE_ROUTE_DATA,
    });
    expect(served.get("acmeown")?.client.editor.tabEditor).toEqual({ monacoId: "acme-console" });
    expect(served.get("acmealike")?.client.editor.language).toEqual(bundledLanguage);
    // A bundled language stating no console data carries no member for it.
    const dataless = Object.values(BUNDLED_EDITOR_LANGUAGES).filter(
      (language) => !Object.hasOwn(language, "consoleData"),
    );
    expect(dataless.length).toBeGreaterThan(0);
    for (const language of dataless) expect(Object.keys(language)).toEqual(["accent", "console"]);
  });

  test("a package tokenizer stated as data under a Monaco id a bundled language holds is refused as editor-language, and two packages stating one tokenizer id differently are both refused", () => {
    // A bundled language that is no console and none of the installed editor's own, read at run time, so no engine id
    // is written here; the packages state its accent and console alike, so only the tokenizer differs.
    const bundled = Object.entries<{ readonly accent: string; readonly console: boolean }>(
      BUNDLED_EDITOR_LANGUAGES,
    ).find(([id, language]) => !language.console && !MONACO_OWN_LANGUAGES.includes(id));
    if (bundled === undefined) throw new Error("this build bundles no language of its own that is no console");
    const [bundledId, bundledLanguage] = bundled;
    const tokenizer: EditorTokenizer = JSON.parse(readFileSync(TOKENIZER_FIXTURE_FILE, "utf8"));
    const otherTokenizer: EditorTokenizer = { ...tokenizer, lineComment: null };
    const ownId = `acme-${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const tokenizerOf =
      (monacoId: string, accent: string, tokenizerData: EditorTokenizer) => (engine: EditableEngine) => {
        (engine.editor as Record<string, unknown>).dialect = {
          name: `${engine.id}tab`,
          offersColumnProfiling: false,
          offersCodeGeneration: false,
          offersCountQuery: false,
          offersSqlExport: false,
          historyMask: null,
          generators: null,
        };
        (engine.editor as Record<string, unknown>).language = {
          queryLanguage: "json",
          monacoId,
          accent,
          console: false,
          tokenizerData: structuredClone(tokenizerData),
        };
        (engine as Record<string, unknown>).sqlText = null;
        (engine as Record<string, unknown>).sqlWriting = null;
        (engine as Record<string, unknown>).migrationDdl = null;
      };
    const held = admittedFor(
      "acme-held",
      admittedManifest("acmeheld", tokenizerOf(bundledId, bundledLanguage.accent, tokenizer)),
    );
    const first = admittedFor(
      "acme-first",
      admittedManifest("acmefirst", tokenizerOf(ownId, "border-hue-teal/40", tokenizer)),
    );
    const second = admittedFor(
      "acme-second",
      admittedManifest("acmesecond", tokenizerOf(ownId, "border-hue-teal/40", otherTokenizer)),
    );
    const alike = admittedFor(
      "acme-alike",
      admittedManifest("acmealike", tokenizerOf(ownId, "border-hue-teal/40", tokenizer)),
    );

    expect(named([held])).toEqual(["acme-held 1.0.0 editor-language"]);
    expect(named([first, second])).toEqual(["acme-first 1.0.0 editor-language", "acme-second 1.0.0 editor-language"]);
    expect(named([first, alike])).toEqual([]);
    const served = composeServerCatalog([first, alike], [], STUDIO_GRANT_REGISTER).engines;
    expect(served.get("acmefirst")?.client.editor.language).toEqual({
      accent: "border-hue-teal/40",
      console: false,
      tokenizerData: tokenizer,
    });
    expect(served.get("acmefirst")?.client.editor.tabEditor).toEqual({ monacoId: ownId });
  });

  /**
   * An edit stating a tab of the engine's own dialect in `monacoId`, its tokenizer the planted statement
   * language's (tests/helpers/planted-completions.ts) and `completionData` beside it, its object model the planted completion model.
   */
  const completingIn = (monacoId: string, completionData: EditorCompletion) => (engine: EditableEngine) => {
    (engine.editor as Record<string, unknown>).dialect = {
      name: `${engine.id}tab`,
      offersColumnProfiling: false,
      offersCodeGeneration: false,
      offersCountQuery: false,
      offersSqlExport: false,
      historyMask: null,
      generators: null,
    };
    (engine.editor as Record<string, unknown>).language = {
      queryLanguage: "json",
      monacoId,
      accent: "border-hue-teal/40",
      console: false,
      tokenizerData: statementTokenizer(),
      completionData: structuredClone(completionData),
    };
    (engine as Record<string, unknown>).objects = structuredClone(PLANTED_COMPLETION_MODEL);
    (engine as Record<string, unknown>).sqlText = null;
    (engine as Record<string, unknown>).sqlWriting = null;
    (engine as Record<string, unknown>).migrationDdl = null;
  };
  /** A manifest edit offering the object tree, which a declared object model asks for. */
  const offeringTree = (manifest: EditableManifest) => {
    const calls = manifest.calls as Record<string, Record<string, unknown>>;
    calls.objects = { ...calls.objects, tree: "offered", source: "offered" };
  };

  test("an editor language's completion data is served as stated", () => {
    const monacoId = `acme-${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const table = statementCompletion();
    const pkg = admittedFor(
      "acme-completing",
      admittedManifest("acmecompleting", completingIn(monacoId, table), [], offeringTree),
    );
    const server = composeServerCatalog([pkg], [], STUDIO_GRANT_REGISTER);
    expect(server.engines.get("acmecompleting")?.client.editor.language.completionData).toEqual(table);
    const client = clientCatalogOf(server.engines, server.unavailable, agentRailOfRecords(server.engines));
    const served = client.engines.find(({ id }) => id === "acmecompleting")?.client.editor.language;
    expect(canonicalJsonText(served?.completionData, "served")).toBe(canonicalJsonText(table, "stated"));
  });

  test("two engines stating one editor language with different completion data are refused", () => {
    const monacoId = `acme-${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const table = statementCompletion();
    // The same table with its word list one word shorter.
    const other: EditorCompletion = {
      ...table,
      wordLists: table.wordLists.map((list) => ({ ...list, words: list.words.slice(0, -1) })),
    };
    const first = admittedFor(
      "acme-first",
      admittedManifest("acmefirst", completingIn(monacoId, table), [], offeringTree),
    );
    const second = admittedFor(
      "acme-second",
      admittedManifest("acmesecond", completingIn(monacoId, other), [], offeringTree),
    );
    const alike = admittedFor(
      "acme-alike",
      admittedManifest("acmealike", completingIn(monacoId, table), [], offeringTree),
    );

    expect(named([first, second])).toEqual(["acme-first 1.0.0 editor-language", "acme-second 1.0.0 editor-language"]);
    expect(named([first, alike])).toEqual([]);
  });

  test("a dialect's request templates are part of its row: a package stating Studio's is admitted, and one stating others or none is refused as query-dialect", () => {
    // Studio's row is read on a bundled name: a package stating it is admitted, and one adding templates it lacks is
    // refused. On a name of the packages' own the rows are read against each other: other templates or none are refused.
    type MonacoId = keyof typeof BUNDLED_EDITOR_LANGUAGES;
    const stating =
      (name: string, offers: Record<string, unknown>, monacoId: MonacoId, generators: unknown) =>
      (engine: EditableEngine) => {
        const facts = BUNDLED_EDITOR_LANGUAGES[monacoId];
        (engine.editor as Record<string, unknown>).dialect = { name, ...offers, generators };
        (engine.editor as Record<string, unknown>).language = {
          queryLanguage: "json",
          monacoId,
          accent: facts.accent,
          console: facts.console,
        };
      };
    const templates = {
      table: {
        objectMember: "acmename",
        members: [
          { name: "acmefrom", value: "latest" },
          { name: "acmelimit", value: 50 },
        ],
      },
      select: {
        objectMember: "acmename",
        members: [
          { name: "acmefrom", value: "earliest" },
          { name: "acmelimit", value: 50 },
        ],
      },
    };
    const [first, ...rest] = templates.select.members;
    const changed = {
      ...templates,
      select: { ...templates.select, members: [{ ...first, value: `${String(first?.value)}x` }, ...rest] },
    };

    // A bundled dialect, read from Studio's catalog at run time: the first whose row states no request templates.
    const [bundled, row] = Object.entries(BUNDLED_QUERY_DIALECTS).find(([, entry]) => entry.generators === null) as [
      keyof typeof BUNDLED_QUERY_DIALECTS,
      (typeof BUNDLED_QUERY_DIALECTS)[keyof typeof BUNDLED_QUERY_DIALECTS],
    ];
    const bundledOffers = {
      offersColumnProfiling: row.offersColumnProfiling,
      offersCodeGeneration: row.offersCodeGeneration,
      offersCountQuery: row.offersCountQuery,
      offersSqlExport: row.offersSqlExport,
      historyMask: row.historyMask,
    };
    const bundledEditor = BUNDLED_DIALECT_EDITORS[bundled].monacoId as MonacoId;
    const studioRow = admittedFor(
      "acme-template-a",
      admittedManifest("acmetemplatea", stating(bundled, bundledOffers, bundledEditor, null)),
    );
    const addsTemplates = admittedFor(
      "acme-template-b",
      admittedManifest("acmetemplateb", stating(bundled, bundledOffers, bundledEditor, templates)),
    );
    expect(named([studioRow, addsTemplates])).toEqual(["acme-template-b 1.0.0 query-dialect"]);
    expect(named([studioRow])).toEqual([]);

    // A dialect of the packages' own naming, rendered in the editor Studio's catalog renders the bundled dialect in.
    const own = `x${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const ownOffers = {
      offersColumnProfiling: false,
      offersCodeGeneration: false,
      offersCountQuery: false,
      offersSqlExport: true,
      historyMask: null,
    };
    const ownEditor = bundledEditor;
    const ownOf = (name: string, generators: unknown) =>
      admittedFor(
        `acme-template-${name}`,
        admittedManifest(`acmetemplate${name}`, stating(own, ownOffers, ownEditor, generators)),
      );
    const ownA = ownOf("c", templates);
    const ownB = ownOf("d", templates);
    const ownOther = ownOf("e", changed);
    const ownNone = ownOf("f", null);
    expect(templates.select.members.length).toBeGreaterThan(0);
    expect(named([ownA, ownB])).toEqual([]);
    expect(named([ownA, ownOther])).toEqual([
      "acme-template-c 1.0.0 query-dialect",
      "acme-template-e 1.0.0 query-dialect",
    ]);
    expect(named([ownA, ownNone])).toEqual([
      "acme-template-c 1.0.0 query-dialect",
      "acme-template-f 1.0.0 query-dialect",
    ]);
  });

  test("a package's dialect named as a bundled one with another row, or its tab type in another editor, is a catalog conflict", () => {
    // Every name a package states here is read from Studio's catalog at run time or generated.
    type MonacoId = keyof typeof BUNDLED_EDITOR_LANGUAGES;
    const stating =
      (name: string, row: Record<string, unknown>, queryLanguage: string, monacoId: MonacoId) =>
      (engine: EditableEngine) => {
        const facts = BUNDLED_EDITOR_LANGUAGES[monacoId];
        (engine.editor as Record<string, unknown>).dialect = {
          name,
          offersColumnProfiling: false,
          offersCodeGeneration: false,
          offersCountQuery: false,
          offersSqlExport: false,
          historyMask: null,
          generators: null,
          ...row,
        };
        (engine.editor as Record<string, unknown>).language = {
          queryLanguage,
          monacoId,
          accent: facts.accent,
          console: facts.console,
        };
      };
    const editorOf = (tabType: string) =>
      BUNDLED_DIALECT_EDITORS[tabType as keyof typeof BUNDLED_DIALECT_EDITORS].monacoId as MonacoId;
    const refused = (packages: readonly AdmittedForCatalog[]) => {
      expect(() => composeServerCatalog(packages, [], STUDIO_GRANT_REGISTER)).toThrow(
        "the admitted packages still conflict",
      );
    };
    const quiet = admittedFor("acme-own-quiet", admittedManifest("acmeownquiet"));

    // A bundled dialect name stated with Studio's row but one offer changed: the dialect rule alone.
    const [bundled, bundledRow] = Object.entries(BUNDLED_QUERY_DIALECTS)[0] as [
      string,
      (typeof BUNDLED_QUERY_DIALECTS)[keyof typeof BUNDLED_QUERY_DIALECTS],
    ];
    const changedRow = {
      offersColumnProfiling: bundledRow.offersColumnProfiling,
      offersCodeGeneration: !bundledRow.offersCodeGeneration,
      offersCountQuery: bundledRow.offersCountQuery,
      offersSqlExport: bundledRow.offersSqlExport,
      historyMask: bundledRow.historyMask,
      generators: bundledRow.generators,
    };
    const shadow = admittedFor(
      "acme-own-shadow",
      admittedManifest("acmeownshadow", stating(bundled, changedRow, "json", editorOf(bundled))),
    );
    expect(named([shadow, quiet])).toEqual(["acme-own-shadow 1.0.0 query-dialect"]);
    refused([shadow, quiet]);

    // A dialect of the package's own naming equal to a query language's tab type opens its tabs under that tab type,
    // so it must render them in the editor Studio's catalog renders that tab type in.
    const languageTab = QUERY_LANGUAGE_TAB_TYPES.sql;
    const otherEditor = (Object.keys(BUNDLED_EDITOR_LANGUAGES) as MonacoId[]).find(
      (monacoId) => monacoId !== editorOf(languageTab),
    ) as MonacoId;
    const otherTab = admittedFor(
      "acme-own-tab",
      admittedManifest("acmeowntab", stating(languageTab, {}, "sql", otherEditor)),
    );
    const sameTab = admittedFor(
      "acme-own-same-tab",
      admittedManifest("acmeownsametab", stating(languageTab, {}, "sql", editorOf(languageTab))),
    );
    expect(named([otherTab, quiet])).toEqual(["acme-own-tab 1.0.0 tab-type"]);
    refused([otherTab, quiet]);
    expect(named([sameTab, quiet])).toEqual([]);

    // A dialect no bundled engine states: two packages stating it with two rows are both refused, with one row neither.
    const own = `x${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const ownEditor = editorOf(bundled);
    const ownA = admittedFor("acme-own-a", admittedManifest("acmeowna", stating(own, {}, "json", ownEditor)));
    const ownB = admittedFor(
      "acme-own-b",
      admittedManifest("acmeownb", stating(own, { offersSqlExport: true }, "json", ownEditor)),
    );
    const ownC = admittedFor("acme-own-c", admittedManifest("acmeownc", stating(own, {}, "json", ownEditor)));
    expect(named([ownA, ownB, quiet])).toEqual(["acme-own-a 1.0.0 query-dialect", "acme-own-b 1.0.0 query-dialect"]);
    refused([ownA, ownB, quiet]);
    expect(named([ownA, ownC, quiet])).toEqual([]);
    expect(named([ownA, quiet])).toEqual([]);
  });

  /** A statement language name generated at run time, never written here. */
  const generatedLanguage = () => `acme${randomUUID().replaceAll("-", "").slice(0, 12)}`;

  /**
   * An MCP statement tool name generated at run time, of the schema's form, never written here. Every plant granting
   * two languages hands each its own, since the `mcp-tool` rule refuses two granted languages stating one tool.
   */
  const generatedTool = () => `run_acme${randomUUID().replaceAll("-", "").slice(0, 12)}_read`;

  /**
   * Package `name` serving engine `engine`, whose declaration states `data` and requests its name as its agent
   * language, with the register row granting that name under the digest of the data it declares.
   */
  function languagePackage(name: string, engine: string, data: NonNullable<StatementLanguageData>) {
    const manifest = admittedManifest(engine, (declared) => {
      declared.agent = { statementLanguage: data.name, overlay: { dialect: null, grounding: null } };
      withStatementLanguageData(declared, data);
    });
    const pkg = admittedFor(name, manifest);
    const row = packageRow(pkg, engine, {
      statementLanguage: data.name,
      languageSha256: declaredLanguageSha256(manifest),
    });
    return { pkg, manifest, row };
  }

  /** A register of `rows`, read as Studio reads its own. */
  const registerOf = (rows: readonly RegisterRow[]) => parseGrantRegister([...rows], LEGACY_ENGINE_IDS);

  test("a package whose granted statement language name a module language, a bundled language or another package holds is refused as PROVIDER_CATALOG_CONFLICT", () => {
    const language = generatedLanguage();
    const one = languagePackage("acme-language-one", "acmelanguageone", acmereadData(language, generatedTool()));
    const two = languagePackage("acme-language-two", "acmelanguagetwo", acmereadData(language, generatedTool()));
    const quiet = languagePackage(
      "acme-language-quiet",
      "acmelanguagequiet",
      acmereadData(generatedLanguage(), generatedTool()),
    );
    const register = registerOf([one.row, two.row, quiet.row]);
    const expected = ["acme-language-one 1.0.0 statement-language", "acme-language-two 1.0.0 statement-language"];
    for (const order of permutations([one, two, quiet])) {
      expect(
        named(
          order.map(({ pkg }) => pkg),
          register,
        ),
      ).toEqual(expected);
    }
    // Composing the set is the host defect boot never reaches: it refuses both before it composes.
    expect(() => composeServerCatalog([one.pkg, two.pkg, quiet.pkg], [], register)).toThrow(
      "the admitted packages still conflict (acme-language-one 1.0.0 statement-language, acme-language-two 1.0.0 statement-language)",
    );

    // Two engines of one package granted one name: the package is refused, as two packages are.
    const raw = rawManifest("acmetwoa");
    const second = structuredClone(raw.engines[0]) as EditableEngine;
    second.id = "acmetwob";
    raw.engines.push(second);
    const compatibility = raw.compatibility as Record<string, unknown>[];
    compatibility.push({ ...structuredClone(compatibility[0]), engine: "acmetwob" });
    const shared = acmereadData(generatedLanguage(), generatedTool());
    raw.engines.forEach((engine, index) => {
      engine.agent = { statementLanguage: shared.name, overlay: { dialect: null, grounding: null } };
      // One name, each engine its own MCP tool, so only the language rule reads the pair.
      withStatementLanguageData(engine, index === 0 ? shared : acmereadData(shared.name, generatedTool()));
    });
    const verdict = VALIDATOR.validate(raw);
    if (!verdict.admitted) throw new Error(`the two-engine manifest is refused: ${JSON.stringify(verdict.refusals)}`);
    const twoEngines = admittedFor("acme-two-engines", verdict.manifest);
    const rows = verdict.manifest.engines.map((engine) =>
      packageRow(twoEngines, engine.id, {
        statementLanguage: shared.name,
        languageSha256: languageDataSha256(engine.statementLanguageData as NonNullable<StatementLanguageData>),
      }),
    );
    expect(named([twoEngines], registerOf(rows))).toEqual(["acme-two-engines 1.0.0 statement-language"]);

    // Every language agent mode holds with nothing installed, each read from its registry, granted to a package as its
    // data's name: SQL aside, which the SDK refuses as a data name.
    const held = Object.keys(AGENT_LANGUAGE_COPY).filter((name) => name !== DEFAULT_STATEMENT_LANGUAGE);
    expect(held.length).toBeGreaterThan(0);
    for (const name of held) {
      const claimant = languagePackage("acme-held", "acmeheld", acmereadData(name, generatedTool()));
      expect(named([claimant.pkg, quiet.pkg], registerOf([claimant.row, quiet.row])), name).toEqual([
        "acme-held 1.0.0 statement-language",
      ]);
    }
    // The name is read, not the agent part: data named a module language with no agent part, granted, is refused too.
    const moduleName = held[0] as string;
    const silent = languagePackage("acme-silent", "acmesilent", { ...acmereadData(moduleName), agent: null });
    expect(named([silent.pkg], registerOf([silent.row]))).toEqual(["acme-silent 1.0.0 statement-language"]);

    // The refusal names the package and the rule, and neither it nor its sentence holds the language's name.
    const [conflict] = catalogConflicts([one.pkg, quiet.pkg, two.pkg], register);
    const refusal = catalogConflictRefusal(conflict as NonNullable<typeof conflict>, "statement-language");
    expect([refusal.code, refusal.rule, refusal.name, refusal.version, refusal.sentence]).toEqual([
      "PROVIDER_CATALOG_CONFLICT",
      "statement-language",
      "acme-language-one",
      "1.0.0",
      "PROVIDER_CATALOG_CONFLICT: acme-language-one 1.0.0: it is granted a statement language Studio's catalog holds or another engine is granted",
    ]);
    expect(`${JSON.stringify(conflict)} ${refusal.sentence}`).not.toContain(language);
  });

  test("a statement language a package's row does not grant, or SQL, is no catalog conflict", () => {
    const language = generatedLanguage();
    const one = languagePackage("acme-language-one", "acmelanguageone", acmereadData(language));
    const two = languagePackage("acme-language-two", "acmelanguagetwo", acmereadData(language));
    const packages = [one.pkg, two.pkg];
    // Only one granted, and neither: no registry composes the other's name, so nothing collides.
    expect(named(packages, registerOf([one.row]))).toEqual([]);
    expect(named(packages, registerOf([]))).toEqual([]);
    expect(named(packages)).toEqual([]);
    // A row reviewing another digest of the data grants no language.
    const otherDigest = packageRow(two.pkg, "acmelanguagetwo", {
      statementLanguage: language,
      languageSha256: declaredLanguageSha256(one.manifest),
    });
    expect(named(packages, registerOf([one.row, otherDigest]))).toEqual([]);
    // Two packages stating no data, each granted SQL by its row: the rule reads no engine without data.
    const sqlOne = admittedFor("acme-sql-one", admittedManifest("acmesqlone"));
    const sqlTwo = admittedFor("acme-sql-two", admittedManifest("acmesqltwo"));
    const sqlRows = [
      packageRow(sqlOne, "acmesqlone", { statementLanguage: "sql" }),
      packageRow(sqlTwo, "acmesqltwo", { statementLanguage: "sql" }),
    ];
    expect(named([sqlOne, sqlTwo], registerOf(sqlRows))).toEqual([]);
    // A package granted a name no one else holds.
    const unique = languagePackage("acme-unique", "acmeunique", acmereadData(generatedLanguage()));
    expect(named([unique.pkg], registerOf([unique.row]))).toEqual([]);
  });

  /** `name version rule` of each conflict the module languages' tools `tools` refuse, the set read against `register`. */
  const moduleNamed = (packages: readonly AdmittedForCatalog[], register: GrantRegister, tools: readonly string[]) =>
    moduleMcpToolConflicts(packages, register, tools).map(({ name, version, rule }) => `${name} ${version} ${rule}`);

  test("a package whose MCP tool name a module tool, a bundled language or another package holds is refused as PROVIDER_CATALOG_CONFLICT", () => {
    const tool = generatedTool();
    const oneLanguage = generatedLanguage();
    const one = languagePackage("acme-tool-one", "acmetoolone", acmereadData(oneLanguage, tool));
    const two = languagePackage("acme-tool-two", "acmetooltwo", acmereadData(generatedLanguage(), tool));
    const quiet = languagePackage(
      "acme-tool-quiet",
      "acmetoolquiet",
      acmereadData(generatedLanguage(), generatedTool()),
    );
    const register = registerOf([one.row, two.row, quiet.row]);
    const expected = ["acme-tool-one 1.0.0 mcp-tool", "acme-tool-two 1.0.0 mcp-tool"];
    for (const order of permutations([one, two, quiet])) {
      expect(
        named(
          order.map(({ pkg }) => pkg),
          register,
        ),
      ).toEqual(expected);
    }
    // Composing the set is the host defect boot never reaches: it refuses both before it composes.
    expect(() => composeServerCatalog([one.pkg, two.pkg, quiet.pkg], [], register)).toThrow(
      "the admitted packages still conflict (acme-tool-one 1.0.0 mcp-tool, acme-tool-two 1.0.0 mcp-tool)",
    );

    // Every tool a bundled declared language states, read from its record, stated by a granted package.
    const bundledTools = [...LEGACY_ENGINES.values()].flatMap(
      (record) => record.statementLanguageData?.agent?.mcp?.tool ?? [],
    );
    // The MCP tools every shipped engine's declared language states, over the union, so the pin does not change when an
    // engine moves; the legacy records state exactly the legacy declarations' tools, and the loop holds the rule for
    // each of them.
    const shippedTools = shippedEngines().flatMap(({ layout, declaration }) => {
      const tool = declaration.statementLanguageData?.agent?.mcp?.tool;
      return tool === undefined ? [] : [{ layout, tool }];
    });
    expect(shippedTools.length).toBeGreaterThan(0);
    expect(bundledTools).toEqual(shippedTools.filter(({ layout }) => layout === "legacy").map(({ tool }) => tool));
    for (const bundled of bundledTools) {
      const claimant = languagePackage("acme-bundled", "acmebundled", acmereadData(generatedLanguage(), bundled));
      expect(named([claimant.pkg, quiet.pkg], registerOf([claimant.row, quiet.row])), bundled).toEqual([
        "acme-bundled 1.0.0 mcp-tool",
      ]);
    }

    // Every module language's tool, which only the agent holds: refused by the list boot's caller hands, and by no
    // rule the db layer reads alone.
    expect(MODULE_MCP_TOOLS.length).toBeGreaterThan(0);
    for (const held of MODULE_MCP_TOOLS) {
      const claimant = languagePackage("acme-module", "acmemodule", acmereadData(generatedLanguage(), held));
      const heldRegister = registerOf([claimant.row, quiet.row]);
      expect(named([claimant.pkg, quiet.pkg], heldRegister), held).toEqual([]);
      expect(moduleNamed([claimant.pkg, quiet.pkg], heldRegister, MODULE_MCP_TOOLS), held).toEqual([
        "acme-module 1.0.0 mcp-tool",
      ]);
      expect(moduleNamed([claimant.pkg, quiet.pkg], heldRegister, []), held).toEqual([]);
    }
    // The module rule answers in name order, whatever the packages' order.
    const moduleTool = MODULE_MCP_TOOLS[0] as string;
    const first = languagePackage("acme-module-a", "acmemodulea", acmereadData(generatedLanguage(), moduleTool));
    const second = languagePackage("acme-module-b", "acmemoduleb", acmereadData(generatedLanguage(), moduleTool));
    for (const order of permutations([first, second, quiet])) {
      expect(
        moduleNamed(
          order.map(({ pkg }) => pkg),
          registerOf([first.row, second.row, quiet.row]),
          MODULE_MCP_TOOLS,
        ),
      ).toEqual(["acme-module-a 1.0.0 mcp-tool", "acme-module-b 1.0.0 mcp-tool"]);
    }

    // Two engines of one package granted two languages of one tool: the package is refused, as two packages are.
    const raw = rawManifest("acmetoolsa");
    const second_ = structuredClone(raw.engines[0]) as EditableEngine;
    second_.id = "acmetoolsb";
    raw.engines.push(second_);
    const compatibility = raw.compatibility as Record<string, unknown>[];
    compatibility.push({ ...structuredClone(compatibility[0]), engine: "acmetoolsb" });
    const shared = generatedTool();
    const data = raw.engines.map(() => acmereadData(generatedLanguage(), shared));
    raw.engines.forEach((engine, index) => {
      const stated = data[index] as NonNullable<StatementLanguageData>;
      engine.agent = { statementLanguage: stated.name, overlay: { dialect: null, grounding: null } };
      withStatementLanguageData(engine, stated);
    });
    const verdict = VALIDATOR.validate(raw);
    if (!verdict.admitted) throw new Error(`the two-engine manifest is refused: ${JSON.stringify(verdict.refusals)}`);
    const twoEngines = admittedFor("acme-two-tools", verdict.manifest);
    const rows = verdict.manifest.engines.map((engine) =>
      packageRow(twoEngines, engine.id, {
        statementLanguage: engine.statementLanguageData?.name ?? null,
        languageSha256: languageDataSha256(engine.statementLanguageData as NonNullable<StatementLanguageData>),
      }),
    );
    expect(named([twoEngines], registerOf(rows))).toEqual(["acme-two-tools 1.0.0 mcp-tool"]);

    // A pair sharing a language and a tool breaks both rules; the language's comes first, so it names the refusal.
    const both = languagePackage("acme-both", "acmeboth", acmereadData(oneLanguage, tool));
    expect(named([one.pkg, both.pkg], registerOf([one.row, both.row]))).toEqual([
      "acme-both 1.0.0 statement-language",
      "acme-both 1.0.0 mcp-tool",
      "acme-tool-one 1.0.0 statement-language",
      "acme-tool-one 1.0.0 mcp-tool",
    ]);

    // The refusal names the package and the rule, and neither it nor its sentence holds the tool's name.
    const [conflict] = catalogConflicts([one.pkg, quiet.pkg, two.pkg], register);
    const refusal = catalogConflictRefusal(conflict as NonNullable<typeof conflict>, "mcp-tool");
    expect([refusal.code, refusal.rule, refusal.name, refusal.version, refusal.sentence]).toEqual([
      "PROVIDER_CATALOG_CONFLICT",
      "mcp-tool",
      "acme-tool-one",
      "1.0.0",
      "PROVIDER_CATALOG_CONFLICT: acme-tool-one 1.0.0: it is granted a statement language whose MCP statement tool Studio's catalog or another engine's granted language holds",
    ]);
    expect(`${JSON.stringify(conflict)} ${refusal.sentence}`).not.toContain(tool);
  });

  test("an MCP tool a package's row does not grant, or a language with no MCP tool, is no catalog conflict", () => {
    const tool = generatedTool();
    const one = languagePackage("acme-tool-one", "acmetoolone", acmereadData(generatedLanguage(), tool));
    const two = languagePackage("acme-tool-two", "acmetooltwo", acmereadData(generatedLanguage(), tool));
    const packages = [one.pkg, two.pkg];
    // Only one granted, and neither: no registry composes the other's tool, so nothing collides.
    expect(named(packages, registerOf([one.row]))).toEqual([]);
    expect(named(packages, registerOf([]))).toEqual([]);
    expect(named(packages)).toEqual([]);
    // A module language's tool stated by a package no row grants is no conflict either.
    const moduleTool = MODULE_MCP_TOOLS[0] as string;
    const ungranted = languagePackage("acme-module", "acmemodule", acmereadData(generatedLanguage(), moduleTool));
    expect(moduleNamed([ungranted.pkg], registerOf([]), MODULE_MCP_TOOLS)).toEqual([]);
    // A granted language with no MCP tool beside a granted one stating a tool.
    const silentData = { ...acmereadData(generatedLanguage()), agent: { ...acmereadData().agent, mcp: null } };
    const silent = languagePackage("acme-no-tool", "acmenotool", silentData as NonNullable<StatementLanguageData>);
    expect(named([silent.pkg, one.pkg], registerOf([silent.row, one.row]))).toEqual([]);
    expect(moduleNamed([silent.pkg, one.pkg], registerOf([silent.row, one.row]), MODULE_MCP_TOOLS)).toEqual([]);
    // A granted language with no agent part at all.
    const quietData = { ...acmereadData(generatedLanguage()), agent: null };
    const quiet = languagePackage("acme-no-agent", "acmenoagent", quietData);
    expect(named([quiet.pkg, one.pkg], registerOf([quiet.row, one.row]))).toEqual([]);
    // A granted SQL package, which states no data, beside a granted tool-stating one.
    const sql = admittedFor("acme-sql", admittedManifest("acmesql"));
    const sqlRow = packageRow(sql, "acmesql", { statementLanguage: "sql" });
    expect(named([sql, one.pkg], registerOf([sqlRow, one.row]))).toEqual([]);
    expect(moduleNamed([sql, one.pkg], registerOf([sqlRow, one.row]), MODULE_MCP_TOOLS)).toEqual([]);
  });

  /** A package `name` serving engine `id`, whose paste states a URL form listing `schemes`. */
  const formPackage = (name: string, id: string, schemes: readonly string[]) =>
    admittedFor(
      name,
      admittedManifest(id, withUrlForm({ schemes: schemes.map((scheme) => [scheme, 7000, null] as const) })),
    );

  /**
   * The schemes a bundled paste row claims, read from its own formats: the leading scheme of each format, kept only
   * where the row claims the bare text `<scheme>://`, so the test spells no reader's knowledge of its own.
   */
  const claimedSchemes = (paste: (typeof CONNECTION_STRING_PASTES)[number]["paste"]) =>
    paste.formats
      .map((format) => /^[a-z][a-z0-9+.-]*/.exec(format)?.[0])
      .filter((scheme): scheme is string => scheme !== undefined && paste.claims(`${scheme}://`));

  test("a URL form's scheme a bundled paste reader claims, as its own or as an alias, refuses the package as paste-scheme", () => {
    const canonical = new Set(Object.values(ENGINE_URI_SCHEMES));
    const own = CONNECTION_STRING_PASTES.flatMap(({ paste }) => claimedSchemes(paste)).find((scheme) =>
      canonical.has(scheme),
    );
    // No bundled reader claims a scheme as an alias since Snowflake's moved into its package, so only an own scheme is
    // planted (backlog PP392).
    expect(
      CONNECTION_STRING_PASTES.filter(({ paste }) => !paste.catchAll)
        .flatMap(({ paste }) => claimedSchemes(paste))
        .filter((scheme) => !canonical.has(scheme)),
    ).toEqual([]);
    const quiet = admittedFor("acme-quiet", admittedManifest("acmequiet"));
    for (const scheme of [own]) {
      expect(scheme).toBeDefined();
      const claimant = formPackage("acme-url-claimant", "acmeurlclaim", [`acmeurlclaim`, scheme as string]);
      expect(named([claimant, quiet])).toEqual(["acme-url-claimant 1.0.0 paste-scheme"]);
      expect(() => composeServerCatalog([claimant], [], STUDIO_GRANT_REGISTER)).toThrow(
        "the admitted packages still conflict",
      );
    }
    // The refusal names the package and the rule, and neither it nor its sentence holds the scheme.
    const [conflict] = catalogConflicts(
      [formPackage("acme-url-own", "acmeurlown", [own as string])],
      STUDIO_GRANT_REGISTER,
    );
    const refusal = catalogConflictRefusal(conflict as NonNullable<typeof conflict>, "paste-scheme");
    expect([refusal.code, refusal.rule, refusal.name, refusal.version, refusal.sentence]).toEqual([
      "PROVIDER_CATALOG_CONFLICT",
      "paste-scheme",
      "acme-url-own",
      "1.0.0",
      "PROVIDER_CATALOG_CONFLICT: acme-url-own 1.0.0: it states a paste URL scheme a reader bundled with Studio claims or another package states",
    ]);
    expect(`${JSON.stringify(conflict)} ${refusal.sentence}`).not.toContain(`${own}`);
  });

  test("two packages whose URL forms list one scheme are both refused as paste-scheme, whatever the order", () => {
    const one = formPackage("acme-url-one", "acmeurlone", ["acmeurlone", "acmeurlshared"]);
    const two = formPackage("acme-url-two", "acmeurltwo", ["acmeurlshared"]);
    const quiet = formPackage("acme-url-quiet", "acmeurlquiet", ["acmeurlquiet"]);
    const expected = ["acme-url-one 1.0.0 paste-scheme", "acme-url-two 1.0.0 paste-scheme"];
    for (const order of permutations([one, two, quiet])) expect(named(order)).toEqual(expected);
  });

  test("a URL form listing a scheme no reader claims is kept, and a named reader is not read by the rule", () => {
    const form = formPackage("acme-url-kept", "acmeurlkept", ["acmeurlkept", "acmeurlkept+tls"]);
    const bundledScheme = Object.values(ENGINE_URI_SCHEMES)[0] as string;
    const reader = admittedFor(
      "acme-url-reader",
      admittedManifest("acmeurlreader", (engine) => {
        engine.connection.connectionString = {
          accepted: true,
          dialogOffersUri: false,
          scheme: bundledScheme,
          urlTls: null,
          paste: { reader: "pasteReader", catchAll: true, formats: [`${bundledScheme}://`, "acmeurlkept://"] },
          seedCheck: null,
        };
      }),
    );

    expect(named([form, reader])).toEqual([]);
    const catalog = composeServerCatalog([form, reader], [], STUDIO_GRANT_REGISTER);
    expect([...catalog.engines.keys()]).toContain("acmeurlkept");
  });

  test("two claims of one state directory name or variable refuse every claimant as state-directory, whatever the order", () => {
    /** Package `name` of engine `id` stating the state directory `directory` under variable `environment`. */
    const stating = (name: string, id: string, directory: string, environment: string, bundled = true) =>
      admittedFor(name, admittedManifest(id, undefined, [], withStateDirectory(directory, environment)), { bundled });
    const first = stating("acme-stated", "acmestated", "acme-state", "ACME_STATE_ROOT");
    const twin = stating("acme-stated-twin", "acmestatedtwin", "acme-state", "ACME_TWIN_ROOT");
    const variable = stating("acme-stated-variable", "acmestatedvar", "acme-other-state", "ACME_STATE_ROOT");
    const own = stating("acme-stated-own", "acmestatedown", "acme-own-state", "ACME_OWN_ROOT");
    const quiet = admittedFor("acme-quiet", admittedManifest("acmequiet"));

    for (const order of permutations([first, twin, quiet])) {
      expect(named(order)).toEqual(["acme-stated 1.0.0 state-directory", "acme-stated-twin 1.0.0 state-directory"]);
    }
    for (const order of permutations([variable, first, quiet])) {
      expect(named(order)).toEqual(["acme-stated 1.0.0 state-directory", "acme-stated-variable 1.0.0 state-directory"]);
    }
    expect(named([first, own, quiet])).toEqual([]);
    // An operator's package is a claimant too, though it is handed no directory.
    const operator = stating("acme-stated-operator", "acmestatedop", "acme-state", "ACME_OPERATOR_ROOT", false);
    expect(named([operator, first])).toEqual([
      "acme-stated 1.0.0 state-directory",
      "acme-stated-operator 1.0.0 state-directory",
    ]);
    // A legacy record's declaration is a claimant too: tests/unit/lib/db/server-catalog-legacy-state-directory.test.ts.
    expect(() => composeServerCatalog([first, twin], [], STUDIO_GRANT_REGISTER)).toThrow(
      "the admitted packages still conflict",
    );
    // The refusal names the package and the rule, and neither it nor its sentence holds the variable.
    const [conflict] = catalogConflicts([first, variable], STUDIO_GRANT_REGISTER);
    const refusal = catalogConflictRefusal(conflict as NonNullable<typeof conflict>, "state-directory");
    expect(refusal.sentence).toBe(
      "PROVIDER_CATALOG_CONFLICT: acme-stated 1.0.0: it states a state directory name or variable that an engine bundled with Studio or another package states",
    );
    expect(`${JSON.stringify(conflict)} ${refusal.sentence}`).not.toContain("ACME_STATE_ROOT");
  });

  test("a set rule refusal carries the package's name, version and rule and no value of its declaration", () => {
    const marker = "acmemarkerfence";
    const pkg = admittedFor(
      "acme-marked",
      admittedManifest("acmemarked", (engine) => {
        (engine.editor as Record<string, unknown>).fenceAliases = [marker];
        (engine.editor as Record<string, unknown>).language = {
          queryLanguage: "sql",
          monacoId: "sql",
          accent: "border-hue-red/40",
          console: false,
        };
      }),
    );
    const other = admittedFor(
      "acme-marked-other",
      admittedManifest("acmemarkedother", (engine) => {
        (engine.editor as Record<string, unknown>).fenceAliases = [marker];
      }),
    );
    const conflicts = catalogConflicts([pkg, other], STUDIO_GRANT_REGISTER);
    expect(conflicts.length).toBeGreaterThan(0);
    for (const conflict of conflicts) {
      expect(Object.keys(conflict).sort()).toEqual(["name", "rule", "version"]);
      const refusal = catalogConflictRefusal(conflict, conflict.rule);
      expect([refusal.code, refusal.rule, refusal.name, refusal.version]).toEqual([
        "PROVIDER_CATALOG_CONFLICT",
        conflict.rule,
        conflict.name,
        "1.0.0",
      ]);
      expect(refusal.sentence.startsWith(`PROVIDER_CATALOG_CONFLICT: ${conflict.name} 1.0.0: it `)).toBe(true);
      const text = `${JSON.stringify(conflict)} ${refusal.sentence}`;
      for (const value of [marker, 'acmemarked"', "border-hue-red", 'acmemarkedother"']) {
        expect(text).not.toContain(value);
      }
    }
  });
});

describe("a package engine's register row", () => {
  /** A register of `rows`, read as Studio reads its own. */
  const registerOf = (...rows: RegisterRow[]) => parseGrantRegister(rows, LEGACY_ENGINE_IDS);

  /** The grants of `id` in a catalog composed of `admitted` against `register`, installed and forgotten here. */
  function grantsOf(admitted: readonly AdmittedForCatalog[], register: ReturnType<typeof registerOf>, id: string) {
    installServerCatalog(composeServerCatalog(admitted, [], register));
    const grants = servedRecord(id).grants;
    forgetServerCatalog();
    return grants;
  }

  /** The grants of a package engine requesting the loosest claims with no register row. */
  const NO_ROW_GRANTS: EngineGrants = {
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
    ungrantedRefusals: UNGRANTED_SINGLE_WRITER_FILE_SENTENCE,
    opensLocalFile: true,
    hostPathFields: [],
    serverLevelAtAdmission: true,
    serverLevelAtCatalogChoice: false,
    sshTunnel: UNGRANTED_SSH_TUNNEL_SENTENCE,
    agentCredential: null,
    connectionFieldClasses: [],
    statementLanguage: null,
    agentReadings: [],
    ownWords: "code-only",
    servesOneSession: null,
    agentExecution: false,
    // No grant: the request, which states a language whatever the row.
    requestsStatementLanguage: true,
    catalogReadCommandShaped: false,
    redaction: { kind: "none" },
    readsSqlText: true,
    confirmExemptForms: [],
    decidesAlone: false,
    reviewedGrammar: false,
    reviewedLanguage: false,
  };

  /**
   * A row granting each claim its loosest value a package row may grant with no reviewed statement language data, the
   * three host members and the agent overlay's command-shaped catalog read granted: `readsSqlText` true and
   * `decidesAlone` false, since the register refuses a package row granting either loosening with no language digest.
   * It reviews no grammar, so its SQL text members grant nothing.
   */
  const LOOSEST_ROW = {
    writeReach: "none",
    readsFileAccessPosture: false,
    deniedFileAccessRefusal: null,
    singleWriterFile: true,
    readRootsRequired: false,
    agentCredentialForm: null,
    maskingExemptColumns: { column: "^acme_id$", reason: "An opaque id no rule needs to mask." },
    exposable: true,
    statementRead: true,
    metadataReadChangesState: false,
    agentCredentialRequired: false,
    opensLocalFile: false,
    hostPathFields: [],
    serverLevelWithoutDatabase: true,
    sshTunnel: null,
    agentCredential: { form: "pair", supersededBy: [] },
    statementLanguage: "sql",
    agentReadings: ["health", "storage", "sessions"],
    catalogReadCommandShaped: true,
    servesOneSession: "The engine serves its object tree from the editor's session in this test.",
    agentExecution: true,
    ownWords: "scrubbed",
    redaction: { kind: "sql", nameQuote: '"' },
    readsSqlText: true,
    confirmExemptForms: [],
    decidesAlone: false,
    grammarSha256: null,
    languageSha256: null,
    connectionFieldClasses: [],
  } as const satisfies RegisterGrants;

  test("a package record's grants are its register row for its name, version, digest and engine, and the restrictive value of every claim where no row exists", () => {
    const loose = admittedFor("acme-row", admittedManifest("acmerow", withLoosestClaims));
    const tight = admittedFor("acme-tight", admittedManifest("acmetight"));

    // The loosest request against the loosest row: every claim is the row's value.
    const granted = grantsOf([loose], registerOf(packageRow(loose, "acmerow", LOOSEST_ROW)), "acmerow");
    expect(granted).toEqual({
      writeReach: "none",
      readsFileAccessPosture: false,
      deniedFileAccessRefusal: null,
      singleWriterFile: true,
      readRootsRequired: false,
      agentCredentialForm: null,
      maskingExemptColumns: { column: "^acme_id$", reason: "An opaque id no rule needs to mask." },
      exposable: true,
      statementRead: true,
      metadataReadChangesState: false,
      agentCredentialRequired: false,
      readOnlyEnforced: true,
      ungrantedRefusals: null,
      opensLocalFile: false,
      hostPathFields: [],
      serverLevelAtAdmission: true,
      serverLevelAtCatalogChoice: true,
      sshTunnel: null,
      agentCredential: { form: "pair", supersededBy: [] },
      connectionFieldClasses: [],
      statementLanguage: "sql",
      // The request's readings the row holds, in the row's order.
      agentReadings: ["health", "sessions"],
      ownWords: "scrubbed",
      servesOneSession: LOOSEST_ROW.servesOneSession,
      agentExecution: true,
      requestsStatementLanguage: true,
      // The request's claim that its catalog read is a command, granted by the row's review of it.
      catalogReadCommandShaped: true,
      // The row reviews no grammar: every SQL text claim at its restrictive value.
      redaction: { kind: "none" },
      readsSqlText: true,
      confirmExemptForms: [],
      decidesAlone: false,
      reviewedGrammar: false,
      reviewedLanguage: false,
    });
    expect(Object.isFrozen(granted)).toBe(true);

    // A row more restrictive than the request on two claims: those two are the row's.
    const capped = grantsOf(
      [loose],
      registerOf(packageRow(loose, "acmerow", { ...LOOSEST_ROW, writeReach: "guarded", exposable: false })),
      "acmerow",
    );
    expect(capped).toEqual({ ...granted, writeReach: "guarded", exposable: false });

    // A request at the restrictive value of a claim against the loosest row: the request's (M-54).
    expect(grantsOf([tight], registerOf(packageRow(tight, "acmetight", LOOSEST_ROW)), "acmetight")).toMatchObject({
      writeReach: "open",
      readOnlyEnforced: false,
      exposable: false,
      statementRead: false,
      agentCredential: null,
      statementLanguage: null,
      ownWords: "scrubbed",
    });

    // No row in the register: every claim at its restrictive value, and the three host members and the row's review of
    // the overlay's claim at no row's value.
    expect(grantsOf([loose], registerOf(packageRow(tight, "acmetight", LOOSEST_ROW)), "acmerow")).toEqual(
      NO_ROW_GRANTS,
    );
    expect(grantsOf([loose], STUDIO_GRANT_REGISTER, "acmerow")).toEqual(NO_ROW_GRANTS);
  });

  test("a package engine's record carries the classes its manifest grants", () => {
    const declared = admittedFor(
      "acme-fields",
      admittedManifest(
        "acmefields",
        withDeclaredFields([
          { name: "plannedRoute", class: "identity", cacheKey: false },
          { name: "shownNote", class: "public", cacheKey: false },
          { name: "ungrantedRoute", class: "identity", cacheKey: false },
          { name: "tenantToken", class: "secret", cacheKey: true },
        ]),
      ),
    );
    const row = packageRow(declared, "acmefields", {
      connectionFieldClasses: [
        { field: "plannedRoute", class: "identity" },
        { field: "shownNote", class: "public" },
      ],
    });

    expect(grantsOf([declared], registerOf(row), "acmefields").connectionFieldClasses).toEqual([
      { field: "plannedRoute", class: "identity" },
      { field: "shownNote", class: "public" },
      { field: "ungrantedRoute", class: "secret" },
      { field: "tenantToken", class: "secret" },
    ]);
    // With no row, every declared field is stored as secret.
    expect(grantsOf([declared], STUDIO_GRANT_REGISTER, "acmefields").connectionFieldClasses).toEqual([
      { field: "plannedRoute", class: "secret" },
      { field: "shownNote", class: "secret" },
      { field: "ungrantedRoute", class: "secret" },
      { field: "tenantToken", class: "secret" },
    ]);
    // The row loosens a claim, so boot names it when an operator's lock grants it.
    expect(loosenedClaims(declared, "acmefields", registerOf(row))).toContain("connectionFieldClasses");
  });

  test("the engine record holds the fields its fingerprint, its agent identity and its seed resolution read, and none Studio stores as secret in the first two", () => {
    const declared = admittedFor(
      "acme-roles",
      admittedManifest(
        "acmeroles",
        withDeclaredFields([
          // Granted identity: read by every role it states.
          {
            name: "brokerPort",
            class: "identity",
            cacheKey: false,
            resolvable: true,
            fingerprint: true,
            agentIdentity: true,
          },
          // Granted public: in the agent identity, not the fingerprint, not resolved.
          { name: "shownNote", class: "public", cacheKey: false, agentIdentity: true },
          // Asks identity with no grant, so Studio stores it as secret: framed in the cache key, resolved as declared,
          // and in neither digest that leaves the server, whatever its declaration states.
          {
            name: "ungrantedRoute",
            class: "identity",
            cacheKey: false,
            resolvable: true,
            fingerprint: true,
            agentIdentity: true,
          },
          // Declared secret: resolved as declared, in no digest.
          { name: "tenantToken", class: "secret", cacheKey: true, resolvable: true },
          // Granted identity, in the fingerprint alone, after another fingerprint field in declaration order.
          { name: "brokerLane", class: "identity", cacheKey: false, fingerprint: true },
        ]),
      ),
    );
    const row = packageRow(declared, "acmeroles", {
      connectionFieldClasses: [
        { field: "brokerPort", class: "identity" },
        { field: "shownNote", class: "public" },
        { field: "brokerLane", class: "identity" },
      ],
    });
    installServerCatalog(composeServerCatalog([declared], [], registerOf(row)));
    const { connection } = servedRecord("acmeroles");

    expect(connection.cacheKeyFields).toEqual(["ungrantedRoute", "tenantToken"]);
    expect(connection.fingerprintFields).toEqual(["brokerPort", "brokerLane"]);
    expect(connection.agentIdentityFields).toEqual(["brokerPort", "shownNote"]);
    expect(connection.resolvableFields).toEqual(["brokerPort", "ungrantedRoute", "tenantToken"]);
    for (const list of [
      connection.cacheKeyFields,
      connection.fingerprintFields,
      connection.agentIdentityFields,
      connection.resolvableFields,
    ]) {
      expect(Object.isFrozen(list)).toBe(true);
    }
    // A legacy engine that declares no field of its own has four empty lists.
    const undeclaring = legacyEngineIds().filter(
      (id) => servedRecord(id).client.connection.declaredFields.length === 0,
    );
    expect(undeclaring.length).toBeGreaterThan(0);
    for (const id of undeclaring) {
      const record = servedRecord(id).connection;
      expect([
        id,
        record.cacheKeyFields,
        record.fingerprintFields,
        record.agentIdentityFields,
        record.resolvableFields,
      ]).toEqual([id, [], [], [], []]);
    }
    forgetServerCatalog();
  });

  test("a package engine's client facts carry each declared field's dialog, and no class", () => {
    const select = Object.freeze({
      control: Object.freeze({ kind: "select", offerNone: false }),
      save: "always",
      icon: "globe",
    } as const);
    const textarea = Object.freeze({
      control: Object.freeze({ kind: "textarea", rows: 6 }),
      save: "nonEmpty",
      icon: null,
    } as const);
    const manifest = admittedManifest("acmedialog", (engine) => {
      withDeclaredFields([
        { name: "tenantRegion", class: "identity", cacheKey: false, dialog: select, label: "Region" },
        { name: "tenantPhrase", class: "secret", cacheKey: true },
        { name: "routeMap", class: "public", cacheKey: false, dialog: textarea, label: "Route map" },
      ])(engine);
      (engine.connection.dialog as { options: unknown[] }).options = [
        { field: "tenantRegion", choices: [{ value: "eu", label: "Europe" }] },
      ];
    });
    installServerCatalog(composeServerCatalog([admittedFor("acme-dialog", manifest)], [], STUDIO_GRANT_REGISTER));

    const { connection } = servedRecord("acmedialog").client;
    // Each declared field in declaration order, its name and dialog as declared, never its class: the class a browser
    // reads is Studio's grant, served beside the engine's other grants.
    expect(connection.declaredFields).toEqual([
      { name: "tenantRegion", dialog: select },
      { name: "tenantPhrase", dialog: PLANTED_TEXT_DIALOG },
      { name: "routeMap", dialog: textarea },
    ]);
    expect(connection.declaredFields.map((entry) => Object.keys(entry).sort())).toEqual([
      ["dialog", "name"],
      ["dialog", "name"],
      ["dialog", "name"],
    ]);
    expect(Object.isFrozen(connection.declaredFields)).toBe(true);
    expect(connection.declaredFields.every((entry) => Object.isFrozen(entry) && Object.isFrozen(entry.dialog))).toBe(
      true,
    );
    expect(connection.fields).toEqual([
      "host",
      "port",
      "user",
      "password",
      "database",
      "tenantRegion",
      "tenantPhrase",
      "routeMap",
    ]);
    // A legacy engine carries the fields its declaration declares for itself the same way: each drawn one's name and
    // dialog, and the names of those it declares with no dialog.
    for (const id of legacyEngineIds()) {
      const { declaredFields, operatorOnlyFields } = servedRecord(id).client.connection;
      expect([id, declaredFields, operatorOnlyFields]).toEqual([
        id,
        BUNDLED_DECLARED_FIELDS[id].flatMap(({ name, dialog }) => (dialog === null ? [] : [{ name, dialog }])),
        BUNDLED_DECLARED_FIELDS[id].filter(({ dialog }) => dialog === null).map(({ name }) => name),
      ]);
    }
    forgetServerCatalog();
  });

  test("a package engine offers host files exactly where its register row names every host path field its declaration names", () => {
    const both = admittedManifest("acmehostgranted", withHostPathFields());
    const granted = admittedFor("acme-hostfiles", both);
    const noRow = admittedFor("acme-hostfiles-norow", admittedManifest("acmehostnorow", withHostPathFields()));
    const partial = admittedFor("acme-hostfiles-partial", admittedManifest("acmehostpartial", withHostPathFields()));
    const plain = admittedFor("acme-hostfiles-plain", admittedManifest("acmehostplain"));
    const plainRowless = admittedFor("acme-hostfiles-plainrowless", admittedManifest("acmehostplainrowless"));
    const twin = admittedFor("acme-hostfiles-twin", admittedManifest("acmehosttwin", withHostPathFields()));
    const register = registerOf(
      packageRow(granted, "acmehostgranted", hostPathGrants()),
      packageRow(partial, "acmehostpartial", { ...hostPathGrants(), hostPathFields: [PLANTED_HOST_PATH_FIELDS[0]] }),
      packageRow(plain, "acmehostplain", { hostPathFields: [...PLANTED_HOST_PATH_FIELDS] }),
      packageRow(twin, "acmehosttwin", hostPathGrants()),
    );
    const catalog = composeServerCatalog([granted, noRow, partial, plain, plainRowless, twin], [], register);
    const offers = (id: string) => (catalog.engines.get(id) as EngineRecord).offers;

    // The row names both fields the declaration names: Studio reads the engine's host files.
    expect(offers("acmehostgranted").hostFiles).toBe(true);
    // No row: the declaration's request alone opens nothing.
    expect(offers("acmehostnorow").hostFiles).toBe(false);
    // A row that names one field of two: all or nothing, so none.
    expect(offers("acmehostpartial").hostFiles).toBe(false);
    // A declaration that names no host path field offers none, with a row naming both or with no row.
    expect(offers("acmehostplain").hostFiles).toBe(false);
    expect(offers("acmehostplainrowless").hostFiles).toBe(false);
    // Two engines with the same facets share one frozen offers object.
    expect(offers("acmehosttwin")).toBe(offers("acmehostgranted"));
    expect(Object.isFrozen(offers("acmehostgranted"))).toBe(true);
    // The grant itself is the union either way, so it never told the two apart.
    expect((catalog.engines.get("acmehostnorow") as EngineRecord).grants.hostPathFields).toEqual(
      (catalog.engines.get("acmehostgranted") as EngineRecord).grants.hostPathFields,
    );
  });

  test("a lock grant that admits a package engine's host files is named among the claims it loosens", () => {
    const declared = admittedFor("acme-hostfiles", admittedManifest("acmehostgranted", withHostPathFields()));
    const both = packageRow(declared, "acmehostgranted", { hostPathFields: [...PLANTED_HOST_PATH_FIELDS] });
    const one = packageRow(declared, "acmehostgranted", { hostPathFields: [PLANTED_HOST_PATH_FIELDS[0]] });
    const none = packageRow(declared, "acmehostgranted");

    const named = (row: RegisterRow) => loosenedClaims(declared, "acmehostgranted", registerOf(row));

    // The row that names both fields loosens exactly one claim more than the row that names none: the host files.
    expect(named(both)).toEqual([...named(none), "hostPathFields"].sort());
    // A row naming one field of two turns no host file on, so it loosens nothing more than a row naming none.
    expect(named(one)).toEqual(named(none));
    expect(named(none)).not.toContain("hostPathFields");
    expect(loosenedClaims(declared, "acmehostgranted", STUDIO_GRANT_REGISTER)).toEqual([]);
  });

  test("a package record's SQL text grants are its register row's for the grammar the row reviewed, and restrictive without a row or for another grammar", () => {
    const form = ["ALTER", "SESSION", "SET"];
    const manifest = admittedManifest("acmetext", (engine) => {
      engine.sqlText.readsSqlText = false;
      engine.sqlText.redaction = { kind: "sql", nameQuote: '"' };
      (engine.sqlText.grammar as Record<string, unknown>).confirmExemptForms = [form];
      // The language data the row reviewed, so its readsSqlText false and decidesAlone may be granted.
      withStatementLanguageData(engine);
    });
    const text = admittedFor("acme-text", manifest);
    const reviewed = grammarSha256((manifest.engines[0] as { sqlText: { grammar: unknown } }).sqlText.grammar);
    const sqlTextRow = (grants: Partial<RegisterGrants>) =>
      registerOf(
        packageRow(text, "acmetext", {
          redaction: { kind: "sql", nameQuote: '"' },
          readsSqlText: false,
          confirmExemptForms: [form],
          decidesAlone: true,
          grammarSha256: reviewed,
          languageSha256: declaredLanguageSha256(manifest),
          ...grants,
        }),
      );
    const sqlTextOf = (grants: EngineGrants) => {
      const { redaction, readsSqlText, confirmExemptForms, decidesAlone, reviewedGrammar } = grants;
      return { redaction, readsSqlText, confirmExemptForms, decidesAlone, reviewedGrammar };
    };
    const restrictive = {
      redaction: { kind: "none" },
      readsSqlText: true,
      confirmExemptForms: [],
      decidesAlone: false,
      reviewedGrammar: false,
    } as const;

    // The row reviewed the grammar the package declares: each claim is the row's.
    expect(sqlTextOf(grantsOf([text], sqlTextRow({}), "acmetext"))).toEqual({
      redaction: { kind: "sql", nameQuote: '"' },
      readsSqlText: false,
      confirmExemptForms: [form],
      decidesAlone: true,
      reviewedGrammar: true,
    });
    expect(grantsOf([text], sqlTextRow({ redaction: { kind: "none" } }), "acmetext").redaction).toEqual({
      kind: "none",
    });
    // A row for another grammar, a row that reviews none, and no row: every SQL text claim at its restrictive value.
    const other = grammarSha256({ planted: randomUUID() });
    expect(sqlTextOf(grantsOf([text], sqlTextRow({ grammarSha256: other }), "acmetext"))).toEqual(restrictive);
    expect(sqlTextOf(grantsOf([text], sqlTextRow({ grammarSha256: null }), "acmetext"))).toEqual(restrictive);
    expect(sqlTextOf(grantsOf([text], STUDIO_GRANT_REGISTER, "acmetext"))).toEqual(restrictive);
  });

  test("a package record's statement language, decides-alone and text-not-SQL grants are its register row's only for the statement language data the row reviewed, and one changed byte of that data grants none of them", () => {
    const declaring = (data: typeof ACME_LANGUAGE_DATA | null) => (engine: EditableEngine) => {
      engine.agent = { statementLanguage: "acmeql", overlay: { dialect: null, grounding: null } };
      engine.sqlText.readsSqlText = false;
      if (data !== null) withStatementLanguageData(engine, data);
    };
    const changedByte = {
      ...ACME_LANGUAGE_DATA,
      confirmation: { ...ACME_LANGUAGE_DATA.confirmation, maxTextBytes: 4097 },
    };
    const manifest = admittedManifest("acmedata", declaring(ACME_LANGUAGE_DATA));
    const changedManifest = admittedManifest("acmedata", declaring(changedByte));
    const data = admittedFor("acme-data", manifest);
    const changed = admittedFor("acme-data", changedManifest);
    const plain = admittedFor("acme-data", admittedManifest("acmedata", declaring(null)));
    const grammar = grammarSha256((manifest.engines[0] as { sqlText: { grammar: unknown } }).sqlText.grammar);
    const reviewed = declaredLanguageSha256(manifest);
    const rowOf = (pkg: AdmittedForCatalog, languageSha256: string | null) =>
      registerOf(
        packageRow(pkg, "acmedata", {
          statementLanguage: "acmeql",
          readsSqlText: false,
          decidesAlone: true,
          grammarSha256: grammar,
          languageSha256,
        }),
      );
    const looseningOf = ({ statementLanguage, decidesAlone, readsSqlText }: EngineGrants) => ({
      statementLanguage,
      decidesAlone,
      readsSqlText,
    });
    const NONE = { statementLanguage: null, decidesAlone: false, readsSqlText: true };

    // The data the row reviewed: the language, decides-alone and text-not-SQL are the row's.
    const granted = grantsOf([data], rowOf(data, reviewed), "acmedata");
    expect(looseningOf(granted)).toEqual({ statementLanguage: "acmeql", decidesAlone: true, readsSqlText: false });
    // One changed byte of the data: none of the three, and every other grant as before.
    expect(declaredLanguageSha256(changedManifest)).not.toBe(reviewed);
    const unreviewed = grantsOf([changed], rowOf(changed, reviewed), "acmedata");
    expect(looseningOf(unreviewed)).toEqual(NONE);
    // The fact that the row reviewed the data, no grant, follows the data too.
    expect([granted.reviewedLanguage, unreviewed.reviewedLanguage]).toEqual([true, false]);
    expect({ ...unreviewed, ...looseningOf(granted), reviewedLanguage: true }).toEqual(granted);
    // A row stating the digest of other data: none of the three.
    expect(looseningOf(grantsOf([data], rowOf(data, declaredLanguageSha256(changedManifest)), "acmedata"))).toEqual(
      NONE,
    );
    // A row stating no digest grants no loosening claim nor the language of the data: the register refuses both.
    expect(() => rowOf(data, null)).toThrow("package-language-unreviewed at /0/grants/languageSha256");
    expect(() =>
      registerOf(
        packageRow(data, "acmedata", { statementLanguage: "acmeql", grammarSha256: grammar, languageSha256: null }),
      ),
    ).toThrow("package-language-unreviewed at /0/grants/languageSha256");
    // A package stating no data under a row that reviewed some: none of the three.
    expect(looseningOf(grantsOf([plain], rowOf(plain, reviewed), "acmedata"))).toEqual(NONE);
  });

  test("a package engine requesting a statement language Studio has no module for is composed with no statement language granted", () => {
    const acme = admittedFor(
      "acme-language",
      admittedManifest("acmelanguage", (engine) => {
        engine.agent = { statementLanguage: "acmeql", overlay: { dialect: null, grounding: null } };
      }),
    );

    // No row, and a row granting a language of Studio's: the boot composes the catalog and grants no language.
    expect(grantsOf([acme], STUDIO_GRANT_REGISTER, "acmelanguage").statementLanguage).toBeNull();
    expect(
      grantsOf(
        [acme],
        registerOf(packageRow(acme, "acmelanguage", { ...LOOSEST_ROW, statementLanguage: "sql" })),
        "acmelanguage",
      ),
    ).toMatchObject({ statementLanguage: null, ownWords: "scrubbed" });
  });

  test("a package engine whose sqlText is null has no statement grammar, and a register row reviewing a grammar grants it the restrictive value of every SQL text claim", () => {
    const form = ["ALTER", "SESSION", "SET"];
    // Both engines state the same statement language data, so the row may grant the two loosening claims under its
    // digest, and only the grammar tells the two apart.
    const stated = admittedManifest("acmenosql", (engine) => withStatementLanguageData(engine));
    const none = admittedManifest("acmenosql", (engine) => {
      withStatementLanguageData(engine);
      const members = engine as Record<string, unknown>;
      members.sqlText = null;
      members.sqlWriting = null;
      members.migrationDdl = null;
    });
    // The digest of the grammar the minimal manifest states, which the null engine does not have.
    const reviewed = grammarSha256((stated.engines[0] as { sqlText: { grammar: unknown } }).sqlText.grammar);
    const granting = {
      redaction: { kind: "sql", nameQuote: '"' },
      readsSqlText: false,
      confirmExemptForms: [form],
      decidesAlone: true,
      grammarSha256: reviewed,
      languageSha256: declaredLanguageSha256(none),
    } as const;
    const recordOf = (pkg: AdmittedForCatalog) => {
      installServerCatalog(composeServerCatalog([pkg], [], registerOf(packageRow(pkg, "acmenosql", granting))));
      const record = servedRecord("acmenosql");
      forgetServerCatalog();
      return record;
    };

    const nullRecord = recordOf(admittedFor("acme-nosql", none));
    expect(nullRecord.statementGrammar).toBeNull();
    const { redaction, readsSqlText, confirmExemptForms, decidesAlone, reviewedGrammar } = nullRecord.grants;
    expect({ redaction, readsSqlText, confirmExemptForms, decidesAlone, reviewedGrammar }).toEqual({
      redaction: { kind: "none" },
      readsSqlText: true,
      confirmExemptForms: [],
      decidesAlone: false,
      reviewedGrammar: false,
    });
    expect(declaredSqlTextRequest(none.engines[0] as EngineDeclaration)).toEqual({
      readsSqlText: true,
      confirmExemptForms: [],
      redaction: { kind: "none" },
      grammarSha256: null,
    });

    // The same row on the same package stating the minimal manifest's SQL text reviews its grammar.
    const statedRecord = recordOf(admittedFor("acme-nosql", stated));
    expect(statedRecord.statementGrammar).not.toBeNull();
    expect(statedRecord.grants.reviewedGrammar).toBe(true);
    expect(statedRecord.grants.decidesAlone).toBe(true);
  });

  test("a package engine's schema refresh pattern is its declared source, and null where it states none", () => {
    const source = "\\b(CREATE|DROP)\\s+ACME\\b";
    const composed = composeServerCatalog(
      [
        admittedFor("acme-refreshed", admittedManifest("acmerefreshed", withSchemaRefresh(source))),
        admittedFor("acme-unrefreshed", admittedManifest("acmeunrefreshed")),
      ],
      [],
      STUDIO_GRANT_REGISTER,
    );
    expect(composed.engines.get("acmerefreshed")?.schemaRefreshPattern).toBe(source);
    expect(composed.engines.get("acmeunrefreshed")?.schemaRefreshPattern).toBeNull();
    // Every legacy record states none: its provider answers its own pattern.
    for (const [id, record] of LEGACY_ENGINES) expect([id, record.schemaRefreshPattern]).toEqual([id, null]);
  });

  test("a package engine's host paging is its declared clause and endings under the grammar its register row reviewed, and null under any other", () => {
    const ending = { source: "\\bKEEP\\s+[A-Z]+\\s*$", flags: "i" } as const;
    const recordOf = (admitted: AdmittedForCatalog, register: ReturnType<typeof registerOf>, id: string) => {
      installServerCatalog(composeServerCatalog([admitted], [], register));
      const record = servedRecord(id);
      forgetServerCatalog();
      return record;
    };
    const manifest = admittedManifest("acmepaged", withHostPaging([ending]));
    const paged = admittedFor("acme-paged", manifest);
    const declared = grammarSha256((manifest.engines[0] as { sqlText: { grammar: unknown } }).sqlText.grammar);

    // A row reviewed the grammar it declares, and its text is SQL: the clause, the record's grammar and its endings.
    const reviewed = recordOf(
      paged,
      registerOf(packageRow(paged, "acmepaged", { grammarSha256: declared })),
      "acmepaged",
    );
    expect(reviewed.paging?.clause).toBe("limit-offset");
    expect(reviewed.paging?.grammar).toBe(reviewed.statementGrammar as NonNullable<EngineRecord["statementGrammar"]>);
    expect(reviewed.paging?.unpagedEndings.map(({ source, flags }) => ({ source, flags }))).toEqual([ending]);
    expect(Object.isFrozen(reviewed.paging)).toBe(true);
    expect(Object.isFrozen(reviewed.paging?.unpagedEndings)).toBe(true);
    // No row, or a row that reviewed another grammar: no host paging.
    expect(recordOf(paged, STUDIO_GRANT_REGISTER, "acmepaged").paging).toBeNull();
    const other = grammarSha256({ planted: randomUUID() });
    expect(
      recordOf(paged, registerOf(packageRow(paged, "acmepaged", { grammarSha256: other })), "acmepaged").paging,
    ).toBeNull();

    // A reviewed grammar whose text Studio grants is not SQL: no host paging.
    const notSqlManifest = admittedManifest("acmepagednotsql", (engine) => {
      withHostPaging([ending])(engine);
      engine.sqlText.readsSqlText = false;
      withStatementLanguageData(engine);
    });
    const notSql = admittedFor("acme-paged-not-sql", notSqlManifest);
    const notSqlRecord = recordOf(
      notSql,
      registerOf(
        packageRow(notSql, "acmepagednotsql", {
          readsSqlText: false,
          grammarSha256: grammarSha256(
            (notSqlManifest.engines[0] as { sqlText: { grammar: unknown } }).sqlText.grammar,
          ),
          languageSha256: declaredLanguageSha256(notSqlManifest),
        }),
      ),
      "acmepagednotsql",
    );
    expect(notSqlRecord.grants).toMatchObject({ reviewedGrammar: true, readsSqlText: false });
    expect(notSqlRecord.paging).toBeNull();

    // An engine that declares none, under a reviewed grammar: none.
    const unpagedManifest = admittedManifest("acmeunpaged");
    const unpaged = admittedFor("acme-unpaged", unpagedManifest);
    const unpagedGrammar = grammarSha256(
      (unpagedManifest.engines[0] as { sqlText: { grammar: unknown } }).sqlText.grammar,
    );
    expect(
      recordOf(
        unpaged,
        registerOf(packageRow(unpaged, "acmeunpaged", { grammarSha256: unpagedGrammar })),
        "acmeunpaged",
      ).paging,
    ).toBeNull();
    // Every legacy record states none: its provider's own prepare pages it.
    for (const id of SHIPPED_DATABASE_TYPES) expect([id, servedRecord(id).paging]).toEqual([id, null]);
  });

  test("a package engine that states paging under a grammar no register row reviewed is logged once when its record is composed, and a reviewed one is not", () => {
    const ending = { source: "\\bKEEP\\s+[A-Z]+\\s*$", flags: "i" } as const;
    const manifest = admittedManifest("acmepagedlog", withHostPaging([ending]));
    const paged = admittedFor("acme-paged-log", manifest);
    const declared = grammarSha256((manifest.engines[0] as { sqlText: { grammar: unknown } }).sqlText.grammar);
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      const unreviewed = composeServerCatalog([paged], [], STUDIO_GRANT_REGISTER);
      expect(unreviewed.engines.get("acmepagedlog")?.paging).toBeNull();
      const lines = warn.mock.calls.filter(([line]) => String(line).includes("sqlText.paging"));
      expect(lines).toEqual([
        [
          "A provider package's engine states sqlText.paging, and Studio does not write its pages: no register row reviewed the grammar it declares, so its session is sent bounded pages to apply or refuse",
          { route: "server-catalog", package: `${paged.name} ${paged.version}`, engine: "acmepagedlog" },
        ],
      ]);
      // No package text: no ending, no grammar.
      expect(JSON.stringify(lines)).not.toContain("KEEP");

      warn.mockClear();
      composeServerCatalog([paged], [], registerOf(packageRow(paged, "acmepagedlog", { grammarSha256: declared })));
      expect(warn.mock.calls.filter(([line]) => String(line).includes("sqlText.paging"))).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  test("a package engine's read query forms are its declared statements with its clause's paging words where Studio writes its pages, and null otherwise, logged once", () => {
    const statements = `planted ${randomUUID()}`;
    const NOT_SERVED =
      "A provider package's engine states sqlText.readQueryForms, and run_read_query does not serve it: Studio does not write its pages";
    const formed = (engine: EditableEngine) => {
      withHostPaging()(engine);
      withReadQueryForms(statements)(engine);
    };
    const reviewedRow = (pkg: AdmittedForCatalog, id: string, grants: Partial<RegisterGrants> = {}) =>
      packageRow(pkg, id, {
        grammarSha256: grammarSha256((pkg.manifest.engines[0] as { sqlText: { grammar: unknown } }).sqlText.grammar),
        ...grants,
      });
    const formsLines = (calls: unknown[][]) => calls.filter(([line]) => String(line).includes("readQueryForms"));
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      // A row reviewed the grammar it declares, and its text is SQL: its statements and its clause's paging words.
      const served = admittedFor("acme-formed", admittedManifest("acmeformed", formed));
      const reviewed = composeServerCatalog([served], [], registerOf(reviewedRow(served, "acmeformed")));
      const forms = reviewed.engines.get("acmeformed")?.readQueryForms;
      expect(forms).toEqual({ statements, paging: "LIMIT n OFFSET m", pagesWithOffset: true });
      expect(Object.isFrozen(forms)).toBe(true);
      // The client catalog's SQL text gains nothing: the record's sqlText holds its four members.
      expect(Object.keys(reviewed.engines.get("acmeformed")?.sqlText ?? {}).sort()).toEqual([
        "completion",
        "grammar",
        "readsSqlText",
        "updateTarget",
      ]);
      expect(formsLines(warn.mock.calls)).toEqual([]);

      // No row, a row that reviewed another grammar, or a reviewed grammar whose text is granted not SQL: none, logged
      // once per record.
      warn.mockClear();
      const noRow = admittedFor("acme-formed-norow", admittedManifest("acmeformednorow", formed));
      expect(
        composeServerCatalog([noRow], [], STUDIO_GRANT_REGISTER).engines.get("acmeformednorow")?.readQueryForms,
      ).toBeNull();
      const lines = formsLines(warn.mock.calls);
      expect(lines).toEqual([
        [NOT_SERVED, { route: "server-catalog", package: `${noRow.name} ${noRow.version}`, engine: "acmeformednorow" }],
      ]);
      // No package text: not its statements.
      expect(JSON.stringify(lines)).not.toContain(statements);
      const other = grammarSha256({ planted: randomUUID() });
      const otherPkg = admittedFor("acme-formed-other", admittedManifest("acmeformedother", formed));
      warn.mockClear();
      expect(
        composeServerCatalog(
          [otherPkg],
          [],
          registerOf(packageRow(otherPkg, "acmeformedother", { grammarSha256: other })),
        ).engines.get("acmeformedother")?.readQueryForms,
      ).toBeNull();
      expect(formsLines(warn.mock.calls)).toHaveLength(1);
      const notSqlManifest = admittedManifest("acmeformednotsql", (engine) => {
        formed(engine);
        engine.sqlText.readsSqlText = false;
        withStatementLanguageData(engine);
      });
      const notSql = admittedFor("acme-formed-not-sql", notSqlManifest);
      warn.mockClear();
      const notSqlRecord = composeServerCatalog(
        [notSql],
        [],
        registerOf(
          reviewedRow(notSql, "acmeformednotsql", {
            readsSqlText: false,
            languageSha256: declaredLanguageSha256(notSqlManifest),
          }),
        ),
      ).engines.get("acmeformednotsql");
      expect(notSqlRecord?.grants).toMatchObject({ reviewedGrammar: true, readsSqlText: false });
      expect(notSqlRecord?.readQueryForms).toBeNull();
      expect(formsLines(warn.mock.calls)).toHaveLength(1);

      // Paging and no forms: none, and no such line.
      warn.mockClear();
      const pagedOnly = admittedFor("acme-paged-only", admittedManifest("acmepagedonly", withHostPaging()));
      expect(
        composeServerCatalog([pagedOnly], [], registerOf(reviewedRow(pagedOnly, "acmepagedonly"))).engines.get(
          "acmepagedonly",
        )?.readQueryForms,
      ).toBeNull();
      expect(formsLines(warn.mock.calls)).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  test("every legacy record's read query forms are its row of core's hand table, by reference", () => {
    for (const [id, record] of LEGACY_ENGINES) {
      expect([id, record.readQueryForms]).toEqual([id, READ_QUERY_FORMS[id as BundledEngineId]]);
      expect(record.readQueryForms === READ_QUERY_FORMS[id as BundledEngineId]).toBe(true);
    }
    const formed = [...LEGACY_ENGINES.values()]
      .filter((record) => record.readQueryForms !== null)
      .map(({ id }): string => id);
    expect([...formed].sort()).toEqual(
      Object.entries(READ_QUERY_FORMS)
        .filter(([id, forms]) => forms !== null && LEGACY_ENGINES.has(id))
        .map(([id]) => id)
        .sort(),
    );
    expect(formed.length).toBeGreaterThan(0);
  });

  test("a host-paged engine whose execute serves the editor offers the unbounded page", () => {
    const packageOf = (name: string, id: string, paged: boolean, sessions?: readonly string[]) => {
      const raw = rawManifest(id);
      if (paged) withHostPaging()(raw.engines[0] as EditableEngine);
      ((raw.calls as Record<string, Record<string, unknown>>).console as Record<string, unknown>).execute = {
        honours: ["readOnly"],
        ...(sessions === undefined ? {} : { sessions: [...sessions] }),
      };
      const verdict = VALIDATOR.validate(raw);
      if (!verdict.admitted) throw new Error(`the manifest of ${name} is refused: ${JSON.stringify(verdict.refusals)}`);
      return admittedFor(name, verdict.manifest);
    };
    const admitted = [
      packageOf("acme-ub-paged", "acmeubpaged", true),
      packageOf("acme-ub-unreviewed", "acmeubunreviewed", true),
      packageOf("acme-ub-ro", "acmeubro", true, ["readOnly"]),
      packageOf("acme-ub-unpaged", "acmeubunpaged", false),
    ];
    const reviewedRow = (pkg: AdmittedForCatalog, id: string) =>
      packageRow(pkg, id, {
        grammarSha256: grammarSha256((pkg.manifest.engines[0] as { sqlText: { grammar: unknown } }).sqlText.grammar),
      });
    installServerCatalog(
      composeServerCatalog(
        admitted,
        [],
        registerOf(
          reviewedRow(admitted[0] as AdmittedForCatalog, "acmeubpaged"),
          reviewedRow(admitted[2] as AdmittedForCatalog, "acmeubro"),
          reviewedRow(admitted[3] as AdmittedForCatalog, "acmeubunpaged"),
        ),
      ),
    );
    const offered = (id: string) => servedRecord(id).offers.unboundedPage;
    expect(["acmeubpaged", "acmeubunreviewed", "acmeubro", "acmeubunpaged"].map(offered)).toEqual([
      true,
      false,
      false,
      false,
    ]);
    // The member is the only offer host paging changes, and each record's offers are frozen.
    expect({ ...servedRecord("acmeubpaged").offers, unboundedPage: false }).toEqual(
      servedRecord("acmeubunpaged").offers,
    );
    expect(servedRecord("acmeubunreviewed").offers).toBe(servedRecord("acmeubunpaged").offers);
    expect(Object.isFrozen(servedRecord("acmeubpaged").offers)).toBe(true);
    // Every legacy record offers it: its provider's own prepare writes the page of Load All.
    for (const id of SHIPPED_DATABASE_TYPES) expect([id, offered(id)]).toEqual([id, true]);
  });

  /**
   * A package of the engine `id` whose declaration `edits` change in order and whose execute states `sessions` where
   * given, admitted, and the digest of the grammar it then declares.
   */
  const planPackage = (
    name: string,
    id: string,
    edits: readonly ((engine: EditableEngine) => void)[],
    sessions?: readonly string[],
  ) => {
    const raw = rawManifest(id);
    for (const edit of edits) edit(raw.engines[0] as EditableEngine);
    // A read-only statement session is served only by an execute that honours readOnly.
    ((raw.calls as Record<string, Record<string, unknown>>).console as Record<string, unknown>).execute = {
      honours: sessions?.includes("readOnly") ? ["readOnly"] : [],
      ...(sessions === undefined ? {} : { sessions: [...sessions] }),
    };
    const verdict = VALIDATOR.validate(raw);
    if (!verdict.admitted) throw new Error(`the manifest of ${name} is refused: ${JSON.stringify(verdict.refusals)}`);
    const grammar = (verdict.manifest.engines[0] as { sqlText: { grammar: GrammarFacts } }).sqlText.grammar;
    return { pkg: admittedFor(name, verdict.manifest), grammar, digest: grammarSha256(grammar) };
  };

  /** A text-not-SQL engine's declaration: its statement language data, and `readsSqlText` false. */
  const textNotSql = (engine: EditableEngine) => {
    withStatementLanguageData(engine);
    (engine.sqlText as { readsSqlText: boolean }).readsSqlText = false;
  };

  test("a package engine is offered a plan exactly where it declares an explain format, a register row reviewed its grammar, Studio reads its text as SQL and its execute serves the editor", () => {
    const offered = planPackage("acme-plan-offered", "acmeplanoffered", [withPlan()]);
    const noFormat = planPackage("acme-plan-noformat", "acmeplannoformat", []);
    const noRow = planPackage("acme-plan-norow", "acmeplannorow", [withPlan()]);
    const otherGrammar = planPackage("acme-plan-other", "acmeplanother", [withPlan()]);
    const notSql = planPackage("acme-plan-notsql", "acmeplannotsql", [withPlan(), textNotSql]);
    const readOnly = planPackage("acme-plan-ro", "acmeplanro", [withPlan()], ["readOnly"]);
    // Declares text-not-SQL, and its row reviews its grammar alone: Studio grants it SQL text.
    const grantedSql = planPackage("acme-plan-granted", "acmeplangranted", [
      withPlan(),
      (engine) => {
        (engine.sqlText as { readsSqlText: boolean }).readsSqlText = false;
      },
    ]);
    const anotherDigest = grammarSha256({ ...otherGrammar.grammar, blockComment: "nesting" });
    installServerCatalog(
      composeServerCatalog(
        [offered, noFormat, noRow, otherGrammar, notSql, readOnly, grantedSql].map(({ pkg }) => pkg),
        [],
        registerOf(
          packageRow(offered.pkg, "acmeplanoffered", { grammarSha256: offered.digest }),
          packageRow(noFormat.pkg, "acmeplannoformat", { grammarSha256: noFormat.digest }),
          packageRow(otherGrammar.pkg, "acmeplanother", { grammarSha256: anotherDigest }),
          packageRow(notSql.pkg, "acmeplannotsql", {
            grammarSha256: notSql.digest,
            languageSha256: languageDataSha256(ACME_LANGUAGE_DATA),
            readsSqlText: false,
          }),
          packageRow(readOnly.pkg, "acmeplanro", { grammarSha256: readOnly.digest }),
          packageRow(grantedSql.pkg, "acmeplangranted", { grammarSha256: grantedSql.digest }),
        ),
      ),
    );
    const ids = [
      "acmeplanoffered",
      "acmeplannoformat",
      "acmeplannorow",
      "acmeplanother",
      "acmeplannotsql",
      "acmeplanro",
      "acmeplangranted",
    ];
    expect(ids.map((id) => [id, servedRecord(id).offers.explain])).toEqual([
      ["acmeplanoffered", true],
      ["acmeplannoformat", false],
      ["acmeplannorow", false],
      ["acmeplanother", false],
      ["acmeplannotsql", false],
      ["acmeplanro", false],
      ["acmeplangranted", true],
    ]);
    expect(servedRecord("acmeplangranted").grants.readsSqlText).toBe(true);
    expect(servedRecord("acmeplannotsql").grants.readsSqlText).toBe(false);
    // The plan is the only offer the format changes, and each record's offers are frozen.
    expect({ ...servedRecord("acmeplanoffered").offers, explain: false }).toEqual(
      servedRecord("acmeplannoformat").offers,
    );
    expect(servedRecord("acmeplannorow").offers).toBe(servedRecord("acmeplannoformat").offers);
    expect(Object.isFrozen(servedRecord("acmeplanoffered").offers)).toBe(true);
    // Every legacy record offers it: its connected provider's capabilities decide.
    for (const id of SHIPPED_DATABASE_TYPES) expect([id, servedRecord(id).offers.explain]).toEqual([id, true]);
  });

  test("a package engine is offered the column profile exactly where it speaks SQL, its execute serves the editor's session, it states no SQL generator forms of its own and it withholds no profile", () => {
    // Studio writes the profile's names only with its own forms, so an engine whose forms name a function of its own
    // is offered none; the SDK's minimal manifest states such forms.
    const noForms = (engine: EditableEngine) => {
      (engine as Record<string, unknown>).sqlGenerators = null;
    };
    // A JSON engine under Studio's held JSON editor language, with no dialect row or with a row of its own naming
    // that offers the profiler to the menus' language rule.
    const json = (row: boolean) => (engine: EditableEngine) => {
      noForms(engine);
      const held = HELD_EDITOR_LANGUAGES.json;
      (engine.editor as Record<string, unknown>).language = {
        queryLanguage: "json",
        monacoId: "json",
        accent: held.accent,
        console: held.console,
      };
      if (row) {
        (engine.editor as Record<string, unknown>).dialect = {
          name: "acmeprofilerow",
          offersColumnProfiling: true,
          offersCodeGeneration: false,
          offersCountQuery: false,
          offersSqlExport: false,
          historyMask: null,
          generators: null,
        };
      }
    };
    const offered = planPackage("acme-profile-offered", "acmeprofileoffered", [noForms]);
    const offeredToo = planPackage("acme-profile-too", "acmeprofiletoo", [noForms]);
    const ownForms = planPackage("acme-profile-forms", "acmeprofileforms", []);
    const readOnly = planPackage("acme-profile-ro", "acmeprofilero", [noForms], ["readOnly"]);
    const jsonBare = planPackage("acme-profile-json", "acmeprofilejson", [json(false)]);
    const jsonRow = planPackage("acme-profile-jsonrow", "acmeprofilejsonrow", [json(true)]);
    installServerCatalog(
      composeServerCatalog(
        [offered, offeredToo, ownForms, readOnly, jsonBare, jsonRow].map(({ pkg }) => pkg),
        [],
        STUDIO_GRANT_REGISTER,
      ),
    );
    const profiled = (id: string) => servedRecord(id).offers.columnProfile;
    expect(
      ["acmeprofileoffered", "acmeprofileforms", "acmeprofilero", "acmeprofilejson", "acmeprofilejsonrow"].map((id) => [
        id,
        profiled(id),
      ]),
    ).toEqual([
      ["acmeprofileoffered", true],
      ["acmeprofileforms", false],
      ["acmeprofilero", false],
      ["acmeprofilejson", false],
      ["acmeprofilejsonrow", false],
    ]);
    // Two engines with the same facets share one frozen offers object.
    expect(servedRecord("acmeprofileoffered").offers).toBe(servedRecord("acmeprofiletoo").offers);
    expect(Object.isFrozen(servedRecord("acmeprofileoffered").offers)).toBe(true);
    // Every legacy record offers it, as before.
    for (const id of SHIPPED_DATABASE_TYPES) expect([id, profiled(id)]).toEqual([id, true]);
  });

  test("a package SQL engine that withholds the column profile is not offered it, and supportsColumnProfiling is false", () => {
    // The engine would be offered the profile but for its stated withholding: SQL, an execute serving the editor's
    // session and no SQL generator forms of its own.
    const noForms = (engine: EditableEngine) => {
      (engine as Record<string, unknown>).sqlGenerators = null;
    };
    const withholds = (engine: EditableEngine) => {
      (engine.editor as Record<string, unknown>).withholdsColumnProfile = true;
    };
    const offered = planPackage("acme-profile-kept", "acmeprofilekept", [noForms]);
    const withheld = planPackage("acme-profile-withheld", "acmeprofilewithheld", [noForms, withholds]);
    installServerCatalog(composeServerCatalog([offered.pkg, withheld.pkg], [], STUDIO_GRANT_REGISTER));
    const capabilities = (id: string) => {
      const record = servedRecord(id);
      return recordCapabilities(record, declaredSessionModel(record), servedPackage(record).session);
    };

    expect(servedRecord("acmeprofilekept").offers.columnProfile).toBe(true);
    expect(servedRecord("acmeprofilewithheld").offers.columnProfile).toBe(false);
    expect(capabilities("acmeprofilewithheld").supportsColumnProfiling).toBe(false);
    expect("supportsColumnProfiling" in capabilities("acmeprofilekept")).toBe(false);
    // The profile is the only offer the withholding changes.
    expect({ ...servedRecord("acmeprofilekept").offers, columnProfile: false }).toEqual(
      servedRecord("acmeprofilewithheld").offers,
    );
  });

  test("a format whose statement only its own bundled provider reads is offered to no package engine", () => {
    const marker = planPackage("acme-plan-marker", "acmeplanmarker", [withPlan(providerMarkerPlanFormat())]);
    const own = planPackage("acme-plan-own", "acmeplanown", [withPlan()]);
    installServerCatalog(
      composeServerCatalog(
        [marker.pkg, own.pkg],
        [],
        registerOf(
          packageRow(marker.pkg, "acmeplanmarker", { grammarSha256: marker.digest }),
          packageRow(own.pkg, "acmeplanown", { grammarSha256: own.digest }),
        ),
      ),
    );
    expect(servedRecord("acmeplanmarker").offers.explain).toBe(false);
    expect(servedRecord("acmeplanown").offers.explain).toBe(true);
  });

  test("a package engine that declares an explain format Studio offers no plan for is logged once when its record is composed, with the reason, and an offered one is not", () => {
    const unreviewed = planPackage("acme-plan-log-unreviewed", "acmeplanlogunreviewed", [withPlan()]);
    const notSql = planPackage("acme-plan-log-notsql", "acmeplanlognotsql", [withPlan(), textNotSql]);
    const marker = planPackage("acme-plan-log-marker", "acmeplanlogmarker", [withPlan(providerMarkerPlanFormat())]);
    const readOnly = planPackage("acme-plan-log-ro", "acmeplanlogro", [withPlan()], ["readOnly"]);
    const own = planPackage("acme-plan-log-own", "acmeplanlogown", [withPlan()]);
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      composeServerCatalog(
        [unreviewed, notSql, marker, readOnly, own].map(({ pkg }) => pkg),
        [],
        registerOf(
          packageRow(notSql.pkg, "acmeplanlognotsql", {
            grammarSha256: notSql.digest,
            languageSha256: languageDataSha256(ACME_LANGUAGE_DATA),
            readsSqlText: false,
          }),
          packageRow(marker.pkg, "acmeplanlogmarker", { grammarSha256: marker.digest }),
          packageRow(readOnly.pkg, "acmeplanlogro", { grammarSha256: readOnly.digest }),
          packageRow(own.pkg, "acmeplanlogown", { grammarSha256: own.digest }),
        ),
      );
      const lines = warn.mock.calls.filter(([line]) => String(line).includes("editor.explainFormat"));
      const line = (pkg: AdmittedForCatalog, engine: string, reason: string): [string, Record<string, string>] => [
        "A provider package's engine states editor.explainFormat, and Studio offers it no plan",
        { route: "server-catalog", package: `${pkg.name} ${pkg.version}`, engine, reason },
      ];
      expect(lines).toEqual([
        line(unreviewed.pkg, "acmeplanlogunreviewed", "no register row reviewed the grammar it declares"),
        line(notSql.pkg, "acmeplanlognotsql", "Studio reads its text as not SQL"),
        line(marker.pkg, "acmeplanlogmarker", "the format's statement is read only by a provider bundled with Studio"),
      ]);
      // No package text: no format, no grammar.
      expect(JSON.stringify(lines)).not.toContain(providerMarkerPlanFormat());
    } finally {
      warn.mockRestore();
    }
  });

  test("a register row for another version or digest of the same package grants nothing", () => {
    const loose = admittedFor("acme-key", admittedManifest("acmekey", withLoosestClaims), { version: "1.2.0" });
    const rowOf = (key: Pick<AdmittedForCatalog, "name" | "version" | "digest">, engine = "acmekey") =>
      registerOf(packageRow(key, engine, LOOSEST_ROW));

    // Vacuity: the row keyed exactly as the admitted package grants the engine.
    expect(grantsOf([loose], rowOf(loose), "acmekey").ownWords).toBe("scrubbed");
    for (const register of [
      rowOf({ ...loose, version: "1.2.1" }),
      rowOf({ ...loose, digest: generatedDigest() }),
      rowOf({ ...loose, name: "acme-key-other" }),
      rowOf(loose, "acmekeyother"),
    ]) {
      expect(grantsOf([loose], register, "acmekey")).toEqual(NO_ROW_GRANTS);
    }
  });
});
