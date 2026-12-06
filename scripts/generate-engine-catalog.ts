#!/usr/bin/env bun
/**
 * Writes Studio's projections of the committed engine declarations: src/lib/db/engine-catalog/catalog.generated.ts,
 * the engine catalog (docs/providers/CONTRACT.md, clause M-70); the data-only connection tables (clause M-71), in
 * two modules: src/lib/db/engine-catalog/connection.generated.ts, the fields, seed-only fields, refused fields and
 * credential warnings, and src/lib/db/engine-catalog/connection-flags.generated.ts, the three yes or no answers
 * src/lib/db/compatibility.ts reads, so that module's readers load the three records and never the other four;
 * src/lib/db/engine-catalog/connection-form.generated.ts, the connection forms (clause M-72), which only
 * src/lib/db/connection-form.ts reads, so no reader of the connection tables loads them; and
 * src/lib/db/engine-catalog/connection-string.generated.ts, the connection strings (clause M-74), which only
 * src/lib/db/connection-string/index.ts reads, so neither the paste parser nor the seed loader loads the forms; and
 * src/lib/db/engine-catalog/editor.generated.ts, each engine's execution UI and the fence aliases (clause M-75), which
 * src/lib/db/execution-ui/index.ts, the legacy adapter's records and the catalog's set rules read, so no connection
 * reader loads them; and
 * src/lib/db/engine-catalog/query-editor.generated.ts, the query dialects, the tab type editors and the editor languages
 * (clause M-77), which src/lib/db/query-dialects.ts, src/lib/db/held-editor-languages.ts,
 * src/lib/db/editor-language/index.ts and src/lib/db/studio-held-names.ts read, so neither the server routes that read a dialect row nor the execution UI's
 * readers load another's records; and src/lib/db/engine-catalog/sql-text.generated.ts, each engine's SQL text (clause
 * M-78), which only src/lib/db/sql-grammar/index.ts reads, so no other module's readers load its grammar data; and
 * src/lib/db/engine-catalog/sql-writing.generated.ts, each engine's SQL writing (clause M-79), which only
 * src/lib/db/sql-writing/index.ts reads, so no grammar reader loads the export's type vocabulary; and
 * src/lib/db/engine-catalog/migration-ddl.generated.ts, each engine's migration DDL (clause M-80), which
 * src/lib/db/migration-ddl/index.ts composes and the legacy adapter's records serve as declared client facts, so only
 * the schema diff composes a row of it; and
 * src/lib/db/engine-catalog/sql-generators.generated.ts, each SQL engine's generator forms (clause M-81), which only
 * src/lib/db/query-generators/index.ts reads, so the schema diff never loads them; and
 * src/lib/db/engine-catalog/claims.generated.ts, each engine's policy, MCP, connection and agent mode claim requests
 * (clauses M-82 and M-83), which only src/lib/db/claim-grants.ts reads, so no gate reads a request but through
 * Studio's grant of it; and src/lib/db/engine-catalog/statement-language.generated.ts, each engine's statement language
 * data (clause M-85), which src/lib/provider-host/legacy-adapter/records.ts compiles into each legacy record's
 * confirmation row and holds on each legacy record, whose data the agent's server registries compose the declared
 * languages from, so no reader of another module loads the languages' text.
 *
 * It also writes the legacy module index, which `projectLegacyModules` (scripts/legacy-module-index.ts) projects from
 * the declarations and the file paths of src/lib/db/providers rather than from the declarations alone:
 * src/lib/db/engine-catalog/legacy-engine-facets.generated.ts, each legacy engine's facets row imported from the module
 * beside its provider, which only src/lib/db/engine-facets/index.ts reads, and
 * src/lib/db/engine-catalog/legacy-migration-ddl.generated.ts, each legacy engine's own migration DDL functions, which
 * only src/lib/db/migration-ddl/index.ts reads. It writes the legacy agent overlay index beside them, which
 * `projectLegacyAgentOverlays` projects from the declarations and the file paths of src/lib/agent/languages:
 * src/lib/agent/languages/engines/legacy-server-overlays.generated.ts, each legacy engine's server overlay imported
 * from its agent leg, which only src/lib/agent/languages/engines/server.ts reads, and
 * src/lib/agent/languages/engines/legacy-client-overlays.generated.ts, each one's family and client dialect as data,
 * which only src/lib/agent/languages/engines/client.ts reads. It writes the legacy provider index beside them, which
 * `projectLegacyProviders` projects from the declarations and the same provider file paths:
 * src/lib/db/engine-catalog/legacy-providers.generated.ts, a thunk per legacy engine that loads the build its entry
 * module exports, which only `openLegacyEngine` (src/lib/provider-host/legacy-adapter/open.ts) reads. It writes the
 * legacy language index beside them, which `projectLegacyLanguages` projects from the declarations' module languages
 * and the file paths of src/lib/agent/languages: five modules under src/lib/agent/languages/engines/, each module
 * language's family types, client, server, MCP and execution facets, which the agent language registries read. The
 * facets, migration DDL, server overlay and language facet modules import modules by value, and the provider index
 * imports them on demand, so unlike every other module here they are not literals and type imports only; each mode
 * writes or checks them as it does the rest.
 *
 * Admission happens here, once for every module, in `--check`: every `.json` file of src/lib/db/engine-declarations is
 * parsed and admitted through the SDK's `compileManifestValidator`, which checks the SHA-256 of the schema's bytes
 * before it compiles them, and each module is held to the projection of the admitted set with `projectCatalog`,
 * `projectConnectionTables`, `projectConnectionForms`, `projectConnectionStrings`, `projectEditorFacts`,
 * `projectQueryEditorFacts`, `projectSqlText`, `projectSqlWriting`, `projectMigrationDdl`, `projectSqlGenerators`,
 * `projectClaimRequests` and `projectStatementLanguageData` (src/lib/db/engine-catalog/projection.ts).
 * `--write` projects each file's authored members, `AUTHORED_MEMBERS`, without admitting the whole file: a file whose
 * authored members just changed still holds the members the declaration generator wrote from the previous ones, so it
 * is admitted only once that generator has rewritten the rest. The command
 * refuses, by name, an entry that is not a `.json` file, a file that is not JSON, and a declaration whose `id` is not
 * its file name; `--write` a file that lacks an authored member, `--check` a declaration the schema refuses, with the
 * validator's refusal sentences; either a declaration that states `sqlText`, `sqlWriting` or `migrationDdl` as null,
 * naming its engine and the member, since the SQL text, SQL writing and migration DDL modules hold a row for every
 * bundled engine; the projections refuse two declarations of one id, the editor facts a fence alias two
 * declarations state or one equal to another declaration's engine id, and the query editor facts a dialect, a tab type
 * or an editor language two declarations state differently, so either mode exits 1 naming it before any module is
 * written. Studio's runtime reads no declaration file: the browser cannot compile the schema under Studio's content
 * security policy, which allows no `eval`, and the published library and the standalone server carry no schema file, so
 * every reader reads a generated module, which tests/unit/db/engine-catalog.test.ts holds byte for byte to what this
 * command renders.
 *
 * Each module holds frozen records keyed in ascending id order. The catalog module states `BundledEngineId`, the keys
 * of its own record, and every other module types its engine-keyed records over it, so a declaration that leaves takes
 * its rows with it, and a hand-written table of bundled rows typed over it fails the typecheck at a row for an engine
 * no longer bundled; the query editor module's records carry no annotation instead, since they are keyed by names, not
 * engine ids, and each reader types its record over the record's own keys: a frozen record keeps each value's literal
 * type, so a value the reader's type refuses fails the typecheck at the reader.
 * The connection and editor modules are laid out
 * as the repository's formatter lays them out: a value that fits within the line width stays on one line, one that
 * does not breaks one element or member per line, and a member whose string does not fit puts the string on the next
 * line. A string is written in the formatter's quotes, a backslash doubled and a printable character outside ASCII as
 * itself, a member's key bare where it is an identifier and in the formatter's quotes where it is not (`acme-series`),
 * and a number is an integer written as its decimal text. A line feed is written as its escape, `\n`, since the
 * schema's comment lines, an SQL writing note, end each line with one; any other control character, and another
 * number, is refused by name.
 *
 * `bun run engines:generate` runs `--write` before scripts/generate-engine-declarations.ts, `--write` again after it,
 * and `--check` last. The declaration generator builds every provider through the factory, which builds only an engine
 * the catalog holds, so the projections come first; they read only the members a declaration authors, which the
 * declaration generator writes back unchanged but for `agent.overlay`, which it writes from Studio's agent overlay
 * registry and whose command flag the claim requests project, so the second `--write` projects the overlay it wrote
 * and one run is exact; and `--check` then admits the whole written set, so the run exits 1 with the
 * validator's refusal sentences when the authored members leave the declaration inconsistent, such as a placeable field
 * with no placement in the authored dialog, or when they and Studio's tables still disagree, such as a host path field
 * Studio's record lists that the authored seed-only fields no longer hold. A function name Studio holds no function for
 * fails the run earlier, at the declaration generator: it loads the connection form, the connection string index, the
 * SQL grammar, the SQL writing, the migration DDL and the query generators, which compose every engine from the modules
 * `--write` just wrote and refuse such a name by name, and it binds each engine's authored migration DDL and SQL
 * generator forms through Studio's tables itself.
 *
 * Run: bun scripts/generate-engine-catalog.ts --write | --check [--out <directory>]
 * --write writes every module, --check exits 1 naming each module that is missing or is not what the declarations
 * project, and --out names another directory for either, resolved against the working directory, in which each module
 * is its file name.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { compileManifestValidator, type EngineDeclaration, refusalSentence } from "@libredb/provider-sdk/manifest";
import {
  type ClaimRequests,
  type ConnectionForms,
  type ConnectionStrings,
  type ConnectionTables,
  type EditorFacts,
  type EngineCatalog,
  type MigrationDdlEntry,
  type MigrationDdls,
  type QueryEditorFacts,
  type SqlFamilyDeclaration,
  type SqlGeneratorForms,
  type SqlTextEntry,
  type SqlTexts,
  type SqlWritingEntry,
  type SqlWritings,
  type StatementLanguageDatas,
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
} from "../src/lib/db/engine-catalog/projection";
import {
  agentLanguageFiles,
  LEGACY_CLIENT_OVERLAYS_MODULE,
  LEGACY_ENGINE_FACETS_MODULE,
  LEGACY_LANGUAGE_CLIENT_PACKS_MODULE,
  LEGACY_LANGUAGE_EXECUTIONS_MODULE,
  LEGACY_LANGUAGE_FAMILIES_MODULE,
  LEGACY_LANGUAGE_MCP_FACETS_MODULE,
  LEGACY_LANGUAGE_SERVER_PACKS_MODULE,
  LEGACY_MIGRATION_DDL_MODULE,
  LEGACY_PROVIDERS_MODULE,
  LEGACY_SERVER_OVERLAYS_MODULE,
  projectLegacyAgentOverlays,
  projectLegacyLanguages,
  projectLegacyModules,
  projectLegacyProviders,
  providerFiles,
  renderLegacyClientOverlays,
  renderLegacyEngineFacets,
  renderLegacyLanguageClientPacks,
  renderLegacyLanguageExecutions,
  renderLegacyLanguageFamilies,
  renderLegacyLanguageMcpFacets,
  renderLegacyLanguageServerPacks,
  renderLegacyMigrationDdl,
  renderLegacyProviders,
  renderLegacyServerOverlays,
} from "./legacy-module-index";

/** The declarations' directory in the repository. */
export const ENGINE_DECLARATIONS_DIRECTORY = "src/lib/db/engine-declarations";

