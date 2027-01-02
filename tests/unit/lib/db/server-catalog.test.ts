/**
 * The server's engine catalog (src/lib/db/server-catalog.ts) and its composition (src/lib/db/server-catalog-compose.ts):
 * one engine record for every engine, the legacy adapter's records of Studio's bundled engines beside the records of
 * the admitted provider packages' engines, composed once at boot, read through one accessor keyed by one Map, with the
 * set rules over the whole set refusing each claimant that does not keep the name, whatever the order.
 *
 * Every package here is built in memory (tests/helpers/package-catalog.ts): no file is written and nothing is imported,
 * so each case installs a catalog of its own and forgets it after.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { type GrantRegister, parseGrantRegister, type RegisterGrants, type RegisterRow } from "@/lib/grant-register";
import { MODULE_MCP_TOOLS } from "@/lib/agent/languages/mcp";
import {
  type EngineGrants,
  STUDIO_GRANT_REGISTER,
  UNGRANTED_DENIED_FILE_ACCESS_SENTENCE,
  UNGRANTED_SINGLE_WRITER_FILE_SENTENCE,
  UNGRANTED_SSH_TUNNEL_SENTENCE,
  UNGRANTED_STATE_DIRECTORY_SENTENCE,
} from "@/lib/db/claim-grants";
import { connectionFieldRefusal } from "@/lib/db/connection-field-rules";
import { HELD_EDITOR_LANGUAGES } from "@/lib/db/held-editor-languages";
import { grammarSha256 } from "@/lib/db/grammar-digest";
import {
  DatabaseConfigError,
  EngineNotInUseError,
  ProviderUnavailableError,
  UnknownProviderError,
} from "@/lib/db/errors";
import {
  beginServerCatalogBoot,
  endServerCatalogBootUnfinished,
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
  notInUseEngines,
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
  unloadedFieldClasses,
} from "@/lib/db/server-catalog";
import {
  type AdmittedForCatalog,
  catalogConflicts,
  conflictHolders,
  composeServerCatalog,
  declaredSqlTextRequest,
  type GrantedPackage,
  loosenedClaims,
  moduleMcpToolConflicts,
  type RefusedForCatalog,
} from "@/lib/db/server-catalog-compose";
import { languageDataSha256 } from "@libredb/provider-sdk/digests";
import { logger } from "@/lib/logger";
import { typeIdRefusal } from "@/lib/db/type-id";
import {
  CATALOG_CONFLICT_RULES,
  catalogConflictRefusal,
  type CatalogConflictRule,
} from "@/lib/provider-host/provider-refusals";
import { forgetEngineChoice, recordEngineChoice } from "@/lib/provider-host/engine-choice";
import type { DatabaseConnection } from "@/lib/types";
import {
  composeCalls,
  composeObjectModel,
  composeStatementLanguageData,
  type EditorCompletion,
  type EditorTokenizer,
  type EngineDeclaration,
  type GrammarFacts,
  type ObjectModel,
  type ProviderManifest,
  type StatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import { checkExecuteRequest } from "@libredb/provider-sdk/calls";
import { rowTextByteLimit } from "@/lib/db/statement-language-row";
import { readingOfRecord } from "@/lib/sql/dangerous-query";
import { recordCapabilities } from "@/lib/db/client-capabilities";
import { grammarFromFacts } from "@/lib/db/sql-grammar";
import { SqlWrittenOnServerError } from "@/lib/db/sql-writing";
import * as ts from "typescript/ast";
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
  LOOSEST_SERVER_LEVEL,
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
  withPlanByRequest,
  plantedPlanFormat,
  withStatementLanguageData,
  withUrlForm,
  withSqlWritingFacts,
} from "../../../helpers/package-catalog";
import { parseSources } from "../../../../scripts/typescript-syntax.mjs";
import { acmereadData, acmereadReadingData } from "../../../helpers/declared-agent-language";
import { plantedDialect } from "../../../helpers/package-engine-capabilities";
import { agentRailOfRecords } from "../../../helpers/bundled-agent-registry";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import {
  PLANTED_COMPLETION_MODEL,
  statementCompletion,
  statementTokenizer,
} from "../../../helpers/planted-completions";
import { sdkFixtureFile } from "../../../helpers/sdk-files";

const ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..");
/** The SDK's tokenizer fixture: a command language's tokenizer stated as data. */
const TOKENIZER_FIXTURE_FILE = sdkFixtureFile("tokenizer/command-words.json");

/** Every member of an engine record, legacy or package. */
const RECORD_KEYS = [
  "catalog",
  "client",
  "connection",
  "declaration",
  "displayName",
  "explainReading",
  "fieldRules",
  "grants",
  "id",
  "implicitCommit",
  "maintenance",
  "offers",
  "paging",
  "plan",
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
  "columnProfile",
  "database",
  "editorStatements",
  "explain",
  "hostFiles",
  "keyScan",
  "objectEdit",
  "readOnlyStatements",
  "sshTunnel",
  "testCautions",
  "unboundedPage",
];

/** The names `module` (repository-relative) imports by value from `specifier`, read with the TypeScript compiler. */
async function valueNamesImported(module: string, specifier: string): Promise<string[]> {
  const file = path.join(ROOT, module);
  const [source] = await parseSources([{ path: file, text: readFileSync(file, "utf8"), kind: ts.ScriptKind.TS }]);
  const names: string[] = [];
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (statement.moduleSpecifier.text !== specifier) continue;
    const clause = statement.importClause;
    if (clause === undefined || clause.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
    const bindings = clause.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) throw new Error(`${module} imports ${specifier} whole`);
    for (const element of bindings.elements) if (!element.isTypeOnly) names.push(element.name.text);
  }
  return names.sort();
}