/** The generated catalog module in the repository. */
export const ENGINE_CATALOG_MODULE = "src/lib/db/engine-catalog/catalog.generated.ts";

/** The generated connection tables module in the repository. */
export const ENGINE_CONNECTION_MODULE = "src/lib/db/engine-catalog/connection.generated.ts";

/** The generated connection flags module in the repository: the connection tables src/lib/db/compatibility.ts reads. */
export const ENGINE_CONNECTION_FLAGS_MODULE = "src/lib/db/engine-catalog/connection-flags.generated.ts";

/** The generated connection form module in the repository: the connection forms src/lib/db/connection-form.ts reads. */
export const ENGINE_CONNECTION_FORM_MODULE = "src/lib/db/engine-catalog/connection-form.generated.ts";

/**
 * The generated connection string module in the repository: the connection strings
 * src/lib/db/connection-string/index.ts reads.
 */
export const ENGINE_CONNECTION_STRING_MODULE = "src/lib/db/engine-catalog/connection-string.generated.ts";

/**
 * The generated editor module in the repository: each engine's execution UI, which src/lib/db/execution-ui/index.ts
 * reads, and the fence aliases, which the legacy adapter's records (src/lib/provider-host/legacy-adapter/records.ts) and
 * the catalog's set rules (src/lib/db/server-catalog-compose.ts) read.
 */
export const ENGINE_EDITOR_MODULE = "src/lib/db/engine-catalog/editor.generated.ts";

/**
 * The generated query editor module in the repository: the query dialects, which src/lib/db/query-dialects.ts reads,
 * the tab type editors, which src/lib/db/held-editor-languages.ts reads, and the editor languages, which
 * src/lib/db/editor-language/index.ts reads.
 */
export const ENGINE_QUERY_EDITOR_MODULE = "src/lib/db/engine-catalog/query-editor.generated.ts";

/**
 * The generated SQL text module in the repository: each engine's SQL text, which src/lib/db/sql-grammar/index.ts reads.
 */
export const ENGINE_SQL_TEXT_MODULE = "src/lib/db/engine-catalog/sql-text.generated.ts";

/**
 * The generated SQL writing module in the repository: each engine's SQL writing, which src/lib/db/sql-writing/index.ts
 * reads.
 */
export const ENGINE_SQL_WRITING_MODULE = "src/lib/db/engine-catalog/sql-writing.generated.ts";

/**
 * The generated migration DDL module in the repository: each engine's migration DDL, which
 * src/lib/db/migration-ddl/index.ts composes and the legacy adapter's records serve as declared client facts.
 */
export const ENGINE_MIGRATION_DDL_MODULE = "src/lib/db/engine-catalog/migration-ddl.generated.ts";

/**
 * The generated SQL generator module in the repository: each SQL engine's generator forms, which
 * src/lib/db/query-generators/index.ts reads.
 */
export const ENGINE_SQL_GENERATORS_MODULE = "src/lib/db/engine-catalog/sql-generators.generated.ts";

/**
 * The generated claim requests module in the repository: each engine's policy, MCP, connection and agent mode claim
 * requests, which only src/lib/db/claim-grants.ts reads.
 */
export const ENGINE_CLAIMS_MODULE = "src/lib/db/engine-catalog/claims.generated.ts";

/**
 * The generated statement language module in the repository: each engine's statement language data, which
 * src/lib/provider-host/legacy-adapter/records.ts reads.
 */
export const ENGINE_STATEMENT_LANGUAGE_MODULE = "src/lib/db/engine-catalog/statement-language.generated.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const SCHEMA_FILE = path.join(REPO_ROOT, "packages/provider-sdk/src/manifest/manifest.schema.json");
const WRITE_COMMAND = "bun run engines:generate";
const USAGE = "Usage: bun scripts/generate-engine-catalog.ts --write | --check [--out <directory>]";
const HEADER = [
  `// Generated by scripts/generate-engine-catalog.ts from ${ENGINE_DECLARATIONS_DIRECTORY}; never edit it by hand.`,
  `// Change a declaration's authored member and run: ${WRITE_COMMAND}`,
];
/** The formatter's line width (biome.json), which the connection modules' layout keeps to. */
const LINE_WIDTH = 120;
/**
 * The width under which the formatter keeps a member's string on its key's line however long it is: its indent width,
 * 2, plus the 3 characters a break must save (`user:` keeps its sentence, `message:` breaks before it).
 */
const SHORT_KEY_WIDTH = 5;

/** The members a declaration authors, as dotted paths: read from its committed file, never built from a table. */
export const AUTHORED_MEMBERS = [
  "id",
  "displayName",
  "location",
  "connection.fields",
  "connection.declaredFields",
  "connection.defaults",
  "connection.seedOnly",
  "connection.refused",
  "connection.connectionString.accepted",
  "connection.connectionString.dialogOffersUri",
  "connection.connectionString.scheme",
  "connection.connectionString.urlTls",
  "connection.connectionString.paste",
  "connection.connectionString.seedCheck",
  "connection.tls",
  "connection.readsTrustMaterial",
  "connection.dialog",
  "connection.hostUriSchemes",
  "connection.credentialWarnings",
  "connection.fieldRules",
  "connection.hostHint",
  "connection.hostIdentity",
  "connection.import",
  "connection.connectBudgetMs",
  "connection.sshTunnel",
  "connection.hostPathFields",
  "connection.opensLocalFile",
  "connection.serverLevelWithoutDatabase",
  "connection.agentCredential",
  "facets.monitoring",
  "facets.maintenance",
  "facets.maintenanceSpecs",
  "facets.agentReadings",
  "agent.statementLanguage",
  "agent.overlay",
  "statementLanguageData",
  "editor.commitKeyword",
  "editor.consentDeadline",
  "editor.fenceAliases",
  "editor.dialect",
  "editor.language",
  "sqlText.readsSqlText",
  "sqlText.grammar",
  "sqlText.redaction",
  "sqlText.updateTarget",
  "sqlText.completion",
  "sqlWriting",
  "migrationDdl",
  "sqlGenerators",
  "policy",
  "mcp",
  "safeguards",
] as const;

type Connection = EngineDeclaration["connection"];
type ConnectionStringOffer = Connection["connectionString"];
type Editor = EngineDeclaration["editor"];
type SqlText = NonNullable<EngineDeclaration["sqlText"]>;

/**
 * One declaration's authored members, as `authoredMembersOf` reads them, nested as the declaration nests them: the
 * members the projections read, the statement language data among them, every SQL-family member stated, the whole
 * `facets` segment, and the SQL text's `redaction`, a claim, neither of which a projection reads all of, and each of
 * which the declaration generator writes back as authored.
 */
export type AuthoredMembers = SqlFamilyDeclaration & {
  readonly facets: EngineDeclaration["facets"];
  readonly sqlText: SqlTextEntry & { readonly redaction: SqlText["redaction"] };
};

/** An admitted bundled declaration: one that states every SQL-family member, none of them null. */
export type BundledDeclaration = EngineDeclaration & {
  readonly sqlText: SqlText;
  readonly sqlWriting: SqlWritingEntry;
  readonly migrationDdl: MigrationDdlEntry;
};

/** The SQL-family members a bundled declaration states, in the order a null one is named. */
const SQL_FAMILY_MEMBERS = ["sqlText", "sqlWriting", "migrationDdl"] as const;

/**
 * Refuses a bundled declaration that states an SQL-family member as null: a package engine may (clauses S-3, S-11 and
 * S-17), but Studio's generated SQL text, SQL writing and migration DDL modules hold a row for every bundled engine
 * until it moves into its package, so its declaration states each.
 *
 * @throws {Error} Naming the file, the engine `id` and the first null member in `SQL_FAMILY_MEMBERS` order, where
 * `memberOf` answers null for one.
 */
function refuseNullSqlFamilyMember(
  file: string,
  id: string,
  memberOf: (member: (typeof SQL_FAMILY_MEMBERS)[number]) => unknown,
): void {
  const member = SQL_FAMILY_MEMBERS.find((name) => memberOf(name) === null);
  if (member !== undefined) {
    throw new Error(
      `${file}, the declaration of the bundled engine ${JSON.stringify(id)}, states ${member} as null: a bundled engine states every SQL-family member until it moves into its package, since Studio's generated SQL text, SQL writing and migration DDL modules hold a row for each`,
    );
  }
}

/**
 * Holds the admitted `engine` of `file` to every SQL-family member stated.
 *
 * @throws {Error} As `refuseNullSqlFamilyMember` does.
 */
function assertBundled(file: string, engine: EngineDeclaration): asserts engine is BundledDeclaration {
  refuseNullSqlFamilyMember(file, engine.id, (member) => engine[member]);
}

/** Whether `value` is an object, not an array, holding `member` as an own property. */
function holds(value: unknown, member: string): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.hasOwn(value, member);
}

/**
 * The authored members of `value`, the parsed text of the declaration file `file`, each read at its dotted path and
 * given as the file states it; the SDK's validator, which admits the whole file once the declaration generator has
 * written it, holds each to its type.
 *
 * @throws {Error} Naming the file, the id and the member, for a value that states an SQL-family member as null, before
 * any member under one is read; naming the file and the member, for a value that lacks an authored member, the first in
 * `AUTHORED_MEMBERS` order; naming the file and the id, for a value whose `id` is not the file's name.
 */