afterEach(() => {
  forgetServerCatalog();
});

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
    expect(engine.fieldRules.connectionFields).toEqual(["host", "user", "database"]);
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
  });

  test("a dialog that states no field condition keeps every rule on the server, the required database's among them", () => {
    // An engine whose dialog draws every field leaves its conditions out (#3247): no field is hidden, so every rule is read.
    const manifest = admittedManifest("acmeunconditioned", (engine) => {
      withFieldRules(engine);
      // With no condition nothing reads the user's absent value, which the SDK refuses as unread, so it goes too, and
      // the dialog, which then states nothing, is left out whole (#3252).
      delete engine.connection.dialog;
    });
    installServerCatalog(
      composeServerCatalog([admittedFor("acme-unconditioned", manifest)], [], STUDIO_GRANT_REGISTER),
    );

    const rules = servedRecord("acmeunconditioned").fieldRules;
    expect(Object.hasOwn(rules, "fieldShownWhen")).toBe(false);
    expect(rules.connectionFields).toEqual(["host", "user", "database"]);
    // A user other than reader hid the database under the condition; with none its rule is read.
    expect(connectionFieldRefusal(rules, connectionOf("acmeunconditioned", { host: "db.local", user: "writer" }))).toBe(
      "Enter the database. Nothing was sent.",
    );
  });

  test("the type id refusal is unchanged by an installed catalog", () => {
    installServerCatalog(
      composeServerCatalog([admittedFor("acme-guard", admittedManifest("acmeguard"))], [], STUDIO_GRANT_REGISTER),
    );
    expect(typeIdRefusal("acmeguard")).toEqual({
      reason: "unknown",
      typeId: "acmeguard",
      sentence: 'No provider for the connection type "acmeguard" is installed in this LibreDB Studio.',
    });
    forgetServerCatalog();

    // With nothing installed, the server-side check answers every value that is no type id with its refusal.
    for (const value of [undefined, null, "", 7, ["postgres"], "acmenone", "Postgres", " postgres"]) {
      const expected = new UnknownProviderError(typeIdRefusal(value));
      const actual = thrown(() => servedEngineRecord(value)) as UnknownProviderError;
      expect(actual).toBeInstanceOf(UnknownProviderError);
      expect([actual.name, actual.message, actual.code, actual.reason, actual.typeId]).toEqual([
        expected.name,
        expected.message,
        expected.code,
        expected.reason,
        expected.typeId,
      ]);
    }
  });

  // A bundled id named by a refused package stayed bundled until LibreDB, the last bundled engine, moved into its
  // provider package (#3182): no id is bundled since (backlog PP398).
  test("a refused package's engine is unavailable naming every code that refused it", () => {
    const refused: RefusedForCatalog[] = [
      { name: "acme-two", version: "2.0.0", engines: ["acmegone", "acmelost"], code: "PROVIDER_LOAD_FAILED" },
      { name: "acme-one", version: "1.0.0", engines: ["acmegone"], code: "PROVIDER_DIGEST_MISMATCH" },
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
    expect<unknown>(serverEngine("acmeunnamed")).toEqual({ kind: "refused", refusal: typeIdRefusal("acmeunnamed") });

    const error = thrown(() => servedEngineRecord("acmegone")) as ProviderUnavailableError;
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
      expect(thrown(() => servedEngineRecord(key))).toBeInstanceOf(UnknownProviderError);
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
    // Every lookup answers as with nothing installed while the boot is pending: no engine is served, so LibreDB's id is
    // refused.
    expect(servedEngines().size).toBe(0);
    expect(serverEngine("libredb").kind).toBe("refused");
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
    // Every lookup still answers as with nothing installed.
    expect(servedEngines().size).toBe(0);
    expect(() => endServerCatalogBootUnfinished()).toThrow(
      "The server's engine catalog's boot was ended unfinished while no boot had begun in this process.",
    );
    expect(() => beginServerCatalogBoot()).toThrow(
      "The server's engine catalog's boot began in this process and ended by an error before it installed the catalog: boot composes the catalog once.",
    );
    forgetServerCatalog();
    expect([serverCatalogBooting(), serverCatalogBootUnfinished()]).toEqual([false, false]);
  });

  test("servedEngines answers every record in catalog order, and one frozen empty Map with nothing installed", () => {
    const none = servedEngines();
    expect(none.size).toBe(0);
    expect(Object.isFrozen(none)).toBe(true);
    expect(servedEngines()).toBe(none);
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
    expect([...servedEngines().keys()].sort()).toEqual(["acmeserveda", "acmeservedb"]);
    forgetServerCatalog();
    expect(servedEngines()).toBe(none);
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

  test("a package engine record's display name is its declaration's", () => {
    const named = admittedFor("acme-named", admittedManifest("acmenamed"));
    installServerCatalog(composeServerCatalog([named], [], STUDIO_GRANT_REGISTER));
    const declared = named.manifest.engines[0]?.displayName;
    expect(typeof declared).toBe("string");
    expect(servedRecord("acmenamed").displayName).toBe(declared as string);
  });
});

describe("one engine record for every engine", () => {
  // A legacy engine's record answered the same shape beside a package's until LibreDB, the last legacy engine, moved into
  // its provider package (#3182): no legacy record is left to compare (backlog PP398).
  test("an admitted package's engine answers the record shape every engine shares, told apart by no kind", () => {
    installServerCatalog(
      composeServerCatalog([admittedFor("acme-shape", admittedManifest("acmeshape"))], [], STUDIO_GRANT_REGISTER),
    );
    const packaged = serverEngine("acmeshape");
    expect(packaged.kind).toEqual("served");
    if (packaged.kind !== "served") throw new Error("not served");
    expect(Object.keys(packaged.engine).sort()).toEqual(RECORD_KEYS);
    expect(Object.keys(packaged.engine.offers).sort()).toEqual(OFFER_KEYS);
    expect(Object.keys(packaged.engine.source).sort()).toEqual(["digest", "name", "package", "version"]);
    // The record carries its engine's declaration by reference, the one its package's admitted manifest states.
    expect(packaged.engine.declaration).toBe(packaged.engine.source.package.manifest.engines[0]);
  });

  // A legacy engine's record stated its facets row and true until LibreDB, the last legacy engine, moved into its provider
  // package (#3182): no legacy record is left (backlog PP398).
  test("a record states its engine's maintenance list and whether a provider built without connecting answers its per-connection facts: a package's declaration and false", () => {
    const raw = rawManifest("acmemaintlist");
    (raw.calls as { maintenance: Record<string, string> }).maintenance.run = "offered";
    const declared = raw.engines[0] as EditableEngine;
    declared.facets.maintenance = ["vacuum", "kill"];
    // Each spec leaves out a placement it does not offer, and its title and description (#3252).
    declared.facets.maintenanceSpecs = [
      { operation: "vacuum", label: "Vacuum", global: true },
      { operation: "kill", label: "End" },
    ].map((spec) => ({ confirmation: null, preview: false, kinds: null, ...spec }));
    const verdict = VALIDATOR.validate(raw);
    if (!verdict.admitted) throw new Error(JSON.stringify(verdict.refusals.slice(0, 3)));
    installServerCatalog(
      composeServerCatalog([admittedFor("acme-maintlist", verdict.manifest)], [], STUDIO_GRANT_REGISTER),
    );
    const packaged = servedRecord("acmemaintlist");
    expect(packaged.maintenance).toEqual(["vacuum", "kill"]);
    // The declaration's list composed once (`composeMaintenance`), the one the session's declared maintenance holds.
    expect(packaged.maintenance).toBe(packaged.source.package.session.maintenance.maintenance);
    expect(Object.isFrozen(packaged.maintenance)).toBe(true);
  });

  test("every record carries the statement language data its declaration states, composed: a package's admitted data, null where none is stated", () => {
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
    expect(servedRecord("acmedatarecord").statementLanguageData).toEqual(composeStatementLanguageData(stated));
    expect(servedRecord("acmenodatarecord").statementLanguageData).toBeNull();
  });

  test("a record states its declaration's SQL text without the redaction: a package's from its manifest, and none where the declaration states none", () => {
    const stating = admittedManifest("acmesqltextrecord");
    const silent = admittedManifest("acmenosqltextrecord", (engine) => {
      const members = engine as Record<string, unknown>;
      delete members.sqlText;
      delete members.sqlWriting;
      delete members.migrationDdl;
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

  test("serverEngine reads no isDatabaseType: an id outside the catalog's map is refused with typeIdRefusal's answer, unchanged", async () => {
    expect(await valueNamesImported("src/lib/db/server-catalog.ts", "./type-id")).toEqual(["typeIdRefusal"]);
    const values: unknown[] = [undefined, null, "", 5, ["postgres"], "constructor", "__proto__", "acmenosuch"];
    for (const value of values) {
      expect<unknown>(serverEngine(value)).toEqual({ kind: "refused", refusal: typeIdRefusal(value) });
    }
  });

  test("a package record offers no explain, database or unbounded pages", () => {
    installServerCatalog(
      composeServerCatalog([admittedFor("acme-offers", admittedManifest("acmeoffers"))], [], STUDIO_GRANT_REGISTER),
    );
    const surface = (engine: EngineRecord) => {
      const { explain, database, unboundedPage } = engine.offers;
      return { explain, database, unboundedPage };
    };
    // A legacy record offered the legacy provider surface with all three until LibreDB, the last legacy engine, moved
    // into its provider package (#3182); the offer went with the legacy machinery in M18a (#3204).
    expect(surface(servedRecord("acmeoffers"))).toEqual({
      explain: false,
      database: false,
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
      // An execute that honours no request field leaves its honours out.
      ((raw.calls as Record<string, Record<string, unknown>>).console as Record<string, unknown>).execute =
        honours.length === 0 ? {} : { honours: [...honours] };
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
      (calls.console as Record<string, unknown>).execute = honours.length === 0 ? {} : { honours: [...honours] };
      if (walks) {
        (calls.objects as Record<string, unknown>).keyScan = "offered";
        const engine = (raw.engines as Record<string, unknown>[])[0] as Record<string, unknown>;
        engine.objects = {
          containerLevels: [],
          containerPathShapes: "exact",
          containerNameSpelling: null,
          objectKinds: [],
          containersNameKinds: false,
          tablesAreDerivedGroupings: false,
          agentWalkScope: null,
          schemaDiffScope: null,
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
      containersNameKinds: false,
      tablesAreDerivedGroupings: false,
      agentWalkScope: null,
      schemaDiffScope: null,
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
      [],
    );
    installServerCatalog(composeServerCatalog([numbered, unnumbered], [], register));
    const offered = (id: string) => servedRecord(id).offers.database;
    expect(["acmenumbered", "acmeunnumbered"].map(offered)).toEqual([true, false]);
    expect(servedRecord("acmenumbered").grants.opensLocalFile).toBe(false);
    // The member is the only offer the shape changes, and each record's offers are frozen.
    expect({ ...servedRecord("acmenumbered").offers, database: false }).toEqual(servedRecord("acmeunnumbered").offers);
    expect(Object.isFrozen(servedRecord("acmenumbered").offers)).toBe(true);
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
      const register = parseGrantRegister([packageRow(numbered, "acmenumberedfile", { opensLocalFile: false })], []);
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
            sourceLanguage: "plaintext",
            acceptsSourceEdits: true,
            enumeratedBy: null,
            machineNames: null,
          },
        ],
        containersNameKinds: false,
        tablesAreDerivedGroupings: false,
        agentWalkScope: null,
        schemaDiffScope: null,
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
        ...(honours.length === 0 ? {} : { honours: [...honours] }),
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
    // The statement sessions change the editor statement and the column profile it serves, and nothing else; each
    // record's offers are frozen.
    expect({ ...servedRecord("acmesro").offers, editorStatements: true, columnProfile: true }).toEqual(
      servedRecord("acmesunstated").offers,
    );
    expect(servedRecord("acmesboth").offers).toBe(servedRecord("acmesunstated").offers);
    expect(servedRecord("acmeseditor").offers).toBe(servedRecord("acmesnone").offers);
    expect(Object.isFrozen(servedRecord("acmesro").offers)).toBe(true);
  });

  test("a package engine's record holds its manifest's relatives, the entries whose product is not its display name", () => {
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
  });

  test("a package record holds its declaration's presentation frozen", () => {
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
  });

  test("the composed catalog holds the admitted engines", () => {
    const pkg = admittedFor("acme-order", admittedManifest("acmeorder"));
    const composed = composeServerCatalog([pkg], [], STUDIO_GRANT_REGISTER);
    expect([...composed.engines.keys()]).toEqual(["acmeorder"]);
  });

  // "installing a catalog that lacks a legacy engine's record is a host defect, named" removed a legacy record from a
  // composed catalog: none is left since LibreDB, the last legacy engine, moved into its provider package (#3182), and the
  // rule goes with the legacy machinery in M18a (backlog PP398).

  // A legacy record's package read was a host defect until LibreDB, the last legacy engine, moved into its provider
  // package (#3182): no legacy record is left (backlog PP398).
  test("servedPackage answers a package record's package with its declared session", () => {
    const manifest = admittedManifest("acmesession");
    installServerCatalog(composeServerCatalog([admittedFor("acme-session", manifest)], [], STUDIO_GRANT_REGISTER));
    const served = servedPackage(servedRecord("acmesession"));
    // The package's calls composed (composeCalls): each member they may leave out at its absent reading.
    expect(served.session.calls).toEqual(composeCalls(manifest.calls));
    expect(served.session.panels).toBe(manifest.engines[0]?.facets.monitoring as never);
  });

  test("a package engine's declared session carries its curated readings only where its grant names its statement language data", () => {
    /** Package `name` serving `engine`, stating `data` and offering the agent reading where `data` states readings. */
    const stating = (name: string, engine: string, data: NonNullable<StatementLanguageData>) => {
      const manifest = admittedManifest(
        engine,
        (declared) => {
          declared.agent = { statementLanguage: data.name };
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
      [],
    );
    installServerCatalog(composeServerCatalog([granted.pkg, ungranted.pkg, unstated.pkg], [], register));
    const sessionOf = (id: string) => servedPackage(servedRecord(id)).session;

    expect(servedRecord("acmereadingsgranted").grants.statementLanguage).toBe("acmereadingsa");
    expect(sessionOf("acmereadingsgranted").readings).toEqual(
      composeStatementLanguageData(granted.manifest.engines[0]?.statementLanguageData)?.agent?.readings as never,
    );
    expect(servedRecord("acmereadingsungranted").grants.statementLanguage).toBeNull();
    expect(Object.hasOwn(sessionOf("acmereadingsungranted"), "readings")).toBe(false);
    expect(servedRecord("acmereadingsunstated").grants.statementLanguage).toBe("acmereadingsc");
    expect(Object.hasOwn(sessionOf("acmereadingsunstated"), "readings")).toBe(false);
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
            hasColumns: true,
            enumeratedBy: null,
            machineNames: null,
          },
        ],
        containersNameKinds: false,
        tablesAreDerivedGroupings: false,
        agentWalkScope: null,
        schemaDiffScope: null,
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
    // The model the declaration states, composed with each member it leaves out at its absent reading, as the record's
    // declared session holds it: each kind's group, source and other facts it leaves out, the row actions, the container
    // need and the masked kinds.
    const composed = declaredSessionModel(servedRecord("acmemodelled"));
    expect(composed).toStrictEqual(composeObjectModel(declared as ObjectModel));
    expect(composed?.objectKinds.map(({ group, hasSource, childKinds }) => [group, hasSource, childKinds])).toEqual([
      [null, false, []],
    ]);
    expect(composed?.maskedNameKinds).toEqual([]);
    expect(composed?.rowActions).toEqual([]);
    expect(composed?.tablesNeedContainer).toBe(false);
    expect(Object.isFrozen(composed)).toBe(true);
    expect(declaredSessionModel(servedRecord("acmeunmodelled"))).toBeNull();
    // A legacy record was refused as a host defect until LibreDB, the last legacy engine, moved into its provider package
    // (#3182): no legacy record is left (backlog PP398).
  });

  test("servedEngineRefusal answers null for every served record and refuses every other value as servedEngineRecord throws", () => {
    installServerCatalog(
      composeServerCatalog(
        [admittedFor("acme-sref", admittedManifest("acmesref"))],
        [{ name: "acme-srefgone", version: "1.0.0", engines: ["acmesrefgone"], code: "PROVIDER_LOAD_FAILED" }],
        STUDIO_GRANT_REGISTER,
      ),
    );
    expect(servedEngineRefusal("acmesref")).toBeNull();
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
    expect(engine.client.migrationDdl).toStrictEqual(admittedManifest("acmekeys").engines[0].migrationDdl ?? null);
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
      "hostReading",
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
  });

  // "a package naming shared blocks gets their composed SQL writing" compared a package's composition with a committed
  // declaration's legacy composition of the same names: none is committed since LibreDB, the last, moved into its provider
  // package (#3182). A package's shared names bind Studio's building blocks by identity, held by
  // tests/unit/db/sql-writing/compose.test.ts ("a shared function is bound by its vocabulary name, never by an engine");
  // the legacy composition goes with the legacy machinery in M18a (backlog PP398).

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
      [(w) => ((w.export as Record<string, unknown>).binaryLiteral = own), own, "sqlWriting.export.binaryLiteral"],
      [
        (w) => ((w as Record<string, unknown>).quoteIdentifier = "binaryStandardHex"),
        "binaryStandardHex",
        "sqlWriting.quoteIdentifier",
      ],
    ];
    for (const [change, name, slot] of cases) {
      const manifest = admittedManifest("acmeunshared", (engine) => {
        const writing = structuredClone(withSqlWritingFacts(engine)) as Record<string, Record<string, unknown>>;
        change(writing);
        engine.sqlWriting = writing;
      });
      expect(() => composeServerCatalog([admittedFor("acme-unshared", manifest)], [], STUDIO_GRANT_REGISTER)).toThrow(
        `acmeunshared names the SQL writing function ${JSON.stringify(name)} at ${slot}, which is none of Studio's shared SQL writing functions.`,
      );
    }
    // A name of the package's own at its typed literal composes: the record's row binds Studio's refusal there, since
    // Studio's server writes that SQL with the package's function (src/lib/provider-host/server-sql-writing.ts).
    const typed = admittedManifest("acmeownliteral", (engine) => {
      const writing = structuredClone(withSqlWritingFacts(engine)) as Record<string, Record<string, unknown>>;
      writing.export.typedLiteral = own;
      engine.sqlWriting = writing;
    });
    const composed = composeServerCatalog([admittedFor("acme-own-literal", typed)], [], STUDIO_GRANT_REGISTER);
    const row = composed.engines.get("acmeownliteral")?.sqlWriting;
    expect(() => row?.export.typedLiteral?.(1, "INT", String)).toThrow(SqlWrittenOnServerError);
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
      "composeServerCatalog: the admitted packages still conflict (acme-dup-a 1.0.0 engine-id, acme-dup-b 1.0.0 engine-id): boot refuses each of them before it composes",
    );
    expect(() =>
      composeServerCatalog(
        [one],
        [{ name: "acme-x", version: "1.0.0", engines: ["acmedup"], code: "PROVIDER_LOAD_FAILED" }],
        STUDIO_GRANT_REGISTER,
      ),
    ).toThrow("composeServerCatalog: an engine of an admitted package is also named by a refused package's lock entry");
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

  /** The refusal of the first conflict of `packages`, as boot words it, and that conflict. */
  const firstRefusal = (packages: readonly AdmittedForCatalog[], register: GrantRegister) => {
    const conflictsOf = (of: readonly GrantedPackage[]) => catalogConflicts(of, register);
    const [conflict] = conflictsOf(packages);
    if (conflict === undefined) throw new Error("no package of the set conflicts");
    const holders = conflictHolders(conflict, packages, conflictsOf);
    return [catalogConflictRefusal(conflict, conflict.rule, holders), conflict] as const;
  };

  test("a fence alias or an engine id two packages Studio does not ship claim refuses both, whatever their order", () => {
    // A second claimant of the engine id "acmealiasa": a claimant aliasing a bundled engine id stood here until LibreDB,
    // the last bundled engine, moved into its provider package (#3182), and no id is bundled since (backlog PP398).
    const sameIdB = admittedFor("acme-same-id-b", admittedManifest("acmealiasa"));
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
      "acme-alias-named 1.0.0 fence-alias",
      "acme-alias-names 1.0.0 fence-alias",
      "acme-alias-shared-a 1.0.0 fence-alias",
      "acme-alias-shared-b 1.0.0 fence-alias",
      "acme-same-id 1.0.0 engine-id",
      "acme-same-id-b 1.0.0 engine-id",
    ];
    const all = [sameIdB, sharedA, sharedB, namesOther, named_, sameId, quiet];
    expect(named(all)).toEqual(expected);
    for (const order of permutations([sharedA, sharedB, sameId])) {
      expect(named([...order, sameIdB, namesOther, named_, quiet])).toEqual(expected);
    }
    for (const order of permutations([sameIdB, namesOther, named_])) {
      expect(named([...order, sharedA, sharedB, sameId, quiet])).toEqual(expected);
    }
    // An alias that is a bundled engine id, or a bundled alias, refused the package until LibreDB, the last bundled
    // engine, moved into its provider package (#3182): no id or alias is bundled since (backlog PP398).
    expect(named([quiet])).toEqual([]);
  });

  // "an engine id that is a bundled fence alias refuses the admitted claimant, so no fence tag names two engines" read the
  // bundled fence aliases: none is left since LibreDB, the last bundled engine, moved into its provider package (#3182);
  // two packages' claims of one tag are held by the case above (backlog PP398).

  test("an editor fact stated otherwise than Studio's catalog refuses the admitted claimant, and one two packages state differently refuses both", () => {
    const language = (monacoId: string, accent: string) => (engine: EditableEngine) => {
      (engine.editor as Record<string, unknown>).language = {
        queryLanguage: "sql",
        monacoId,
        accent,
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
    // A bundled package is held to Studio's own tables as every other package is.
    expect(named([shipped(otherTab), shipped(otherAccent), same])).toEqual([
      "acme-accent 1.0.0 editor-language",
      "acme-tab 1.0.0 tab-type",
    ]);
    // A dialect Studio's catalog does not state is read against the other packages stating it: packages stating it
    // with one row are admitted, and every package of a set stating it with two rows is refused. Studio's catalog
    // states no query dialect since the last legacy engine that stated one moved into its provider package, so a
    // package stating a dialect of Studio's catalog has no subject. The dialect is `plantedDialect`'s, in the JSON
    // editor language with Studio's facts for it, offering the count query in another row and leaving it out in the
    // first.
    const planted = plantedDialect();
    const json = HELD_EDITOR_LANGUAGES.json;
    const stating = (counted: boolean) => (engine: EditableEngine) => {
      (engine.editor as Record<string, unknown>).dialect = {
        name: planted.name,
        ...planted.row,
        ...(counted ? { offersCountQuery: true } : {}),
      };
      (engine.editor as Record<string, unknown>).language = {
        queryLanguage: "json",
        monacoId: "json",
        accent: json.accent,
      };
    };
    const oneRow = admittedFor("acme-dialect-a", admittedManifest("acmedialecta", stating(false)));
    const sameRow = admittedFor("acme-dialect-b", admittedManifest("acmedialectb", stating(false)));
    const otherRow = admittedFor("acme-dialect-c", admittedManifest("acmedialectc", stating(true)));
    expect(named([oneRow, sameRow])).toEqual([]);
    expect(named([oneRow, sameRow, otherRow])).toEqual([
      "acme-dialect-a 1.0.0 query-dialect",
      "acme-dialect-b 1.0.0 query-dialect",
      "acme-dialect-c 1.0.0 query-dialect",
    ]);
  });

  // "a package engine's console stated as data reaches its client entry" and "a package's tab type in another editor, or
  // one dialect of the packages' own stated with two rows, is a catalog conflict" read Studio's bundled editor languages
  // and dialect editors as the subject their packages state beside: every one of them is the installed editor's own since
  // LibreDB, the last bundled engine, moved into its provider package (#3182), so the vacuity floors and the held facts
  // they read have no row; a package's console data is held by tests/unit/editor/package-console-language.test.ts and the
  // editor tables go with the legacy machinery in M18a (backlog PP398).

  test("two packages stating one tokenizer id differently are both refused as editor-language", () => {
    // A package tokenizer stated under a Monaco id a bundled language holds, refused as editor-language, had LibreDB's
    // language as its last subject: since LibreDB moved into its provider package (#3182) every bundled language is
    // one of the installed editor's own.
    const tokenizer: EditorTokenizer = JSON.parse(readFileSync(TOKENIZER_FIXTURE_FILE, "utf8"));
    const { lineComment: _comment, ...otherTokenizer }: EditorTokenizer = tokenizer;
    const ownId = `acme-${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const tokenizerOf =
      (monacoId: string, accent: string, tokenizerData: EditorTokenizer) => (engine: EditableEngine) => {
        (engine.editor as Record<string, unknown>).dialect = {
          name: `${engine.id}tab`,
          withholdsSqlExport: true,
        };
        (engine.editor as Record<string, unknown>).language = {
          queryLanguage: "json",
          monacoId,
          accent,
          tokenizerData: structuredClone(tokenizerData),
        };
        delete (engine as Record<string, unknown>).sqlText;
        delete (engine as Record<string, unknown>).sqlWriting;
        delete (engine as Record<string, unknown>).migrationDdl;
      };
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
      withholdsSqlExport: true,
    };
    (engine.editor as Record<string, unknown>).language = {
      queryLanguage: "json",
      monacoId,
      accent: "border-hue-teal/40",
      tokenizerData: statementTokenizer(),
      completionData: structuredClone(completionData),
    };
    (engine as Record<string, unknown>).objects = structuredClone(PLANTED_COMPLETION_MODEL);
    delete (engine as Record<string, unknown>).sqlText;
    delete (engine as Record<string, unknown>).sqlWriting;
    delete (engine as Record<string, unknown>).migrationDdl;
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
      wordLists: table.wordLists?.map((list) => ({ ...list, words: list.words.slice(0, -1) })),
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

  test("two engines stating different completion tables beside one of Studio's editor languages are both served, each with its own table", () => {
    const table = statementCompletion();
    const other: EditorCompletion = {
      ...table,
      wordLists: table.wordLists?.map((list) => ({ ...list, words: list.words.slice(0, -1) })),
    };
    const besideJson = (completionData: EditorCompletion) => (engine: EditableEngine) => {
      completingIn("json", completionData)(engine);
      ((engine.editor as Record<string, unknown>).language as Record<string, unknown>).accent =
        HELD_EDITOR_LANGUAGES.json.accent;
    };
    const first = admittedFor("acme-first", admittedManifest("acmefirst", besideJson(table), [], offeringTree));
    const second = admittedFor("acme-second", admittedManifest("acmesecond", besideJson(other), [], offeringTree));

    expect(named([first, second])).toEqual([]);
    const served = composeServerCatalog([first, second], [], STUDIO_GRANT_REGISTER).engines;
    expect(served.get("acmefirst")?.client.editor.language).toEqual({
      ...HELD_EDITOR_LANGUAGES.json,
      tokenizerData: statementTokenizer(),
      completionData: table,
    });
    expect(served.get("acmesecond")?.client.editor.language.completionData).toEqual(other);
    expect(served.get("acmesecond")?.client.editor.tabEditor).toEqual({ monacoId: "json" });
  });

  test("a dialect's request templates are part of its row: packages stating one dialect with other templates or none are refused as query-dialect", () => {
    // On a name of the packages' own the rows are read against each other: other templates or none are refused. Studio's
    // catalog states no query dialect since the last legacy engine that stated one moved into its provider package, so
    // a row of Studio's read on a bundled name has no subject.
    type MonacoId = keyof typeof HELD_EDITOR_LANGUAGES;
    const stating =
      (name: string, offers: Record<string, unknown>, monacoId: MonacoId, generators: unknown) =>
      (engine: EditableEngine) => {
        const facts = HELD_EDITOR_LANGUAGES[monacoId];
        (engine.editor as Record<string, unknown>).dialect = {
          name,
          ...offers,
          ...(generators === null ? {} : { generators }),
        };
        (engine.editor as Record<string, unknown>).language = {
          queryLanguage: "json",
          monacoId,
          accent: facts.accent,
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

    // A dialect of the packages' own naming, rendered in the JSON editor language Studio holds of its own.
    const own = `x${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    // The row offers the SQL export, so it states nothing beside its name and templates.
    const ownOffers = {};
    const ownEditor: MonacoId = "json";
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
      declared.agent = { statementLanguage: data.name };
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
  const registerOf = (rows: readonly RegisterRow[]) => parseGrantRegister([...rows], []);

  test("a package whose granted statement language name another package holds is refused as PROVIDER_CATALOG_CONFLICT", () => {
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
      engine.agent = { statementLanguage: shared.name };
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

    // A package granted a module language's name, or a name a legacy engine's data holds, had LibreDB's libredbkv as its
    // last subject: since LibreDB moved into its provider package (#3182) SQL, which the SDK refuses as a data name, is
    // the one module language, and every legacy engine speaks it.

    // The refusal names the package and the rule, and neither it nor its sentence holds the language's name.
    const [refusal, conflict] = firstRefusal([one.pkg, quiet.pkg, two.pkg], register);
    expect([refusal.code, refusal.rule, refusal.name, refusal.version, refusal.sentence]).toEqual([
      "PROVIDER_CATALOG_CONFLICT",
      "statement-language",
      "acme-language-one",
      "1.0.0",
      "PROVIDER_CATALOG_CONFLICT: acme-language-one 1.0.0: it is granted a statement language Studio's catalog holds or another engine is granted: acme-language-two 1.0.0",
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
      // A bundled package is refused for it as every other package is.
      expect(moduleNamed([shipped(claimant.pkg), quiet.pkg], heldRegister, MODULE_MCP_TOOLS), held).toEqual([
        "acme-module 1.0.0 mcp-tool",
      ]);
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
      engine.agent = { statementLanguage: stated.name };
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
    const [refusal, conflict] = firstRefusal([one.pkg, quiet.pkg, two.pkg], register);
    expect([refusal.code, refusal.rule, refusal.name, refusal.version, refusal.sentence]).toEqual([
      "PROVIDER_CATALOG_CONFLICT",
      "mcp-tool",
      "acme-tool-one",
      "1.0.0",
      "PROVIDER_CATALOG_CONFLICT: acme-tool-one 1.0.0: it is granted a statement language whose MCP statement tool Studio's catalog or another engine's granted language holds: acme-tool-two 1.0.0",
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
    const { mcp: _stated, ...silentAgent } = acmereadData().agent as NonNullable<StatementLanguageData["agent"]>;
    const silentData = { ...acmereadData(generatedLanguage()), agent: silentAgent };
    const silent = languagePackage("acme-no-tool", "acmenotool", silentData);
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

  test("a paste-scheme refusal names the package and the rule without the scheme", () => {
    // The refusal names the package and the rule, and neither it nor its sentence holds the scheme.
    const [refusal, conflict] = firstRefusal(
      [
        formPackage("acme-url-own", "acmeurlown", ["acmeurlshared"]),
        formPackage("acme-url-twin", "acmeurltwin", ["acmeurlshared"]),
      ],
      STUDIO_GRANT_REGISTER,
    );
    expect([refusal.code, refusal.rule, refusal.name, refusal.version, refusal.sentence]).toEqual([
      "PROVIDER_CATALOG_CONFLICT",
      "paste-scheme",
      "acme-url-own",
      "1.0.0",
      "PROVIDER_CATALOG_CONFLICT: acme-url-own 1.0.0: it states a paste URL scheme a reader bundled with Studio claims or another package states: acme-url-twin 1.0.0",
    ]);
    expect(`${JSON.stringify(conflict)} ${refusal.sentence}`).not.toContain("acmeurlshared");
  });

  test("two packages whose URL forms list one scheme are both refused as paste-scheme, whatever the order", () => {
    const one = formPackage("acme-url-one", "acmeurlone", ["acmeurlone", "acmeurlshared"]);
    const two = formPackage("acme-url-two", "acmeurltwo", ["acmeurlshared"]);
    const quiet = formPackage("acme-url-quiet", "acmeurlquiet", ["acmeurlquiet"]);
    const expected = ["acme-url-one 1.0.0 paste-scheme", "acme-url-two 1.0.0 paste-scheme"];
    for (const order of permutations([one, two, quiet])) expect(named(order)).toEqual(expected);
  });

  /** A package `name` serving engine `id`, whose paste names a reader claiming `claims`, a catch-all where stated. */
  const readerPackage = (name: string, id: string, claims: readonly string[], catchAll = false) =>
    admittedFor(
      name,
      admittedManifest(id, (engine) => {
        engine.connection.connectionString = {
          paste: {
            reader: "pasteReader",
            ...(catchAll ? { catchAll: true as const } : {}),
            formats: [`${id}://`],
            claims: [...claims],
          },
        };
      }),
    );

  test("two packages whose readers claim one prefix, or a prefix of the other's claim or URL form, are both refused as paste-scheme", () => {
    const quiet = readerPackage("acme-claim-quiet", "acmeclaimquiet", ["acmeclaimquiet://"]);
    const cases: [string, AdmittedForCatalog, AdmittedForCatalog][] = [
      [
        "one claim",
        readerPackage("acme-claim-one", "acmeclaimone", ["acmeclaimone://", "server="]),
        readerPackage("acme-claim-two", "acmeclaimtwo", ["server="]),
      ],
      [
        "a prefix of the other's claim",
        readerPackage("acme-claim-one", "acmeclaimone", ["acmeshared"]),
        readerPackage("acme-claim-two", "acmeclaimtwo", ["acmeshared+tls://"]),
      ],
      [
        "a claim of the other's URL form",
        readerPackage("acme-claim-one", "acmeclaimone", ["acmeclaimtwo://h"]),
        formPackage("acme-claim-two", "acmeclaimtwo", ["acmeclaimtwo"]),
      ],
    ];
    for (const [name, one, two] of cases) {
      const expected = ["acme-claim-one 1.0.0 paste-scheme", "acme-claim-two 1.0.0 paste-scheme"];
      for (const order of permutations([one, two, quiet]))
        expect({ name, refused: named(order) }).toEqual({ name, refused: expected });
    }
    // A catch-all reader's claims overlap nothing: it is offered a text only after every other row.
    const all = readerPackage("acme-claim-all", "acmeclaimall", ["server=", "acmeclaimquiet://"], true);
    expect(named([quiet, all, readerPackage("acme-claim-own", "acmeclaimown", ["server="])])).toEqual([]);
  });

  test("a URL form listing a scheme no reader claims is kept, and a catch-all named reader's claims are not read by the rule", () => {
    const form = formPackage("acme-url-kept", "acmeurlkept", ["acmeurlkept", "acmeurlkept+tls"]);
    // The catch-all named reader claims the kept form's scheme: were the rule to read a catch-all's claims, the two
    // would conflict. No bundled scheme is left to list since PostgreSQL's moved into its provider package (#3177).
    const reader = admittedFor(
      "acme-url-reader",
      admittedManifest("acmeurlreader", (engine) => {
        engine.connection.connectionString = {
          scheme: "acmeurlreader",
          paste: {
            reader: "pasteReader",
            catchAll: true,
            formats: ["acmeurlreader://", "acmeurlkept://"],
            claims: ["acmeurlreader://", "acmeurlkept://"],
          },
        };
      }),
    );

    expect(named([form, reader])).toEqual([]);
    const catalog = composeServerCatalog([form, reader], [], STUDIO_GRANT_REGISTER);
    expect([...catalog.engines.keys()]).toContain("acmeurlkept");
  });

  test("two bundled claims of one state directory name or variable are both refused as state-directory, whatever the order", () => {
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
    // An operator's package is a claimant too, though it is handed no directory, and the bundled one keeps the name.
    const operator = stating("acme-stated-operator", "acmestatedop", "acme-state", "ACME_OPERATOR_ROOT", false);
    expect(named([operator, first])).toEqual(["acme-stated-operator 1.0.0 state-directory"]);
    // A legacy record's declaration is a claimant too: tests/unit/lib/db/server-catalog-legacy-state-directory.test.ts.
    expect(() => composeServerCatalog([first, twin], [], STUDIO_GRANT_REGISTER)).toThrow(
      "the admitted packages still conflict",
    );
    // The refusal names the package and the rule, and neither it nor its sentence holds the variable.
    const [refusal, conflict] = firstRefusal([first, variable], STUDIO_GRANT_REGISTER);
    expect(refusal.sentence).toBe(
      "PROVIDER_CATALOG_CONFLICT: acme-stated 1.0.0: it states a state directory name or variable that an engine bundled with Studio or another package states: acme-stated-variable 1.0.0",
    );
    expect(`${JSON.stringify(conflict)} ${refusal.sentence}`).not.toContain("ACME_STATE_ROOT");
  });

  /** `pkg` as Studio's own distribution ships it. */
  const shipped = (pkg: AdmittedForCatalog): AdmittedForCatalog => Object.freeze({ ...pkg, bundled: true });

  /** What the packages `packages` leave once those a set rule refuses are taken out, by name. */
  const kept = (packages: readonly AdmittedForCatalog[], register: GrantRegister) => {
    const refused = new Set(catalogConflicts(packages, register).map(({ name }) => name));
    return packages.filter(({ name }) => !refused.has(name));
  };

  /** An edit stating the dialect `dialect` in the editor language `language`, and no SQL. */
  const editing =
    (dialect: Record<string, unknown>, language: Record<string, unknown>) =>
    (engine: EditableEngine): void => {
      (engine.editor as Record<string, unknown>).dialect = dialect;
      (engine.editor as Record<string, unknown>).language = { queryLanguage: "json", ...language };
      delete (engine as Record<string, unknown>).sqlText;
      delete (engine as Record<string, unknown>).sqlWriting;
      delete (engine as Record<string, unknown>).migrationDdl;
    };

  /**
   * For each set rule, three operator packages of one claim of it and the register they are read against, each package
   * with an engine of its own but under `engine-id`, and each of the three stating a shared editor fact in another value.
   */
  const claimantsOf: Readonly<
    Record<CatalogConflictRule, () => { packages: readonly AdmittedForCatalog[]; register: GrantRegister }>
  > = (() => {
    const three = (claimant: (name: string, id: string, index: number) => AdmittedForCatalog) => ({
      packages: ["a", "b", "c"].map((letter, index) => claimant(`acme-claim-${letter}`, `acmeclaim${letter}`, index)),
      register: STUDIO_GRANT_REGISTER,
    });
    const granted = (data: () => NonNullable<StatementLanguageData>) => {
      const planted = ["a", "b", "c"].map((letter) =>
        languagePackage(`acme-claim-${letter}`, `acmeclaim${letter}`, data()),
      );
      return { packages: planted.map(({ pkg }) => pkg), register: registerOf(planted.map(({ row }) => row)) };
    };
    const ownLanguage = (monacoId: string, accent: string) => ({
      monacoId,
      accent,
      tokenizerData: statementTokenizer(),
    });
    const { accent } = HELD_EDITOR_LANGUAGES.json;
    return {
      "engine-id": () => three((name) => admittedFor(name, admittedManifest("acmeclaimed"))),
      "fence-alias": () =>
        three((name, id) =>
          admittedFor(
            name,
            admittedManifest(id, (engine) => {
              (engine.editor as Record<string, unknown>).fenceAliases = ["acmeclaimed"];
            }),
          ),
        ),
      "query-dialect": () =>
        three((name, id, index) => {
          const row = [{}, { offersCountQuery: true }, { offersCodeGeneration: true }][index];
          return admittedFor(
            name,
            admittedManifest(
              id,
              editing({ name: "acmeclaimed", withholdsSqlExport: true, ...row }, { monacoId: "json", accent }),
            ),
          );
        }),
      "tab-type": () =>
        three((name, id, index) =>
          admittedFor(
            name,
            admittedManifest(
              id,
              editing(
                { name: "acmeclaimed", withholdsSqlExport: true },
                index === 0 ? { monacoId: "json", accent } : ownLanguage(`acme-editor-${id}`, "border-hue-teal/40"),
              ),
            ),
          ),
        ),
      "editor-language": () =>
        three((name, id, index) =>
          admittedFor(
            name,
            admittedManifest(
              id,
              editing(
                { name: `${id}tab`, withholdsSqlExport: true },
                ownLanguage(
                  "acme-editor-claimed",
                  ["border-hue-teal/40", "border-hue-red/40", "border-hue-cyan/40"][index] as string,
                ),
              ),
            ),
          ),
        ),
      "statement-language": () => {
        const language = generatedLanguage();
        return granted(() => acmereadData(language, generatedTool()));
      },
      "mcp-tool": () => {
        const tool = generatedTool();
        return granted(() => acmereadData(generatedLanguage(), tool));
      },
      "paste-scheme": () => three((name, id) => formPackage(name, id, ["acmeclaimed"])),
      "state-directory": () =>
        three((name, id) =>
          admittedFor(
            name,
            admittedManifest(id, undefined, [], withStateDirectory("acme-claimed", `${id.toUpperCase()}_ROOT`)),
          ),
        ),
    };
  })();

  test.each([...CATALOG_CONFLICT_RULES])(
    "a bundled package keeps the name another package claims, and only the other is refused: %s",
    (rule) => {
      const { packages, register } = claimantsOf[rule]();
      const [a, b, c] = packages as [AdmittedForCatalog, AdmittedForCatalog, AdmittedForCatalog];
      const quiet = admittedFor("acme-quiet", admittedManifest("acmequiet"));
      const refused = (...of: AdmittedForCatalog[]) => of.map(({ name }) => `${name} 1.0.0 ${rule}`);
      const cases: [string, AdmittedForCatalog[], string[]][] = [
        ["the first is bundled", [shipped(a), b, quiet], refused(b)],
        ["the second is bundled", [a, shipped(b), quiet], refused(a)],
        ["two others beside a bundled one", [a, shipped(b), c, quiet], refused(a, c)],
        ["none is bundled", [a, b, quiet], refused(a, b)],
        ["both are bundled", [shipped(a), shipped(b), quiet], refused(a, b)],
        ["another beside two bundled ones", [shipped(a), shipped(b), c, quiet], refused(a, b, c)],
      ];
      for (const [name, set, expected] of cases) {
        for (const order of permutations(set)) {
          expect({ name, refused: named(order, register) }).toEqual({ name, refused: expected });
          // The packages kept claim no name of each other, so the catalog composes.
          const rest = kept(order, register);
          expect({ name, refused: named(rest, register) }).toEqual({ name, refused: [] });
          expect(composeServerCatalog(rest, [], register).engines.size).toBe(rest.length);
        }
      }
    },
  );

  test("a bundled package keeps its engine id against another's fence alias, and its alias against another's engine id", () => {
    const aliasing = (name: string, id: string, alias: string) =>
      admittedFor(
        name,
        admittedManifest(id, (engine) => {
          (engine.editor as Record<string, unknown>).fenceAliases = [alias];
        }),
      );
    const names = aliasing("acme-alias-names", "acmealiasnames", "acmealiasserved");
    const serves = admittedFor("acme-alias-serves", admittedManifest("acmealiasserved"));
    for (const order of permutations([names, shipped(serves)])) {
      expect(named(order)).toEqual(["acme-alias-names 1.0.0 fence-alias"]);
    }
    for (const order of permutations([shipped(names), serves])) {
      expect(named(order)).toEqual(["acme-alias-serves 1.0.0 fence-alias"]);
    }
  });

  test("a bundled package keeps its paste prefix against another's that overlaps it, whichever is the longer", () => {
    const short = readerPackage("acme-claim-short", "acmeclaimshort", ["acmeshared"]);
    const long = readerPackage("acme-claim-long", "acmeclaimlong", ["acmeshared+tls://"]);
    for (const order of permutations([short, shipped(long)])) {
      expect(named(order)).toEqual(["acme-claim-short 1.0.0 paste-scheme"]);
    }
    for (const order of permutations([shipped(short), long])) {
      expect(named(order)).toEqual(["acme-claim-long 1.0.0 paste-scheme"]);
    }
  });

  test("another package that states a shared editor fact as the bundled ones do is kept, and one that differs is refused", () => {
    for (const rule of ["query-dialect", "editor-language"] as const) {
      const { packages } = claimantsOf[rule]();
      const [a, b] = packages as [AdmittedForCatalog, AdmittedForCatalog];
      /** `pkg`'s declaration under another package and engine, so the two state the fact alike. */
      const alike = (pkg: AdmittedForCatalog, suffix: string) => {
        const engine = pkg.manifest.engines[0] as EngineDeclaration;
        return admittedFor(
          `${pkg.name}-${suffix}`,
          admittedManifest(`${engine.id}${suffix}`, (declared) => {
            const { dialect, language } = structuredClone(engine.editor) as unknown as Record<
              string,
              Record<string, unknown>
            >;
            const own = rule === "editor-language" ? { ...dialect, name: `${engine.id}${suffix}tab` } : dialect;
            editing(own, language)(declared);
          }),
        );
      };
      for (const order of permutations([shipped(a), shipped(alike(a, "x")), alike(a, "y"), b])) {
        expect(named(order)).toEqual([`acme-claim-b 1.0.0 ${rule}`]);
      }
    }
  });

  /** The names of the packages that hold each conflict of `packages`, by the package refused and its rule. */
  const holdersOf = (packages: readonly AdmittedForCatalog[], register: GrantRegister = STUDIO_GRANT_REGISTER) =>
    Object.fromEntries(
      catalogConflicts(packages, register).map((conflict) => [
        `${conflict.name} ${conflict.rule}`,
        conflictHolders(conflict, packages, (of) => catalogConflicts(of, register)).map(({ name }) => name),
      ]),
    );

  test.each([...CATALOG_CONFLICT_RULES])(
    "a refusal names each package that holds the name, in the packages' order, and no other package: %s",
    (rule) => {
      const { packages, register } = claimantsOf[rule]();
      const [a, b, c] = packages as [AdmittedForCatalog, AdmittedForCatalog, AdmittedForCatalog];
      const quiet = admittedFor("acme-quiet", admittedManifest("acmequiet"));
      expect(holdersOf([quiet, a, shipped(b)], register)).toEqual({ [`${a.name} ${rule}`]: [b.name] });
      const two = [shipped(c), quiet, a, shipped(b)];
      expect(holdersOf(two, register)).toEqual({
        [`${a.name} ${rule}`]: [c.name, b.name],
        [`${b.name} ${rule}`]: [c.name],
        [`${c.name} ${rule}`]: [b.name],
      });
      expect(firstRefusal(two, register)[0].sentence).toEndWith(`: ${c.name} 1.0.0, ${b.name} 1.0.0`);

      // A package that conflicts with the refused one by another rule only holds another name, so it is not named.
      const [{ id }] = a.manifest.engines as [EngineDeclaration];
      const otherRule = rule === "fence-alias" ? "engine-id" : "fence-alias";
      const elsewhere = admittedFor(
        "acme-elsewhere",
        rule === "fence-alias"
          ? admittedManifest(id)
          : admittedManifest("acmeelsewhere", (engine) => {
              (engine.editor as Record<string, unknown>).fenceAliases = [id];
            }),
      );
      expect(named([elsewhere, a], register)).toContain(`${a.name} 1.0.0 ${otherRule}`);
      expect(holdersOf([elsewhere, a, shipped(b)], register)).toMatchObject({
        [`${a.name} ${rule}`]: [b.name],
        [`${a.name} ${otherRule}`]: [elsewhere.name],
      });
    },
  );

  test("a package refused for what Studio's own tables hold names no package, whatever stands beside it", () => {
    const accented = (name: string, id: string, accent: string) =>
      admittedFor(
        name,
        admittedManifest(id, (engine) => {
          (engine.editor as Record<string, unknown>).language = { queryLanguage: "sql", monacoId: "sql", accent };
        }),
      );
    const packages = [
      accented("acme-same", "acmesame", "border-hue-blue/40"),
      accented("acme-accent", "acmeaccent", "border-hue-red/40"),
      accented("acme-accent-too", "acmeaccenttoo", "border-hue-cyan/40"),
    ];
    expect(holdersOf(packages)).toEqual({ "acme-accent editor-language": [], "acme-accent-too editor-language": [] });
    expect(firstRefusal(packages, STUDIO_GRANT_REGISTER)[0].sentence).toBe(
      "PROVIDER_CATALOG_CONFLICT: acme-accent 1.0.0: it states an editor language with another accent or console than Studio's catalog or another package",
    );
  });

  test("a package refused for two engines of its own names no package beside it", () => {
    const shared = acmereadData(generatedLanguage(), generatedTool());
    const raw = rawManifest("acmeselfa");
    const second = structuredClone(raw.engines[0]) as EditableEngine;
    second.id = "acmeselfb";
    raw.engines.push(second);
    const compatibility = raw.compatibility as Record<string, unknown>[];
    compatibility.push({ ...structuredClone(compatibility[0]), engine: "acmeselfb" });
    for (const engine of raw.engines) {
      engine.agent = { statementLanguage: shared.name };
      withStatementLanguageData(engine, shared);
    }
    const verdict = VALIDATOR.validate(raw);
    if (!verdict.admitted) throw new Error(`the two-engine manifest is refused: ${JSON.stringify(verdict.refusals)}`);
    const self = admittedFor("acme-self", verdict.manifest);
    const rows = verdict.manifest.engines.map((engine) =>
      packageRow(self, engine.id, { statementLanguage: shared.name, languageSha256: languageDataSha256(shared) }),
    );
    const beside = languagePackage("acme-beside", "acmebeside", acmereadData(generatedLanguage(), generatedTool()));
    expect(holdersOf([beside.pkg, self], registerOf([beside.row, ...rows]))).toEqual({
      "acme-self statement-language": [],
      "acme-self mcp-tool": [],
    });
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
      const refusal = catalogConflictRefusal(
        conflict,
        conflict.rule,
        conflictHolders(conflict, [pkg, other], (of) => catalogConflicts(of, STUDIO_GRANT_REGISTER)),
      );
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
  const registerOf = (...rows: RegisterRow[]) => parseGrantRegister(rows, []);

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
    confinesDeniedFileAccess: true,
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
    serverLevelAtAdmission: { field: null },
    serverLevelAtCatalogChoice: null,
    sshTunnel: UNGRANTED_SSH_TUNNEL_SENTENCE,
    agentCredential: null,
    connectionFieldClasses: [],
    metadataEndpoint: false,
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
    reviewedStatementGrammar: null,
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
    metadataEndpoint: false,
  } as const satisfies RegisterGrants;

  test("a package record's grants are its register row for its name, version, digest and engine, and the restrictive value of every claim where no row exists", () => {
    const loose = admittedFor(
      "acme-row",
      admittedManifest("acmerow", LOOSEST_SERVER_LEVEL.engine, [], LOOSEST_SERVER_LEVEL.manifest),
    );
    const tight = admittedFor("acme-tight", admittedManifest("acmetight"));

    // The loosest request against the loosest row: every claim is the row's value.
    const granted = grantsOf([loose], registerOf(packageRow(loose, "acmerow", LOOSEST_ROW)), "acmerow");
    expect(granted).toEqual({
      writeReach: "none",
      readsFileAccessPosture: false,
      deniedFileAccessRefusal: null,
      confinesDeniedFileAccess: true,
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
      serverLevelAtAdmission: { field: "database" },
      serverLevelAtCatalogChoice: { field: "database", label: "Database", labelPlural: "Databases" },
      sshTunnel: null,
      agentCredential: { form: "pair", supersededBy: [] },
      connectionFieldClasses: [],
      metadataEndpoint: false,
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
      reviewedStatementGrammar: null,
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

    // A request at the restrictive value of a claim against the loosest row: the request's.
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
    // the overlay's claim at no row's value. The server level's restrictive value at admission is the field the request
    // names, which a definition must set.
    const noRow = { ...NO_ROW_GRANTS, serverLevelAtAdmission: { field: "database" } };
    expect(grantsOf([loose], registerOf(packageRow(tight, "acmetight", LOOSEST_ROW)), "acmerow")).toEqual(noRow);
    expect(grantsOf([loose], STUDIO_GRANT_REGISTER, "acmerow")).toEqual(noRow);
  });

  test("a package that leaves out every claim it may is granted, under the loosest row, each at its restrictive value and its denied file access refusal as the row's", () => {
    // The fixture leaves out the claims stated at none and states the three whose absence reads true as false: each is
    // left out here, so every optional policy and MCP claim is read at its absent reading (#3252).
    const leftOut = admittedFor(
      "acme-left-out",
      admittedManifest("acmeleftout", (engine) => {
        for (const claim of ["readsFileAccessPosture", "readRootsRequired"]) delete engine.policy[claim];
        delete engine.mcp.metadataReadChangesState;
      }),
    );
    const claims = {
      readsFileAccessPosture: true,
      singleWriterFile: false,
      readRootsRequired: true,
      maskingExemptColumns: null,
      exposable: false,
      statementRead: false,
      metadataReadChangesState: true,
    };

    // Only the members that stay required are stated.
    const [engine] = leftOut.manifest.engines;
    expect(Object.keys(engine?.policy ?? {}).sort()).toEqual(["agentCredentialForm", "writeReach"]);
    expect(Object.keys(engine?.mcp ?? {})).toEqual(["agentCredentialRequired"]);
    expect(
      grantsOf([leftOut], registerOf(packageRow(leftOut, "acmeleftout", LOOSEST_ROW)), "acmeleftout"),
    ).toMatchObject({
      ...claims,
      deniedFileAccessRefusal: null,
      ungrantedRefusals: UNGRANTED_SINGLE_WRITER_FILE_SENTENCE,
    });
    expect(grantsOf([leftOut], STUDIO_GRANT_REGISTER, "acmeleftout")).toMatchObject({
      ...claims,
      deniedFileAccessRefusal: UNGRANTED_DENIED_FILE_ACCESS_SENTENCE,
      ungrantedRefusals: null,
    });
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
    // A legacy engine that declared no field of its own had four empty lists until LibreDB, the last legacy engine, moved
    // into its provider package (#3182): no legacy record is left (backlog PP398).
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
    } as const);
    const manifest = admittedManifest("acmedialog", (engine) => {
      withDeclaredFields([
        { name: "tenantRegion", class: "identity", cacheKey: false, dialog: select, label: "Region" },
        { name: "tenantPhrase", class: "secret", cacheKey: true },
        { name: "routeMap", class: "public", cacheKey: false, cosmetic: true, dialog: textarea, label: "Route map" },
      ])(engine);
      (engine.connection.dialog as { options: unknown[] }).options = [
        { field: "tenantRegion", choices: [{ value: "eu", label: "Europe" }] },
      ];
    });
    installServerCatalog(composeServerCatalog([admittedFor("acme-dialog", manifest)], [], STUDIO_GRANT_REGISTER));

    const { connection } = servedRecord("acmedialog").client;
    // Each declared field in declaration order, its name, whether it is cosmetic (false where its declaration leaves it
    // out, #3309) and its dialog as declared, its icon composed as null where the dialog draws none and whether it is
    // drawn behind Advanced composed as false where the dialog leaves it out, never its class:
    // the class a browser reads is Studio's grant, served beside the engine's other grants.
    expect(connection.declaredFields).toEqual([
      { name: "tenantRegion", cosmetic: false, dialog: { ...select, advanced: false } },
      { name: "tenantPhrase", cosmetic: false, dialog: { ...PLANTED_TEXT_DIALOG, icon: null, advanced: false } },
      { name: "routeMap", cosmetic: true, dialog: { ...textarea, icon: null, advanced: false } },
    ]);
    expect(connection.declaredFields.map((entry) => Object.keys(entry).sort())).toEqual([
      ["cosmetic", "dialog", "name"],
      ["cosmetic", "dialog", "name"],
      ["cosmetic", "dialog", "name"],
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
      engine.agent = { statementLanguage: "acmeql" };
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
        engine.agent = { statementLanguage: "acmeql" };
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

  test("a package engine that leaves its sqlText out has no statement grammar, and a register row reviewing a grammar grants it the restrictive value of every SQL text claim", () => {
    const form = ["ALTER", "SESSION", "SET"];
    // Both engines state the same statement language data, so the row may grant the two loosening claims under its
    // digest, and only the grammar tells the two apart.
    const stated = admittedManifest("acmenosql", (engine) => withStatementLanguageData(engine));
    const none = admittedManifest("acmenosql", (engine) => {
      withStatementLanguageData(engine);
      const members = engine as Record<string, unknown>;
      delete members.sqlText;
      delete members.sqlWriting;
      delete members.migrationDdl;
    });
    // The digest of the grammar the minimal manifest states, which the engine leaving its SQL text out does not have.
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
      grammar: null,
    });

    // The same row on the same package stating the minimal manifest's SQL text reviews its grammar.
    const statedRecord = recordOf(admittedFor("acme-nosql", stated));
    expect(statedRecord.statementGrammar).not.toBeNull();
    expect(statedRecord.grants.reviewedGrammar).toBe(true);
    // The grammar the row reviewed is the record's own statement grammar, and none where no row reviewed one.
    expect(statedRecord.grants.reviewedStatementGrammar).toBe(statedRecord.statementGrammar);
    expect(nullRecord.grants.reviewedStatementGrammar).toBeNull();
    expect(statedRecord.grants.decidesAlone).toBe(true);
  });

  /** The grants an engine with no SQL text is given under each row the register admits, its record's SQL members none. */
  const RESTRICTIVE = {
    redaction: { kind: "none" },
    readsSqlText: true,
    confirmExemptForms: [],
    decidesAlone: false,
    reviewedGrammar: false,
    reviewedLanguage: false,
    statementLanguage: null,
  } as const;
  const REFUSED = "package-language-unreviewed at /0/grants/languageSha256";
  // Every kind of register row over an engine that leaves its SQL text out, with and without statement language data:
  // the grants each composes, or the register's refusal of a row that loosens a claim under no language digest.
  test.each([
    ["the engine's own language data", "no row", RESTRICTIVE],
    [
      "the engine's own language data",
      "a row reviewing a grammar and the language",
      { ...RESTRICTIVE, reviewedLanguage: true },
    ],
    [
      "the engine's own language data",
      "a row reviewing no grammar and the language",
      { ...RESTRICTIVE, readsSqlText: false, decidesAlone: true, reviewedLanguage: true },
    ],
    ["the engine's own language data", "a row reviewing no grammar and another language", RESTRICTIVE],
    ["the engine's own language data", "a row reviewing no grammar and no language", REFUSED],
    ["no language data", "no row", RESTRICTIVE],
    ["no language data", "a row reviewing a grammar and the language", REFUSED],
    ["no language data", "a row reviewing no grammar and the language", REFUSED],
    ["no language data", "a row reviewing no grammar and another language", RESTRICTIVE],
    ["no language data", "a row reviewing no grammar and no language", REFUSED],
  ] as const)("an engine that leaves its SQL text out, with %s, is granted under %s", (variant, rowName, expected) => {
    const speaks = variant === "the engine's own language data";
    const manifest = admittedManifest("acmenosqlrow", (engine) => {
      if (speaks) withStatementLanguageData(engine);
      const members = engine as Record<string, unknown>;
      delete members.sqlText;
      delete members.sqlWriting;
      delete members.migrationDdl;
    });
    const reviewed = grammarSha256(
      (admittedManifest("acmenosqlrow").engines[0] as { sqlText: { grammar: unknown } }).sqlText.grammar,
    );
    const language = speaks ? declaredLanguageSha256(manifest) : null;
    const loosest = {
      redaction: { kind: "sql", nameQuote: '"' },
      readsSqlText: false,
      confirmExemptForms: [["ALTER", "SESSION", "SET"]],
      decidesAlone: true,
      statementLanguage: speaks ? "sql" : null,
    } as const;
    const rows = {
      "no row": null,
      "a row reviewing a grammar and the language": { ...loosest, grammarSha256: reviewed, languageSha256: language },
      "a row reviewing no grammar and the language": { ...loosest, grammarSha256: null, languageSha256: language },
      "a row reviewing no grammar and another language": {
        ...loosest,
        grammarSha256: null,
        languageSha256: "0".repeat(64),
      },
      "a row reviewing no grammar and no language": { ...loosest, grammarSha256: null, languageSha256: null },
    } as const;
    const pkg = admittedFor("acme-nosqlrow", manifest);
    const grants = rows[rowName];
    const register = () => registerOf(...(grants === null ? [] : [packageRow(pkg, "acmenosqlrow", grants)]));
    if (typeof expected === "string") {
      expect(register).toThrow(expected);
      return;
    }

    expect(declaredSqlTextRequest(manifest.engines[0] as EngineDeclaration)).toEqual({
      readsSqlText: true,
      confirmExemptForms: [],
      redaction: { kind: "none" },
      grammar: null,
    });
    const record = composeServerCatalog([pkg], [], register()).engines.get("acmenosqlrow");
    if (record === undefined) throw new Error("the catalog composed no record of the planted engine");
    const { redaction, readsSqlText, confirmExemptForms, decidesAlone, reviewedGrammar, reviewedLanguage } =
      record.grants;
    expect({
      redaction,
      readsSqlText,
      confirmExemptForms,
      decidesAlone,
      reviewedGrammar,
      reviewedLanguage,
      statementLanguage: record.grants.statementLanguage,
    }).toEqual(expected);
    expect({
      statementGrammar: record.statementGrammar,
      sqlText: record.sqlText,
      sqlWriting: record.sqlWriting,
      clientSqlWriting: record.client.sqlWriting,
      clientMigrationDdl: record.client.migrationDdl,
      paging: record.paging,
      readQueryForms: record.readQueryForms,
    }).toEqual({
      statementGrammar: null,
      sqlText: null,
      sqlWriting: null,
      clientSqlWriting: null,
      clientMigrationDdl: null,
      paging: null,
      readQueryForms: null,
    });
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
      "A provider package's engine states sqlText.readQueryForms, and run_read_query does not serve it: no register row reviewed the grammar it declares, Studio does not read its text as SQL, or Studio does not write the pages it states sqlText.paging for";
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
      expect<unknown>(forms).toEqual({
        statements,
        paging: "LIMIT n OFFSET m",
        pagesWithOffset: true,
        grammar: reviewed.engines.get("acmeformed")?.statementGrammar,
      });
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
    // Every legacy record offers it: its provider's own prepare writes the unbounded page.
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
    honours: readonly string[] = [],
  ) => {
    const raw = rawManifest(id);
    for (const edit of edits) edit(raw.engines[0] as EditableEngine);
    // A read-only statement session is served only by an execute that honours readOnly.
    // An execute that honours no request field leaves its honours out.
    const honoured = [...(sessions?.includes("readOnly") ? ["readOnly"] : []), ...honours];
    ((raw.calls as Record<string, Record<string, unknown>>).console as Record<string, unknown>).execute = {
      ...(honoured.length === 0 ? {} : { honours: honoured }),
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
  });

  test("a package engine is offered the column profile exactly where it speaks SQL, its execute serves the editor's session and it withholds no profile, or its dialect row offers the profile and names its count function", () => {
    // A JSON engine under Studio's held JSON editor language, with no dialect row or with a row of its own naming
    // that offers the profiler to the menus' language rule.
    const json =
      (row: boolean, counted = false) =>
      (engine: EditableEngine) => {
        const held = HELD_EDITOR_LANGUAGES.json;
        (engine.editor as Record<string, unknown>).language = {
          queryLanguage: "json",
          monacoId: "json",
          accent: held.accent,
        };
        if (row) {
          (engine.editor as Record<string, unknown>).dialect = {
            name: counted ? "acmeprofilecounted" : "acmeprofilerow",
            offersColumnProfiling: true,
            ...(counted ? { offersCountQuery: true } : {}),
            withholdsSqlExport: true,
            // A row whose package writes its requests, a count among them, is profiled over the documents they read.
            ...(counted
              ? {
                  requestFunctions: {
                    table: "treeClickRequest",
                    select: "generateQueryRequest",
                    count: "countRequest",
                  },
                }
              : {}),
          };
        }
      };
    const offered = planPackage("acme-profile-offered", "acmeprofileoffered", []);
    const offeredToo = planPackage("acme-profile-too", "acmeprofiletoo", []);
    const readOnly = planPackage("acme-profile-ro", "acmeprofilero", [], ["readOnly"]);
    const jsonBare = planPackage("acme-profile-json", "acmeprofilejson", [json(false)]);
    const jsonRow = planPackage("acme-profile-jsonrow", "acmeprofilejsonrow", [json(true)]);
    const jsonCounted = planPackage("acme-profile-jsoncounted", "acmeprofilejsoncounted", [json(true, true)]);
    installServerCatalog(
      composeServerCatalog(
        [offered, offeredToo, readOnly, jsonBare, jsonRow, jsonCounted].map(({ pkg }) => pkg),
        [],
        STUDIO_GRANT_REGISTER,
      ),
    );
    const profiled = (id: string) => servedRecord(id).offers.columnProfile;
    expect(
      ["acmeprofileoffered", "acmeprofilero", "acmeprofilejson", "acmeprofilejsonrow", "acmeprofilejsoncounted"].map(
        (id) => [id, profiled(id)],
      ),
    ).toEqual([
      ["acmeprofileoffered", true],
      ["acmeprofilero", false],
      ["acmeprofilejson", false],
      ["acmeprofilejsonrow", false],
      ["acmeprofilejsoncounted", true],
    ]);
    // Two engines with the same facets share one frozen offers object.
    expect(servedRecord("acmeprofileoffered").offers).toBe(servedRecord("acmeprofiletoo").offers);
    expect(Object.isFrozen(servedRecord("acmeprofileoffered").offers)).toBe(true);
    // Every legacy record offers it, as before.
  });

  test("a package engine whose dialect row leaves out its column profile offer is served a row offering none, and is offered no profile", () => {
    // A JSON engine whose row names its count function, so the row's offer alone decides; it leaves the offer out, its
    // only spelling of none (#3247).
    const unstated = (engine: EditableEngine) => {
      const held = HELD_EDITOR_LANGUAGES.json;
      (engine.editor as Record<string, unknown>).language = {
        queryLanguage: "json",
        monacoId: "json",
        accent: held.accent,
      };
      (engine.editor as Record<string, unknown>).dialect = {
        name: "acmeprofileunstated",
        offersCountQuery: true,
        withholdsSqlExport: true,
        requestFunctions: { table: "treeClickRequest", select: "generateQueryRequest", count: "countRequest" },
      };
    };
    const planted = planPackage("acme-profile-unstated", "acmeprofileunstated", [unstated]);
    installServerCatalog(composeServerCatalog([planted.pkg], [], STUDIO_GRANT_REGISTER));

    expect(servedRecord("acmeprofileunstated").client.editor.dialect?.offersColumnProfiling).toBe(false);
    expect(servedRecord("acmeprofileunstated").offers.columnProfile).toBe(false);
  });

  test("a package SQL engine that withholds the column profile is not offered it, and supportsColumnProfiling is false", () => {
    // The engine would be offered the profile but for its stated withholding: SQL and an execute serving the editor's
    // session.
    const withholds = (engine: EditableEngine) => {
      (engine.editor as Record<string, unknown>).withholdsColumnProfile = true;
    };
    const offered = planPackage("acme-profile-kept", "acmeprofilekept", []);
    const withheld = planPackage("acme-profile-withheld", "acmeprofilewithheld", [withholds]);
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

  test("a plan-by-request format is offered where the execute honours plan and a register row reviewed what the gate reads, whatever Studio reads of its text", () => {
    // A format of the engine's own that names no statement function is planned by request.
    const byRequest = withPlanByRequest();
    const honoured = planPackage("acme-plan-request", "acmeplanrequest", [byRequest], undefined, ["plan"]);
    const notSql = planPackage("acme-plan-request-ns", "acmeplanrequestns", [byRequest, textNotSql], undefined, [
      "plan",
    ]);
    const unhonoured = planPackage("acme-plan-request-un", "acmeplanrequestun", [byRequest]);
    const unreviewed = planPackage("acme-plan-request-ur", "acmeplanrequestur", [byRequest], undefined, ["plan"]);
    // An alternative's name selects no reader: plan-rows beside a declared statement function is planned as the
    // engine's one declaration states, so the engine is offered its plan.
    const mixed = planPackage(
      "acme-plan-request-mx",
      "acmeplanrequestmx",
      [
        // A declared statement function, with plan-rows as its alternative.
        withPlan(),
        (engine) => ((engine.editor as Record<string, unknown>).explainFormatAlternatives = ["plan-rows"]),
      ],
      undefined,
      ["plan"],
    );
    const own = planPackage("acme-plan-own", "acmeplanown", [withPlan()], undefined, ["plan"]);
    installServerCatalog(
      composeServerCatalog(
        [honoured.pkg, notSql.pkg, unhonoured.pkg, unreviewed.pkg, mixed.pkg, own.pkg],
        [],
        registerOf(
          packageRow(honoured.pkg, "acmeplanrequest", { grammarSha256: honoured.digest }),
          packageRow(notSql.pkg, "acmeplanrequestns", {
            grammarSha256: notSql.digest,
            languageSha256: languageDataSha256(ACME_LANGUAGE_DATA),
            readsSqlText: false,
          }),
          packageRow(unhonoured.pkg, "acmeplanrequestun", { grammarSha256: unhonoured.digest }),
          packageRow(mixed.pkg, "acmeplanrequestmx", { grammarSha256: mixed.digest }),
          packageRow(own.pkg, "acmeplanown", { grammarSha256: own.digest }),
        ),
      ),
    );
    expect(
      ["acmeplanrequest", "acmeplanrequestns", "acmeplanrequestun", "acmeplanrequestur", "acmeplanrequestmx"].map(
        (id) => [id, servedRecord(id).offers.explain],
      ),
    ).toEqual([
      ["acmeplanrequest", true],
      ["acmeplanrequestns", true],
      ["acmeplanrequestun", false],
      ["acmeplanrequestur", false],
      ["acmeplanrequestmx", true],
    ]);
    // A format Studio builds is offered as before, whatever the execute honours.
    expect(servedRecord("acmeplanown").offers.explain).toBe(true);
  });

  test("a package engine whose execute leaves its honours out is offered no read-only statement session, no next page and no plan by request, and its session honours no request field", () => {
    // The member is left out where execute honours none (#3252): the engine is offered what one honouring none was.
    const silent = planPackage("acme-honours-none", "acmehonoursnone", [withPlanByRequest()]);
    const execute = (silent.pkg.manifest as ProviderManifest).calls.console.execute;
    installServerCatalog(
      composeServerCatalog(
        [silent.pkg],
        [],
        registerOf(packageRow(silent.pkg, "acmehonoursnone", { grammarSha256: silent.digest })),
      ),
    );
    const record = servedRecord("acmehonoursnone");
    const { session } = servedPackage(record);

    expect(Object.hasOwn(execute, "honours")).toBe(false);
    expect(record.offers.readOnlyStatements).toBe(false);
    expect(record.offers.explain).toBe(false);
    expect(recordCapabilities(record, declaredSessionModel(record), session).supportsResultPagination).toBeUndefined();
    expect(session.calls.console.execute.honours).toEqual([]);
    const laterPage = { statement: "SELECT 1", page: { limit: 500, offset: 500 } };
    expect(checkExecuteRequest(session.calls, laterPage)).toEqual([
      { rule: "request-field-not-honoured", pointer: "/page/offset", name: "offset" },
    ]);
  });

  test("a package engine that declares an explain format Studio offers no plan for is logged once when its record is composed, with the reason, and an offered one is not", () => {
    const unreviewed = planPackage("acme-plan-log-unreviewed", "acmeplanlogunreviewed", [withPlan()]);
    const notSql = planPackage("acme-plan-log-notsql", "acmeplanlognotsql", [withPlan(), textNotSql]);
    const requested = plantedPlanFormat();
    const unhonoured = planPackage("acme-plan-log-un", "acmeplanlogun", [withPlanByRequest(requested)]);
    const readOnly = planPackage("acme-plan-log-ro", "acmeplanlogro", [withPlan()], ["readOnly"]);
    const own = planPackage("acme-plan-log-own", "acmeplanlogown", [withPlan()]);
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      composeServerCatalog(
        [unreviewed, notSql, unhonoured, readOnly, own].map(({ pkg }) => pkg),
        [],
        registerOf(
          packageRow(notSql.pkg, "acmeplanlognotsql", {
            grammarSha256: notSql.digest,
            languageSha256: languageDataSha256(ACME_LANGUAGE_DATA),
            readsSqlText: false,
          }),
          packageRow(unhonoured.pkg, "acmeplanlogun", { grammarSha256: unhonoured.digest }),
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
        line(
          unhonoured.pkg,
          "acmeplanlogun",
          "its format is planned by request and its console execute does not honour plan",
        ),
      ]);
      // No package text: no format, no grammar.
      expect(JSON.stringify(lines)).not.toContain(requested);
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

describe("the connection fields of a package that is on the server and not loaded", () => {
  const FIELDS = [
    { name: "plannedRoute", class: "identity", cacheKey: false },
    { name: "shownNote", class: "public", cacheKey: false },
    { name: "tenantToken", class: "secret", cacheKey: true },
  ] as const;
  const storing = (name: string, id: string, bundled = false) =>
    admittedFor(name, admittedManifest(id, withDeclaredFields(FIELDS)), { bundled });
  const refusal = (pkg: AdmittedForCatalog, id: string) => ({
    name: pkg.name,
    version: pkg.version,
    engines: [id],
    code: "PROVIDER_LOAD_FAILED",
  });

  test("are classified as the same package's served engine is, with a grant and without one", () => {
    const pkg = storing("acme-away", "acmeaway");
    const granting = STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(pkg, "acmeaway", {
        connectionFieldClasses: [
          { field: "plannedRoute", class: "identity" },
          { field: "shownNote", class: "public" },
        ],
      }),
    ]);
    const expected = new Map([
      [granting, ["identity", "public", "secret"]],
      [STUDIO_GRANT_REGISTER, ["secret", "secret", "secret"]],
    ]);
    for (const [register, classes] of expected) {
      const away = composeServerCatalog([], [refusal(pkg, "acmeaway")], register, [pkg]);
      const served = composeServerCatalog([pkg], [], register).engines.get("acmeaway")?.grants.connectionFieldClasses;

      expect([...away.engines.keys()]).toEqual([]);
      expect([...away.unavailable]).toEqual([["acmeaway", ["PROVIDER_LOAD_FAILED"]]]);
      expect([...away.unloadedFieldClasses] as unknown).toEqual([["acmeaway", served]]);
      expect(away.unloadedFieldClasses.get("acmeaway")?.map((granted) => granted.class)).toEqual(classes as never);
      // No record: the engine is still one the server does not serve.
      installServerCatalog(away);
      expect(serverEngine("acmeaway").kind).toBe("unavailable");
      expect(unloadedFieldClasses("acmeaway")).toEqual(served);
      expect(unloadedFieldClasses("acmenone")).toBeUndefined();
      forgetServerCatalog();
      expect(unloadedFieldClasses("acmeaway")).toBeUndefined();
    }
  });

  test("are left out for an engine an admitted package serves, whose own record answers", () => {
    const bundled = storing("acme-shipped", "acmeboth", true);
    const copy = storing("acme-copy", "acmeboth");
    const register = STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(copy, "acmeboth", { connectionFieldClasses: [{ field: "shownNote", class: "public" }] }),
    ]);
    const catalog = composeServerCatalog([bundled], [], register, [copy]);

    expect([...catalog.unloadedFieldClasses]).toEqual([]);
    expect(catalog.engines.get("acmeboth")?.grants.connectionFieldClasses.map((granted) => granted.class)).toEqual([
      "secret",
      "secret",
      "secret",
    ]);
  });

  test("are left out for an engine two of them name, and kept for the others", () => {
    const [first, second, other] = [
      storing("acme-first", "acmetwice"),
      storing("acme-second", "acmetwice"),
      storing("acme-other", "acmeonce"),
    ];
    const catalog = composeServerCatalog([], [], STUDIO_GRANT_REGISTER, [first, second, other]);

    expect([...catalog.unloadedFieldClasses.keys()]).toEqual(["acmeonce"]);
  });
});

describe("an engine of an admitted package that is not in use", () => {
  afterEach(() => forgetEngineChoice());

  /** A package of the engines `acmeone` and `acmetwo`, the second changed by `edit`, each with two entries of products. */
  const pairOf = (edit: (engine: EditableEngine) => void = () => undefined, bundled = true) =>
    admittedFor(
      "acme-pair",
      admittedManifest("acmeone", undefined, [], (manifest) => {
        withStateDirectory("acme-pair-state", "ACME_PAIR_ROOT")(manifest);
        const second = { ...structuredClone(manifest.engines[0] as EditableEngine), id: "acmetwo" } as EditableEngine;
        (second as Record<string, unknown>).displayName = "Acme Two";
        edit(second);
        manifest.engines.push(second);
        const compatibility = manifest.compatibility as Record<string, unknown>[];
        compatibility.push({ ...structuredClone(compatibility[0]), engine: "acmetwo", product: "Acme Two" });
        withDeclaredRelative(manifest, "acmetwo", { product: "Acme Cousin", tested: ["1.0"] });
      }),
      { bundled },
    );
  const onlyOne = (id: string) => id === "acmeone";
  const composed = (pkg: AdmittedForCatalog, inUse?: (engine: string) => boolean) =>
    composeServerCatalog([pkg], [], STUDIO_GRANT_REGISTER, [], inUse);

  test("has no record, is known by its name, and every open of it is refused with one sentence", () => {
    const catalog = composed(pairOf(withUrlForm({ schemes: [["acmetwo", 5000, null]] })), onlyOne);
    expect([...catalog.engines.keys()]).toEqual(["acmeone"]);
    expect([...catalog.notInUse.values()]).toEqual([
      {
        id: "acmetwo",
        name: "Acme Two",
        location: "external",
        products: ["Acme Cousin"],
        pastePrefixes: ["acmetwo://"],
        stateDirectory: { name: "acme-pair-state", environment: "ACME_PAIR_ROOT" },
        discovery: null,
        resourceDiscovery: null,
      },
    ]);

    expect([...notInUseEngines()]).toEqual([]);
    installServerCatalog(catalog);
    expect(notInUseEngines()).toBe(catalog.notInUse);
    expect(serverEngine("acmetwo")).toEqual({ kind: "not-in-use", id: "acmetwo", name: "Acme Two" });
    const refusal = thrown(() => servedEngineRecord("acmetwo"));
    expect(refusal).toBeInstanceOf(EngineNotInUseError);
    expect((refusal as EngineNotInUseError).typeId).toBe("acmetwo");
    expect((refusal as Error).message).toBe("Acme Two is on this server and not in use. An administrator can add it.");
    expect(servedEngineRefusal("acmetwo")?.message).toBe((refusal as Error).message);
  });

  test("is refused with the list's own sentence where the list names no engine this server knows", () => {
    installServerCatalog(composed(pairOf(), () => false));
    recordEngineChoice({ source: "variable", types: [], unknown: ["nosuch"] });
    const refusal = servedEngineRefusal("acmetwo");
    expect(refusal).toBeInstanceOf(DatabaseConfigError);
    expect(refusal).not.toBeInstanceOf(EngineNotInUseError);
    expect(refusal?.message).toStartWith('LIBREDB_ENABLED_PROVIDERS names "nosuch", which names no engine');
  });

  test("keeps the classes of its connection fields, as its record would hold them", () => {
    const pkg = pairOf(
      withDeclaredFields([
        { name: "plannedRoute", class: "identity", cacheKey: false },
        { name: "tenantToken", class: "secret", cacheKey: true },
      ]),
    );
    const served = composed(pkg).engines.get("acmetwo")?.grants.connectionFieldClasses;
    expect(served).toHaveLength(2);
    const unused = composed(pkg, onlyOne);
    expect([...unused.unloadedFieldClasses] as unknown).toEqual([["acmetwo", served]]);

    // A package of the same id that was not loaded does not take its place.
    const copy = admittedFor("acme-copy", admittedManifest("acmetwo"));
    const beside = composeServerCatalog([pkg], [], STUDIO_GRANT_REGISTER, [copy], onlyOne);
    expect([...beside.unloadedFieldClasses] as unknown).toEqual([["acmetwo", served]]);
  });

  test("names the starts of an address that are its own, a catch-all's among them, and no generic transport scheme", () => {
    const prefixes = (edit: (engine: EditableEngine) => void) =>
      composed(pairOf(edit), onlyOne).notInUse.get("acmetwo")?.pastePrefixes;
    const reading = (claims: readonly string[], catchAll: boolean) => (engine: EditableEngine) => {
      engine.connection.connectionString = {
        scheme: "acmetwo",
        paste: { reader: "pasteReader", ...(catchAll ? { catchAll } : {}), formats: ["acme://"], claims: [...claims] },
      };
    };
    expect(prefixes(reading(["acme://", "http://", "https://"], true))).toEqual(["acme://"]);
    expect(prefixes(reading(["acme://", "jdbc:acme:"], false))).toEqual(["acme://", "jdbc:acme:"]);
    expect(
      prefixes(
        withUrlForm({
          schemes: [
            ["acmetwo", 5000, null],
            ["acmetwo+tls", 5001, "require"],
          ],
        }),
      ),
    ).toEqual(["acmetwo://", "acmetwo+tls://"]);
    expect(prefixes((engine) => delete engine.connection.connectionString)).toEqual([]);
  });

  test("keeps its state directory only where Studio ships its package, as a served engine does", () => {
    const stateOf = (bundled: boolean) =>
      composed(pairOf(undefined, bundled), onlyOne).notInUse.get("acmetwo")?.stateDirectory;
    expect(stateOf(true)).toEqual({ name: "acme-pair-state", environment: "ACME_PAIR_ROOT" });
    expect(stateOf(false)).toBeNull();
  });

  test("is known the same way where its package was not loaded, unless the package was refused", () => {
    const fields = withDeclaredFields([{ name: "tenantToken", class: "secret", cacheKey: true }]);
    const { name, version, digest, bundled, manifest } = pairOf(fields);
    const left: GrantedPackage = { name, version, digest, bundled, manifest };
    const gone = admittedFor("acme-gone", admittedManifest("acmegone", fields));
    const refused = [{ name: "acme-gone", version: "1.0.0", engines: ["acmegone"], code: "PROVIDER_LOAD_FAILED" }];
    const catalog = composeServerCatalog([], refused, STUDIO_GRANT_REGISTER, [left, gone], () => false);
    const loaded = composed(pairOf(fields), () => false);

    expect([...catalog.engines]).toEqual([]);
    expect([...catalog.notInUse]).toEqual([...loaded.notInUse]);
    expect([...catalog.notInUse.keys()]).toEqual(["acmeone", "acmetwo"]);
    expect([...catalog.unavailable]).toEqual([["acmegone", ["PROVIDER_LOAD_FAILED"]]]);
    expect([...catalog.unloadedFieldClasses.keys()]).toEqual(["acmeone", "acmetwo", "acmegone"]);
    expect(catalog.unloadedFieldClasses.get("acmetwo")).toEqual(loaded.unloadedFieldClasses.get("acmetwo"));
  });

  test("does not exist where every engine is in use, and changes no record of the others", () => {
    const pkg = pairOf();
    const every = composed(pkg);
    expect([...every.notInUse]).toEqual([]);
    expect([...every.engines.keys()]).toEqual(["acmeone", "acmetwo"]);
    const some = composed(pkg, onlyOne).engines.get("acmeone");
    expect(JSON.stringify(some)).toBe(JSON.stringify(every.engines.get("acmeone")));
  });

  test("is a host defect where a refused package names it too", () => {
    expect(() =>
      composeServerCatalog(
        [pairOf()],
        [{ name: "acme-x", version: "1.0.0", engines: ["acmetwo"], code: "PROVIDER_LOAD_FAILED" }],
        STUDIO_GRANT_REGISTER,
        [],
        onlyOne,
      ),
    ).toThrow("composeServerCatalog: an engine of an admitted package is also named by a refused package's lock entry");
  });
});