export function authoredMembersOf(value: unknown, file: string): AuthoredMembers {
  const read = (member: (typeof AUTHORED_MEMBERS)[number]): unknown => {
    let current: unknown = value;
    for (const step of member.split(".")) {
      if (!holds(current, step) || current[step] === undefined) {
        throw new Error(`${file} lacks its authored member ${member}`);
      }
      current = current[step];
    }
    return current;
  };
  const id = read("id") as string;
  refuseNullSqlFamilyMember(file, id, (member) => (holds(value, member) ? value[member] : undefined));
  const authored: AuthoredMembers = {
    id,
    displayName: read("displayName") as string,
    location: read("location") as EngineDeclaration["location"],
    connection: {
      fields: read("connection.fields") as Connection["fields"],
      declaredFields: read("connection.declaredFields") as Connection["declaredFields"],
      defaults: read("connection.defaults") as Connection["defaults"],
      seedOnly: read("connection.seedOnly") as Connection["seedOnly"],
      refused: read("connection.refused") as Connection["refused"],
      connectionString: {
        accepted: read("connection.connectionString.accepted") as boolean,
        dialogOffersUri: read("connection.connectionString.dialogOffersUri") as boolean,
        scheme: read("connection.connectionString.scheme") as ConnectionStringOffer["scheme"],
        urlTls: read("connection.connectionString.urlTls") as ConnectionStringOffer["urlTls"],
        paste: read("connection.connectionString.paste") as ConnectionStringOffer["paste"],
        seedCheck: read("connection.connectionString.seedCheck") as ConnectionStringOffer["seedCheck"],
      },
      tls: read("connection.tls") as Connection["tls"],
      readsTrustMaterial: read("connection.readsTrustMaterial") as boolean,
      sshTunnel: read("connection.sshTunnel") as Connection["sshTunnel"],
      hostPathFields: read("connection.hostPathFields") as Connection["hostPathFields"],
      opensLocalFile: read("connection.opensLocalFile") as boolean,
      serverLevelWithoutDatabase: read("connection.serverLevelWithoutDatabase") as boolean,
      agentCredential: read("connection.agentCredential") as Connection["agentCredential"],
      dialog: read("connection.dialog") as Connection["dialog"],
      hostUriSchemes: read("connection.hostUriSchemes") as Connection["hostUriSchemes"],
      credentialWarnings: read("connection.credentialWarnings") as Connection["credentialWarnings"],
      fieldRules: read("connection.fieldRules") as Connection["fieldRules"],
      hostHint: read("connection.hostHint") as Connection["hostHint"],
      hostIdentity: read("connection.hostIdentity") as Connection["hostIdentity"],
      import: read("connection.import") as Connection["import"],
      connectBudgetMs: read("connection.connectBudgetMs") as Connection["connectBudgetMs"],
    },
    facets: {
      monitoring: read("facets.monitoring") as EngineDeclaration["facets"]["monitoring"],
      maintenance: read("facets.maintenance") as EngineDeclaration["facets"]["maintenance"],
      maintenanceSpecs: read("facets.maintenanceSpecs") as EngineDeclaration["facets"]["maintenanceSpecs"],
      agentReadings: read("facets.agentReadings") as EngineDeclaration["facets"]["agentReadings"],
    },
    agent: {
      statementLanguage: read("agent.statementLanguage") as EngineDeclaration["agent"]["statementLanguage"],
      overlay: read("agent.overlay") as EngineDeclaration["agent"]["overlay"],
    },
    statementLanguageData: read("statementLanguageData") as EngineDeclaration["statementLanguageData"],
    editor: {
      commitKeyword: read("editor.commitKeyword") as Editor["commitKeyword"],
      consentDeadline: read("editor.consentDeadline") as Editor["consentDeadline"],
      fenceAliases: read("editor.fenceAliases") as Editor["fenceAliases"],
      dialect: read("editor.dialect") as Editor["dialect"],
      language: read("editor.language") as Editor["language"],
    },
    sqlText: {
      readsSqlText: read("sqlText.readsSqlText") as boolean,
      grammar: read("sqlText.grammar") as SqlText["grammar"],
      redaction: read("sqlText.redaction") as SqlText["redaction"],
      updateTarget: read("sqlText.updateTarget") as SqlText["updateTarget"],
      completion: read("sqlText.completion") as SqlText["completion"],
    },
    sqlWriting: read("sqlWriting") as SqlWritingEntry,
    migrationDdl: read("migrationDdl") as MigrationDdlEntry,
    sqlGenerators: read("sqlGenerators") as EngineDeclaration["sqlGenerators"],
    policy: read("policy") as EngineDeclaration["policy"],
    mcp: read("mcp") as EngineDeclaration["mcp"],
    safeguards: read("safeguards") as EngineDeclaration["safeguards"],
  };
  if (`${authored.id}.json` !== file) {
    throw new Error(`${file} names the engine id ${JSON.stringify(authored.id)}, not its file name`);
  }
  return authored;
}

/**
 * The parsed text of every entry of `directory`, in file name order, with its file name; none when the directory does
 * not exist, which is how git holds a declaration set with no entry (no engine has been served by a committed
 * declaration since LibreDB's move into its provider package, #3182), as scripts/generate-engine-declarations.ts reads
 * it too.
 *
 * @throws {Error} Naming the entry, for an entry that is not a `.json` file and a file that is not JSON.
 */
function declarationFiles(directory: string): { readonly file: string; readonly value: unknown }[] {
  return entriesOf(directory)
    .sort()
    .map((file) => {
      if (!file.endsWith(".json")) throw new Error(`${file} is not a declaration`);
      const text = readFileSync(path.join(directory, file), "utf8");
      try {
        return { file, value: JSON.parse(text) as unknown };
      } catch (error) {
        throw new Error(`${file} is not JSON: ${(error as Error).message}`, { cause: error });
      }
    });
}

/** The directory's entries, or none when it does not exist. */
function entriesOf(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/**
 * The authored members of every declaration of `directory`, in file name order, read without admitting the file:
 * `--write` projects these, since a file whose authored members just changed still holds the generated members the
 * previous ones gave until the declaration generator rewrites them, and the validator refuses that mix. The whole set
 * is admitted afterwards, by `--check`, which `bun run engines:generate` runs last.
 *
 * @throws {Error} Naming the entry, for an entry that is not a `.json` file, a file that is not JSON, a file that
 * states an SQL-family member as null, a file that lacks an authored member and a file whose `id` is not its file
 * name.
 */
export function authoredDeclarations(
  directory: string = path.join(REPO_ROOT, ENGINE_DECLARATIONS_DIRECTORY),
): AuthoredMembers[] {
  return declarationFiles(directory).map(({ file, value }) => authoredMembersOf(value, file));
}

/**
 * Every declaration of `directory`, admitted through the SDK's validator and held to every SQL-family member stated,
 * in file name order.
 *
 * @throws {Error} Naming the entry, for an entry that is not a `.json` file, a file that is not JSON, a declaration
 * the schema refuses, a declaration whose `id` is not its file name and a declaration that states an SQL-family member
 * as null.
 */
export function admittedDeclarations(
  directory: string = path.join(REPO_ROOT, ENGINE_DECLARATIONS_DIRECTORY),
): BundledDeclaration[] {
  const validator = compileManifestValidator(readFileSync(SCHEMA_FILE));
  return declarationFiles(directory).map(({ file, value }) => {
    const verdict = validator.validateEngine(value);
    if (!verdict.admitted) {
      throw new Error(
        `${file} is refused by the provider manifest schema: ${verdict.refusals.map(refusalSentence).join(" ")}`,
      );
    }
    if (`${verdict.engine.id}.json` !== file) {
      throw new Error(
        `${file} declares the engine id ${JSON.stringify(verdict.engine.id)}, which is not its file name`,
      );
    }
    const { engine } = verdict;
    assertBundled(file, engine);
    return engine;
  });
}

/**
 * The text of the generated module for `catalog`: a header, one type import, one frozen record checked against the
 * entry type with `satisfies`, and `BundledEngineId`, the record's keys, which every other generated engine-keyed
 * record is typed over.
 */
export function renderCatalog(catalog: EngineCatalog): string {
  const entries = Object.entries(catalog).map(
    ([id, entry]) =>
      `  ${id}: Object.freeze({ location: ${JSON.stringify(entry.location)}, connectBudgetMs: ${JSON.stringify(entry.connectBudgetMs)} }),`,
  );
  return [
    ...HEADER,
    'import type { CatalogEntry } from "./projection";',
    "",
    "/** Studio's engine catalog, projected from the admitted declarations (M-70); its keys are `BundledEngineId`. */",
    // An empty catalog is written on one line, as the formatter lays it out.
    ...(entries.length === 0
      ? ["export const BUNDLED_CATALOG = Object.freeze({}) satisfies Readonly<Record<string, CatalogEntry>>;"]
      : [
          "export const BUNDLED_CATALOG = Object.freeze({",
          ...entries,
          "}) satisfies Readonly<Record<string, CatalogEntry>>;",
        ]),
    "export type BundledEngineId = keyof typeof BUNDLED_CATALOG;",
    "",
  ].join("\n");
}

/** A record member or key the module writes bare, as every engine id and field name is. */
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * A control character the module writes as its four-digit `\u` escape: below U+0020 but the line feed, which is
 * written as `\n`, and U+007F to U+009F. A name rule's character range that admits every code point but NUL starts at
 * U+0001, so a statement language's data can hold one; the escape keeps it visible where the module is read, and the
 * formatter leaves it as written.
 */
const ESCAPED_CHARACTER = /[\x00-\x09\x0b-\x1f\x7f-\x9f]/g;

/**
 * A character the module does not write: the line and paragraph separators U+2028 and U+2029; the soft hyphen U+00AD;
 * a zero-width character, U+200B to U+200D and U+FEFF; and a lone surrogate. Each is invisible or breaks a line where
 * it is read, and no declaration's text holds one.
 */
const UNQUOTED_CHARACTER = /[\u00ad\u200b-\u200d\u2028\u2029\ufeff]|\p{Cs}/u;

/**
 * `text` as a string literal in the formatter's quotes: double quotes, unless the text holds more double quotes than
 * single ones, as the one projection refusal that quotes `{id}` and `{type}` does. A backslash is written doubled, a
 * line feed as `\n`, a control character `ESCAPED_CHARACTER` names as its `\u` escape and the quote escaped, and a
 * printable character outside ASCII, such as an ellipsis, is written as itself: spellings the formatter leaves as they
 * are.
 *
 * @throws {Error} For a text holding a character `UNQUOTED_CHARACTER` names, which no declaration's text holds.
 */
function quoted(text: string): string {
  if (UNQUOTED_CHARACTER.test(text)) {
    throw new Error(
      `The generated module cannot write ${JSON.stringify(text)}: it holds a character it does not quote`,
    );
  }
  const escaped = text
    .replaceAll("\\", "\\\\")
    .replaceAll("\n", "\\n")
    .replaceAll(ESCAPED_CHARACTER, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const doubles = text.split('"').length - 1;
  const singles = text.split("'").length - 1;
  return doubles > singles ? `'${escaped.replaceAll("'", "\\'")}'` : `"${escaped.replaceAll('"', '\\"')}"`;
}

/**
 * `key` as a record member: bare where it is an identifier, as every engine id and field name is, and otherwise in the
 * formatter's quotes, as a hyphenated Monaco language id such as `acme-series` is.
 *
 * @throws {Error} For a key holding a character `UNQUOTED_CHARACTER` names, as `quoted` refuses it.
 */
function memberKey(key: string): string {
  return IDENTIFIER.test(key) ? key : quoted(key);
}

/** Whether `value` is a record the module writes: an object that is not a list, made by an object literal. */
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}

/**
 * `value` on one line of the generated module `module`: a list or a record frozen, a list `as const` so each element
 * keeps its literal type, and an integer as its decimal text.
 *
 * @throws {Error} Naming `module`, for a value that is not a string, an integer, a boolean, null, a list or a record of
 * them, which no member the generated modules read holds.
 */
function flat(module: string, value: unknown): string {
  if (typeof value === "string") return quoted(value);
  if (typeof value === "boolean" || value === null || Number.isSafeInteger(value)) return String(value);
  const write = (member: unknown) => flat(module, member);
  if (Array.isArray(value)) return `Object.freeze([${value.map(write).join(", ")}] as const)`;
  if (!isRecord(value)) throw new Error(`The generated module ${module} cannot write ${String(value)}`);
  const members = Object.entries(value).map(([key, member]) => `${memberKey(key)}: ${write(member)}`);
  return members.length === 0 ? "Object.freeze({})" : `Object.freeze({ ${members.join(", ")} })`;
}

/**
 * The lines of `value` written after `head` and before `tail` at `indent` spaces: one line where it fits within the
 * line width; otherwise a list or a record one element or member per line, two spaces further in, and a member's string
 * on the line after its key where the key is `SHORT_KEY_WIDTH` or wider. A string in a list, or after a shorter key,
 * stays on its line whatever its width, as the formatter leaves it.
 */
function laidOut(module: string, value: unknown, indent: number, head: string, tail: string, key?: string): string[] {
  const line = `${head}${flat(module, value)}${tail}`;
  if (line.length <= LINE_WIDTH || typeof value === "boolean" || typeof value === "number" || value === null) {
    return [line];
  }
  const inner = " ".repeat(indent + 2);
  if (typeof value === "string") {
    return key === undefined || key.length < SHORT_KEY_WIDTH
      ? [line]
      : [head.trimEnd(), `${inner}${quoted(value)}${tail}`];
  }
  const close = " ".repeat(indent);
  if (Array.isArray(value)) {
    return [
      `${head}Object.freeze([`,
      ...value.flatMap((element) => laidOut(module, element, indent + 2, inner, ",")),
      `${close}] as const)${tail}`,
    ];
  }
  return [
    `${head}Object.freeze({`,
    ...Object.entries(value as Readonly<Record<string, unknown>>).flatMap(([key, member]) =>
      laidOut(module, member, indent + 2, `${inner}${memberKey(key)}: `, ",", key),
    ),
    `${close}})${tail}`,
  ];
}

/** What follows a record as ` satisfies Outer<Inner>`: the outer type's name and its one argument. */
const SATISFIES_OUTER = /^ satisfies (\w+)<(.+)>$/;

/**
 * One exported record of the generated module `module`: its docblock, its declaration up to the record, the record
 * frozen by `freeze`, `Object.freeze` or that call with a type argument, and what follows it. An empty record is
 * written `{}` on its declaration's line, as the formatter writes it; where that line is too wide and what follows the
 * record is ` satisfies Outer<Inner>`, the formatter breaks the outer type's argument onto its own line, and so does
 * this.
 *
 * @throws {Error} Naming `module`, when the docblock's or the declaration's line is wider than the line width, which
 * the formatter would break, an empty record's line included where what follows it is not that one shape.
 */
function renderedRecord(
  module: string,
  doc: string,
  declaration: string,
  record: Readonly<Record<string, unknown>>,
  after = "",
  freeze = "Object.freeze",
): string[] {
  const empty = Object.keys(record).length === 0;
  const whole = `${declaration} ${freeze}({})${after};`;
  const broken = empty && whole.length > LINE_WIDTH ? SATISFIES_OUTER.exec(after) : null;
  const lines = [
    `/** ${doc} */`,
    ...(broken !== null
      ? [`${declaration} ${freeze}({}) satisfies ${broken[1]}<`, `  ${broken[2]}`, ">;"]
      : [empty ? whole : `${declaration} ${freeze}({`]),
  ];
  const wide = lines.find((line) => line.length > LINE_WIDTH);
  if (wide !== undefined) throw new Error(`A line of the generated module ${module} is too wide: ${wide}`);
  if (empty) return lines;
  return [
    ...lines,
    ...Object.entries(record).flatMap(([id, row]) => laidOut(module, row, 2, `  ${memberKey(id)}: `, ",", id)),
    `})${after};`,
  ];
}

/**
 * The text of the generated connection module for `tables`: a header, type imports only, and four frozen records, each
 * read by exactly one owner module.
 */
export function renderConnectionTables(tables: ConnectionTables): string {
  return [
    ...HEADER,
    'import type { CredentialWarning, DialogFieldName, EngineDeclaration } from "@libredb/provider-sdk/manifest";',
    'import type { RefusedFieldRow, SeedOnlyFields } from "@/lib/db/connection-fields";',
    'import type { BundledEngineId } from "./catalog.generated";',
    "",
    "/** One engine's own connection fields, as its declaration states them. */",
    'type DeclaredFields = EngineDeclaration["connection"]["declaredFields"];',
    "",
    ...renderedRecord(
      ENGINE_CONNECTION_MODULE,
      "Each engine's connection fields, `connection.fields`, read by `CONNECTION_FIELDS` (CONTRACT.md, M-71).",
      "export const BUNDLED_CONNECTION_FIELDS =",
      tables.fields,
      " satisfies Readonly<Record<BundledEngineId, readonly DialogFieldName[]>>",
    ),
    "",
    ...renderedRecord(
      ENGINE_CONNECTION_MODULE,
      "Each engine's own fields, `connection.declaredFields`, read by the legacy records and the grant reader.",
      "export const BUNDLED_DECLARED_FIELDS: Readonly<Record<BundledEngineId, DeclaredFields>> =",
      tables.declaredFields,
    ),
    "",
    ...renderedRecord(
      ENGINE_CONNECTION_MODULE,
      "Each engine's seed-only fields, `connection.seedOnly`, read by `SEED_ONLY_FIELDS` (CONTRACT.md, M-71).",
      "export const BUNDLED_SEED_ONLY: Readonly<Record<BundledEngineId, SeedOnlyFields | null>> =",
      tables.seedOnly,
    ),
    "",
    ...renderedRecord(
      ENGINE_CONNECTION_MODULE,
      "Each engine's refused fields, `connection.refused`, read by `REFUSED_CONNECTION_FIELDS` (CONTRACT.md, M-71).",
      "export const BUNDLED_REFUSED_FIELDS: Readonly<Record<BundledEngineId, RefusedFieldRow>> =",
      tables.refused,
    ),
    "",
    ...renderedRecord(
      ENGINE_CONNECTION_MODULE,
      "Each engine's credential warnings, `connection.credentialWarnings`, read by `CREDENTIAL_WARNINGS` (M-71).",
      "export const BUNDLED_CREDENTIAL_WARNINGS =",
      tables.credentialWarnings,
      " satisfies Readonly<Partial<Record<BundledEngineId, readonly CredentialWarning[]>>>",
    ),
    "",
  ].join("\n");
}

/**
 * The text of the generated connection flags module for `tables`: a header, one type import, and the three frozen
 * records src/lib/db/compatibility.ts reads.
 */
export function renderConnectionFlags(tables: ConnectionTables): string {
  return [
    ...HEADER,
    'import type { BundledEngineId } from "./catalog.generated";',
    "",
    ...renderedRecord(
      ENGINE_CONNECTION_FLAGS_MODULE,
      "Whether each engine's provider is handed trust material, `connection.readsTrustMaterial` (M-71).",
      "export const BUNDLED_READS_TRUST_MATERIAL: Readonly<Record<BundledEngineId, boolean>> =",
      tables.readsTrustMaterial,
    ),
    "",
    ...renderedRecord(
      ENGINE_CONNECTION_FLAGS_MODULE,
      "Whether each engine's provider opens a connection string, `connection.connectionString.accepted` (M-71).",
      "export const BUNDLED_CONNECTION_STRING_ACCEPTED: Readonly<Record<BundledEngineId, boolean>> =",
      tables.connectionStringAccepted,
    ),
    "",
    ...renderedRecord(
      ENGINE_CONNECTION_FLAGS_MODULE,
      "Whether each engine's dialog offers a URI mode, `connection.connectionString.dialogOffersUri` (M-71).",
      "export const BUNDLED_DIALOG_OFFERS_URI: Readonly<Record<BundledEngineId, boolean>> =",
      tables.dialogOffersUri,
    ),
    "",
  ].join("\n");
}

/**
 * The text of the generated module `module`, holding one frozen record of projected entries: a header, the
 * `BundledEngineId` and `entryType` type imports, and the record under `doc` and `declaration`, typed over the bundled
 * ids. The record is annotated with that type; where `typing` is `satisfies`, checked against it, so each entry keeps
 * its literal type; and where `typing` is `type-argument`, typed by `Object.freeze`'s type argument, which answers the
 * annotation's type on a shorter declaration line.
 */
function renderedEntryModule(
  module: string,
  entryType: string,
  doc: string,
  declaration: string,
  record: Readonly<Record<string, unknown>>,
  typing: "annotation" | "satisfies" | "type-argument" = "annotation",
): string {
  const type = `Readonly<Record<BundledEngineId, ${entryType}>>`;
  const typed = {
    annotation: () => renderedRecord(module, doc, `${declaration}: ${type} =`, record),
    satisfies: () => renderedRecord(module, doc, `${declaration} =`, record, ` satisfies ${type}`),
    "type-argument": () =>
      renderedRecord(
        module,
        doc,
        `${declaration} =`,
        record,
        "",
        `Object.freeze<Record<BundledEngineId, ${entryType}>>`,
      ),
  }[typing];
  return [
    ...HEADER,
    'import type { BundledEngineId } from "./catalog.generated";',
    `import type { ${entryType} } from "./projection";`,
    "",
    ...typed(),
    "",
  ].join("\n");
}

/**
 * The text of the generated connection form module for `forms`: a header, type imports only, and one frozen record,
 * read by src/lib/db/connection-form.ts.
 */
export function renderConnectionForms(forms: ConnectionForms): string {
  return renderedEntryModule(
    ENGINE_CONNECTION_FORM_MODULE,
    "ConnectionFormEntry",
    "Each engine's connection form, its display name and connection dialog members, read by `CONNECTION_FORM` (M-72).",
    "export const BUNDLED_CONNECTION_FORMS",
    forms,
  );
}

/**
 * The text of the generated connection string module for `strings`: a header, type imports only, and one frozen
 * record, read by src/lib/db/connection-string/index.ts.
 */
export function renderConnectionStrings(strings: ConnectionStrings): string {
  return renderedEntryModule(
    ENGINE_CONNECTION_STRING_MODULE,
    "ConnectionStringEntry",
    "Each engine's connection string, its scheme and the functions it names, read by `CONNECTION_STRING` (M-74).",
    "export const BUNDLED_CONNECTION_STRINGS",
    strings,
  );
}

/**
 * The text of the generated editor module for `facts`: a header, type imports only, and two frozen records, each
 * engine's execution UI, read by src/lib/db/execution-ui/index.ts, and the fence aliases, read by the legacy adapter's
 * records and the catalog's set rules.
 */
export function renderEditorFacts(facts: EditorFacts): string {
  return [
    ...HEADER,
    'import type { BundledEngineId } from "./catalog.generated";',
    'import type { ExecutionUiEntry } from "./projection";',
    "",
    ...renderedRecord(
      ENGINE_EDITOR_MODULE,
      "Each engine's execution UI, `editor.commitKeyword` and `editor.consentDeadline`, read by `EXECUTION_UI` (M-75).",
      "export const BUNDLED_EXECUTION_UI: Readonly<Record<BundledEngineId, ExecutionUiEntry>> =",
      facts.executionUi,
    ),
    "",
    ...renderedRecord(
      ENGINE_EDITOR_MODULE,
      "Each fence alias, `editor.fenceAliases`, mapped to its engine, read by the legacy records and set rules (M-75).",
      "export const BUNDLED_FENCE_ALIASES: Readonly<Record<string, BundledEngineId>> =",
      facts.fenceAliases,
    ),
    "",
  ].join("\n");
}

/**
 * The text of the generated query editor module for `facts`: a header and three frozen records with no annotation, the
 * query dialects, read by src/lib/db/query-dialects.ts, the tab type editors, read by
 * src/lib/db/held-editor-languages.ts, and the editor languages, read by src/lib/db/editor-language/index.ts; each
 * reader types its record over the record's own keys, and src/lib/db/studio-held-names.ts reads the editor languages' keys.
 */
export function renderQueryEditorFacts(facts: QueryEditorFacts): string {
  return [
    ...HEADER,
    "",
    ...renderedRecord(
      ENGINE_QUERY_EDITOR_MODULE,
      "Each query dialect's row, `editor.dialect`, read by `QUERY_DIALECTS` (CONTRACT.md, M-77).",
      "export const BUNDLED_QUERY_DIALECTS =",
      facts.queryDialects,
    ),
    "",
    ...renderedRecord(
      ENGINE_QUERY_EDITOR_MODULE,
      "Each tab type's editor language, `editor.language.monacoId`, read by `HELD_DIALECT_EDITORS` (CONTRACT.md, M-77).",
      "export const BUNDLED_DIALECT_EDITORS =",
      facts.dialectEditors,
    ),
    "",
    ...renderedRecord(
      ENGINE_QUERY_EDITOR_MODULE,
      "Each editor language's accent, console and console, tokenizer and completion data, read by `EDITOR_LANGUAGES`.",
      "export const BUNDLED_EDITOR_LANGUAGES =",
      facts.editorLanguages,
    ),
    "",
  ].join("\n");
}

/**
 * The text of the generated SQL text module for `texts`: a header, type imports only, and one frozen record, read by
 * src/lib/db/sql-grammar/index.ts.
 */
export function renderSqlText(texts: SqlTexts): string {
  return renderedEntryModule(
    ENGINE_SQL_TEXT_MODULE,
    "SqlTextEntry",
    "Each engine's SQL text but its redaction, a claim, read by `SQL_GRAMMAR` (docs/providers/CONTRACT.md, M-78).",
    "export const BUNDLED_SQL_TEXT",
    texts,
  );
}

/**
 * The text of the generated SQL writing module for `writings`: a header, type imports only, and one frozen record, read
 * by src/lib/db/sql-writing/index.ts.
 */
export function renderSqlWriting(writings: SqlWritings): string {
  return renderedEntryModule(
    ENGINE_SQL_WRITING_MODULE,
    "SqlWritingEntry",
    "Each engine's SQL writing, its data and the names of its functions, read by `SQL_WRITING` (CONTRACT.md, M-79).",
    "export const BUNDLED_SQL_WRITING",
    writings,
  );
}

/**
 * The text of the generated migration DDL module for `ddls`: a header, type imports only, and one frozen record, read
 * by src/lib/db/migration-ddl/index.ts.
 */
export function renderMigrationDdl(ddls: MigrationDdls): string {
  return renderedEntryModule(
    ENGINE_MIGRATION_DDL_MODULE,
    "MigrationDdlEntry",
    "Each engine's migration DDL, its data and its function names, read by `MIGRATION_DDL` (CONTRACT.md, M-80).",
    "export const BUNDLED_MIGRATION_DDL",
    ddls,
  );
}

/**
 * The text of the generated SQL generator module for `forms`: a header, type imports only, and one frozen record, read
 * by the legacy adapter's records (src/lib/provider-host/legacy-adapter/records.ts) into each bundled engine's client
 * facts.
 */
export function renderSqlGenerators(forms: SqlGeneratorForms): string {
  return renderedEntryModule(
    ENGINE_SQL_GENERATORS_MODULE,
    "SqlGeneratorsEntry",
    "Each engine's SQL generator forms, null where it writes the shared ones, held in its client facts (M-81).",
    "export const BUNDLED_SQL_GENERATORS",
    forms,
  );
}

/**
 * The text of the generated claim requests module for `requests`: a header, type imports only, and one frozen record,
 * read only by src/lib/db/claim-grants.ts, which grants each request against Studio's review of its claim for the
 * engine, which src/lib/db/claim-grants.ts states (clause M-54).
 * The record is checked against the entry type with `satisfies` rather than annotated with it, so each request keeps
 * its literal type, which the agent packs read through claim-grants.ts's `StatementLanguageRequest`.
 */
export function renderClaimRequests(requests: ClaimRequests): string {
  return renderedEntryModule(
    ENGINE_CLAIMS_MODULE,
    "ClaimRequestEntry",
    "Each engine's policy, MCP, connection and agent mode claim requests, read only by claim-grants.ts (M-83).",
    "export const BUNDLED_CLAIM_REQUESTS",
    requests,
    "satisfies",
  );
}

/**
 * The text of the generated statement language module for `data`: a header, type imports only, and one frozen record,
 * null for every engine that states none, read by src/lib/provider-host/legacy-adapter/records.ts.
 * The record is typed by `Object.freeze`'s type argument rather than annotated: its annotated declaration line would
 * be wider than the line width, which the formatter would break, and the type argument answers the same type.
 */
export function renderStatementLanguageData(data: StatementLanguageDatas): string {
  return renderedEntryModule(
    ENGINE_STATEMENT_LANGUAGE_MODULE,
    "StatementLanguageEntry",
    "Each engine's statement language data, null where it states none, read by its confirmation row and agent (M-85).",
    "export const BUNDLED_STATEMENT_LANGUAGE_DATA",
    data,
    "type-argument",
  );
}

/** The current text of `file`, or null when it does not exist. */
function textOf(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * The command line, exactly `--write` or `--check`, optionally followed by `--out <directory>`; null for anything
 * else, which the command refuses with its usage line, so a mistyped flag never rewrites a committed module.
 */
function parseArguments(argv: readonly string[]): { mode: "--write" | "--check"; out: string | undefined } | null {
  const [mode, flag, directory, ...rest] = argv;
  if (mode !== "--write" && mode !== "--check") return null;
  if (flag === undefined) return { mode, out: undefined };
  if (flag !== "--out" || directory === undefined || directory.startsWith("--") || rest.length > 0) return null;
  return { mode, out: directory };
}

function main(argv: readonly string[]): number {
  const parsed = parseArguments(argv);
  if (parsed === null) {
    console.error(USAGE);
    return 2;
  }
  const { mode, out } = parsed;
  const fileOf = (module: string) =>
    out === undefined ? path.join(REPO_ROOT, module) : path.join(path.resolve(out), path.basename(module));
  const declarations: readonly SqlFamilyDeclaration[] =
    mode === "--check" ? admittedDeclarations() : authoredDeclarations();
  const tables = projectConnectionTables(declarations);
  const files = providerFiles(REPO_ROOT);
  const legacyModules = projectLegacyModules(declarations, files);
  const legacyProviders = projectLegacyProviders(declarations, files);
  const agentFiles = agentLanguageFiles(REPO_ROOT);
  const agentOverlays = projectLegacyAgentOverlays(declarations, agentFiles);
  const languages = projectLegacyLanguages(declarations, agentFiles);
  const modules = [
    { file: fileOf(ENGINE_CATALOG_MODULE), text: renderCatalog(projectCatalog(declarations)) },
    { file: fileOf(ENGINE_CONNECTION_MODULE), text: renderConnectionTables(tables) },
    { file: fileOf(ENGINE_CONNECTION_FLAGS_MODULE), text: renderConnectionFlags(tables) },
    { file: fileOf(ENGINE_CONNECTION_FORM_MODULE), text: renderConnectionForms(projectConnectionForms(declarations)) },
    {
      file: fileOf(ENGINE_CONNECTION_STRING_MODULE),
      text: renderConnectionStrings(projectConnectionStrings(declarations)),
    },
    { file: fileOf(ENGINE_EDITOR_MODULE), text: renderEditorFacts(projectEditorFacts(declarations)) },
    {
      file: fileOf(ENGINE_QUERY_EDITOR_MODULE),
      text: renderQueryEditorFacts(projectQueryEditorFacts(declarations)),
    },
    { file: fileOf(ENGINE_SQL_TEXT_MODULE), text: renderSqlText(projectSqlText(declarations)) },
    { file: fileOf(ENGINE_SQL_WRITING_MODULE), text: renderSqlWriting(projectSqlWriting(declarations)) },
    { file: fileOf(ENGINE_MIGRATION_DDL_MODULE), text: renderMigrationDdl(projectMigrationDdl(declarations)) },
    { file: fileOf(ENGINE_SQL_GENERATORS_MODULE), text: renderSqlGenerators(projectSqlGenerators(declarations)) },
    { file: fileOf(ENGINE_CLAIMS_MODULE), text: renderClaimRequests(projectClaimRequests(declarations)) },
    {
      file: fileOf(ENGINE_STATEMENT_LANGUAGE_MODULE),
      text: renderStatementLanguageData(projectStatementLanguageData(declarations)),
    },
    { file: fileOf(LEGACY_ENGINE_FACETS_MODULE), text: renderLegacyEngineFacets(legacyModules) },
    { file: fileOf(LEGACY_MIGRATION_DDL_MODULE), text: renderLegacyMigrationDdl(legacyModules) },
    { file: fileOf(LEGACY_PROVIDERS_MODULE), text: renderLegacyProviders(legacyProviders) },
    { file: fileOf(LEGACY_SERVER_OVERLAYS_MODULE), text: renderLegacyServerOverlays(agentOverlays) },
    { file: fileOf(LEGACY_CLIENT_OVERLAYS_MODULE), text: renderLegacyClientOverlays(agentOverlays) },
    { file: fileOf(LEGACY_LANGUAGE_FAMILIES_MODULE), text: renderLegacyLanguageFamilies(languages) },
    { file: fileOf(LEGACY_LANGUAGE_CLIENT_PACKS_MODULE), text: renderLegacyLanguageClientPacks(languages) },
    { file: fileOf(LEGACY_LANGUAGE_SERVER_PACKS_MODULE), text: renderLegacyLanguageServerPacks(languages) },
    { file: fileOf(LEGACY_LANGUAGE_MCP_FACETS_MODULE), text: renderLegacyLanguageMcpFacets(languages) },
    { file: fileOf(LEGACY_LANGUAGE_EXECUTIONS_MODULE), text: renderLegacyLanguageExecutions(languages) },
  ];

  if (mode === "--check") {
    const stale = modules.filter(({ file, text }) => textOf(file) !== text);
    for (const { file } of stale) console.error(`${file} is not what the engine declarations project`);
    if (stale.length > 0) {
      console.error(`run: ${WRITE_COMMAND}`);
      return 1;
    }
    for (const { file } of modules) console.log(`${file} is up to date`);
    return 0;
  }

  for (const { file, text } of modules) {
    writeFileSync(file, text);
    console.log(`Wrote ${file}`);
  }
  return 0;
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
