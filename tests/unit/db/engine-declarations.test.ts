/**
 * One engine declaration per shipped type-id, its authored members written in it and every other member generated from
 * today's per-engine tables, and the census that reads each declaration back to every table it came from
 * (docs/providers/CONTRACT.md, clauses M-9 and M-15).
 *
 * `scripts/generate-engine-declarations.ts` writes `src/lib/db/engine-declarations/<type-id>.json`, one
 * `#/$defs/engineDeclaration` of the provider manifest schema each. The authored members, `AUTHORED_MEMBERS`, are read
 * from the committed file and written back unchanged; the engine catalog, the connection tables, the connection forms,
 * the connection strings, and the execution UI and fence aliases project them (tests/unit/db/engine-catalog.test.ts),
 * so the census of those members reads each table back to the declaration it was projected from: for the connection
 * form, `CONNECTION_FORM` composed from the projection and Studio's function table (src/lib/db/connection-form.ts), for
 * the connection string, `CONNECTION_STRING` composed from the projection and Studio's connection string function table
 * (src/lib/db/connection-string/index.ts), and for the editor, `EXECUTION_UI` read from the generated editor record and
 * the bundled catalog's fence tags (`clientFenceTags`) with Studio's generic fence tags. Those tests compare a
 * composition with its source; what the rows do is held by the golden files, the paste tests, the parser tests, the
 * seed tests and the fence tag tests, which read the same rows. The census below
 * does not call the generator: its read-back functions are written here, from the tables, so a slip in the generator
 * cannot certify itself. Each test loops over every shipped id and fails with the list of ids whose declaration and
 * table differ.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DEFAULT_CONNECT_BUDGET_MS } from "@libredb/provider-sdk/calls";
import {
  type AgentCredentialForm,
  type AgentCredentialFormClaim,
  type BlockCommentRule,
  type BracketRule,
  type CatalogCompose,
  type CatalogKind,
  compileManifestValidator,
  type CreateTable,
  type CredentialWarning as ManifestCredentialWarning,
  type DdlTypeSpellings,
  type FieldName,
  type FieldPlacement as ManifestFieldPlacement,
  type FormatterLanguage,
  type GrammarFacts,
  type HashRule,
  type HostUriScheme as ManifestHostUriScheme,
  type InsertForm,
  type JwtAccessClaim,
  type MaintenanceConfirmation,
  type MaintenanceOperation as ManifestMaintenanceOperation,
  type MaintenanceSpec,
  type McpClaims,
  type MetadataOnlyKind,
  type MigrationDdl,
  type NonFiniteLiterals,
  type PlaceableFieldName,
  type PlanEstimateSessionMode,
  type PolicyClaims,
  type ProcedureBodies,
  type Safeguards,
  type ScriptFacts,
  type ScriptUnit,
  type SelectFieldName,
  type SqlDialect,
  type StatementRedaction,
  type TypeFamilies,
  type WritePathEvidence,
  type WritePaths,
  type WriteReachClaim,
} from "@libredb/provider-sdk/manifest";
import type {
  BlockCommentGrammar,
  BracketGrammar,
  HashGrammar,
  ProceduralBlockGrammar,
  ScriptGrammar,
  SqlGrammar,
} from "@libredb/provider-sdk/sql";
import {
  type MigrationDdlSlot,
  SHARED_MIGRATION_DDL_FUNCTIONS,
  SHARED_SQL_WRITING_FUNCTIONS,
  type SqlWritingSlot,
} from "@libredb/provider-sdk/sql";
import type { BundledDeclaration } from "../../../scripts/generate-engine-catalog";
import {
  AUTHORED_MEMBERS,
  type AuthoredMembers,
  authoredMembersOf,
  buildAgentOverlay,
  buildEditor,
  buildEngineDeclaration,
  CAPABILITY_READ_ENVIRONMENT,
  declarationDirectoryProblems,
  ENGINE_DECLARATIONS_DIRECTORY,
  readEngineCapabilities,
  renderEngineDeclaration,
} from "../../../scripts/generate-engine-declarations";
import { refuseInexactJson } from "../../../scripts/read-engine-capabilities";
import { admittedManifest, PLANTED_HOST_PATH_FIELDS, withHostPathFields } from "../../helpers/package-catalog";
import { providerTriad } from "../../helpers/provider-layout";
import { legacyEngineIds, shippedEngines } from "../../helpers/shipped-engines";
import { CONFIRMATION_GATE_CLAIMS, SEGMENT_CLAIMS } from "./engine-declarations/claims";
import { AGENT_REQUIREMENT_ENGINES, type AgentStatementLanguageId } from "@/lib/agent/agent-manifest";
import { legacyAgentEngine } from "../../helpers/legacy-agent-engine";
import { fixtureEngineDeclaration } from "../../helpers/fixture-engine-declaration";
import type { AgentCatalogKind, AgentPlanEstimate } from "@/lib/agent/composed-sql-primitives";
import { enginesSupporting, engineClientPack, engineFamily } from "@/lib/agent/languages/engines/client";
import { engineServerDialect, engineServerOverlay, runServerPack } from "@/lib/agent/languages/engines/server";
import { ENGINE_OVERRIDABLE_SERVER_MEMBERS } from "@/lib/agent/languages/overlay";
import type { AgentEngineServerDialect, SqlServerDialect } from "@/lib/agent/languages/pack";
import { languageServerPack } from "@/lib/agent/languages/server";
import type { AgentRunMode, AgentRunWorkflowType } from "@/lib/agent/types";
import type { HostUriScheme } from "@/lib/connection-host-uri";
import { inPickerOrder } from "@/lib/catalog/engine-order";
import { pasteFormatsText } from "@/lib/connection-paste-formats";
import { detectConnectionStringType, parseConnectionString, pasteText } from "@/lib/connection-string-parser";
import { legacyEngineGrants } from "@/lib/db/claim-grants";
import { BUNDLED_STATEMENT_LANGUAGE_DATA } from "@/lib/db/engine-catalog/statement-language.generated";
import * as claimGrants from "@/lib/db/claim-grants";
import { grammarSha256 } from "@/lib/db/grammar-digest";
import {
  CONNECTION_FORM_URI_MODE,
  CONNECTION_STRING_ACCEPTED,
  READS_TRUST_MATERIAL,
  SHIPPED_DATABASE_TYPES,
} from "@/lib/db/compatibility";
import {
  CONNECTION_FIELD_DESCRIPTORS,
  CONNECTION_FIELDS,
  type ConnectionField,
  type FieldPlacement,
  PLACEABLE_FIELDS,
  type PlaceableField,
  REFUSED_CONNECTION_FIELDS,
  SEED_ONLY_FIELDS,
  type SeedAgentCredential,
  seedOnlyRefusal,
} from "@/lib/db/connection-fields";
import {
  CONNECTION_FORM,
  type ConnectionFieldRule,
  type ConnectionFormSpec,
  offersSslPanel,
} from "@/lib/db/connection-form";
import { connectionFieldRefusal, connectionFieldShown } from "@/lib/db/connection-field-rules";
import {
  CONNECTION_STRING,
  CONNECTION_STRING_PASTE_ORDER,
  CONNECTION_STRING_PASTE_OVERLAPS,
  ENGINE_URI_SCHEMES,
} from "@/lib/db/connection-string";
import type { ConnectionStringPaste, ConnectionStringSpec } from "@/lib/db/connection-string/types";
import { CREDENTIAL_WARNINGS, type CredentialWarning } from "@/lib/db/credential-warnings";
import { MIGRATION_DDL, MIGRATION_DDL_FUNCTIONS, type MigrationDdlFunctions } from "@/lib/db/migration-ddl";
import type { CreateTableDdl, MigrationDdlSpec, TableDdlRefused, TableDdlWritten } from "@/lib/db/migration-ddl/types";
import { connectBudgetFor } from "@/lib/db/connect-budget";
import { EXECUTION_UI, executionUiFor } from "@/lib/db/execution-ui";
import type { ConsentDeadline, ExecutionUiSpec } from "@/lib/db/execution-ui/types";
import { createDatabaseProvider } from "@/lib/db/factory";
import { MONITORING_PANELS } from "@/lib/db/engine-facets/types";
import { CURATED_OPERATION_KINDS } from "@/lib/db/operations/descriptors";
import { assertOpenable } from "@/lib/db/open-check";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import {
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
  servedEngineRecord,
  servedEngines,
} from "@/lib/db/server-catalog";
import { SQL_GRAMMAR } from "@/lib/db/sql-grammar";
import { composeStatementRedaction } from "@/lib/db/sql-grammar/statement-redaction";
import type { CompletionQuoting, SqlGrammarSpec, SqlRedaction, UpdateTargetGrammar } from "@/lib/db/sql-grammar/types";
import { EDITOR_LANGUAGES } from "@/lib/db/editor-language";
import { HELD_EDITOR_LANGUAGES } from "@/lib/db/held-editor-languages";
import type { EditorLanguageContribution } from "@/lib/db/editor-language/types";
import { SQL_GENERATOR_FUNCTIONS, type SqlGeneratorFunctions, sqlFormsOf } from "@/lib/db/query-generators";
import type { SqlEngineGenerators } from "@/lib/db/query-generators/types";
import { SQL_WRITING, SQL_WRITING_FUNCTIONS, type SqlWritingFunctions } from "@/lib/db/sql-writing";
import type { MetadataKind } from "@libredb/provider-sdk/calls";
import { summarizeWriteReach, WRITE_PATHS, type WriteReach } from "@/lib/db/write-reach";
import type {
  ExportSpec,
  ExportTypeVocabulary,
  InferredKind,
  InlineEditSpec,
  SqlWritingSpec,
} from "@/lib/db/sql-writing/types";
import { type BundledQueryDialect, type DialectSpec, QUERY_DIALECTS, type QueryDialect } from "@/lib/db/query-dialects";
import {
  type AgentCredentialForm as ProviderAgentCredentialForm,
  declaredEntityOperations,
  type MaintenanceOperation,
  type MaintenanceOperationSpec,
  maintenanceControl,
  type ProviderCapabilities,
  type WritePath,
  type WritePathReach,
} from "@/lib/db/types";
import { EXPLAIN_FORMATS, getExplainStrategy } from "@/lib/explain";
import { type BundledTabType, DIALECT_EDITORS, type DialectEditor } from "@/lib/editor/dialect-editors";
import { editorLanguageOf, resolveTabType } from "@/lib/editor/tab-language";
import { historyMaskOf } from "@/lib/history-mask";
import { projectQueryEditorFacts } from "@/lib/db/engine-catalog/projection";
import { type McpExposure, mcpStatementEngines } from "@/lib/mcp/tools/served-engines";
import type { NonFiniteWord } from "@/lib/non-finite";
import { writesUnderGrammar } from "@/lib/sql/dangerous-query";
import { fenceTagEngine, isGenericFenceTag, isQueryFenceTag } from "@/lib/sql/fence-tags";
import { readOperativeKeyword } from "@/lib/sql/operative-keyword";
import { hasUnterminatedSpan, readSqlSpan } from "@/lib/sql/spans";
import { splitExecutionUnits } from "@/lib/sql/statement-splitter";
import { CONNECTION_FIELDS as FIELD_CLASSES } from "@/lib/storage/secret-fields";
import type { DatabaseConnection, DatabaseType, QueryTab } from "@/lib/types";
import { BUNDLED_FENCE_TAGS } from "../../helpers/bundled-fence-tags";
import { readCensusCapabilities } from "../../helpers/census-capabilities";
import { censusConnection } from "../../helpers/census-connection";
import { censusOf } from "../../helpers/engine-census";
import { servingCommittedPackagesWithFunctions } from "../../helpers/committed-package-catalog";
import { SYNTHETIC_ENTITY_CAPABILITIES } from "../../fixtures/maintenance-entity-operations";
import { SPAN_STATEMENTS } from "./sql-grammar/fixtures";
import {
  DECLARED_SLOTS,
  type DeclaredSlotName,
  type SlotTable,
  slotFunction,
  slotNameAt,
  valueAt,
} from "./engine-declarations/declared-slots";
import {
  legacyAgentCredentialTable,
  legacyRegisterEngines,
  legacyRegisterTable,
  legacyStatementLanguageTable,
} from "../../helpers/legacy-register";
import {
  AGENT_WORKFLOW_VARIANTS,
  BUNDLED_CLIENT_PACKS,
  workflowAvailability,
} from "../../helpers/bundled-agent-registry";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";

const maskingExemptColumns = legacyRegisterTable("maskingExemptColumns");
const agentCredentialRequired = legacyRegisterTable("agentCredentialRequired");
const exposable = legacyRegisterTable("exposable");
const metadataReadChangesState = legacyRegisterTable("metadataReadChangesState");
const statementRead = legacyRegisterTable("statementRead");
const readRootsRequired = legacyRegisterTable("readRootsRequired");
const readsFileAccessPosture = legacyRegisterTable("readsFileAccessPosture");
const deniedFileAccessRefusal = legacyRegisterTable("deniedFileAccessRefusal");
const singleWriterFile = legacyRegisterTable("singleWriterFile");
const writeReach = legacyRegisterTable("writeReach");
const agentCredentialForm = legacyRegisterTable("agentCredentialForm");
const opensLocalFile = legacyRegisterTable("opensLocalFile");
const hostPathFields = legacyRegisterTable("hostPathFields");
const serverLevelWithoutDatabase = legacyRegisterTable("serverLevelWithoutDatabase");
const sshTunnel = legacyRegisterTable("sshTunnel");
const agentCredential = legacyAgentCredentialTable();
const statementLanguage = legacyStatementLanguageTable();
const agentReadings = legacyRegisterTable("agentReadings");
const readsSqlTextRow = legacyRegisterTable("readsSqlText");
const confirmExemptFormsRow = legacyRegisterTable("confirmExemptForms");
const redactionRow = legacyRegisterTable("redaction");
const grammarSha256Row = legacyRegisterTable("grammarSha256");
const catalogReadCommandShapedRow = legacyRegisterTable("catalogReadCommandShaped");

const ROOT = path.resolve(import.meta.dir, "../../..");
const SCRIPT = path.join(ROOT, "scripts/generate-engine-declarations.ts");
const DIRECTORY = path.join(ROOT, ENGINE_DECLARATIONS_DIRECTORY);
const SCHEMA_FILE = path.join(ROOT, "packages/provider-sdk/src/manifest/manifest.schema.json");
const SCHEMA = JSON.parse(readFileSync(SCHEMA_FILE, "utf8")) as {
  $defs: Record<
    string,
    { enum?: unknown[]; pattern?: string; properties?: Record<string, unknown>; required?: string[] }
  >;
};

/**
 * Each engine's capabilities as its provider declares them before it connects, read once through
 * `createDatabaseProvider` with the engine's census connection, the read the other provider censuses take, in a child
 * process with the generator's stated environment (tests/helpers/census-capabilities.ts); the generator reads them
 * through `readProviderDeclarations` instead, so the two reads share the connection record and the environment.
 */
const CAPABILITIES = await readCensusCapabilities();

/**
 * A variable Studio reads when it builds a provider, set to enable PostgreSQL alone, so every other engine's provider is
 * refused before it is built in a process that holds it.
 */
const AMBIENT_VARIABLE = "LIBREDB_ENABLED_PROVIDERS";
const AMBIENT_VALUE = "postgres";

/** The committed declaration of one type-id, parsed. */
function declared(type: DatabaseType): BundledDeclaration {
  return JSON.parse(readFileSync(path.join(DIRECTORY, `${type}.json`), "utf8")) as BundledDeclaration;
}

/** The authored members of one type-id's committed declaration, the generator's source for them. */
function authored(type: DatabaseType): AuthoredMembers {
  return authoredMembersOf(declared(type), `${type}.json`);
}

/**
 * A planted engine id, a name of no engine of Studio's, typed as one so the generator's pure members, which read no
 * table by type, take it.
 */
const PLANTED = "acmedial" as DatabaseType;

/**
 * The editor of the SDK's minimal manifest's engine planted under `PLANTED`, stating the query dialect `acmedial` in
 * the json query language when `dialect` is true, and no dialect in the sql query language otherwise.
 */
function plantedEditor(dialect: boolean): AuthoredMembers["editor"] {
  return admittedManifest(PLANTED, (engine) => {
    if (!dialect) return;
    engine.editor = {
      ...engine.editor,
      dialect: {
        name: "acmedial",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: true,
        historyMask: null,
        generators: null,
      },
      language: { queryLanguage: "json", monacoId: "json", accent: "border-hue-cyan/40", console: false },
    };
  }).engines[0]?.editor as AuthoredMembers["editor"];
}

/** The consent deadline `plantedAuthored`'s engine states. */
const PLANTED_CONSENT_DEADLINE = {
  chip: "Acme: killed at its timeout",
  sentence: "On Acme a read that runs past its timeout is killed mid-flight.",
};

/**
 * The authored members of the SDK's minimal manifest's engine planted under `PLANTED`, stating that it opens a local
 * file and the consent deadline `PLANTED_CONSENT_DEADLINE`, and the editor language `language` where one is given.
 */
function plantedAuthored(language?: BundledDeclaration["editor"]["language"]): AuthoredMembers {
  const declaration = admittedManifest(PLANTED, (engine) => {
    engine.connection = { ...engine.connection, opensLocalFile: true };
    engine.editor = {
      ...engine.editor,
      consentDeadline: structuredClone(PLANTED_CONSENT_DEADLINE),
      ...(language === undefined ? {} : { language: structuredClone(language) }),
    };
  }).engines[0] as BundledDeclaration;
  return authoredMembersOf(declaration, `${PLANTED}.json`);
}

/** A query dialect whose history mask names two credential flags, in their order. */
const PLANTED_MASKED_DIALECT = Object.freeze({
  name: `${PLANTED}masked`,
  offersColumnProfiling: false,
  offersCodeGeneration: false,
  offersCountQuery: false,
  offersSqlExport: false,
  historyMask: Object.freeze({ credentialFlags: Object.freeze(["--acme-pass", "--acme-key"]) }),
  generators: null,
});

/** The SDK's minimal manifest's engine planted under `PLANTED`, stating `PLANTED_MASKED_DIALECT`. */
function plantedMaskedDeclaration(): BundledDeclaration {
  return admittedManifest(PLANTED, (engine) => {
    engine.editor = { ...engine.editor, dialect: structuredClone(PLANTED_MASKED_DIALECT) };
  }).engines[0] as BundledDeclaration;
}

/**
 * The SDK's minimal manifest's engine planted under `PLANTED`, naming the planted host path fields (declared for the
 * engine alone with no dialog, as its seed-only fields) and offering agent mode no curated reading.
 */
function plantedHostDeclaration(): BundledDeclaration {
  return admittedManifest(PLANTED, (engine) => {
    withHostPathFields()(engine);
    engine.facets = { ...engine.facets, agentReadings: [] };
  }).engines[0] as BundledDeclaration;
}

/** The authored members of {@link plantedHostDeclaration}. */
function plantedHostAuthored(): AuthoredMembers {
  return authoredMembersOf(plantedHostDeclaration(), `${PLANTED}.json`);
}

/** The shipped ids for which `matches` answers false: the census's failure list. */
function differing(matches: (type: BundledEngineId, declaration: BundledDeclaration) => boolean): BundledEngineId[] {
  return SHIPPED_DATABASE_TYPES.filter((type) => !matches(type, declared(type)));
}

function sameList(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function sorted(values: readonly unknown[]): string[] {
  return values.map(String).sort();
}

/** A list of entries naming their field, read as a map from field to the member `pick` reads. */
function byField<Entry extends { readonly field: string }, Value>(
  entries: readonly Entry[],
  pick: (entry: Entry) => Value,
): Record<string, Value> {
  return Object.fromEntries(entries.map((entry) => [entry.field, pick(entry)]));
}

/** A partial record of the form as a plain map, an absent record as an empty one. */
function asMap<Value>(record: Partial<Record<string, Value>> | undefined): Record<string, Value> {
  return { ...(record ?? {}) } as Record<string, Value>;
}

/** Whether two values are deeply equal, compared through their JSON with object keys in one order. */
function sameValue(a: unknown, b: unknown): boolean {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
      );
    }
    return value;
  };
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/** Every member a redaction of any kind may hold. */
type RedactionMember = "kind" | "nameQuote" | "read";

/** An engine's statement redaction as a declaration writes it: a command reader named by its slot. */
function declaredRedaction(row: SqlRedaction): object {
  if (row.kind === "sql") return { kind: "sql", nameQuote: row.nameQuote };
  return row.kind === "command" ? { kind: "command", reader: "redactionReader" } : { kind: "none" };
}

/** The reader of a command redaction, or undefined where the redaction is of another kind. */
function commandReader(redaction: SqlRedaction): unknown {
  return redaction.kind === "command" ? redaction.read : undefined;
}

/** The statement redaction the query event log reads for a shipped engine: its record's grant, composed. */
function statementRedaction(type: DatabaseType): SqlRedaction {
  return composeStatementRedaction(servedEngineRecord(type));
}

/** A shipped engine's grammar row with its statement redaction beside it, for `functionPaths`. */
function statementFunctions(type: BundledEngineId): object {
  return { ...SQL_GRAMMAR[type], redaction: statementRedaction(type) };
}

/**
 * The census's own resolver of the functions a declaration names: per engine, each name mapped to the function Studio
 * exports, imported from its own module by the engine's census module (`namedFunctions`, tests/helpers/engine-census/).
 * It is written apart from the generator and the inventory, so a name is held to the function the connection form runs
 * by identity, and never by a function's `name`.
 *
 * A connection string name resolves to the export of the engine's own connection string module, `<ID>_URL_TLS`,
 * `<ID>_PASTE_READER` or `<ID>_SEED_CHECK`, imported from its provider module rather than from the registry index:
 * `CONNECTION_STRING_FUNCTIONS` binds each name to one of them, and the census holds each composed row's functions to
 * the export its declaration's name resolves to here.
 * A SQL grammar name resolves the same way, to the slot of the engine's own grammar row imported from its provider
 * module: every redaction reader and completion reader is private to its module too.
 */
/** The function `name` resolves to for `type` through the census's resolver, or undefined where it names none. */
function resolveNamed(type: DatabaseType, name: string): unknown {
  const table = censusOf(type).namedFunctions;
  return Object.hasOwn(table, name) ? table[name] : undefined;
}

/** Every function-shaped value under `value`, by its dotted path, a RegExp and an object already seen left unread. */
function functionPaths(value: unknown, at: string, seen = new Set<unknown>()): string[] {
  if (typeof value === "function") return [at];
  if (typeof value !== "object" || value === null || value instanceof RegExp || seen.has(value)) return [];
  seen.add(value);
  return Object.keys(value).flatMap((key) =>
    functionPaths((value as Record<string, unknown>)[key], at === "" ? key : `${at}.${key}`, seen),
  );
}

/** The slots of a connection form entry whose function the declaration names, as `functionPaths` spells them. */
function namedSlotPaths(d: BundledDeclaration): string[] {
  const { connection } = d;
  return [
    ...connection.fieldRules.filter((rule) => rule.check !== null).map((rule) => `fieldRules.${rule.field}.check`),
    ...(connection.hostHint === null ? [] : ["hostHint"]),
    ...(connection.hostIdentity === null ? [] : ["hostIdentity"]),
  ];
}

/** The slots of a connection string row whose function the declaration names, as `functionPaths` spells them. */
function connectionStringSlotPaths(d: BundledDeclaration): string[] {
  const { urlTls, paste, seedCheck } = d.connection.connectionString;
  return [
    ...(urlTls === null ? [] : ["readTls"]),
    ...(paste === null ? [] : ["paste.claims", "paste.names", "paste.parse"]),
    ...(seedCheck === null ? [] : ["validateSeed"]),
  ];
}

/** The connection string function names a declaration states. */
function connectionStringNames(d: BundledDeclaration): string[] {
  const { urlTls, paste, seedCheck } = d.connection.connectionString;
  return [
    ...(urlTls === null ? [] : [urlTls]),
    ...(paste === null || paste.reader === null ? [] : [paste.reader]),
    ...(seedCheck === null ? [] : [seedCheck]),
  ];
}

/**
 * The slots of a SQL grammar row and of its engine's statement redaction whose function the declaration names, as
 * `functionPaths` spells them over `statementFunctions`.
 */
function sqlTextSlotPaths(d: BundledDeclaration): string[] {
  const { redaction, completion } = d.sqlText;
  return [
    ...(redaction.kind === "command" ? ["redaction.read"] : []),
    ...(completion.formatSegment === null ? [] : ["completion.formatSegment"]),
    ...(completion.readQuotedQualifier === null ? [] : ["completion.readQuotedQualifier"]),
  ];
}

/** The SQL grammar function names a declaration states. */
function sqlTextNames(d: BundledDeclaration): string[] {
  const { redaction, completion } = d.sqlText;
  return [
    ...(redaction.kind === "command" ? [redaction.reader] : []),
    ...(completion.formatSegment === null ? [] : [completion.formatSegment]),
    ...(completion.readQuotedQualifier === null ? [] : [completion.readQuotedQualifier]),
  ];
}

/**
 * The SQL generator row of `type`'s legacy record, composed from its catalog entry by `sqlFormsOf`; undefined where the
 * engine writes the shared forms.
 */
function sqlGeneratorRow(type: DatabaseType): SqlEngineGenerators | undefined {
  const record = LEGACY_ENGINES.get(type);
  if (record === undefined) throw new Error(`${type}: the legacy adapter serves no record of it`);
  return sqlFormsOf(record);
}

/** The shipped engines that speak a statement language, each with the family its legacy register row names. */
const LANGUAGE_ENGINES: readonly (readonly [BundledEngineId, AgentStatementLanguageId])[] =
  SHIPPED_DATABASE_TYPES.flatMap((type) => {
    const family = statementLanguage[type];
    return family === null ? [] : [[type, family] as const];
  });

/**
 * Each engine's agent server overlay as its own module exports it, the module found by the agent leg's triad path
 * (`src/lib/agent/languages/<family>/engines/<type-id>.ts`, which tests/helpers/provider-layout.ts resolves and checks)
 * and imported by its absolute path, never through the registry the generator reads: every agent overlay slot the
 * census's slot table names is resolved on this overlay. Only the engines that speak a module language have one: an
 * engine whose declaration states its language as data keeps no agent leg.
 */
const MODULE_AGENT_OVERLAYS: ReadonlyMap<DatabaseType, unknown> = new Map(
  await Promise.all(
    LANGUAGE_ENGINES.flatMap(([type]) => {
      const leg = providerTriad(ROOT, type).agent;
      if (leg === null) return [];
      return [
        (async () =>
          [
            type,
            ((await import(leg.overlay)) as Record<string, unknown>)[`${type.toUpperCase()}_SERVER_OVERLAY`],
          ] as const)(),
      ];
    }),
  ),
);

/** The engine module's agent server overlay of `type`, which the census holds to be the registry's overlay. */
function moduleAgentOverlay(type: DatabaseType): object {
  const overlay = MODULE_AGENT_OVERLAYS.get(type);
  if (typeof overlay !== "object" || overlay === null) throw new Error(`${type}: no agent overlay module exports one`);
  return overlay;
}

/**
 * The row of `table` that `type`'s own engine module exports, on which the census resolves that table's slots; undefined
 * only for an SQL generator row the engine does not have and for the agent overlay of an engine that speaks no
 * statement language, since every shipped engine has a row of the other two tables.
 */
function moduleRow(table: SlotTable, type: BundledEngineId): object | undefined {
  const rows: Readonly<Record<SlotTable, () => object | undefined>> = {
    SQL_WRITING: () => SQL_WRITING[type],
    MIGRATION_DDL: () => MIGRATION_DDL[type],
    SQL_GENERATOR_FORMS: () => sqlGeneratorRow(type),
    AGENT_SERVER_OVERLAY: () => (MODULE_AGENT_OVERLAYS.has(type) ? moduleAgentOverlay(type) : undefined),
  };
  return rows[table]();
}

/** The kinds a bare type family may be, in the order of the schema's `typeFamilies`. */
const TYPE_FAMILY_KINDS = Object.keys(SCHEMA.$defs.typeFamilies?.properties ?? {}) as InferredKind[];

/**
 * The dotted path of every member the schema's `$defs/<name>` states as a function name, a member that refers to a
 * definition with members of its own followed into it, so the census finds every name a declaration states from the
 * schema itself.
 */
function schemaFunctionPaths(name: string, at = ""): string[] {
  const definition = SCHEMA.$defs[name] as SchemaMember | undefined;
  const members = Object.entries(definition?.properties ?? {}).flatMap(([member, schema]) => {
    const path = at === "" ? member : `${at}.${member}`;
    const refs = schemaRefs([schema, ...(schema.oneOf ?? [])]);
    // A member that names a function, alone or as one branch of a slot such as a migration DDL slot's.
    const slotRefs = refs.flatMap((ref) => schemaRefs((SCHEMA.$defs[ref] as SchemaMember | undefined)?.oneOf ?? []));
    if (refs.includes("functionName") || slotRefs.includes("functionName")) return [path];
    return refs.flatMap((ref) => schemaFunctionPaths(ref, path));
  });
  // A definition that is itself a union, such as migrationDdl or createTable, states its members in its branches, at
  // the definition's own path.
  const variants = schemaRefs(definition?.oneOf ?? []).flatMap((ref) => schemaFunctionPaths(ref, at));
  return [...members, ...variants];
}

/** The name of the definition each of these schemas refers to by its `$ref`, in order, a schema with none skipped. */
function schemaRefs(schemas: readonly SchemaMember[]): string[] {
  return schemas.flatMap((branch) => (branch.$ref === undefined ? [] : [branch.$ref.replace("#/$defs/", "")]));
}

/** A schema definition or a member of one, as far as `schemaFunctionPaths` and the census's claim walk read it. */
interface SchemaMember {
  readonly $ref?: string;
  readonly oneOf?: readonly SchemaMember[];
  readonly properties?: Readonly<Record<string, SchemaMember>>;
}

/** The function members of a declaration's `sqlWriting`, by their dotted paths, read off the schema. */
const SQL_WRITING_FUNCTION_PATHS = schemaFunctionPaths("sqlWriting");

/** The slot kind of Studio's SQL writing function table that binds the name a declaration states at each path. */
const SQL_WRITING_SLOT_KINDS: Readonly<Record<string, Exclude<keyof SqlWritingFunctions, "shared">>> = {
  escapeLiteral: "escapeLiterals",
  unescapeLiteral: "unescapeLiterals",
  quoteIdentifier: "quoteIdentifiers",
  placeholder: "placeholders",
  temporalLiteral: "temporalLiterals",
  insertDocuments: "insertDocuments",
  "inlineEdit.boundEdit": "boundEdits",
  "export.binaryLiteral": "binaryLiterals",
  "export.rewriteDeclared": "rewriteDeclareds",
  "export.declareFromSample": "declareFromSamples",
  "export.typedLiteral": "typedLiterals",
  "export.columnWriters": "columnWriters",
  "export.createTableKey.clause": "createTableKeyClauses",
};

/** The slot of the shared SQL writing vocabulary (`SHARED_SQL_WRITING_FUNCTIONS`) each path of `sqlWriting` names at. */
const SQL_WRITING_SHARED_SLOTS: Readonly<Record<string, SqlWritingSlot>> = {
  escapeLiteral: "escapeLiteral",
  unescapeLiteral: "unescapeLiteral",
  quoteIdentifier: "quoteIdentifier",
  placeholder: "placeholder",
  temporalLiteral: "temporalLiteral",
  insertDocuments: "insertDocuments",
  "inlineEdit.boundEdit": "boundEdit",
  "export.binaryLiteral": "binaryLiteral",
  "export.rewriteDeclared": "rewriteDeclared",
  "export.declareFromSample": "declareFromSample",
  "export.typedLiteral": "typedLiteral",
  "export.columnWriters": "columnWriters",
  "export.createTableKey.clause": "createTableKeyClause",
};

/**
 * The function Studio's SQL writing function table binds `name` to at the `sqlWriting` path `path`: the shared function
 * of that vocabulary name, which binds with no engine, else the engine's own function under its slot's own name.
 */
function sqlWritingBinding(type: DatabaseType, path: string, name: string): unknown {
  const slot = SQL_WRITING_SHARED_SLOTS[path];
  const kind = SQL_WRITING_SLOT_KINDS[path];
  if (slot === undefined || kind === undefined) return undefined;
  const shared = SQL_WRITING_FUNCTIONS.shared[slot] as Readonly<Record<string, unknown>>;
  if ((SHARED_SQL_WRITING_FUNCTIONS[slot] as readonly string[]).includes(name)) return shared[name];
  return SQL_WRITING_FUNCTIONS[kind][type]?.[name];
}

/** The function members of a declaration's `migrationDdl`, in either form, by their dotted paths, read off the schema. */
const MIGRATION_DDL_FUNCTION_PATHS = schemaFunctionPaths("migrationDdl");

/** The slot kind of Studio's migration DDL function table that binds the name a declaration states at each path. */
const MIGRATION_DDL_SLOT_KINDS: Readonly<Record<string, Exclude<keyof MigrationDdlFunctions, "shared">>> = {
  "createTable.primaryKey": "createTablePrimaryKeys",
  "createTable.foreignKey": "createTableForeignKeys",
  "createTable.createTableRefusal": "createTableRefusals",
  columnDef: "columnDefs",
  createIndex: "createIndexes",
  dropIndex: "dropIndexes",
  addForeignKey: "addForeignKeys",
  dropForeignKey: "dropForeignKeys",
  addColumn: "addColumns",
  dropColumn: "dropColumns",
  modifyColumn: "modifyColumns",
  dropTable: "dropTables",
};

/**
 * The function Studio's migration DDL function table binds `name` to at the `migrationDdl` path `path`: the shared
 * function of that vocabulary name at the path's slot, which binds with no engine, else the engine's own function under
 * its slot's own name.
 */
function migrationDdlBinding(type: DatabaseType, path: string, name: string): unknown {
  const slot = slotNameAt("MIGRATION_DDL", path) as MigrationDdlSlot | undefined;
  const kind = MIGRATION_DDL_SLOT_KINDS[path];
  if (slot === undefined || kind === undefined) return undefined;
  const shared = MIGRATION_DDL_FUNCTIONS.shared[slot] as Readonly<Record<string, unknown>>;
  if ((SHARED_MIGRATION_DDL_FUNCTIONS[slot] as readonly string[]).includes(name)) return shared[name];
  return MIGRATION_DDL_FUNCTIONS[kind][type]?.[name];
}

/** Every function name a declaration's `migrationDdl` states, with the dotted path it is stated at. */
function migrationDdlNames(d: BundledDeclaration): (readonly [path: string, name: string])[] {
  return MIGRATION_DDL_FUNCTION_PATHS.flatMap((path) => {
    const name = valueAt(d.migrationDdl, path);
    return typeof name === "string" ? [[path, name] as const] : [];
  });
}

/** The function members of a declaration's `sqlGenerators`, by their dotted paths, read off the schema. */
const SQL_GENERATORS_FUNCTION_PATHS = schemaFunctionPaths("sqlGenerators");

/** The slot kind of Studio's SQL generator function table that binds the name a declaration states at each path. */
const SQL_GENERATOR_SLOT_KINDS: Readonly<Record<string, keyof SqlGeneratorFunctions>> = {
  quote: "quotes",
  table: "tables",
  select: "selects",
  selectList: "selectLists",
};

/** Every function name a declaration's `sqlGenerators` states, with the dotted path it is stated at; none where null. */
function sqlGeneratorNames(d: BundledDeclaration): (readonly [path: string, name: string])[] {
  return SQL_GENERATORS_FUNCTION_PATHS.flatMap((path) => {
    const name = valueAt(d.sqlGenerators, path);
    return typeof name === "string" ? [[path, name] as const] : [];
  });
}

/** The function members of a declaration's `agent.overlay`, by their dotted paths, read off the schema. */
const AGENT_OVERLAY_FUNCTION_PATHS = schemaFunctionPaths("agentOverlay");

/** Every function name a declaration's `agent.overlay` states, with the dotted path it is stated at; none where null. */
function agentOverlayNames(d: BundledDeclaration): (readonly [path: string, name: string])[] {
  return AGENT_OVERLAY_FUNCTION_PATHS.flatMap((path) => {
    const name = valueAt(d.agent.overlay, path);
    return typeof name === "string" ? [[path, name] as const] : [];
  });
}

/**
 * The members of Studio's SQL server dialect, written here apart from the generator and typed so a member Studio adds
 * or removes fails to compile until the census lists it.
 */
const SQL_SERVER_DIALECT_MEMBERS: Readonly<Record<keyof SqlServerDialect, true>> = {
  catalogRead: true,
  planEstimate: true,
  profileComposition: true,
  statistics: true,
  catalogCapture: true,
};

/**
 * The data members of a server dialect in the declaration's form, written here from Studio's overlay types rather than
 * from the generator: each member null where the dialect says `"unsupported"`, the command flag as `=== true`, each
 * type pattern by its source and flags, a probe or note the reading leaves out null, the capture's kinds in order and
 * its kind words as the record's entries in key order. The functions are left out: the slot tests hold them.
 */
function dialectData(dialect: AgentEngineServerDialect): unknown {
  const { catalogRead, planEstimate, profileComposition, statistics, catalogCapture } = dialect;
  const pattern = (value: RegExp) => ({ source: value.source, flags: value.flags });
  return {
    catalogRead: catalogRead === "unsupported" ? null : { commandShaped: catalogRead.commandShaped === true },
    planEstimate: planEstimate === "unsupported" ? null : { ...planEstimate },
    profileComposition:
      profileComposition === "unsupported"
        ? null
        : {
            incomparableType: pattern(profileComposition.incomparableType),
            uncountableType:
              profileComposition.uncountableType === undefined ? null : pattern(profileComposition.uncountableType),
          },
    statistics:
      statistics === "unsupported" ? null : { probe: statistics.probe, limitNote: statistics.limitNote ?? null },
    catalogCapture:
      catalogCapture === "unsupported"
        ? null
        : {
            kinds: [...catalogCapture.kinds],
            kindWords: Object.entries(catalogCapture.kindWords).map(([word, kind]) => ({ word, kind })),
          },
  };
}

/** The data members a declaration's SQL dialect states, in the form `dialectData` writes, its function names left out. */
function declaredDialectData(dialect: NonNullable<SqlDialect>): unknown {
  const { catalogRead, planEstimate, profileComposition, statistics, catalogCapture } = dialect;
  return {
    catalogRead: catalogRead === null ? null : { commandShaped: catalogRead.commandShaped },
    planEstimate,
    profileComposition:
      profileComposition === null
        ? null
        : {
            incomparableType: profileComposition.incomparableType,
            uncountableType: profileComposition.uncountableType,
          },
    statistics: statistics === null ? null : { probe: statistics.probe, limitNote: statistics.limitNote },
    catalogCapture:
      catalogCapture === null ? null : { kinds: catalogCapture.kinds, kindWords: catalogCapture.kindWords },
  };
}

/** The client view of a declared SQL dialect: each member the client asks about supported exactly where it is stated. */
function clientViewOf(dialect: NonNullable<SqlDialect>): unknown {
  const supported = (member: unknown) => (member === null ? "unsupported" : "supported");
  return {
    catalogRead: supported(dialect.catalogRead),
    planEstimate: supported(dialect.planEstimate),
    catalogCapture: supported(dialect.catalogCapture),
  };
}

/** The section of a declaration that states the function names of each table's slots, at the slot's path. */
const SLOT_SECTION: Readonly<Record<SlotTable, (d: BundledDeclaration) => unknown>> = {
  SQL_WRITING: (d) => d.sqlWriting,
  MIGRATION_DDL: (d) => d.migrationDdl,
  SQL_GENERATOR_FORMS: (d) => d.sqlGenerators,
  AGENT_SERVER_OVERLAY: (d) => d.agent.overlay,
};

/** The dotted paths of the slots of `table` in the census's slot table. */
function tablePaths(table: SlotTable): string[] {
  return Object.values(DECLARED_SLOTS)
    .filter((slot) => slot.table === table)
    .map(({ path }) => path);
}

/** Every function name a declaration's `sqlWriting` states, with the dotted path it is stated at. */
function sqlWritingNames(d: BundledDeclaration): (readonly [path: string, name: string])[] {
  return SQL_WRITING_FUNCTION_PATHS.flatMap((path) => {
    const name = valueAt(d.sqlWriting, path);
    return typeof name === "string" ? [[path, name] as const] : [];
  });
}

/**
 * The grammar facts a declaration states for `grammar`, written here from the readers and the SDK's SqlGrammar doc
 * comments rather than from the generator: a fact the grammar leaves out at the reading its readers give that absence
 * (false for a form a reader tests with `=== true` or truthiness, true for `dollarTags`, which a reader tests with
 * `=== false`, an empty list where a reader reads `?? []`, `postgresql` for the formatter, two empty word lists for
 * completion), the two backslash overrides and the session keys null where they are left out, since each has a reading
 * no value of its type gives, and each trailing limit clause by its source and flags.
 */
function declaredGrammar(grammar: SqlGrammar): GrammarFacts {
  return {
    hash: grammar.hash,
    bracket: grammar.bracket,
    blockComment: grammar.blockComment,
    alternateQuoting: grammar.alternateQuoting,
    doubleSlashComment: grammar.doubleSlashComment,
    backslashAlwaysEscapes: grammar.backslashAlwaysEscapes,
    tripleQuotedStrings: grammar.tripleQuotedStrings === true,
    backtickBackslashEscapes: grammar.backtickBackslashEscapes === true,
    dollarTags: grammar.dollarTags !== false,
    doubleQuoteBackslashEscapes: grammar.doubleQuoteBackslashEscapes ?? null,
    singleQuoteBackslashEscapes: grammar.singleQuoteBackslashEscapes ?? null,
    rawStrings: grammar.rawStrings === true,
    hintsAreCode: grammar.hintsAreCode === true,
    lineCommentBackslashContinues: grammar.lineCommentBackslashContinues === true,
    lineCommentEndsAtCarriageReturn: grammar.lineCommentEndsAtCarriageReturn === true,
    script: {
      blocks: grammar.script.blocks,
      separatorLine: grammar.script.separatorLine,
      unit: grammar.script.unit,
      terminatedStatements: [...(grammar.script.terminatedStatements ?? [])],
    },
    trailingLimitClauses: grammar.trailingLimitClauses.map((pattern) => ({
      source: pattern.source,
      flags: pattern.flags as "i" | "iu",
    })),
    nonNumericRowBounds: [...(grammar.nonNumericRowBounds ?? [])],
    confirmForms: (grammar.confirmForms ?? []).map((form) => form.slice()),
    confirmCodeForms: (grammar.confirmCodeForms ?? []).map((form) => (Array.isArray(form) ? form.slice() : form)),
    confirmFormsWhen: (grammar.confirmFormsWhen ?? []).map(({ form, when }) => ({ form: form.slice(), when })),
    confirmExemptForms: (grammar.confirmExemptForms ?? []).map((form) => form.slice()),
    formatterLanguage: grammar.formatterLanguage ?? "postgresql",
    completionWords: {
      keywords: [...(grammar.completionWords?.keywords ?? [])],
      functions: [...(grammar.completionWords?.functions ?? [])],
    },
    confirmConfigKeys: grammar.confirmConfigKeys === undefined ? null : [...grammar.confirmConfigKeys],
    explainExecutesWithAnalyze: grammar.explainExecutesWithAnalyze === true,
  };
}

/**
 * A grammar read from a declaration, as a host that admits it would build one: each trailing limit clause compiled from
 * its source and flags, and each fact stated as null, and the formatter language stated as `postgresql`, left out, so
 * its readers take the reading of its absence.
 */
function grammarFromDeclaration(d: BundledDeclaration): SqlGrammar {
  const {
    doubleQuoteBackslashEscapes,
    singleQuoteBackslashEscapes,
    confirmConfigKeys,
    formatterLanguage,
    trailingLimitClauses,
    ...facts
  } = d.sqlText.grammar;
  return {
    ...facts,
    trailingLimitClauses: trailingLimitClauses.map(({ source, flags }) => new RegExp(source, flags)),
    ...(doubleQuoteBackslashEscapes === null ? {} : { doubleQuoteBackslashEscapes }),
    ...(singleQuoteBackslashEscapes === null ? {} : { singleQuoteBackslashEscapes }),
    ...(confirmConfigKeys === null ? {} : { confirmConfigKeys }),
    ...(formatterLanguage === "postgresql" ? {} : { formatterLanguage }),
  };
}

/** A statement naming a confirmation code form, written out. */
function codeFormStatement(form: NonNullable<SqlGrammar["confirmCodeForms"]>[number]): string {
  if (Array.isArray(form)) return `SELECT ${form.join(" ")}`;
  if ("prefix" in form) return `SELECT ${form.prefix}X(1)`;
  if ("wordThenLiteral" in form) return `SELECT TRANSFORM (a) ${form.wordThenLiteral} 'cat' FROM t`;
  if ("wordThenBody" in form) return `${form.wordThenBody} $$ SELECT 1 $$`;
  if ("quotedCall" in form) return `SELECT \`${form.quotedCall}\`('a'), "${form.quotedCall}"('a')`;
  if ("computedCall" in form) return `SELECT ${form.computedCall}('f')(1)`;
  return "SELECT $t$x$t$, $$y$$";
}

/**
 * The statements the behavioural read-back runs under both grammars: the golden span statements, one statement naming
 * each fact whose absent reading a declaration writes, and every form a shipped grammar declares, written out.
 */
function censusCorpus(): string[] {
  const forms = SHIPPED_DATABASE_TYPES.flatMap((type) => {
    const { grammar } = SQL_GRAMMAR[type];
    return [
      ...(grammar.confirmForms ?? []).map((form) => form.join(" ")),
      ...(grammar.confirmExemptForms ?? []).map((form) => `${form.join(" ")} x = 1`),
      ...(grammar.confirmFormsWhen ?? []).map(({ form, when }) => `${form.join(" ")} s ${when} = 'x'`),
      ...(grammar.confirmCodeForms ?? []).map(codeFormStatement),
      ...(grammar.confirmConfigKeys ?? []).map((key) => `SET ${key}x = 1`),
    ];
  });
  return [
    ...SPAN_STATEMENTS,
    "SELECT $t$x; DELETE FROM t; $t$",
    "SELECT 'a\\' FROM \".x\" --'",
    'SELECT "a\\"; DELETE FROM t --"',
    "SELECT `a\\` WHERE x = '`; DELETE FROM t --'",
    "SELECT r'C:\\'; DROP TABLE t; --'",
    "SELECT '''a'b'''; DELETE FROM t; --'",
    "/* a /*+ b */ DELETE FROM t; -- */",
    "WITH c AS (SELECT 1 -- note \\\n) SELECT 1 --\n) DELETE FROM u",
    "WITH c AS (SELECT 1) -- note\rINSERT INTO u\nSELECT 1",
    "RESET",
    "RESET spark.sql.defaultCatalog",
    "SET spark.sql.defaultCatalog = x",
    "EXPLAIN ANALYZE DELETE FROM t",
    "ALTER SESSION SET x = 1",
    "MERGE INTO t USING s ON t.a = s.a WHEN MATCHED THEN DELETE; SELECT 1",
    ...forms,
  ];
}

/** The span walk from 0: a span is `[kind, start, end]`, and where none starts the walk steps one character. */
function spanWalk(sql: string, grammar: SqlGrammar): [string, number, number][] {
  const spans: [string, number, number][] = [];
  let index = 0;
  while (index < sql.length) {
    const span = readSqlSpan(sql, index, grammar);
    if (span === null) {
      index += 1;
      continue;
    }
    spans.push([span.kind, index, span.end]);
    index = span.end;
  }
  return spans;
}

/** What Studio's SQL readers answer of `sql` under `grammar`, one reading per reader. */
function readings(sql: string, grammar: SqlGrammar): unknown {
  return {
    spans: spanWalk(sql, grammar),
    units: splitExecutionUnits(sql, grammar),
    operative: readOperativeKeyword(sql, grammar),
    unterminated: hasUnterminatedSpan(sql, grammar),
    writes: writesUnderGrammar(sql, grammar),
  };
}

/** The schema's generic fence tags: the tags of a language several engines speak, which name no engine. */
const GENERIC_FENCE_TAGS: readonly string[] = (SCHEMA.$defs.genericFenceTag?.enum ?? []).map(String);

/** Whether `name` is a dialect `QUERY_DIALECTS` holds a row for, read as an own key. */
function isQueryDialect(name: string): name is BundledQueryDialect {
  return Object.hasOwn(QUERY_DIALECTS, name);
}

/** The tab type's row of `DIALECT_EDITORS`, read as an own key; undefined where the record holds none. */
function dialectEditorOf(tabType: string): DialectEditor | undefined {
  return Object.hasOwn(DIALECT_EDITORS, tabType) ? DIALECT_EDITORS[tabType as BundledTabType] : undefined;
}

/**
 * The dialect table the declarations state, built here from them: each dialect's row read from the first declaration
 * that names it, its tab named by the dialect, and every member as written, a history mask null where it has none and
 * request templates null where it states none. A second declaration of one dialect must state the same row, or the
 * table is refused by name.
 */
function derivedDialects(): Readonly<Record<QueryDialect, DialectSpec>> {
  const table: Partial<Record<QueryDialect, DialectSpec>> = {};
  for (const type of SHIPPED_DATABASE_TYPES) {
    const row = declared(type).editor.dialect;
    if (row === null) continue;
    const name = row.name;
    if (!isQueryDialect(name)) throw new Error(`${type}: the ${name} dialect has no QUERY_DIALECTS row`);
    const spec: DialectSpec = {
      tabType: name,
      offersColumnProfiling: row.offersColumnProfiling,
      offersCodeGeneration: row.offersCodeGeneration,
      offersCountQuery: row.offersCountQuery,
      offersSqlExport: row.offersSqlExport,
      historyMask: row.historyMask === null ? null : { credentialFlags: [...row.historyMask.credentialFlags] },
      generators: row.generators,
    };
    const earlier = table[name];
    if (earlier !== undefined && !sameValue(earlier, spec)) {
      throw new Error(`${type}: the ${name} dialect's row differs from an earlier declaration's`);
    }
    table[name] = spec;
  }
  return table as Record<QueryDialect, DialectSpec>;
}

/**
 * The tab type a dialect-less engine's tabs open under, keyed by its query language (docs/providers/CONTRACT.md,
 * clause S-23), written here from the contract rather than read from `resolveTabType`, so the census holds that ladder
 * to it.
 */
const LANGUAGE_TAB_TYPES: Readonly<Record<ProviderCapabilities["queryLanguage"], QueryTab["type"]>> = {
  sql: "sql",
  json: "mongodb",
  promql: "promql",
  cypher: "cypher",
  influxql: "influxql",
};

/** The tab type a declaration's engine opens its tabs under: its dialect's name, or its query language's tab type. */
function declaredTabType(d: BundledDeclaration): QueryTab["type"] {
  const dialect = d.editor.dialect;
  if (dialect !== null) {
    if (!isQueryDialect(dialect.name))
      throw new Error(`${d.id}: the ${dialect.name} dialect has no QUERY_DIALECTS row`);
    return dialect.name;
  }
  const language = d.editor.language.queryLanguage;
  if (!isQueryLanguage(language)) throw new Error(`${d.id}: the query language ${language} has no tab type`);
  return LANGUAGE_TAB_TYPES[language];
}

/** Whether `language` is a query language `LANGUAGE_TAB_TYPES` holds a tab type for, read as an own key. */
function isQueryLanguage(language: string): language is ProviderCapabilities["queryLanguage"] {
  return Object.hasOwn(LANGUAGE_TAB_TYPES, language);
}

/**
 * The editor language facts the declarations state, one entry per Monaco language and one per tab type: two
 * declarations stating one language with a different accent or console, or one tab type in a different language, are a
 * thrown error naming both engines.
 */
function derivedEditorLanguages(): {
  languages: Record<string, { accent: string; console: boolean; engine: DatabaseType }>;
  tabTypes: Record<string, { monacoId: string; engine: DatabaseType }>;
} {
  const languages: Record<string, { accent: string; console: boolean; engine: DatabaseType }> = {};
  const tabTypes: Record<string, { monacoId: string; engine: DatabaseType }> = {};
  for (const type of SHIPPED_DATABASE_TYPES) {
    const d = declared(type);
    const { monacoId, accent, console } = d.editor.language;
    const language = languages[monacoId];
    if (language !== undefined && (language.accent !== accent || language.console !== console)) {
      throw new Error(`${type} states the ${monacoId} editor language unlike ${language.engine}`);
    }
    languages[monacoId] ??= { accent, console, engine: type };
    const tabType = declaredTabType(d);
    const editor = tabTypes[tabType];
    if (editor !== undefined && editor.monacoId !== monacoId) {
      throw new Error(`${type} states the ${tabType} tab type's language unlike ${editor.engine}`);
    }
    tabTypes[tabType] ??= { monacoId, engine: type };
  }
  return { languages, tabTypes };
}

describe("the committed declarations", () => {
  test("the directory holds exactly one declaration per shipped type-id", () => {
    expect(declarationDirectoryProblems(readdirSync(DIRECTORY), SHIPPED_DATABASE_TYPES)).toEqual([]);
    expect(readdirSync(DIRECTORY).length).toBe(SHIPPED_DATABASE_TYPES.length);
  });

  test("a stray file and a missing one each fail by name", () => {
    // The missing one is the first shipped type-id, read at run time.
    const missing = SHIPPED_DATABASE_TYPES[0];
    if (missing === undefined) throw new Error("no type-id is shipped");
    const entries = [...SHIPPED_DATABASE_TYPES.filter((type) => type !== missing).map((type) => `${type}.json`)];

    expect(declarationDirectoryProblems([...entries, "acmedb.json", "notes.txt"], SHIPPED_DATABASE_TYPES)).toEqual([
      `${missing}.json is missing`,
      "acmedb.json declares no shipped type-id",
      "notes.txt is not a declaration",
    ]);
  });

  test("each declaration is what the generator builds from its authored members and Studio's tables", async () => {
    const capabilities = await readEngineCapabilities();
    const stale = SHIPPED_DATABASE_TYPES.filter(
      (type) =>
        readFileSync(path.join(DIRECTORY, `${type}.json`), "utf8") !==
        renderEngineDeclaration(buildEngineDeclaration(type, capabilities[type], authored(type))),
    ).map((type) => `${ENGINE_DECLARATIONS_DIRECTORY}/${type}.json differs: run bun run engines:generate`);

    expect(stale).toEqual([]);
  });

  test("the authored members are the catalog's, the data-only connection members and connection claims, the facets' monitoring, maintenance, maintenance specs and agent readings, the agent's statement language and overlay, the statement language data, the connection form's, the connection string's, the editor's commit keyword, consent deadline, fence aliases, dialect and language, the SQL text's members, the SQL writing, migration DDL and SQL generator segments, and the policy, MCP and safeguards segments", () => {
    expect([...AUTHORED_MEMBERS]).toEqual([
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
    ]);
    // LibreDB, the one legacy declaration left since PostgreSQL's and DuckDB's moves into their packages (#3177).
    const subject = declared("libredb");
    expect(authored("libredb")).toEqual({
      id: "libredb",
      displayName: subject.displayName,
      location: subject.location,
      connection: {
        fields: subject.connection.fields,
        declaredFields: subject.connection.declaredFields,
        defaults: subject.connection.defaults,
        seedOnly: subject.connection.seedOnly,
        refused: subject.connection.refused,
        connectionString: subject.connection.connectionString,
        tls: subject.connection.tls,
        readsTrustMaterial: subject.connection.readsTrustMaterial,
        sshTunnel: subject.connection.sshTunnel,
        hostPathFields: subject.connection.hostPathFields,
        opensLocalFile: subject.connection.opensLocalFile,
        serverLevelWithoutDatabase: subject.connection.serverLevelWithoutDatabase,
        agentCredential: subject.connection.agentCredential,
        dialog: subject.connection.dialog,
        hostUriSchemes: subject.connection.hostUriSchemes,
        credentialWarnings: subject.connection.credentialWarnings,
        fieldRules: subject.connection.fieldRules,
        hostHint: subject.connection.hostHint,
        hostIdentity: subject.connection.hostIdentity,
        import: subject.connection.import,
        connectBudgetMs: subject.connection.connectBudgetMs,
      },
      facets: subject.facets,
      agent: subject.agent,
      statementLanguageData: subject.statementLanguageData,
      editor: {
        commitKeyword: subject.editor.commitKeyword,
        consentDeadline: subject.editor.consentDeadline,
        fenceAliases: subject.editor.fenceAliases,
        dialect: subject.editor.dialect,
        language: subject.editor.language,
      },
      sqlText: {
        readsSqlText: subject.sqlText.readsSqlText,
        grammar: subject.sqlText.grammar,
        redaction: subject.sqlText.redaction,
        updateTarget: subject.sqlText.updateTarget,
        completion: subject.sqlText.completion,
      },
      sqlWriting: subject.sqlWriting,
      migrationDdl: subject.migrationDdl,
      sqlGenerators: subject.sqlGenerators,
      policy: {
        writeReach: subject.policy.writeReach,
        readsFileAccessPosture: subject.policy.readsFileAccessPosture,
        deniedFileAccessRefusal: subject.policy.deniedFileAccessRefusal,
        singleWriterFile: subject.policy.singleWriterFile,
        readRootsRequired: subject.policy.readRootsRequired,
        agentCredentialForm: subject.policy.agentCredentialForm,
        maskingExemptColumns: subject.policy.maskingExemptColumns,
      },
      mcp: subject.mcp,
      safeguards: subject.safeguards,
    });
    // The policy and MCP segments are claims an engine requests, authored with the safeguards, the evidence its write
    // reach request summarizes; every gate reads Studio's grant of each claim, never the request.
    expect(authored("libredb").safeguards).toEqual(declared("libredb").safeguards);
    const credentialed = admittedManifest(PLANTED, (engine) => {
      engine.connection = { ...engine.connection, agentCredential: { form: "pair", supersededBy: [] } };
      engine.mcp = { ...engine.mcp, agentCredentialRequired: true };
    }).engines[0] as BundledDeclaration;
    expect(authoredMembersOf(credentialed, `${PLANTED}.json`).mcp.agentCredentialRequired).toBe(true);
    // The connection claims are requests an engine states in its declaration: every connection gate reads Studio's
    // grant of each, never the request.
    // PostgreSQL's declaration, whose tunnel offer, server level and pair credential these lines read, left core with
    // its move into its provider package (#3177); the embedded store's and a planted declaration's are read instead.
    expect(declared("libredb").connection.sshTunnel.offered).toBe(false);
    expect(authored("libredb").connection.sshTunnel).toEqual(declared("libredb").connection.sshTunnel);
    expect(authored("libredb").connection.serverLevelWithoutDatabase).toBe(false);
    expect(plantedAuthored().connection.opensLocalFile).toBe(true);
    expect(plantedHostAuthored().connection.hostPathFields).toEqual([...PLANTED_HOST_PATH_FIELDS]);
    expect(authoredMembersOf(credentialed, `${PLANTED}.json`).connection.agentCredential).toEqual({
      form: "pair",
      supersededBy: [],
    });
    expect(authored("libredb").connection.agentCredential).toBeNull();
    // The facets are authored whole: the monitoring panels, the maintenance operations and their specs, and the agent
    // readings, a request agent mode reads only as Studio's grant of it. The agent's statement language is a request
    // too, and so is its overlay's claim that its catalog read is a command, read with the whole overlay, which the
    // declaration generator writes from Studio's agent overlay registry.
    const facetMembers = ["monitoring", "maintenance", "maintenanceSpecs", "agentReadings"];
    expect(differing((type, declaration) => sameValue(authored(type).facets, declaration.facets))).toEqual([]);
    expect(differing((type) => sameList(Object.keys(authored(type).facets), facetMembers))).toEqual([]);
    expect(
      differing((type, declaration) =>
        sameValue(authored(type).agent, {
          statementLanguage: declaration.agent.statementLanguage,
          overlay: declaration.agent.overlay,
        }),
      ),
    ).toEqual([]);
    // Vacuity: some engine requests a statement language, so the agent census reads a request.
    expect(SHIPPED_DATABASE_TYPES.some((type) => authored(type).agent.statementLanguage !== null)).toBe(true);
    expect(plantedHostAuthored().facets.agentReadings).toEqual([]);
    // The SQL writing segment holds no claim, so the whole segment is authored.
    expect(authored("libredb").sqlWriting).toEqual(declared("libredb").sqlWriting);
    // The redaction is a claim, authored as the engine's request: only Studio's grant of it reaches the query event log.
    expect(Object.keys(authored("libredb").sqlText)).toEqual([
      "readsSqlText",
      "grammar",
      "redaction",
      "updateTarget",
      "completion",
    ]);
    // No committed declaration names a completion reader since PostgreSQL's moved into its provider package (#3177).
    expect(authored("libredb").sqlText.redaction).toEqual(declared("libredb").sqlText.redaction);
    expect(authored("libredb").sqlText.completion).toEqual({ formatSegment: null, readQuotedQualifier: null });
    // Every engine's host URI schemes are authored as they are declared. Databend was the last legacy engine that
    // declared one, so the list is empty on every declaration until another engine names a scheme.
    expect(
      differing((type, declaration) =>
        sameValue(authored(type).connection.hostUriSchemes, declaration.connection.hostUriSchemes),
      ),
    ).toEqual([]);
    expect(authored("libredb").connection.defaults).toEqual(declared("libredb").connection.defaults);
    expect(authored("libredb").location).toBe("embedded");
    expect(authored("libredb").connection.connectBudgetMs).toBeNull();
    expect(plantedHostAuthored().connection.seedOnly).toEqual(plantedHostDeclaration().connection.seedOnly);
    expect(plantedHostAuthored().connection.seedOnly?.fields).toEqual([...PLANTED_HOST_PATH_FIELDS]);
    // Every engine's refused list is authored as it is declared; vacuity: some engine refuses a field.
    expect(
      differing((type, declaration) => sameValue(authored(type).connection.refused, declaration.connection.refused)),
    ).toEqual([]);
    // No legacy engine refuses a field since the search engines' move took the last; the equality above holds every engine to its declaration.
    // Every engine's credential warnings are authored as they are declared; vacuity: some engine declares one.
    expect(
      differing((type, declaration) =>
        sameValue(authored(type).connection.credentialWarnings, declaration.connection.credentialWarnings),
      ),
    ).toEqual([]);
    // The authored connection string of an engine whose dialog offers a URI left: MongoDB's move took the last legacy one.
    // Db2's, the last that read trust material, left with its move, and PostgreSQL's, the last that named a URL TLS
    // reader, with its own (#3177).
    for (const id of legacyEngineIds()) {
      expect({ id, commitKeyword: authored(id).editor.commitKeyword }).toEqual({
        id,
        commitKeyword: censusOf(id).commitKeyword,
      });
    }
    expect(plantedAuthored().editor.consentDeadline).toEqual(PLANTED_CONSENT_DEADLINE);
    expect(authored("libredb").editor.fenceAliases).toEqual(declared("libredb").editor.fenceAliases);
    // A dialect is authored as it is declared, its history mask with it, on a planted declaration stating one.
    expect(authoredMembersOf(plantedMaskedDeclaration(), `${PLANTED}.json`).editor.dialect).toEqual(
      PLANTED_MASKED_DIALECT,
    );
    const consoleLanguage = {
      queryLanguage: "json" as const,
      monacoId: `${PLANTED}console`,
      accent: "border-hue-teal/40",
      console: true,
    };
    expect(plantedAuthored(consoleLanguage).editor.language).toEqual(consoleLanguage);
  });

  test("a declaration's authored members are its committed file's, and every other member is the tables'", () => {
    // A hand edit of an authored member is kept and a hand edit of a generated one is rewritten from the tables.
    const committed = declared("libredb");
    const refused = [...committed.connection.refused, { field: "schema" as const, refusal: "Edited by hand." }];
    const connection = {
      ...committed.connection,
      refused,
      readsTrustMaterial: true,
      connectionString: {
        ...committed.connection.connectionString,
        // No paste is edited: Studio holds no paste reader since PostgreSQL's, the last, moved into its provider
        // package (#3177), so a named one is refused when the declaration is built.
        dialogOffersUri: true,
      },
      connectBudgetMs: 90_000,
      defaults: { port: 6543 },
      tls: { modes: [] },
      dialog: { ...committed.connection.dialog, labels: [{ field: "host" as const, text: "Edited by hand" }] },
      hostUriSchemes: ["https" as const],
      fieldRules: [{ field: "user" as const, required: "Edited by hand.", format: null, charRange: null, check: null }],
      hostHint: "hostHint",
      hostIdentity: "hostIdentity",
      import: { label: "Edited by hand", importer: "importer" },
      // The connection claims are authored: a request edited by hand is kept, whatever Studio's records say, and only
      // Studio's grant of it reaches a gate.
      sshTunnel: { offered: false as const, refusal: "Edited by hand." },
      hostPathFields: ["clientCertificatePath" as const],
      opensLocalFile: true,
      serverLevelWithoutDatabase: false,
      agentCredential: null,
    };
    const editor = {
      ...committed.editor,
      commitKeyword: "APPLY",
      consentDeadline: { chip: "Edited by hand", sentence: "Edited by hand." },
      fenceAliases: ["pgedited"],
      language: { ...committed.editor.language, accent: "border-hue-orange/40" },
    };
    const sqlText = {
      ...committed.sqlText,
      grammar: { ...committed.sqlText.grammar, nonNumericRowBounds: ["ALL", "NONE"] },
      updateTarget: { ...committed.sqlText.updateTarget, extraQueryOpeners: ["RETURNING"] },
    };
    const sqlWriting = {
      ...committed.sqlWriting,
      export: { ...committed.sqlWriting.export, ddlTypes: { ...committed.sqlWriting.export.ddlTypes, text: "CLOB" } },
    };
    // The policy, MCP and safeguards segments are authored: a request edited by hand is kept, whatever Studio's records
    // and the provider's capabilities say, and only Studio's grant of it reaches a gate.
    const absent = { reach: "absent" as const, proof: null };
    const policy = { ...committed.policy, writeReach: "none" as const, readRootsRequired: true };
    const mcp = { ...committed.mcp, statementRead: false };
    const safeguards = {
      ...committed.safeguards,
      writePaths: { editor: absent, objectEdit: absent, maintenance: absent, transaction: absent },
    };
    // The facets are authored whole, and the agent's statement language too: an edit by hand is kept, whatever the
    // facet row and the provider's capabilities say, and the rest of the agent segment is rewritten from Studio's tables.
    const facets = {
      ...committed.facets,
      monitoring: { ...committed.facets.monitoring, performance: "not-offered" as const },
      maintenance: committed.facets.maintenance.filter((operation) => operation !== "kill"),
      maintenanceSpecs: committed.facets.maintenanceSpecs.filter(({ operation }) => operation !== "kill"),
      agentReadings: ["health" as const],
    };
    const agent = { ...committed.agent, statementLanguage: "kubectl" as const };
    const edited = {
      ...committed,
      displayName: "Edited by hand",
      location: "embedded",
      connection,
      facets,
      agent: { ...agent, overlay: null },
      editor: { ...editor, explainFormat: null },
      sqlText: { ...sqlText, redaction: { kind: "none" } },
      sqlWriting,
      policy,
      mcp,
      safeguards,
    };
    const built = buildEngineDeclaration("libredb", CAPABILITIES.libredb, authoredMembersOf(edited, "libredb.json"));

    // The SQL text's authored members are kept, its redaction, a claim requested, included; the SQL writing segment and
    // the policy, MCP and safeguards segments are kept as edited.
    expect(built).toEqual({
      ...committed,
      displayName: "Edited by hand",
      location: "embedded",
      connection,
      facets,
      agent,
      editor,
      sqlText: { ...sqlText, redaction: { kind: "none" } },
      sqlWriting,
      policy,
      mcp,
      safeguards,
    });
    // The editor's authored members come from the declaration alone: the generator reads no execution UI, fence, dialect
    // or editor language table, so a dialect row or an accent edited by hand is kept.
    // Held for every shipped engine whose declaration states a dialect, as the builder reads Studio's tables by type.
    const dialected = SHIPPED_DATABASE_TYPES.filter((type) => declared(type).editor.dialect !== null);
    expect(dialected.length).toBeGreaterThan(0);
    for (const type of dialected) {
      const committedDialect = declared(type).editor.dialect as NonNullable<BundledDeclaration["editor"]["dialect"]>;
      const flipped = { ...committedDialect, offersCountQuery: !committedDialect.offersCountQuery };
      const counting = { ...declared(type), editor: { ...declared(type).editor, dialect: flipped } };
      expect({
        type,
        dialect: buildEngineDeclaration(type, CAPABILITIES[type], authoredMembersOf(counting, `${type}.json`)).editor
          .dialect,
      }).toEqual({ type, dialect: flipped });
    }
    expect(built.connection.sshTunnel).toEqual({ offered: false, refusal: "Edited by hand." });
    expect(built.editor.explainFormat).toEqual(committed.editor.explainFormat);
    expect(() =>
      buildEngineDeclaration("libredb", CAPABILITIES.libredb, { ...authored("libredb"), id: "mysql" }),
    ).toThrow('libredb: the authored members given name the engine id "mysql"');
  });

  test("the declaration generator refuses, by engine and pointer, a declaration stating an explain format, query dialect, query language, Monaco language or formatter language Studio does not hold", () => {
    // The capabilities as the generator reads them, the JSON line the capability child writes, so a provider stating a
    // name outside core's unions reaches the check as it would from that child.
    const read = (capabilities: ProviderCapabilities, change: Record<string, unknown>): ProviderCapabilities =>
      JSON.parse(JSON.stringify({ ...capabilities, ...change }));
    const libredbDecl = authored("libredb");
    // A dialect Studio does not hold, stated by every shipped engine whose declaration states a dialect.
    const dialected = SHIPPED_DATABASE_TYPES.filter((type) => declared(type).editor.dialect !== null);
    expect(dialected.length).toBeGreaterThan(0);
    const cases: [BundledEngineId, ProviderCapabilities, AuthoredMembers, string][] = [
      // The embedded store's capabilities read as supporting explain, so the format is the one name refused: PostgreSQL's,
      // which supported it, moved into its provider package (#3177).
      [
        "libredb",
        read(CAPABILITIES.libredb, { supportsExplain: true, explainFormat: "example-plan" }),
        libredbDecl,
        "/editor/explainFormat",
      ],
      ...dialected.map((type): [BundledEngineId, ProviderCapabilities, AuthoredMembers, string] => {
        const members = authored(type);
        const dialect = members.editor.dialect as NonNullable<BundledDeclaration["editor"]["dialect"]>;
        return [
          type,
          read(CAPABILITIES[type], { queryDialect: "exampledialect" }),
          { ...members, editor: { ...members.editor, dialect: { ...dialect, name: "exampledialect" } } },
          "/editor/dialect/name",
        ];
      }),
      [
        "libredb",
        read(CAPABILITIES.libredb, { queryLanguage: "exampleql" }),
        {
          ...libredbDecl,
          editor: { ...libredbDecl.editor, language: { ...libredbDecl.editor.language, queryLanguage: "exampleql" } },
        },
        "/editor/language/queryLanguage",
      ],
      [
        "libredb",
        CAPABILITIES.libredb,
        {
          ...libredbDecl,
          editor: { ...libredbDecl.editor, language: { ...libredbDecl.editor.language, monacoId: "example-editor" } },
        },
        "/editor/language/monacoId",
      ],
      [
        "libredb",
        CAPABILITIES.libredb,
        {
          ...libredbDecl,
          sqlText: {
            ...libredbDecl.sqlText,
            grammar: { ...libredbDecl.sqlText.grammar, formatterLanguage: "exampleformat" },
          },
        },
        "/sqlText/grammar/formatterLanguage",
      ],
    ];
    for (const [type, capabilities, members, pointer] of cases) {
      expect(() => buildEngineDeclaration(type, capabilities, members)).toThrow(
        `${type}: the declaration states a name Studio does not hold at ${pointer}`,
      );
    }
    const both = {
      ...libredbDecl,
      editor: { ...libredbDecl.editor, language: { ...libredbDecl.editor.language, monacoId: "example-editor" } },
      sqlText: {
        ...libredbDecl.sqlText,
        grammar: { ...libredbDecl.sqlText.grammar, formatterLanguage: "exampleformat" },
      },
    };
    expect(() => buildEngineDeclaration("libredb", CAPABILITIES.libredb, both)).toThrow(
      "libredb: the declaration states a name Studio does not hold at /editor/language/monacoId, /sqlText/grammar/formatterLanguage",
    );
    expect(buildEngineDeclaration("libredb", CAPABILITIES.libredb, libredbDecl)).toEqual(declared("libredb"));
  });

  test("a committed declaration lacking an authored member, or naming another id than its file, is refused by name", () => {
    // LibreDB, the one legacy declaration left since PostgreSQL's and DuckDB's moves into their packages (#3177).
    const committed = declared("libredb");
    const without = (value: object, member: string) =>
      Object.fromEntries(Object.entries(value).filter(([key]) => key !== member));
    const withoutLocation = without(committed, "location");

    expect(() => authoredMembersOf({ ...committed, id: undefined }, "libredb.json")).toThrow(
      "libredb.json lacks its authored member id",
    );
    expect(() => authoredMembersOf(withoutLocation, "libredb.json")).toThrow(
      "libredb.json lacks its authored member location",
    );
    expect(() => authoredMembersOf(without(committed, "displayName"), "libredb.json")).toThrow(
      "libredb.json lacks its authored member displayName",
    );
    for (const member of [
      "fields",
      "defaults",
      "seedOnly",
      "refused",
      "tls",
      "readsTrustMaterial",
      "dialog",
      "hostUriSchemes",
      "credentialWarnings",
      "fieldRules",
      "hostHint",
      "hostIdentity",
      "import",
      "connectBudgetMs",
    ] as const) {
      expect(() =>
        authoredMembersOf({ ...committed, connection: without(committed.connection, member) }, "libredb.json"),
      ).toThrow(`libredb.json lacks its authored member connection.${member}`);
    }
    for (const member of ["accepted", "dialogOffersUri", "scheme", "urlTls", "paste", "seedCheck"] as const) {
      const connectionString = without(committed.connection.connectionString, member);
      expect(() =>
        authoredMembersOf({ ...committed, connection: { ...committed.connection, connectionString } }, "libredb.json"),
      ).toThrow(`libredb.json lacks its authored member connection.connectionString.${member}`);
    }
    expect(() =>
      authoredMembersOf(
        { ...committed, connection: { ...committed.connection, connectionString: null } },
        "libredb.json",
      ),
    ).toThrow("libredb.json lacks its authored member connection.connectionString.accepted");
    for (const member of ["commitKeyword", "consentDeadline", "fenceAliases", "dialect", "language"] as const) {
      expect(() =>
        authoredMembersOf({ ...committed, editor: without(committed.editor, member) }, "libredb.json"),
      ).toThrow(`libredb.json lacks its authored member editor.${member}`);
    }
    for (const member of ["monitoring", "maintenance", "maintenanceSpecs", "agentReadings"] as const) {
      expect(() =>
        authoredMembersOf({ ...committed, facets: without(committed.facets, member) }, "libredb.json"),
      ).toThrow(`libredb.json lacks its authored member facets.${member}`);
    }
    expect(() =>
      authoredMembersOf({ ...committed, agent: without(committed.agent, "statementLanguage") }, "libredb.json"),
    ).toThrow("libredb.json lacks its authored member agent.statementLanguage");
    // A statement language is authored as stated; no legacy engine speaks none since Snowflake's move (backlog PP392).
    expect(authoredMembersOf(committed, "libredb.json").agent.statementLanguage).toBe("libredbkv");
    expect(() => authoredMembersOf(without(committed, "statementLanguageData"), "libredb.json")).toThrow(
      "libredb.json lacks its authored member statementLanguageData",
    );
    // Statement language data stated as null is stated: an engine whose language module is Studio's own authors null.
    expect(authoredMembersOf(committed, "libredb.json").statementLanguageData).toBeNull();
    expect(() => authoredMembersOf(without(committed, "editor"), "libredb.json")).toThrow(
      "libredb.json lacks its authored member editor.commitKeyword",
    );
    for (const member of ["readsSqlText", "grammar", "redaction", "updateTarget", "completion"] as const) {
      expect(() =>
        authoredMembersOf({ ...committed, sqlText: without(committed.sqlText, member) }, "libredb.json"),
      ).toThrow(`libredb.json lacks its authored member sqlText.${member}`);
    }
    expect(() => authoredMembersOf(without(committed, "sqlWriting"), "libredb.json")).toThrow(
      "libredb.json lacks its authored member sqlWriting",
    );
    expect(() => authoredMembersOf(without(committed, "migrationDdl"), "libredb.json")).toThrow(
      "libredb.json lacks its authored member migrationDdl",
    );
    expect(() => authoredMembersOf(without(committed, "sqlGenerators"), "libredb.json")).toThrow(
      "libredb.json lacks its authored member sqlGenerators",
    );
    for (const member of ["policy", "mcp", "safeguards"] as const) {
      expect(() => authoredMembersOf(without(committed, member), "libredb.json")).toThrow(
        `libredb.json lacks its authored member ${member}`,
      );
    }
    // A segment stated as null is stated: an engine that writes the shared forms authors null.
    expect(authoredMembersOf(declared("libredb"), "libredb.json").sqlGenerators).toBeNull();
    for (const value of [null, [], "spark", { ...committed, connection: null }]) {
      expect(() => authoredMembersOf(value, "libredb.json")).toThrow("libredb.json lacks its authored member");
    }
    expect(() => authoredMembersOf(committed, "acmedb.json")).toThrow(
      'acmedb.json names the engine id "libredb", not its file name',
    );
  });

  test("every declaration states its statement language data, as data or as null, and only the statement language module projects it", () => {
    const stating = SHIPPED_DATABASE_TYPES.filter((type) => declared(type).statementLanguageData !== null);
    const lacking = SHIPPED_DATABASE_TYPES.filter((type) => !Object.hasOwn(declared(type), "statementLanguageData"));

    expect(lacking).toEqual([]);
    // The engines whose declaration or manifest states statement language data, over every shipped engine: the legacy
    // declarations read here state exactly the union's legacy part.
    const shippedStating = shippedEngines().filter(({ declaration }) => declaration.statementLanguageData !== null);
    expect(shippedStating.length).toBeGreaterThan(0);
    expect<readonly string[]>(stating).toEqual(
      shippedStating.filter(({ layout }) => layout === "legacy").map(({ id }) => id),
    );
    // One generated module of the engine catalog projects the member, each engine's row the member as declared.
    const catalog = path.join(ROOT, "src/lib/db/engine-catalog");
    const generated = readdirSync(catalog).filter((file) => file.endsWith(".generated.ts"));
    const projecting = generated.filter((file) =>
      readFileSync(path.join(catalog, file), "utf8").includes("StatementLanguageEntry"),
    );
    expect(projecting).toEqual(["statement-language.generated.ts"]);
    for (const type of SHIPPED_DATABASE_TYPES) {
      expect({ type, data: BUNDLED_STATEMENT_LANGUAGE_DATA[type] }).toEqual({
        type,
        data: declared(type).statementLanguageData,
      });
    }
    // Vacuity: the catalog's generated modules are read.
    expect(generated).toContain("claims.generated.ts");
  });

  test("each declaration is admitted by the schema's engine declaration and its rules", () => {
    const validator = compileManifestValidator(readFileSync(SCHEMA_FILE));
    const refused = SHIPPED_DATABASE_TYPES.filter((type) => !validator.validateEngine(declared(type)).admitted);

    expect(refused).toEqual([]);
  });

  test("the generator refuses, by name, an explain format the provider's explain support contradicts", () => {
    // The embedded store's capabilities crafted to support explain, since PostgreSQL's, which did, left with its move into
    // its provider package (#3177).
    const unformatted: ProviderCapabilities = {
      ...CAPABILITIES.libredb,
      supportsExplain: true,
      explainFormat: undefined,
    };
    // Crafted capabilities, as the capability child writes them: an explain format with no explain support.
    const unsupported: ProviderCapabilities = JSON.parse(
      JSON.stringify({ ...CAPABILITIES.libredb, supportsExplain: false, explainFormat: "postgres-json" }),
    );

    expect(() => buildEditor("libredb", unformatted, authored("libredb").editor)).toThrow(
      "libredb: the provider supports explain but declares no explain format",
    );
    expect(() => buildEditor(PLANTED, unsupported, plantedEditor(false))).toThrow(
      "acmedial: the provider declares an explain format but supports no explain",
    );
  });

  test("the generator refuses, by name, a declaration whose query dialect or query language is not the one its provider declares", () => {
    // A planted engine whose crafted capabilities declare the planted dialect, as the capability child writes them.
    const planted = plantedEditor(true);
    const capabilities: ProviderCapabilities = JSON.parse(
      JSON.stringify({ ...CAPABILITIES.libredb, queryDialect: "acmedial", queryLanguage: "json" }),
    );
    const libredbDecl = authored("libredb").editor;
    // Another engine's dialect: the first shipped declaration stating one, read at run time.
    const stating = SHIPPED_DATABASE_TYPES.find((type) => authored(type).editor.dialect !== null);
    const other = stating === undefined ? null : authored(stating).editor.dialect;
    if (other === null) throw new Error("no shipped declaration states a query dialect");

    expect(() => buildEditor(PLANTED, capabilities, planted)).not.toThrow();
    expect(() => buildEditor("libredb", CAPABILITIES.libredb, libredbDecl)).not.toThrow();
    // A dialect the provider does not declare, another one or none at all.
    expect(() => buildEditor(PLANTED, capabilities, { ...planted, dialect: other })).toThrow(
      `acmedial: the declaration states the query dialect ${other.name}, and its provider declares acmedial`,
    );
    expect(() => buildEditor("libredb", CAPABILITIES.libredb, { ...libredbDecl, dialect: planted.dialect })).toThrow(
      "libredb: the declaration states the query dialect acmedial, and its provider declares libredb",
    );
    expect(() => buildEditor(PLANTED, capabilities, { ...planted, dialect: null })).toThrow(
      "acmedial: the declaration states the query dialect none, and its provider declares acmedial",
    );
    // A query language the provider does not declare.
    const sql = { ...libredbDecl, language: { ...libredbDecl.language, queryLanguage: "sql" as const } };
    expect(() => buildEditor("libredb", CAPABILITIES.libredb, sql)).toThrow(
      "libredb: the declaration states the query language sql, and its provider declares json",
    );
  });

  test("an agent overlay member the declaration has no place for, a grounding given as a value, and a pattern flag it does not take are refused by name by the generator", async () => {
    const key = `k${crypto.randomUUID().replaceAll("-", "")}`;
    // The dialect PostgreSQL's provider package serves, composed with its function table, on the embedded store's
    // overlay: no legacy engine free to stand in states a dialect since PostgreSQL's moved into its package (#3177).
    installServerCatalog(await servingCommittedPackagesWithFunctions("provider-postgres"));
    try {
      const servedDialect = engineServerDialect("postgres");
      const libredbDecl: ReturnType<typeof engineServerOverlay> = {
        ...engineServerOverlay("libredb"),
        dialect: servedDialect,
      };
      const catalogRead = servedDialect.catalogRead;
      const profile = servedDialect.profileComposition;
      if (catalogRead === "unsupported" || profile === "unsupported") throw new Error("libredbDecl composes these");
      const flagged = (member: "incomparableType" | "uncountableType") => ({
        ...libredbDecl,
        dialect: { ...servedDialect, profileComposition: { ...profile, [member]: /text/g } },
      });

      // Every legacy engine speaks a language since Snowflake, the last that spoke none, moved into its provider package,
      // so the refusal of an overlay on one has no subject the generator reads (backlog PP392).
      // The statement language is the declaration's: one authored as null on an engine whose overlay the registry holds
      // leaves that overlay no place, and the generator refuses it by name. No overlay the registry holds states a member
      // since PostgreSQL's moved into its provider package (#3177), so the embedded store's empty one has no member to
      // refuse, until the legacy declarations leave in M18a (PP398).
      expect(buildAgentOverlay("libredb", null)).toBeNull();
      // A language engine with no overlay: the overlay is the parameter, so a planted engine reads no registry row.
      expect(buildAgentOverlay(PLANTED, "acmeread", {})).toEqual({ dialect: null, grounding: null });
      // A grounding override, which no engine Studio bundles states since Apache Cassandra's move into its provider
      // package, is named by its slot.
      expect(
        buildAgentOverlay("libredb", "sql", { ...libredbDecl, grounding: (base) => base } as typeof libredbDecl)
          ?.grounding,
      ).toBe("groundingOverride");
      for (const member of ["workflowToolRules", "answerNotADataRead"]) {
        expect(() =>
          buildAgentOverlay("libredb", "sql", {
            ...libredbDecl,
            [member]: (base: unknown) => base,
          } as typeof libredbDecl),
        ).toThrow(`libredb: the agent overlay member "${member}" has no place in the engine declaration`);
      }
      expect(() => buildAgentOverlay("libredb", "sql", { ...libredbDecl, [key]: null } as typeof libredbDecl)).toThrow(
        `libredb: the agent overlay member "${key}" has no place in the engine declaration`,
      );
      expect(() =>
        buildAgentOverlay("libredb", "sql", {
          ...libredbDecl,
          dialect: { ...servedDialect, [key]: "unsupported" },
        } as typeof libredbDecl),
      ).toThrow(`libredb: the agent overlay member "dialect.${key}" has no place in the engine declaration`);
      expect(() =>
        buildAgentOverlay("libredb", "sql", {
          ...libredbDecl,
          dialect: { ...servedDialect, catalogRead: { ...catalogRead, [key]: true } },
        } as typeof libredbDecl),
      ).toThrow(
        `libredb: the agent overlay member "dialect.catalogRead.${key}" has no place in the engine declaration`,
      );
      expect(() =>
        buildAgentOverlay("libredb", "sql", {
          ...libredbDecl,
          dialect: {
            ...servedDialect,
            catalogRead: { ...catalogRead, compose: { ...catalogRead.compose, [key]: () => "" } },
          },
        } as typeof libredbDecl),
      ).toThrow(
        `libredb: the agent overlay member "dialect.catalogRead.compose.${key}" has no place in the engine declaration`,
      );
      expect(() =>
        buildAgentOverlay("libredb", "sql", {
          ...libredbDecl,
          dialect: { ...servedDialect, planEstimate: { kind: "partial", mode: "estimate-plan" } },
        } as unknown as typeof libredbDecl),
      ).toThrow(
        'libredb: the agent overlay member "dialect.planEstimate.kind" is "partial", neither prefix nor session-mode',
      );
      expect(() =>
        buildAgentOverlay("libredb", "sql", {
          ...libredbDecl,
          grounding: languageServerPack("sql").grounding,
        } as ReturnType<typeof engineServerOverlay>),
      ).toThrow(
        "libredb: the agent overlay gives grounding as a value, which the declaration names only as a derivation",
      );
      for (const member of ["incomparableType", "uncountableType"] as const) {
        expect(() => buildAgentOverlay("libredb", "sql", flagged(member) as typeof libredbDecl)).toThrow(
          `libredb: the profile type pattern ${member} has flags "g", which are not none, i, u or iu`,
        );
      }
    } finally {
      forgetServerCatalog();
    }
  });

  test("--check names a differing, missing or extra file, and --write writes every declaration and removes a stray one", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "engine-declarations-"));
    const run = (...args: string[]) =>
      Bun.spawnSync([process.execPath, SCRIPT, ...args], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
    try {
      expect(run("--check").exitCode).toBe(0);

      const out = path.join(dir, "declarations");
      mkdirSync(out);
      writeFileSync(path.join(out, "retireddb.json"), "{}\n");
      expect(run("--write", "--out", out).exitCode).toBe(0);
      expect(readdirSync(out).sort()).toEqual(SHIPPED_DATABASE_TYPES.map((type) => `${type}.json`).sort());
      for (const type of SHIPPED_DATABASE_TYPES) {
        expect(readFileSync(path.join(out, `${type}.json`), "utf8")).toBe(
          readFileSync(path.join(DIRECTORY, `${type}.json`), "utf8"),
        );
      }
      expect(run("--check", "--out", out).exitCode).toBe(0);

      // LibreDB's is the one shipped declaration since PostgreSQL's and DuckDB's moves (#3177): it differs here, and
      // is missing in the second check below.
      writeFileSync(path.join(out, "libredb.json"), "{}\n");
      writeFileSync(path.join(out, "acmedb.json"), "{}\n");
      const stale = run("--check", "--out", out);
      expect(stale.exitCode).toBe(1);
      const report = stale.stderr.toString();
      expect(report).toContain("libredb.json differs");
      expect(report).toContain("acmedb.json declares no shipped type-id");
      expect(report).toContain("bun run engines:generate");
      rmSync(path.join(out, "libredb.json"));
      expect(run("--check", "--out", out).stderr.toString()).toContain("libredb.json is missing");

      writeFileSync(path.join(out, "notes.txt"), "kept\n");
      const foreign = run("--write", "--out", out);
      expect(foreign.exitCode).toBe(1);
      expect(foreign.stderr.toString()).toContain("notes.txt is not a declaration");

      for (const args of [[], ["--check", "--write"], ["--write", "--out"], ["--check", "--verbose"]]) {
        const refused = run(...args);
        expect(refused.exitCode).toBe(2);
        expect(refused.stderr.toString()).toContain("Usage:");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // Four of the runs build every provider to read its capabilities, about 2 s with coverage on; ten times that.
  }, 20000);

  test("a variable a provider reads before it connects, set where the generator runs, changes no declaration", () => {
    const planted = Bun.spawnSync([process.execPath, SCRIPT, "--check"], {
      cwd: ROOT,
      env: { ...process.env, [AMBIENT_VARIABLE]: AMBIENT_VALUE },
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(planted.stderr.toString()).toBe("");
    expect(planted.exitCode).toBe(0);
    // One run builds every provider to read its capabilities, about 2 s with coverage on; ten times that.
  }, 20000);

  test("the capability read runs in the environment it is given, and a child that fails rejects it with its exit code", async () => {
    expect(CAPABILITY_READ_ENVIRONMENT).toEqual({});
    // Vacuity: a variable handed to the read reaches the providers it builds, so the stated environment is the one read.
    // A list naming no engine this process serves, since LibreDB, the one legacy engine left (#3177), is the one built.
    await expect(readEngineCapabilities({ LIBREDB_ENABLED_PROVIDERS: "postgres" })).rejects.toThrow(
      "the capability read (scripts/read-engine-capabilities.ts) exited with code 1",
    );
  });

  test("the capability read refuses, by name, a capability JSON cannot carry exactly", () => {
    const undefinedMember: ProviderCapabilities = { ...CAPABILITIES.libredb, explainFormat: undefined };
    const functionMember = {
      ...CAPABILITIES.libredb,
      createTable: () => undefined,
    } as unknown as ProviderCapabilities;

    expect(() => refuseInexactJson("libredb", CAPABILITIES.libredb)).not.toThrow();
    for (const capabilities of [undefinedMember, functionMember]) {
      expect(() => refuseInexactJson("libredb", capabilities)).toThrow(
        "libredb: the provider's capabilities hold a value JSON cannot carry exactly",
      );
    }
  });
});

/**
 * Studio's review of each policy claim, by the member that requests it: that member of every engine's legacy row in the
 * grant register, which the grant reader grants each request against and each declaration's request is generated from
 * (docs/providers/CONTRACT.md, clause M-52). Written here apart from the generator, and typed by the schema's members,
 * so a member the schema gains fails the typecheck here until its review rows are named.
 */
const POLICY_CLAIM_RECORDS: { readonly [K in keyof PolicyClaims]: Readonly<Record<DatabaseType, PolicyClaims[K]>> } = {
  writeReach,
  readsFileAccessPosture,
  deniedFileAccessRefusal,
  singleWriterFile,
  readRootsRequired,
  // The register writes the pair, the form a user and a password take together, as null; a declaration names it `pair`.
  agentCredentialForm: Object.fromEntries(
    SHIPPED_DATABASE_TYPES.map((type) => [type, agentCredentialForm[type] ?? "pair"]),
  ) as Record<DatabaseType, AgentCredentialFormClaim>,
  maskingExemptColumns,
};

/** Studio's review of each MCP claim, by the member that requests it, written as `POLICY_CLAIM_RECORDS` is. */
const MCP_CLAIM_RECORDS: { readonly [K in keyof McpClaims]: Readonly<Record<DatabaseType, McpClaims[K]>> } = {
  exposable,
  statementRead,
  metadataReadChangesState,
  agentCredentialRequired,
};

/** A provider's answer for one write path in the declaration's form: a proof or gate as its module and export. */
function writePathEvidence(path: WritePathReach): WritePathEvidence {
  if (path.reach === "gated") return { reach: "gated", gate: { module: path.gate.module, symbol: path.gate.symbol } };
  if (path.reach === "open") return { reach: "open" };
  return {
    reach: "absent",
    proof: path.proof === undefined ? null : { module: path.proof.module, symbol: path.proof.symbol },
  };
}

/**
 * A provider's write paths in the declaration's form: open on every path where it declares no write reach, the
 * reading Studio gives that absence, each declared path as declared, and a declared write reach that misses a path
 * refused by name.
 */
function declaredWritePaths(type: DatabaseType, declared: ProviderCapabilities["writeReach"]): WritePaths {
  const evidence = (path: WritePath): WritePathEvidence => {
    if (declared === undefined) return { reach: "open" };
    const reach: WritePathReach | undefined = declared[path];
    if (reach === undefined) throw new Error(`${type}: the provider declares a write reach with no ${path} path`);
    return writePathEvidence(reach);
  };
  return Object.fromEntries(WRITE_PATHS.map((path) => [path, evidence(path)])) as unknown as WritePaths;
}

/**
 * Each fact of the safeguards segment as its provider declares it, read from the provider's capabilities in the
 * declaration's form (docs/providers/CONTRACT.md, clause M-60): a provider that declares no write reach open on every
 * path, the reading Studio gives that absence, each metadata-only operation in the provider's order with its columns in
 * theirs, and null where the provider declares no metadata-only answer or no inline edit refusal. Written here apart
 * from the generator, and typed by the schema's members, so a member the schema gains fails the typecheck here until
 * its reader is named.
 */
const SAFEGUARD_FACTS: { readonly [K in keyof Safeguards]: (type: DatabaseType) => Safeguards[K] } = {
  writePaths: (type) => declaredWritePaths(type, CAPABILITIES[type].writeReach),
  metadataOnly: (type) => {
    const declared = CAPABILITIES[type].metadataOnly;
    if (declared === undefined) return null;
    return Object.entries(declared).map(([operation, columns]) => ({
      operation,
      columns: columns.map(({ column, kind }) => ({ column, kind })),
    }));
  },
  inlineEditRefusedColumns: (type) => {
    const declared = CAPABILITIES[type].inlineEditRefusedColumns;
    return declared === undefined ? null : { type: declared.type, reason: declared.reason };
  },
};

/**
 * Every member of Studio's maintenance spec, as a value. A record rather than a list, so a member Studio's spec gains
 * fails to compile here until the census places it.
 */
const STUDIO_MAINTENANCE_SPEC_MEMBERS: Readonly<Record<keyof MaintenanceOperationSpec, true>> = {
  label: true,
  perEntity: true,
  global: true,
  title: true,
  description: true,
  confirmation: true,
  preview: true,
  kinds: true,
};

/**
 * A provider's maintenance specs in the declaration's form (docs/providers/CONTRACT.md, clause M-64): one per operation
 * the provider lists, in its order, each member the provider leaves out written at its absence, null or false. The
 * declaration authors its specs, so this is the census's own read of them back to the provider: a listed operation with
 * no spec and a spec for an unlisted operation are each refused by name.
 */
function declaredMaintenanceSpecs(type: DatabaseType, capabilities: ProviderCapabilities): MaintenanceSpec[] {
  const specs = capabilities.maintenanceOperationSpecs ?? {};
  for (const operation of Object.keys(specs) as MaintenanceOperation[]) {
    if (!capabilities.maintenanceOperations.includes(operation)) {
      throw new Error(
        `${type}: the provider declares a maintenance spec for ${operation}, which its engine's maintenance facet does not list`,
      );
    }
  }
  return capabilities.maintenanceOperations.map((operation) => {
    const spec = specs[operation];
    if (spec === undefined) throw new Error(`${type}: the provider declares no maintenance spec for ${operation}`);
    return {
      operation,
      label: spec.label,
      perEntity: spec.perEntity,
      global: spec.global,
      title: spec.title ?? null,
      description: spec.description ?? null,
      confirmation: spec.confirmation ?? null,
      preview: spec.preview === true,
      kinds: spec.kinds === undefined ? null : [...spec.kinds],
    };
  });
}

/** One declared spec back in Studio's form: null and false read as the member left out, its documented absence. */
function studioMaintenanceSpec(spec: MaintenanceSpec): MaintenanceOperationSpec {
  return {
    label: spec.label,
    perEntity: spec.perEntity,
    global: spec.global,
    ...(spec.title === null ? {} : { title: spec.title }),
    ...(spec.description === null ? {} : { description: spec.description }),
    ...(spec.confirmation === null ? {} : { confirmation: spec.confirmation }),
    ...(spec.preview ? { preview: true } : {}),
    ...(spec.kinds === null ? {} : { kinds: [...spec.kinds] }),
  };
}

/** A provider's capabilities with their maintenance half rebuilt from the engine's declaration alone. */
function maintenanceFromDeclaration(capabilities: ProviderCapabilities, d: BundledDeclaration): ProviderCapabilities {
  return {
    ...capabilities,
    supportsMaintenance: d.facets.maintenance.length > 0,
    maintenanceOperations: [...d.facets.maintenance],
    maintenanceOperationSpecs: Object.fromEntries(
      d.facets.maintenanceSpecs.map((spec) => [spec.operation, studioMaintenanceSpec(spec)]),
    ),
  };
}

/** How the census reads one claim of an earlier segment: the engine's request, and Studio's review of it. */
interface SegmentClaimRecord {
  /** The claim as the declaration requests it. */
  readonly request: (declaration: BundledDeclaration) => unknown;
  /**
   * Studio's review row for `type`, written in the declaration's form: the member of the engine's legacy row in the
   * grant register that reviews the claim.
   */
  readonly record: (type: DatabaseType) => unknown;
}

/**
 * Studio's review of each claim of the connection, facets, agent and SQL text segments, by the dotted member that
 * requests it (docs/providers/CONTRACT.md, clauses M-52 and M-53): the review the grant reader grants each request
 * against and each declaration's request is generated from. The review of each claim is its member of every engine's
 * legacy row in the grant register, the agent overlay's command-shaped catalog read included, though that claim's
 * request is generated from the engine's server overlay. Written here apart from the generator, as
 * `POLICY_CLAIM_RECORDS` is.
 */
const SEGMENT_CLAIM_RECORDS: Readonly<Record<string, SegmentClaimRecord>> = {
  "connection.opensLocalFile": {
    request: (d) => d.connection.opensLocalFile,
    record: (type) => opensLocalFile[type],
  },
  "connection.hostPathFields": {
    request: (d) => d.connection.hostPathFields,
    record: (type) => hostPathFields[type],
  },
  "connection.serverLevelWithoutDatabase": {
    request: (d) => d.connection.serverLevelWithoutDatabase,
    record: (type) => serverLevelWithoutDatabase[type],
  },
  "connection.sshTunnel": {
    request: (d) => (d.connection.sshTunnel.offered ? null : d.connection.sshTunnel.refusal),
    record: (type) => sshTunnel[type],
  },
  "connection.agentCredential": {
    request: (d) => d.connection.agentCredential,
    record: (type) => {
      const row = agentCredential[type];
      return row === null ? null : { form: row.form, supersededBy: row.supersededBy };
    },
  },
  // A declared field's class looser than secret, as the row lists it: the request is every such entry.
  "connection.declaredFields": {
    request: (d) =>
      d.connection.declaredFields
        .filter((entry) => entry.class !== "secret")
        .map((entry) => ({ field: entry.name, class: entry.class })),
    record: (type) => legacyRegisterTable("connectionFieldClasses")[type],
  },
  "agent.statementLanguage": {
    request: (d) => d.agent.statementLanguage,
    record: (type) => statementLanguage[type],
  },
  "facets.agentReadings": {
    request: (d) => d.facets.agentReadings,
    record: (type) => agentReadings[type],
  },
  "sqlText.redaction": {
    request: (d) => d.sqlText.redaction,
    record: (type) => redactionRow[type],
  },
  "agent.overlay.dialect.catalogRead.commandShaped": {
    request: (d) => d.agent.overlay?.dialect?.catalogRead?.commandShaped ?? false,
    record: (type) => catalogReadCommandShapedRow[type],
  },
};

/**
 * Where Studio's grant of each claim a declaration makes is read, by the dotted member that requests it: the members of
 * an engine's grants that hold the grant, or, for a claim whose request the grants do not hold, the export of the grant
 * reader that grants it (docs/providers/CONTRACT.md, clause M-54).
 */
const CLAIM_GRANTS: Readonly<Record<string, readonly string[]>> = {
  "policy.writeReach": ["writeReach", "readOnlyEnforced"],
  "policy.readsFileAccessPosture": ["readsFileAccessPosture"],
  "policy.deniedFileAccessRefusal": ["deniedFileAccessRefusal"],
  "policy.singleWriterFile": ["singleWriterFile", "ungrantedRefusals"],
  "policy.readRootsRequired": ["readRootsRequired"],
  "policy.agentCredentialForm": ["agentCredentialForm"],
  "policy.maskingExemptColumns": ["maskingExemptColumns"],
  "mcp.exposable": ["exposable"],
  "mcp.statementRead": ["statementRead"],
  "mcp.metadataReadChangesState": ["metadataReadChangesState"],
  "mcp.agentCredentialRequired": ["agentCredentialRequired"],
  "connection.opensLocalFile": ["opensLocalFile"],
  "connection.hostPathFields": ["hostPathFields"],
  "connection.serverLevelWithoutDatabase": ["serverLevelAtAdmission", "serverLevelAtCatalogChoice"],
  "connection.sshTunnel": ["sshTunnel"],
  "connection.agentCredential": ["agentCredential"],
  "connection.declaredFields": ["connectionFieldClasses"],
  "agent.statementLanguage": ["statementLanguage"],
  "facets.agentReadings": ["agentReadings"],
  "sqlText.redaction": ["redaction"],
  "agent.overlay.dialect.catalogRead.commandShaped": ["catalogReadCommandShaped"],
  "sqlText.readsSqlText": ["readsSqlText"],
  "sqlText.grammar.confirmExemptForms": ["confirmExemptForms"],
};

/** The members of an engine's grants that hold no grant of a declaration's claim, each with why. */
const UNCLAIMED_GRANT_MEMBERS: Readonly<Record<string, string>> = {
  ownWords: "a host fact no declaration requests, read from the engine's register row alone",
  servesOneSession: "a host fact no declaration requests, read from the engine's register row alone",
  agentExecution: "a host fact no declaration requests, read from the engine's register row alone",
  decidesAlone:
    "a host fact the grant reader reads from no declaration yet, a statement vocabulary row's own flag being its request",
  reviewedGrammar: "no grant: whether the row reviewed the grammar the request carries the digest of",
  reviewedLanguage:
    "no grant: whether the row reviewed the statement language data the request carries the digest of, which binds a package's confirmation reader",
  requestsStatementLanguage:
    "no grant: whether the declaration requests a statement language, whatever the row grants, which workflow availability reads",
};

/**
 * What is wrong with `grants`, a map from each claim of `claims` to where its grant is read: a claim with no entry, or
 * an entry naming something that is neither a member of an engine's grants, `members`, nor a function the grant reader
 * exports, `exports`.
 */
function ungrantedClaims(
  claims: readonly string[],
  grants: Readonly<Record<string, readonly string[]>>,
  members: readonly string[],
  exports: Readonly<Record<string, unknown>>,
): string[] {
  return claims.flatMap((claim) => {
    if (!Object.hasOwn(grants, claim)) return [`${claim}: no grant named`];
    return grants[claim]
      .filter((name) => !members.includes(name) && typeof exports[name] !== "function")
      .map((name) => `${claim}: ${name} is neither a member of an engine's grants nor a function of the grant reader`);
  });
}

/** A record over the shipped ids, each id's value read from its committed declaration by `read`. */
function declaredRecord<Value>(
  read: (declaration: BundledDeclaration) => Value,
): Readonly<Record<DatabaseType, Value>> {
  return Object.fromEntries(SHIPPED_DATABASE_TYPES.map((type) => [type, read(declared(type))])) as Record<
    DatabaseType,
    Value
  >;
}

describe("the census", () => {
  test("displayName is the connection form's label", () => {
    expect(differing((type, d) => d.displayName === CONNECTION_FORM[type].label)).toEqual([]);
  });

  test("connection.fields is the engine's CONNECTION_FIELDS row, in order", () => {
    expect(differing((type, d) => sameList(d.connection.fields, CONNECTION_FIELDS[type]))).toEqual([]);
  });

  test("connection.defaults reads back as the form's default port and host", () => {
    const portText = (d: BundledDeclaration) =>
      d.connection.defaults.port === undefined ? "" : String(d.connection.defaults.port);

    expect(differing((type, d) => portText(d) === CONNECTION_FORM[type].defaultPort)).toEqual([]);
    expect(differing((type, d) => d.connection.defaults.host === CONNECTION_FORM[type].defaultHost)).toEqual([]);
  });

  test("connection.seedOnly is the engine's SEED_ONLY_FIELDS row, and every refusal Studio renders from it is the sentence the table gave", () => {
    // The sentences the table's functions gave before the rows were projected from the declarations, each written out
    // whole so the renderers are held to text no projection produced: the refusals in each engine's census module
    // (`seedOnlyRefusals`). No legacy row states a projection refusal since Elasticsearch, the one that did, moved into
    // its provider package, so a row that states one fails here until its sentence is written out beside it.
    const matches = (type: BundledEngineId, d: BundledDeclaration): boolean => {
      const row = SEED_ONLY_FIELDS[type];
      const seedOnly = d.connection.seedOnly;
      if (row === null || seedOnly === null) return row === seedOnly;
      const refusals = censusOf(type).seedOnlyRefusals;
      const projectionMatches = seedOnly.projectionRefusal === null && row.projectionRefusal === null;
      return (
        sameList(seedOnly.fields, row.fields) &&
        seedOnly.scope === row.kind &&
        seedOnly.refusal === row.refusal &&
        seedOnly.projectionRefusal === row.projectionRefusal &&
        refusals !== null &&
        sameList(Object.keys(refusals), row.fields) &&
        row.fields.every((field) => seedOnlyRefusal(row, field) === refusals[field]) &&
        projectionMatches
      );
    };

    expect(differing(matches)).toEqual([]);
    expect(SHIPPED_DATABASE_TYPES.filter((type) => declared(type).connection.seedOnly !== null).length).toBe(
      legacyEngineIds().filter((id) => censusOf(id).seedOnlyRefusals !== null).length,
    );
  });

  test("connection.refused is the engine's REFUSED_CONNECTION_FIELDS row, each field with its sentence, in the order core checks them", () => {
    const entries = (d: BundledDeclaration) => d.connection.refused.map(({ field, refusal }) => [field, refusal]);

    expect(differing((type, d) => sameValue(entries(d), Object.entries(REFUSED_CONNECTION_FIELDS[type])))).toEqual([]);
    // No legacy engine refuses a field since the search engines' move took the last.
  });

  test("core refuses a connection that sets a refused field with the sentence its declaration states", () => {
    const connection = (type: DatabaseType, fields: readonly string[]): DatabaseConnection =>
      ({
        id: `census-${type}`,
        name: `census-${type}`,
        type,
        ...Object.fromEntries(fields.map((field) => [field, crypto.randomUUID()])),
      }) as DatabaseConnection;
    // The record's open check is the oracle: every required secret its field rules declare is set to a generated value,
    // so only the refused field step can refuse.
    const refusedBy = (type: DatabaseType, fields: readonly string[]): string | undefined => {
      const engine = LEGACY_ENGINES.get(type) as EngineRecord;
      const secrets = Object.entries(engine.fieldRules.fieldRules ?? {})
        .filter(([field, rule]) => rule?.required !== undefined && FIELD_CLASSES[field as ConnectionField] === "secret")
        .map(([field]) => [field, crypto.randomUUID()]);
      try {
        assertOpenable(engine, { ...Object.fromEntries(secrets), ...connection(type, fields) }, {}, "connect");
        return undefined;
      } catch (error) {
        return (error as Error).message;
      }
    };
    const matches = (type: BundledEngineId, d: BundledDeclaration): boolean => {
      const { refused } = d.connection;
      const fields = refused.map((entry) => entry.field);
      return (
        refused.every(({ field, refusal }) => typeof refusal === "string" && refusedBy(type, [field]) === refusal) &&
        refusedBy(type, fields) === refused[0]?.refusal &&
        refusedBy(type, []) === undefined
      );
    };

    expect(differing(matches)).toEqual([]);
  });

  test("connection.hostPathFields is the engine's legacy register row", () => {
    expect(differing((type, d) => sameList(d.connection.hostPathFields, hostPathFields[type]))).toEqual([]);
  });

  test("connection.agentCredential is the engine's legacy register row", () => {
    const matches = (type: BundledEngineId, d: BundledDeclaration): boolean => {
      const row = agentCredential[type];
      const credential = d.connection.agentCredential;
      if (row === null || credential === null) return row === credential;
      return credential.form === row.form && sameList(credential.supersededBy, row.supersededBy);
    };

    expect(differing(matches)).toEqual([]);
  });

  test("connection.connectionString is what the provider accepts and what the dialog offers", () => {
    expect(differing((type, d) => d.connection.connectionString.accepted === CONNECTION_STRING_ACCEPTED[type])).toEqual(
      [],
    );
    expect(
      differing((type, d) => d.connection.connectionString.dialogOffersUri === CONNECTION_FORM_URI_MODE[type]),
    ).toEqual([]);
  });

  test("connection.sshTunnel is offered exactly where the engine's legacy register row holds no sentence, and carries that sentence", () => {
    const matches = (type: BundledEngineId, d: BundledDeclaration): boolean => {
      const sentence = sshTunnel[type];
      const tunnel = d.connection.sshTunnel;
      return tunnel.offered ? sentence === null : tunnel.refusal === sentence;
    };

    expect(differing(matches)).toEqual([]);
  });

  test("connection.tls lists TLS modes exactly where the dialog offers the SSL panel", () => {
    const matches = (type: BundledEngineId, d: BundledDeclaration): boolean => {
      const listsModes = d.connection.tls.modes.length > 0;
      return listsModes === offersSslPanel(type);
    };

    expect(differing(matches)).toEqual([]);
  });

  test("connection.opensLocalFile and serverLevelWithoutDatabase are their records", () => {
    expect(differing((type, d) => d.connection.opensLocalFile === opensLocalFile[type])).toEqual([]);
    expect(
      differing((type, d) => d.connection.serverLevelWithoutDatabase === serverLevelWithoutDatabase[type]),
    ).toEqual([]);
  });

  test("connectBudgetFor answers, for every engine, the budget its declaration states, or the host's default where it states null", () => {
    expect(
      differing((type, d) => connectBudgetFor(type) === (d.connection.connectBudgetMs ?? DEFAULT_CONNECT_BUDGET_MS)),
    ).toEqual([]);
  });

  test("facets.maintenanceSpecs is its provider's own maintenance specs, one for each operation its facet lists, in the facet's order", () => {
    expect(
      differing((type, d) => sameValue(d.facets.maintenanceSpecs, declaredMaintenanceSpecs(type, CAPABILITIES[type]))),
    ).toEqual([]);
    expect(
      differing((_type, d) =>
        sameList(
          d.facets.maintenanceSpecs.map((spec) => spec.operation),
          d.facets.maintenance,
        ),
      ),
    ).toEqual([]);
    // A typed and titled card, a typed target and a preview are held on a planted provider's specs in the next title.
    // No legacy engine declares a spec's kinds since Db2, whose specs named theirs, moved into its provider package, nor
    // a spec placed nowhere since PostgreSQL's moved into its own (#3177).
  });

  test("a planted provider's typed-target and preview specs are written as its declared maintenance specs", () => {
    const capabilities: ProviderCapabilities = { ...CAPABILITIES.libredb, ...SYNTHETIC_ENTITY_CAPABILITIES };
    const specs = declaredMaintenanceSpecs(PLANTED, capabilities);

    expect(specs.map((spec) => spec.operation)).toEqual([...SYNTHETIC_ENTITY_CAPABILITIES.maintenanceOperations]);
    expect(specs.find((spec) => spec.operation === "disarm")).toEqual({
      operation: "disarm",
      label: "Release Object",
      perEntity: true,
      global: false,
      title: null,
      description: null,
      confirmation: "typed-target",
      preview: false,
      kinds: null,
    });
    expect(specs.find((spec) => spec.operation === "compact")).toEqual({
      operation: "compact",
      label: "Load Object",
      perEntity: true,
      global: false,
      title: null,
      description: null,
      confirmation: "typed-target",
      preview: true,
      kinds: null,
    });
    expect(specs.find((spec) => spec.operation === "defragment")).toEqual({
      operation: "defragment",
      label: "Defragment",
      perEntity: false,
      global: true,
      title: SYNTHETIC_ENTITY_CAPABILITIES.maintenanceOperationSpecs.defragment.title,
      description: SYNTHETIC_ENTITY_CAPABILITIES.maintenanceOperationSpecs.defragment.description,
      confirmation: "typed",
      preview: false,
      kinds: null,
    });
  });

  test("the declaration generator writes the authored facets back unchanged and reads no ENGINE_FACETS row or provider spec", () => {
    // The capabilities stripped of their specs: the embedded store's, which states none. PostgreSQL's, whose kill
    // operation was stripped here, moved into its provider package (#3177), and no other legacy engine free to stand in
    // states a maintenance operation until the legacy declarations leave in M18a (PP398).
    const bare: ProviderCapabilities = { ...CAPABILITIES.libredb, maintenanceOperationSpecs: undefined };
    const imports = [
      ...readFileSync(path.join(ROOT, "scripts/generate-engine-declarations.ts"), "utf8").matchAll(
        /^import [^;]*? from "([^"]+)";$/gm,
      ),
    ].map((match) => match[1]);

    expect(buildEngineDeclaration("libredb", bare, authored("libredb")).facets).toEqual(declared("libredb").facets);
    // The generator imports no facet row, so a panel the row and the declaration disagree on is the census's to report.
    expect(imports).toContain("../src/lib/db/compatibility");
    expect(imports.filter((source) => source.includes("engine-facets"))).toEqual([]);
    // Every declaration states the seven panels in `MONITORING_PANELS` order, which no generator writes any more.
    expect(differing((_type, d) => sameList(Object.keys(d.facets.monitoring), [...MONITORING_PANELS]))).toEqual([]);
  });

  test("maintenanceControl and declaredEntityOperations answer from each declaration what they answer from its provider, for every operation, placement and kind", () => {
    const operations = SCHEMA.$defs.maintenanceOperation?.enum as MaintenanceOperation[];
    const wrong: string[] = [];
    let asked = 0;
    for (const type of SHIPPED_DATABASE_TYPES) {
      const provider = CAPABILITIES[type];
      const rebuilt = maintenanceFromDeclaration(provider, declared(type));
      const kinds = [undefined, ...(provider.objectKinds ?? []).map((kind) => kind.id)];
      for (const kind of kinds) {
        if (!sameValue(declaredEntityOperations(rebuilt, kind), declaredEntityOperations(provider, kind))) {
          wrong.push(`${type} entity operations on ${kind ?? "any kind"}`);
        }
        for (const operation of operations) {
          for (const placement of ["perEntity", "global"] as const) {
            asked += 1;
            const answer = maintenanceControl(rebuilt, operation, placement, kind);
            if (!sameValue(answer, maintenanceControl(provider, operation, placement, kind))) {
              wrong.push(`${type} ${operation} ${placement} on ${kind ?? "any kind"}`);
            }
          }
        }
      }
    }

    expect(operations.length).toBe(11);
    expect(asked).toBeGreaterThan(SHIPPED_DATABASE_TYPES.length * operations.length * 2);
    expect(wrong).toEqual([]);
  });

  test("each declaration's maintenance specs hold exactly Studio's spec members and the operation they name", () => {
    const members = sorted(["operation", ...Object.keys(STUDIO_MAINTENANCE_SPEC_MEMBERS)]);
    const providerKeys = SHIPPED_DATABASE_TYPES.flatMap((type) =>
      Object.values(CAPABILITIES[type].maintenanceOperationSpecs ?? {}).flatMap((spec) => Object.keys(spec ?? {})),
    );

    expect(sorted(Object.keys(SCHEMA.$defs.maintenanceSpec?.properties ?? {}))).toEqual(members);
    expect(sorted(SCHEMA.$defs.maintenanceSpec?.required ?? [])).toEqual(members);
    // No legacy engine declares a maintenance spec since PostgreSQL's and DuckDB's moves into their provider packages (#3177), whose manifests state their own; the legacy declarations leave in M18a (backlog PP398).
    expect(providerKeys).toEqual([]);
    expect([...new Set(providerKeys)].filter((key) => !Object.hasOwn(STUDIO_MAINTENANCE_SPEC_MEMBERS, key))).toEqual(
      [],
    );
    expect(
      differing((_type, d) => d.facets.maintenanceSpecs.every((spec) => sameList(sorted(Object.keys(spec)), members))),
    ).toEqual([]);
  });

  // A provider's maintenance spec missing for a listed operation, or given for an unlisted one, was refused on
  // PostgreSQL's kill operation; its provider package's specs are its manifest's since #3177, and no legacy engine free
  // to stand in lists a maintenance operation, so the census refusal leaves with the legacy declarations in M18a (PP398).

  test("agent.statementLanguage is its member of the engine's legacy row in the grant register", () => {
    expect(differing((type, d) => d.agent.statementLanguage === statementLanguage[type])).toEqual([]);
  });

  test("every name an agent overlay declaration states is its member's slot, and resolves through the census's slot table to the very function the engine's own overlay module exports there", () => {
    const slots = DECLARED_SLOTS as Readonly<Record<string, { readonly table: SlotTable; readonly path: string }>>;
    expect(
      SHIPPED_DATABASE_TYPES.flatMap((type) =>
        agentOverlayNames(declared(type)).flatMap(([path, name]) => {
          const held = valueAt(engineServerOverlay(type), path);
          const isSlot = slots[name]?.table === "AGENT_SERVER_OVERLAY" && slots[name]?.path === path;
          const overlayModule = moduleRow("AGENT_SERVER_OVERLAY", type);
          const resolved =
            isSlot && overlayModule !== undefined ? slotFunction(overlayModule, name as DeclaredSlotName) : undefined;
          return typeof resolved === "function" && resolved === held ? [] : [`${type}:${path}=${name}`];
        }),
      ),
    ).toEqual([]);
    // Vacuity: the schema states every agent overlay slot of the table as a function member, and some shipped engine's
    // declaration, a bundled package engine's included, names each of them but the slots no shipped declaration names.
    expect(sorted(AGENT_OVERLAY_FUNCTION_PATHS)).toEqual(sorted(tablePaths("AGENT_SERVER_OVERLAY")));
    const named = new Set(
      shippedEngines().flatMap(({ declaration }) =>
        agentOverlayNames(declaration as BundledDeclaration).map(([p]) => p),
      ),
    );
    const unnamed = new Set<string>(
      UNNAMED_SLOTS.filter((name) => DECLARED_SLOTS[name].table === "AGENT_SERVER_OVERLAY").map(
        (name) => DECLARED_SLOTS[name].path,
      ),
    );
    expect(sorted([...named])).toEqual(sorted(tablePaths("AGENT_SERVER_OVERLAY").filter((p) => !unnamed.has(p))));
  });

  test("every function an engine's server overlay holds is named at its slot by its engine's declaration, and no slot the overlay leaves empty is named", () => {
    expect(
      LANGUAGE_ENGINES.flatMap(([type]) =>
        functionPaths(engineServerOverlay(type), "").flatMap((path) => {
          const name = slotNameAt("AGENT_SERVER_OVERLAY", path);
          return name !== undefined && valueAt(declared(type).agent.overlay, path) === name ? [] : [`${type}:${path}`];
        }),
      ),
    ).toEqual([]);
    expect(
      SHIPPED_DATABASE_TYPES.flatMap((type) =>
        agentOverlayNames(declared(type)).flatMap(([path, name]) =>
          typeof valueAt(engineServerOverlay(type), path) === "function" ? [] : [`${type}:${path}=${name}`],
        ),
      ),
    ).toEqual([]);
  });

  test("the server registry holds each engine module's overlay, member by member", () => {
    const differs = (type: DatabaseType): boolean => {
      const registry = engineServerOverlay(type) as Readonly<Record<string, unknown>>;
      const overlayModule = MODULE_AGENT_OVERLAYS.get(type) as Readonly<Record<string, unknown>> | undefined;
      if (overlayModule === undefined) return Object.keys(registry).length > 0;
      return (
        !sameList(Object.keys(registry), Object.keys(overlayModule)) ||
        Object.keys(overlayModule).some((member) => registry[member] !== overlayModule[member])
      );
    };

    expect(SHIPPED_DATABASE_TYPES.filter(differs)).toEqual([]);
    // Every engine that speaks a language has a module overlay but one whose language its declaration states as data.
    expect([...MODULE_AGENT_OVERLAYS.keys()]).toEqual(
      LANGUAGE_ENGINES.map(([type]) => type).filter((t) => declared(t).statementLanguageData === null),
    );
    // Every shipped legacy engine speaks a language since Snowflake, the last that spoke none, moved (backlog PP392).
    expect(SHIPPED_DATABASE_TYPES.length).toBe(LANGUAGE_ENGINES.length);
  });

  test("every data member of each declared dialect is what the server registry's dialect holds, null where it is unsupported", () => {
    expect(
      differing((type, d) => {
        const { overlay } = d.agent;
        if (statementLanguage[type] === null) return overlay === null;
        if (overlay === null) return false;
        const held = engineServerOverlay(type).dialect;
        if (overlay.dialect === null) return held === undefined;
        return held !== undefined && sameValue(declaredDialectData(overlay.dialect), dialectData(held));
      }),
    ).toEqual([]);
    // No legacy declaration states an SQL dialect since PostgreSQL's and DuckDB's moves into their provider packages (#3177), whose manifests state their own; the legacy declarations leave in M18a (backlog PP398).
    const dialects = SHIPPED_DATABASE_TYPES.flatMap((type) => {
      const dialect = declared(type).agent.overlay?.dialect;
      return dialect === null || dialect === undefined ? [] : [dialect];
    });
    expect(dialects).toEqual([]);
  });

  test("every engine's server facet, through runServerPack, is its family's with exactly the derivations its declaration names", () => {
    const wrong = LANGUAGE_ENGINES.flatMap(([type, family]) => {
      const facet = runServerPack(family, type) as unknown as Readonly<Record<string, unknown>>;
      const base = languageServerPack(family) as unknown as Readonly<Record<string, unknown>>;
      const overlay = declared(type).agent.overlay as unknown as Readonly<Record<string, unknown>> | null;
      return ENGINE_OVERRIDABLE_SERVER_MEMBERS.flatMap((member) => {
        const name = overlay !== null && Object.hasOwn(overlay, member) ? overlay[member] : null;
        if (name === null) return facet[member] === base[member] ? [] : [`${type}:${member}`];
        const overlayModule = moduleRow("AGENT_SERVER_OVERLAY", type);
        const derive =
          overlayModule !== undefined && typeof name === "string" && slotNameAt("AGENT_SERVER_OVERLAY", member) === name
            ? slotFunction(overlayModule, name)
            : undefined;
        return typeof derive === "function" && Bun.deepEquals(facet[member], derive(base[member]))
          ? []
          : [`${type}:${member}=${String(name)}`];
      });
    });

    expect(wrong).toEqual([]);
    // No engine Studio bundles names a grounding override since Apache Cassandra's move into its provider package
    // (UNNAMED_SLOTS), so every grounding read here is the family's.
    expect(LANGUAGE_ENGINES.some(([type]) => declared(type).agent.overlay?.grounding !== null)).toBe(false);
  });

  test("each engine's family and client dialect, through the client registry, are its declared language and the client view of its declared dialect", () => {
    expect(
      differing((type, d) => {
        const { statementLanguage, overlay } = d.agent;
        if (engineFamily(legacyAgentEngine(type), BUNDLED_CLIENT_PACKS) !== statementLanguage) return false;
        if (statementLanguage === null) return true;
        const client = engineClientPack(legacyAgentEngine(type), BUNDLED_CLIENT_PACKS).dialect;
        const dialect = overlay?.dialect ?? null;
        return dialect === null ? client === undefined : sameValue(client, clientViewOf(dialect));
      }),
    ).toEqual([]);
  });

  test("the SQL catalog and composer requirements and the composed capture hold on exactly the engines whose declared dialect supplies them", () => {
    const supplying = (supplies: (dialect: NonNullable<SqlDialect>) => boolean): string[] =>
      sorted(
        SHIPPED_DATABASE_TYPES.filter((type) => {
          const dialect = declared(type).agent.overlay?.dialect ?? null;
          return dialect !== null && supplies(dialect);
        }),
      );
    const catalog = supplying((dialect) => dialect.catalogRead !== null);

    expect(sorted(AGENT_REQUIREMENT_ENGINES["sql-catalog"])).toEqual(catalog);
    expect(sorted(AGENT_REQUIREMENT_ENGINES["sql-composers"])).toEqual(
      supplying((dialect) => dialect.catalogRead !== null && dialect.planEstimate !== null),
    );
    expect(sorted(enginesSupporting("catalogCapture"))).toEqual(
      supplying((dialect) => dialect.catalogCapture !== null),
    );
    // No legacy declaration supplies a catalog read since PostgreSQL's and DuckDB's moves into their provider packages (#3177), whose manifests state their own; the legacy declarations leave in M18a (backlog PP398).
    expect(catalog).toEqual([]);
  });

  test("each declaration's agent overlay holds exactly the members of the schema's overlay and SQL dialect", () => {
    const overlayMembers = sorted(Object.keys(SCHEMA.$defs.agentOverlay?.properties ?? {}));
    const dialectMembers = sorted(Object.keys(SQL_SERVER_DIALECT_MEMBERS));

    expect(overlayMembers).toEqual(["dialect", "grounding"]);
    expect(sorted(SCHEMA.$defs.agentOverlay?.required ?? [])).toEqual(overlayMembers);
    expect(
      overlayMembers.filter((member) => ![...ENGINE_OVERRIDABLE_SERVER_MEMBERS, "dialect"].includes(member)),
    ).toEqual([]);
    expect(sorted(Object.keys(SCHEMA.$defs.sqlDialect?.properties ?? {}))).toEqual(dialectMembers);
    expect(sorted(SCHEMA.$defs.sqlDialect?.required ?? [])).toEqual(dialectMembers);
    expect(
      differing((_type, d) => {
        const { overlay } = d.agent;
        if (overlay === null) return true;
        if (!sameList(sorted(Object.keys(overlay)), overlayMembers)) return false;
        return overlay.dialect === null || sameList(sorted(Object.keys(overlay.dialect)), dialectMembers);
      }),
    ).toEqual([]);
  });

  test("connection.dialog.order is the form's dialogOrder", () => {
    const matches = (type: BundledEngineId, d: BundledDeclaration): boolean => {
      const order = CONNECTION_FORM[type].dialogOrder;
      const declaredOrder = d.connection.dialog.order;
      return order === undefined ? declaredOrder === null : declaredOrder !== null && sameList(declaredOrder, order);
    };

    expect(differing(matches)).toEqual([]);
    // No bundled declaration states a dialog order, so each form reads none; the order a form draws when it has one is
    // held over a planted form in tests/unit/db/connection-fields/descriptors.test.ts.
    expect(SHIPPED_DATABASE_TYPES.filter((type) => declared(type).connection.dialog.order !== null)).toEqual([]);
  });

  test("connection.dialog.labels, hints and placeholders are the form's", () => {
    const text = (entry: { readonly text: string }) => entry.text;

    expect(
      differing((type, d) =>
        sameValue(byField(d.connection.dialog.labels, text), asMap(CONNECTION_FORM[type].fieldLabels)),
      ),
    ).toEqual([]);
    expect(
      differing((type, d) =>
        sameValue(byField(d.connection.dialog.hints, text), asMap(CONNECTION_FORM[type].fieldHints)),
      ),
    ).toEqual([]);
    expect(
      differing((type, d) =>
        sameValue(byField(d.connection.dialog.placeholders, text), asMap(CONNECTION_FORM[type].fieldPlaceholders)),
      ),
    ).toEqual([]);
    const emptyPlaceholders = SHIPPED_DATABASE_TYPES.flatMap((type) =>
      declared(type)
        .connection.dialog.placeholders.filter((entry) => entry.text === "")
        .map((entry) => `${type}.${entry.field}`),
    );
    // No shipped declaration states an empty placeholder since the last that did moved into its package; one that
    // states one again joins the walk above, and this list then names it.
    expect(emptyPlaceholders).toEqual([]);
  });

  test("connection.dialog.placement is the form's fieldPlacement", () => {
    expect(
      differing((type, d) =>
        sameValue(
          byField(d.connection.dialog.placement, (entry) => entry.where),
          asMap(CONNECTION_FORM[type].fieldPlacement),
        ),
      ),
    ).toEqual([]);
  });

  test("connection.dialog.options are the form's fieldOptions, choices in order", () => {
    const choices = (entry: { readonly choices: readonly { readonly value: string; readonly label: string }[] }) =>
      entry.choices.map(({ value, label }) => ({ value, label }));

    expect(
      differing((type, d) =>
        sameValue(byField(d.connection.dialog.options, choices), asMap(CONNECTION_FORM[type].fieldOptions)),
      ),
    ).toEqual([]);
  });

  test("connection.dialog.shownWhen and absentValues are the form's fieldShownWhen and fieldDefaults", () => {
    expect(
      differing((type, d) =>
        sameValue(
          byField(d.connection.dialog.shownWhen, ({ when }) => ({ field: when.field, equals: when.equals })),
          asMap(CONNECTION_FORM[type].fieldShownWhen),
        ),
      ),
    ).toEqual([]);
    expect(
      differing((type, d) =>
        sameValue(
          byField(d.connection.dialog.absentValues, (entry) => entry.value),
          asMap(CONNECTION_FORM[type].fieldDefaults),
        ),
      ),
    ).toEqual([]);
  });

  test("a form read from the declaration shows the same fields as the connection form for every value of each controlling field", () => {
    const outside = `outside-${crypto.randomUUID()}`;
    const matches = (type: BundledEngineId, d: BundledDeclaration): boolean => {
      const form = CONNECTION_FORM[type];
      const fromDeclaration: ConnectionFormSpec = {
        label: form.label,
        defaultPort: form.defaultPort,
        showConnectionStringToggle: form.showConnectionStringToggle,
        tlsModes: form.tlsModes,
        connectionFields: d.connection.fields as readonly ConnectionField[],
        fieldShownWhen: byField(d.connection.dialog.shownWhen, ({ when }) => ({
          field: when.field as ConnectionField,
          equals: when.equals,
        })),
        fieldDefaults: byField(d.connection.dialog.absentValues, (entry) => entry.value),
      };
      const controllers = new Set<ConnectionField>([
        ...Object.values(form.fieldShownWhen ?? {}).flatMap((condition) =>
          condition === undefined ? [] : [condition.field as ConnectionField],
        ),
        ...d.connection.dialog.shownWhen.map(({ when }) => when.field as ConnectionField),
      ]);
      return [...controllers].every((controller) => {
        const values: unknown[] = [
          ...(form.fieldOptions?.[controller] ?? []).map((choice) => choice.value),
          undefined,
          null,
          "",
          outside,
        ];
        return values.every((value) =>
          form.connectionFields.every(
            (field) =>
              connectionFieldShown(fromDeclaration, field, { [controller]: value }) ===
              connectionFieldShown(form, field, { [controller]: value }),
          ),
        );
      });
    };

    expect(differing(matches)).toEqual([]);
    // No shipped declaration states a shown-when condition now, so the walk reads every form's fields shown alone; the
    // condition's reader is held on planted entries in tests/unit/lib/db-ui-config.test.ts.
    expect(SHIPPED_DATABASE_TYPES.filter((type) => declared(type).connection.dialog.shownWhen.length > 0)).toEqual([]);
  });

  test("connection.hostUriSchemes is the form's hostAcceptsUri, in order", () => {
    expect(
      differing((type, d) => sameList(d.connection.hostUriSchemes, CONNECTION_FORM[type].hostAcceptsUri ?? [])),
    ).toEqual([]);
  });

  test("connection.credentialWarnings is the engine's CREDENTIAL_WARNINGS row, and the form reads that same row", () => {
    expect(differing((type, d) => sameValue(d.connection.credentialWarnings, CREDENTIAL_WARNINGS[type] ?? []))).toEqual(
      [],
    );
    expect(
      SHIPPED_DATABASE_TYPES.filter(
        (type) =>
          CREDENTIAL_WARNINGS[type] !== undefined &&
          CONNECTION_FORM[type].credentialWarnings !== CREDENTIAL_WARNINGS[type],
      ),
    ).toEqual([]);
  });

  test("connection.fieldRules are the form's fieldRules, each pattern by its source and flags", () => {
    const fromDeclaration = (d: BundledDeclaration) =>
      byField(d.connection.fieldRules, (rule) => ({
        required: rule.required,
        format:
          rule.format === null
            ? null
            : { source: rule.format.pattern.source, flags: rule.format.pattern.flags, sentence: rule.format.sentence },
        charRange: rule.charRange,
        check: rule.check !== null,
      }));
    const fromForm = (type: BundledEngineId) =>
      Object.fromEntries(
        Object.entries(asMap<ConnectionFieldRule>(CONNECTION_FORM[type].fieldRules)).map(([field, rule]) => [
          field,
          {
            required: rule.required ?? null,
            format:
              rule.format === undefined
                ? null
                : {
                    source: rule.format.pattern.source,
                    flags: rule.format.pattern.flags,
                    sentence: rule.format.sentence,
                  },
            charRange: rule.charRange === undefined ? null : { ...rule.charRange },
            check: rule.check !== undefined,
          },
        ]),
      );

    expect(differing((type, d) => sameValue(fromDeclaration(d), fromForm(type)))).toEqual([]);
    expect(SHIPPED_DATABASE_TYPES.filter((type) => declared(type).connection.fieldRules.length > 0).length).toBe(
      legacyEngineIds().filter((id) => censusOf(id).fieldRuleBaseOverrides !== null).length,
    );
  });

  test("a form whose rules are read from the declaration refuses exactly what the connection form refuses", () => {
    const corpus: readonly unknown[] = [
      undefined,
      null,
      "",
      "   ",
      "a",
      "x".repeat(600),
      "\u00e9t\u00e9",
      "a b",
      "default, kube-system,monitoring",
      "/prefix/c-m-12345",
      "5432",
      "70000",
      "`sales data`",
      "myorg-myaccount",
      "https://myorg-myaccount.example.com",
      "xy12345.privatelink",
      crypto.randomUUID(),
    ];
    const readForm = (type: BundledEngineId, d: BundledDeclaration): ConnectionFormSpec => {
      const form = CONNECTION_FORM[type];
      return {
        label: form.label,
        defaultPort: form.defaultPort,
        showConnectionStringToggle: form.showConnectionStringToggle,
        tlsModes: form.tlsModes,
        connectionFields: d.connection.fields as readonly ConnectionField[],
        fieldShownWhen: byField(d.connection.dialog.shownWhen, ({ when }) => ({
          field: when.field as ConnectionField,
          equals: when.equals,
        })),
        fieldDefaults: byField(d.connection.dialog.absentValues, (entry) => entry.value),
        fieldRules: byField(d.connection.fieldRules, (rule): ConnectionFieldRule => {
          const check = rule.check === null ? undefined : resolveNamed(type, rule.check);
          return {
            ...(rule.required === null ? {} : { required: rule.required }),
            ...(rule.format === null
              ? {}
              : {
                  format: {
                    pattern: new RegExp(rule.format.pattern.source, rule.format.pattern.flags),
                    sentence: rule.format.sentence,
                  },
                }),
            ...(rule.charRange === null ? {} : { charRange: rule.charRange }),
            ...(check === undefined ? {} : { check: check as ConnectionFieldRule["check"] }),
          };
        }),
      };
    };
    const matches = (type: BundledEngineId, d: BundledDeclaration): boolean => {
      const form = CONNECTION_FORM[type];
      const fromDeclaration = readForm(type, d);
      const controllers = [...new Set(d.connection.dialog.shownWhen.map(({ when }) => when.field))];
      const states: Record<string, unknown>[] = [
        {},
        ...controllers.flatMap((controller) =>
          [...(form.fieldOptions?.[controller as ConnectionField] ?? []).map((choice) => choice.value), undefined].map(
            (value) => ({ [controller]: value }),
          ),
        ),
      ];
      const fields = d.connection.fieldRules.map((rule) => rule.field as ConnectionField);
      const connection = (values: Record<string, unknown>) =>
        ({ id: `census-${type}`, name: `census-${type}`, type, ...values }) as DatabaseConnection;
      return states.every((state) =>
        corpus.every(
          (value) =>
            // Every rule field alone, so a later field's rule is reached past an earlier field's required rule.
            fields.every(
              (field) =>
                connectionFieldRefusal(
                  { ...fromDeclaration, connectionFields: [field] },
                  connection({ ...state, [field]: value }),
                ) ===
                connectionFieldRefusal(
                  { ...form, connectionFields: [field] },
                  connection({ ...state, [field]: value }),
                ),
            ) &&
            // And the whole form, every rule field holding the value, in field order.
            connectionFieldRefusal(
              fromDeclaration,
              connection({ ...Object.fromEntries(fields.map((field) => [field, value])), ...state }),
            ) ===
              connectionFieldRefusal(
                form,
                connection({ ...Object.fromEntries(fields.map((field) => [field, value])), ...state }),
              ),
        ),
      );
    };

    expect(differing(matches)).toEqual([]);
  });

  test("every function a declaration names is, through the census's own resolver, the very function the connection form runs", () => {
    const checks = SHIPPED_DATABASE_TYPES.flatMap((type) => {
      const form = CONNECTION_FORM[type];
      const { connection } = declared(type);
      const same = (name: string | null, held: unknown) =>
        name === null || (held !== undefined && resolveNamed(type, name) === held);
      const ruleChecks = connection.fieldRules.every((rule) =>
        same(rule.check, form.fieldRules?.[rule.field as ConnectionField]?.check),
      );
      const readers = same(connection.hostHint, form.hostHint) && same(connection.hostIdentity, form.hostIdentity);
      // Studio holds no importer (an import is read on the server by a package's), so no bundled declaration names one.
      const importer = connection.import === null && form.connectionImport === undefined;
      return ruleChecks && readers && importer ? [] : [type];
    });

    expect(checks).toEqual([]);
  });

  test("every function the connection form holds is named by its engine's declaration, and the resolver names nothing else", () => {
    expect(
      differing((type, d) => sameValue(sorted(functionPaths(CONNECTION_FORM[type], "")), sorted(namedSlotPaths(d)))),
    ).toEqual([]);
    const named = (type: DatabaseType): string[] => {
      const { connection } = declared(type);
      return [
        ...connection.fieldRules.flatMap((rule) => (rule.check === null ? [] : [rule.check])),
        ...(connection.hostHint === null ? [] : [connection.hostHint]),
        ...(connection.hostIdentity === null ? [] : [connection.hostIdentity]),
        ...(connection.import === null ? [] : [connection.import.importer]),
        ...connectionStringNames(declared(type)),
        ...sqlTextNames(declared(type)),
      ];
    };
    const unnamed = SHIPPED_DATABASE_TYPES.flatMap((type) =>
      Object.keys(censusOf(type).namedFunctions)
        .filter((name) => !named(type as DatabaseType).includes(name))
        .map((name) => `${type}.${name}`),
    );

    expect(unnamed).toEqual([]);
    expect(
      SHIPPED_DATABASE_TYPES.flatMap((type) => namedSlotPaths(declared(type)).map((slot) => `${type}.${slot}`)),
    ).toEqual([]);
  });

  test("connection.hostHint, hostIdentity and import are the form's, the import with its label", () => {
    expect(
      differing((type, d) => (d.connection.hostHint !== null) === (CONNECTION_FORM[type].hostHint !== undefined)),
    ).toEqual([]);
    expect(
      differing(
        (type, d) => (d.connection.hostIdentity !== null) === (CONNECTION_FORM[type].hostIdentity !== undefined),
      ),
    ).toEqual([]);
    expect(
      differing(
        (type, d) => (d.connection.import?.label ?? null) === (CONNECTION_FORM[type].connectionImport?.label ?? null),
      ),
    ).toEqual([]);
  });

  test("every member of a connection form entry has its member in the declaration", () => {
    const declaredAt: Readonly<Record<keyof ConnectionFormSpec, string>> = {
      label: "displayName",
      defaultPort: "connection.defaults",
      defaultHost: "connection.defaults",
      showConnectionStringToggle: "connection.connectionString",
      connectionFields: "connection.fields",
      declaredFields: "connection.declaredFields",
      fieldClasses: "connection.declaredFields",
      operatorOnlyFields: "connection.declaredFields",
      dialogOrder: "connection.dialog.order",
      fieldLabels: "connection.dialog.labels",
      fieldHints: "connection.dialog.hints",
      fieldPlaceholders: "connection.dialog.placeholders",
      fieldPlacement: "connection.dialog.placement",
      hostHint: "connection.hostHint",
      hostIdentity: "connection.hostIdentity",
      fieldRules: "connection.fieldRules",
      fieldOptions: "connection.dialog.options",
      fieldShownWhen: "connection.dialog.shownWhen",
      fieldDefaults: "connection.dialog.absentValues",
      showSslPanel: "connection.tls",
      tlsModes: "connection.tls.modes",
      hostAcceptsUri: "connection.hostUriSchemes",
      credentialWarnings: "connection.credentialWarnings",
      connectionImport: "connection.import",
    };
    const at = (value: unknown, dotted: string): unknown =>
      dotted.split(".").reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], value);

    expect(
      SHIPPED_DATABASE_TYPES.flatMap((type) =>
        Object.keys(CONNECTION_FORM[type])
          .filter((member) => !Object.hasOwn(declaredAt, member))
          .map((member) => `${type}.${member}`),
      ),
    ).toEqual([]);
    expect(differing((_type, d) => Object.values(declaredAt).every((member) => at(d, member) !== undefined))).toEqual(
      [],
    );
  });

  test("connection.connectionString.scheme is the row's scheme", () => {
    expect(differing((type, d) => d.connection.connectionString.scheme === CONNECTION_STRING[type].scheme)).toEqual([]);
    // Vacuity: some legacy engines state a scheme, and not every one.
    const schemed = SHIPPED_DATABASE_TYPES.filter((type) => declared(type).connection.connectionString.scheme !== null);
    // No legacy declaration states a scheme since PostgreSQL's, the last, moved into its provider package (#3177), until the legacy declarations leave in M18a (PP398).
    expect(schemed).toEqual([]);
  });

  test("connection.connectionString names a URL TLS reader, a paste reader and a seed check exactly where the row has one, the paste with its catch-all and formats in order", () => {
    const matches = (type: BundledEngineId, d: BundledDeclaration): boolean => {
      const row = CONNECTION_STRING[type];
      const { urlTls, paste, seedCheck } = d.connection.connectionString;
      const pasteMatches =
        row.paste === null || paste === null
          ? row.paste === paste
          : paste.catchAll === row.paste.catchAll && sameList(paste.formats, row.paste.formats);
      return (
        (urlTls !== null) === (row.readTls !== null) &&
        (seedCheck !== null) === (row.validateSeed !== null) &&
        pasteMatches
      );
    };
    const count = (has: (offer: BundledDeclaration["connection"]["connectionString"]) => boolean) =>
      SHIPPED_DATABASE_TYPES.filter((type) => has(declared(type).connection.connectionString)).length;

    expect(differing(matches)).toEqual([]);
    // No legacy declaration states a paste, a URL TLS reader or a seed check since PostgreSQL's, the last, moved into its provider package (#3177), until the legacy declarations leave in M18a (PP398), so every one
    // states none of them.
    expect(count((offer) => offer.paste !== null)).toBe(0);
    expect(count((offer) => offer.urlTls !== null)).toBe(0);
    expect(count((offer) => offer.seedCheck !== null)).toBe(0);
    expect(
      count(
        (offer) => offer.scheme === null && offer.urlTls === null && offer.paste === null && offer.seedCheck === null,
      ),
    ).toBe(SHIPPED_DATABASE_TYPES.length);
  });

  test("every function a connection string row holds is, through the census's own resolver, the very slot its declaration names", () => {
    const matches = (type: BundledEngineId, d: BundledDeclaration): boolean => {
      const row = CONNECTION_STRING[type];
      const { urlTls, paste, seedCheck } = d.connection.connectionString;
      const same = (name: string | null, held: unknown) =>
        name === null ? held === null : held !== null && resolveNamed(type, name) === held;
      // A paste reader is three operations under one name: the row's are the reader's, by identity, each one.
      const reader =
        paste === null || paste.reader === null
          ? undefined
          : (resolveNamed(type, paste.reader) as ConnectionStringPaste | undefined);
      const readerOperations =
        paste === null
          ? row.paste === null
          : reader !== undefined &&
            row.paste !== null &&
            typeof reader.claims === "function" &&
            row.paste.claims === reader.claims &&
            row.paste.names === reader.names &&
            row.paste.parse === reader.parse;
      return same(urlTls, row.readTls) && same(seedCheck, row.validateSeed) && readerOperations;
    };

    expect(differing(matches)).toEqual([]);
    // No legacy declaration names a URL TLS or paste reader since PostgreSQL's, the last, moved into its provider package (#3177), until the legacy declarations leave in M18a (PP398), so no
    // named slot is resolved here.
  });

  test("every function a connection string row holds is named by its engine's declaration", () => {
    expect(
      differing((type, d) =>
        sameValue(sorted(functionPaths(CONNECTION_STRING[type], "")), sorted(connectionStringSlotPaths(d))),
      ),
    ).toEqual([]);
    // No declaration names a connection string function since PostgreSQL's, the last, moved into its provider package (#3177), until the legacy declarations leave in M18a (PP398).
    expect(SHIPPED_DATABASE_TYPES.flatMap((type) => connectionStringSlotPaths(declared(type)))).toEqual([]);
  });

  test("ENGINE_URI_SCHEMES is the scheme of each declaration that states one", () => {
    const fromDeclarations = Object.fromEntries(
      SHIPPED_DATABASE_TYPES.flatMap((type) => {
        const { scheme } = declared(type).connection.connectionString;
        return scheme === null ? [] : [[type, scheme]];
      }),
    );

    expect(sameValue(ENGINE_URI_SCHEMES, fromDeclarations)).toBe(true);
  });

  test("the Paste URL box's formats are the declarations' formats in the engine picker's order", () => {
    const fromDeclarations = inPickerOrder(LEGACY_ENGINES.values())
      .flatMap(({ id }) => declared(id as DatabaseType).connection.connectionString.paste?.formats ?? [])
      .join(", ");

    expect(pasteFormatsText(LEGACY_ENGINES.values())).toBe(fromDeclarations);
  });

  test("core's paste order walks exactly the engines whose declaration names a paste reader, every catch-all after the rest", () => {
    const pasteOf = (type: DatabaseType) => declared(type).connection.connectionString.paste;
    const readers = SHIPPED_DATABASE_TYPES.filter((type) => pasteOf(type) !== null);
    const catchAlls = CONNECTION_STRING_PASTE_ORDER.map((type) => pasteOf(type)?.catchAll === true);
    const firstCatchAll = catchAlls.indexOf(true);

    expect(sorted(CONNECTION_STRING_PASTE_ORDER)).toEqual(sorted(readers));
    expect(new Set(CONNECTION_STRING_PASTE_ORDER).size).toBe(CONNECTION_STRING_PASTE_ORDER.length);
    // Every catch-all after the rest, whether or not a declaration names one: the paste tests hold the walk with a
    // planted catch-all (tests/unit/db/connection-string/paste.test.ts).
    expect(firstCatchAll === -1 || catchAlls.slice(firstCatchAll).every(Boolean)).toBe(true);
    expect(
      CONNECTION_STRING_PASTE_OVERLAPS.filter(
        ({ first, second }) => pasteOf(first) === null || pasteOf(second) === null,
      ),
    ).toEqual([]);
  });

  test("a parser walking core's paste order over the readers the declarations name parses and detects as the parser does", () => {
    const rows = CONNECTION_STRING_PASTE_ORDER.map((type) => {
      const paste = declared(type).connection.connectionString.paste;
      return {
        type,
        reader: (paste === null || paste.reader === null
          ? undefined
          : resolveNamed(type, paste.reader)) as ConnectionStringPaste,
      };
    });
    const parse = (input: string) => {
      const text = pasteText(input);
      if (!text) return null;
      const row = rows.find(({ reader }) => reader.claims(text));
      return row === undefined ? null : row.reader.parse(text);
    };
    const detect = (input: string) => {
      const text = input.trim().toLowerCase();
      return rows.find(({ reader }) => reader.names(text))?.type ?? null;
    };
    const schemes = SHIPPED_DATABASE_TYPES.flatMap((type) => {
      const { scheme } = declared(type).connection.connectionString;
      return scheme === null ? [] : [`${scheme}://h:1/d`];
    });
    const corpus = [
      ...CONNECTION_STRING_PASTE_OVERLAPS.map((overlap) => overlap.text),
      ...schemes,
      "postgresql://h/d",
      "mongodb+srv://h/d",
      "sqlserver://h",
      "http://h",
      "https://h:8443",
      "Server=h;Database=d",
      "sc://h:15002",
      "jdbc:sc://h:15002",
      "a text with a space",
      "",
      crypto.randomUUID(),
    ];

    // No declaration states a scheme since PostgreSQL's, the last, moved into its provider package (#3177), until the legacy declarations leave in M18a (PP398), so the walk reads none.
    expect(schemes).toEqual([]);
    expect(corpus.filter((text) => !Bun.deepEquals(parse(text), parseConnectionString(text)))).toEqual([]);
    expect(corpus.filter((text) => detect(text) !== detectConnectionStringType(text))).toEqual([]);
    // No text of the corpus parses since PostgreSQL's paste, the last legacy one, left with its move into its provider
    // package (#3177), so the walk is compared on refusals alone until the legacy declarations leave in M18a (PP398).
    expect(corpus.filter((text) => parseConnectionString(text) !== null)).toEqual([]);
  });

  test("every member of a connection string row has its member in the declaration", () => {
    const declaredAt: Readonly<Record<keyof ConnectionStringSpec, string>> = {
      scheme: "scheme",
      readTls: "urlTls",
      paste: "paste",
      validateSeed: "seedCheck",
    };
    const pasteDeclaredAt: Readonly<Record<keyof ConnectionStringPaste, string>> = {
      catchAll: "catchAll",
      claims: "reader",
      names: "reader",
      parse: "reader",
      formats: "formats",
    };

    expect(
      SHIPPED_DATABASE_TYPES.flatMap((type) => {
        const row = CONNECTION_STRING[type];
        return [
          ...Object.keys(row).filter((member) => !Object.hasOwn(declaredAt, member)),
          ...Object.keys(row.paste ?? {}).filter((member) => !Object.hasOwn(pasteDeclaredAt, member)),
        ].map((member) => `${type}.${member}`);
      }),
    ).toEqual([]);
    expect(
      differing((_type, d) => {
        const offer = d.connection.connectionString;
        const paste = offer.paste;
        return (
          Object.values(declaredAt).every((member) => Object.hasOwn(offer, member)) &&
          (paste === null || Object.values(pasteDeclaredAt).every((member) => Object.hasOwn(paste, member)))
        );
      }),
    ).toEqual([]);
  });

  test("editor.commitKeyword and editor.consentDeadline are the engine's EXECUTION_UI row", () => {
    const isRow = (d: BundledDeclaration, row: ExecutionUiSpec) =>
      d.editor.commitKeyword === row.commitKeyword && sameValue(d.editor.consentDeadline, row.consentDeadline);
    expect(differing((type, d) => isRow(d, EXECUTION_UI[type]))).toEqual([]);
    // Vacuity: the fixture engine's declaration, the embedded store's with its own commit keyword and the store's consent
    // deadline, is not the store's row, so the member is read and not taken as a constant.
    const libredb = declared("libredb");
    const fixture = fixtureEngineDeclaration(libredb);
    const keywordOnly = { ...fixture, editor: { ...fixture.editor, consentDeadline: libredb.editor.consentDeadline } };
    expect(keywordOnly.editor.commitKeyword).not.toBe(libredb.editor.commitKeyword);
    expect(isRow(libredb, EXECUTION_UI.libredb)).toBe(true);
    expect(isRow(keywordOnly, EXECUTION_UI.libredb)).toBe(false);
  });

  test("executionUiFor answers, for every engine, the spec its declaration states", () => {
    expect(
      differing((type, d) => {
        const spec: ExecutionUiSpec = {
          commitKeyword: d.editor.commitKeyword,
          consentDeadline:
            d.editor.consentDeadline === null
              ? null
              : { chip: d.editor.consentDeadline.chip, sentence: d.editor.consentDeadline.sentence },
        };
        return sameValue(executionUiFor(type), spec);
      }),
    ).toEqual([]);
  });

  test("every member of an execution UI row has its member in the declaration", () => {
    const declaredAt: Readonly<Record<keyof ExecutionUiSpec, string>> = {
      commitKeyword: "commitKeyword",
      consentDeadline: "consentDeadline",
    };
    const deadlineDeclaredAt: Readonly<Record<keyof ConsentDeadline, string>> = { chip: "chip", sentence: "sentence" };

    expect(
      SHIPPED_DATABASE_TYPES.flatMap((type) => {
        const row = EXECUTION_UI[type];
        return [
          ...Object.keys(row).filter((member) => !Object.hasOwn(declaredAt, member)),
          ...Object.keys(row.consentDeadline ?? {}).filter((member) => !Object.hasOwn(deadlineDeclaredAt, member)),
        ].map((member) => `${type}.${member}`);
      }),
    ).toEqual([]);
    expect(
      differing((_type, d) => {
        const deadline = d.editor.consentDeadline;
        return (
          Object.values(declaredAt).every((member) => Object.hasOwn(d.editor, member)) &&
          (deadline === null || Object.values(deadlineDeclaredAt).every((member) => Object.hasOwn(deadline, member)))
        );
      }),
    ).toEqual([]);
  });

  test("editor.fenceAliases are the aliases the bundled fence tags map to the engine", () => {
    expect(
      differing((type, d) => {
        const aliases = [...BUNDLED_FENCE_TAGS]
          .filter(([tag, engine]) => engine === type && tag !== type)
          .map(([tag]) => tag);
        return sameList(sorted(d.editor.fenceAliases), sorted(aliases));
      }),
    ).toEqual([]);
  });

  test("the bundled fence tags are the declarations' ids and aliases, and the generic fence tags the schema's", () => {
    const derived = Object.fromEntries(
      SHIPPED_DATABASE_TYPES.flatMap((type) => [
        [type, type],
        ...declared(type).editor.fenceAliases.map((alias) => [alias, type]),
      ]),
    );
    const aliases = SHIPPED_DATABASE_TYPES.flatMap((type) => declared(type).editor.fenceAliases);

    expect(Object.fromEntries(BUNDLED_FENCE_TAGS)).toEqual(derived);
    expect(BUNDLED_FENCE_TAGS.size).toBe(SHIPPED_DATABASE_TYPES.length + aliases.length);
    expect(GENERIC_FENCE_TAGS.filter((tag) => !isGenericFenceTag(tag) || BUNDLED_FENCE_TAGS.has(tag))).toEqual([]);
    expect(GENERIC_FENCE_TAGS.length).toBeGreaterThan(0);
  });

  test("a reader built from the declarations names and admits every fence tag as fenceTagEngine and isQueryFenceTag do", () => {
    const ids = new Set<string>(SHIPPED_DATABASE_TYPES);
    const aliasEngine = new Map<string, DatabaseType>(
      SHIPPED_DATABASE_TYPES.flatMap((type) => declared(type).editor.fenceAliases.map((alias) => [alias, type])),
    );
    const generic = new Set(GENERIC_FENCE_TAGS);
    const engineOf = (tag: string | undefined): DatabaseType | null => {
      if (tag === undefined) return null;
      if (ids.has(tag)) return tag as DatabaseType;
      return aliasEngine.get(tag) ?? null;
    };
    const holdsQuery = (tag: string | undefined): boolean =>
      tag === undefined || ids.has(tag) || aliasEngine.has(tag) || generic.has(tag);
    const corpus: (string | undefined)[] = [
      ...SHIPPED_DATABASE_TYPES,
      ...aliasEngine.keys(),
      "sql",
      "cql",
      "sh",
      "json",
      "presto",
      "es",
      "flux",
      "Postgres",
      "constructor",
      "__proto__",
      "toString",
      "",
      undefined,
      crypto.randomUUID(),
    ];

    expect(
      corpus.filter(
        (tag) =>
          engineOf(tag) !== fenceTagEngine(tag, BUNDLED_FENCE_TAGS) ||
          holdsQuery(tag) !== isQueryFenceTag(tag, BUNDLED_FENCE_TAGS),
      ),
    ).toEqual([]);
    // Vacuity: the corpus holds tags that name an engine, tags that hold a query and name none, and tags that hold none.
    expect(corpus.filter((tag) => engineOf(tag) !== null).length).toBe(ids.size + aliasEngine.size);
    expect(corpus.filter((tag) => holdsQuery(tag) && engineOf(tag) === null)).toEqual(["sql", "cql", undefined]);
    expect(corpus.filter((tag) => !holdsQuery(tag)).length).toBe(11);
  });

  test("editor.explainFormat is the format the engine's unconnected provider declares, null exactly where it supports no explain", () => {
    expect(
      differing((type, d) => {
        const capabilities = CAPABILITIES[type];
        return (
          d.editor.explainFormat === (capabilities.explainFormat ?? null) &&
          (d.editor.explainFormat === null) === !capabilities.supportsExplain
        );
      }),
    ).toEqual([]);
  });

  // The census reads every provider's capabilities: about 1.3 s idle, and it timed out at 5,003 ms on CI beside a 4-job
  // shard (run 46584628025), so it states 60 s, about twelve times that.
  test("the census reads each provider's capabilities in its stated environment, so a variable set where it runs changes none", async () => {
    const ambient = process.env[AMBIENT_VARIABLE];
    process.env[AMBIENT_VARIABLE] = AMBIENT_VALUE;
    try {
      // Vacuity: the variable changes what this process builds: LibreDB's provider is refused here.
      await expect(createDatabaseProvider(censusConnection("libredb"))).rejects.toThrow();
      const census = await readCensusCapabilities();

      expect(census.libredb).toEqual(CAPABILITIES.libredb);
      expect(census).toEqual(CAPABILITIES);
    } finally {
      if (ambient === undefined) delete process.env[AMBIENT_VARIABLE];
      else process.env[AMBIENT_VARIABLE] = ambient;
    }
  }, 60_000);

  test("every declared explain format has Studio's strategy for it", () => {
    const formats = SHIPPED_DATABASE_TYPES.map((type) => declared(type).editor.explainFormat).filter(
      (format) => format !== null,
    );

    // Each format is read through Studio's own list of the formats it holds a strategy for, so one it holds none for
    // finds no strategy.
    const strategyOf = (format: string) => getExplainStrategy(EXPLAIN_FORMATS.find((held) => held === format));

    // No legacy declaration states an explain format since PostgreSQL's and DuckDB's moves into their provider packages (#3177), whose manifests state their own; the legacy declarations leave in M18a (backlog PP398).
    expect(formats).toEqual([]);
    expect(formats.filter((format) => strategyOf(format)?.format !== format)).toEqual([]);
  });

  test("editor.dialect is the provider's query dialect with its QUERY_DIALECTS row", () => {
    expect(
      differing((type, d) => {
        const dialect = CAPABILITIES[type].queryDialect;
        if (dialect === undefined) return d.editor.dialect === null;
        if (!isQueryDialect(dialect)) return false;
        const row = QUERY_DIALECTS[dialect];
        return sameValue(d.editor.dialect, {
          name: dialect,
          offersColumnProfiling: row.offersColumnProfiling,
          offersCodeGeneration: row.offersCodeGeneration,
          offersCountQuery: row.offersCountQuery,
          offersSqlExport: row.offersSqlExport,
          historyMask: row.historyMask,
          generators: row.generators,
        });
      }),
    ).toEqual([]);
  });

  test("QUERY_DIALECTS is the dialect rows the declarations state, one per dialect, each opening tabs of its own name", () => {
    const derived = derivedDialects();

    expect(sorted(Object.keys(derived))).toEqual(sorted(Object.keys(QUERY_DIALECTS)));
    expect(
      Object.entries(QUERY_DIALECTS)
        .filter(([dialect, spec]) => spec.tabType !== dialect)
        .map(([dialect]) => dialect),
    ).toEqual([]);
    expect(
      (Object.keys(QUERY_DIALECTS) as BundledQueryDialect[]).filter(
        (dialect) => !sameValue(derived[dialect], QUERY_DIALECTS[dialect]),
      ),
    ).toEqual([]);
  });

  test("history keeps no value of a flag the declarations name, as it keeps none of the registry's", () => {
    const derived = derivedDialects();
    const dialects = Object.keys(QUERY_DIALECTS) as BundledQueryDialect[];

    expect(
      dialects.filter((dialect) => !sameValue(historyMaskOf(derived[dialect]), historyMaskOf(QUERY_DIALECTS[dialect]))),
    ).toEqual([]);
    // Vacuity: a declaration stating a masked dialect is projected into a row history reads the mask from, held on a
    // planted declaration.
    const projected = projectQueryEditorFacts([plantedMaskedDeclaration()]).queryDialects[PLANTED_MASKED_DIALECT.name];
    expect(historyMaskOf(projected)).toEqual(PLANTED_MASKED_DIALECT.historyMask);
  });

  test("every member of a dialect row has its member in the declaration", () => {
    const declaredAt: Readonly<Record<keyof DialectSpec, string>> = {
      tabType: "name",
      offersColumnProfiling: "offersColumnProfiling",
      offersCodeGeneration: "offersCodeGeneration",
      offersCountQuery: "offersCountQuery",
      offersSqlExport: "offersSqlExport",
      historyMask: "historyMask",
      generators: "generators",
    };
    const maskDeclaredAt: Readonly<Record<keyof NonNullable<DialectSpec["historyMask"]>, string>> = {
      credentialFlags: "credentialFlags",
    };

    expect(
      Object.entries(QUERY_DIALECTS).flatMap(([dialect, row]) =>
        [
          ...Object.keys(row).filter((member) => !Object.hasOwn(declaredAt, member)),
          ...Object.keys(row.historyMask ?? {}).filter((member) => !Object.hasOwn(maskDeclaredAt, member)),
        ].map((member) => `${dialect}.${member}`),
      ),
    ).toEqual([]);
    expect(
      differing((_type, d) => {
        const row = d.editor.dialect;
        if (row === null) return true;
        const mask = row.historyMask;
        return (
          Object.values(declaredAt).every((member) => Object.hasOwn(row, member)) &&
          (mask === null || Object.values(maskDeclaredAt).every((member) => Object.hasOwn(mask, member)))
        );
      }),
    ).toEqual([]);
  });

  test("sqlText.readsSqlText is the engine's SQL_GRAMMAR row's", () => {
    expect(differing((type, d) => d.sqlText.readsSqlText === SQL_GRAMMAR[type].readsSqlText)).toEqual([]);
    // Every shipped engine reads SQL text since MongoDB's move took the last one that does not (backlog PP383).
    expect(new Set(SHIPPED_DATABASE_TYPES.map((type) => declared(type).sqlText.readsSqlText)).size).toBe(1);
  });

  test("sqlText.grammar is the row's grammar, each fact the row leaves out at its reading when left out and each trailing limit clause by its source and flags", () => {
    expect(differing((type, d) => sameValue(d.sqlText.grammar, declaredGrammar(SQL_GRAMMAR[type].grammar)))).toEqual(
      [],
    );
    // Vacuity: some row states each nullable fact and some row leaves it out, and some row declares more than one
    // clause, whose order sameValue keeps. No row states confirmConfigKeys since Apache
    // Spark's provider, the one that did, moved into a package, so the fact is not held here. No legacy row states the
    // single-quote reading since Elasticsearch, the one that did, moved into its provider package, and none states the
    // double-quote reading or turns tagged runs off since Snowflake's move (backlog PP392), so neither is read here.
    const facts = SHIPPED_DATABASE_TYPES.map((type) => declared(type).sqlText.grammar);
    for (const member of ["doubleQuoteBackslashEscapes", "singleQuoteBackslashEscapes"] as const) {
      expect(facts.some((grammar) => grammar[member] === null)).toBe(true);
    }
    // No legacy row declares a trailing limit clause since PostgreSQL's, the last, moved into its provider package
    // (#3177), so the order of several is not read here.
  });

  test("a grammar read from the declaration reads every statement of the census corpus as the row's grammar does", () => {
    const corpus = censusCorpus();

    expect(
      differing((type, d) => {
        const row = SQL_GRAMMAR[type].grammar;
        const read = grammarFromDeclaration(d);
        return (
          sameList(
            read.trailingLimitClauses.map(({ source, flags }) => `/${source}/${flags}`),
            row.trailingLimitClauses.map(({ source, flags }) => `/${source}/${flags}`),
          ) && corpus.every((sql) => sameValue(readings(sql, read), readings(sql, row)))
        );
      }),
    ).toEqual([]);
    // Vacuity: the corpus reads differently under many engines' grammars, so it reaches the facts that tell them apart.
    const answers = new Set(
      SHIPPED_DATABASE_TYPES.map((type) =>
        JSON.stringify(corpus.map((sql) => readings(sql, SQL_GRAMMAR[type].grammar))),
      ),
    );
    // The legacy fleet shrank with each move to LibreDB alone, so no two engines' readings are left to differ since PostgreSQL's and DuckDB's moves into their provider packages (#3177), whose manifests state their own; the legacy declarations leave in M18a (backlog PP398).
    expect(answers.size).toBe(1);
  });

  test("sqlText.redaction is the row's redaction", () => {
    // The row is the engine record's grant, composed into the statement redaction the query event log reads.
    expect(differing((type, d) => sameValue(d.sqlText.redaction, declaredRedaction(statementRedaction(type))))).toEqual(
      [],
    );
    // A command reader is a provider package's alone, since no legacy engine reads its statements as commands, and no
    // legacy declaration states a SQL redaction since PostgreSQL's and DuckDB's moves into their provider packages
    // (#3177): LibreDB's states none, so only that kind is read here until the legacy declarations leave in M18a
    // (backlog PP398).
    const redactions = SHIPPED_DATABASE_TYPES.map((type) => declared(type).sqlText.redaction);
    expect([...new Set(redactions.map(({ kind }) => kind))]).toEqual(["none"]);
  });

  test("each declaration's SQL text claims are its legacy row's: readsSqlText, the exempt forms, the redaction and the grammar's SHA-256", () => {
    // The grant reader hands a legacy engine its row's redaction and grammar digest as its request, so the request
    // equals the declaration only while each declaration states its row's.
    expect(differing((type, d) => d.sqlText.readsSqlText === readsSqlTextRow[type])).toEqual([]);
    expect(
      differing((type, d) => sameValue(d.sqlText.grammar.confirmExemptForms, confirmExemptFormsRow[type])),
    ).toEqual([]);
    expect(differing((type, d) => sameValue(d.sqlText.redaction, redactionRow[type]))).toEqual([]);
    expect(differing((type, d) => grammarSha256(d.sqlText.grammar) === grammarSha256Row[type])).toEqual([]);
    // Vacuity: one reading of the text since MongoDB's move took the last legacy engine whose text is not SQL, and no
    // legacy row grants an exempt form since the last that did moved into its package, so the exempt forms compared
    // above are every row's empty list.
    expect(new Set(Object.values(readsSqlTextRow)).size).toBe(1);
    expect(Object.values(confirmExemptFormsRow).some((forms) => forms.length > 0)).toBe(false);
  });

  test("sqlText.updateTarget is the row's, each word set in its order", () => {
    expect(
      differing((type, d) => {
        const row = SQL_GRAMMAR[type].updateTarget;
        const words = d.sqlText.updateTarget;
        return (
          words.dashCommentNeedsSeparator === row.dashCommentNeedsSeparator &&
          sameList(words.extraQueryOpeners, [...row.extraQueryOpeners]) &&
          sameList(words.extraSetOperators, [...row.extraSetOperators])
        );
      }),
    ).toEqual([]);
    // No shipped declaration states an extra query opener since DuckDB's PIVOT, UNPIVOT, UNNEST, SUMMARIZE, DESCRIBE and
    // SHOW moved into its provider package, whose manifest states them; the census holds them empty, so it fails once a
    // declaration states one. No shipped declaration states an extra set operator since Oracle's MINUS moved into its provider package (a
    // planted engine states one in tests/unit/sql/update-target.test.ts); the census holds them empty, so it fails once a
    // declaration states one. No legacy engine states a dash comment that needs a separator since MySQL's move into its
    // provider package, whose manifest states it.
    const targets = SHIPPED_DATABASE_TYPES.map((type) => declared(type).sqlText.updateTarget);
    expect(targets.filter((target) => target.extraQueryOpeners.length > 0)).toEqual([]);
    expect(targets.filter((target) => target.extraSetOperators.length > 0)).toEqual([]);
  });

  test("sqlText.completion names a segment formatter and a quoted qualifier reader exactly where the row has one", () => {
    expect(
      differing((type, d) => {
        const row = SQL_GRAMMAR[type].completion;
        return sameValue(d.sqlText.completion, {
          formatSegment: row.formatSegment === null ? null : "formatSegment",
          readQuotedQualifier: row.readQuotedQualifier === null ? null : "readQuotedQualifier",
        });
      }),
    ).toEqual([]);
  });

  test("every function a grammar row or a statement redaction holds is, through the census's own resolver, the very slot its declaration names", () => {
    expect(
      differing((type, d) => {
        const row = SQL_GRAMMAR[type];
        const { redaction, completion } = d.sqlText;
        const same = (name: string | null, held: unknown) =>
          name === null || (typeof held === "function" && resolveNamed(type, name) === held);
        return (
          (redaction.kind !== "command" || same(redaction.reader, commandReader(statementRedaction(type)))) &&
          same(completion.formatSegment, row.completion.formatSegment) &&
          same(completion.readQuotedQualifier, row.completion.readQuotedQualifier)
        );
      }),
    ).toEqual([]);
    // No legacy declaration names a completion reader since PostgreSQL's, the last, moved into its provider package (#3177), until the legacy declarations leave in M18a (PP398), so no named
    // slot is resolved here.
  });

  test("every function a grammar row or a statement redaction holds is named by its engine's declaration", () => {
    expect(
      differing((type, d) =>
        sameValue(sorted(functionPaths(statementFunctions(type), "")), sorted(sqlTextSlotPaths(d))),
      ),
    ).toEqual([]);
    expect(
      sorted(
        SHIPPED_DATABASE_TYPES.flatMap((type) => sqlTextSlotPaths(declared(type)).map((slot) => `${type}.${slot}`)),
      ),
    ).toEqual(
      sorted(
        legacyEngineIds().flatMap((id) =>
          (censusOf(id).grammarFunctionModule?.slots ?? []).map((slot) => `${id}.${slot}`),
        ),
      ),
    );
  });

  test("every member of a grammar row has its member in the declaration", () => {
    const specDeclaredAt: Readonly<Record<keyof SqlGrammarSpec, string>> = {
      grammar: "grammar",
      readsSqlText: "readsSqlText",
      updateTarget: "updateTarget",
      completion: "completion",
    };
    const grammarDeclaredAt: Readonly<Record<keyof SqlGrammar, string>> = {
      hash: "hash",
      bracket: "bracket",
      blockComment: "blockComment",
      alternateQuoting: "alternateQuoting",
      doubleSlashComment: "doubleSlashComment",
      backslashAlwaysEscapes: "backslashAlwaysEscapes",
      tripleQuotedStrings: "tripleQuotedStrings",
      backtickBackslashEscapes: "backtickBackslashEscapes",
      dollarTags: "dollarTags",
      doubleQuoteBackslashEscapes: "doubleQuoteBackslashEscapes",
      singleQuoteBackslashEscapes: "singleQuoteBackslashEscapes",
      rawStrings: "rawStrings",
      hintsAreCode: "hintsAreCode",
      lineCommentBackslashContinues: "lineCommentBackslashContinues",
      lineCommentEndsAtCarriageReturn: "lineCommentEndsAtCarriageReturn",
      script: "script",
      trailingLimitClauses: "trailingLimitClauses",
      nonNumericRowBounds: "nonNumericRowBounds",
      confirmForms: "confirmForms",
      confirmCodeForms: "confirmCodeForms",
      confirmFormsWhen: "confirmFormsWhen",
      confirmExemptForms: "confirmExemptForms",
      formatterLanguage: "formatterLanguage",
      completionWords: "completionWords",
      confirmConfigKeys: "confirmConfigKeys",
      explainExecutesWithAnalyze: "explainExecutesWithAnalyze",
    };
    const scriptDeclaredAt: Readonly<Record<keyof ScriptGrammar, string>> = {
      blocks: "blocks",
      separatorLine: "separatorLine",
      unit: "unit",
      terminatedStatements: "terminatedStatements",
    };
    const redactionDeclaredAt: Readonly<Record<RedactionMember, string>> = {
      kind: "kind",
      nameQuote: "nameQuote",
      read: "reader",
    };
    const updateTargetDeclaredAt: Readonly<Record<keyof UpdateTargetGrammar, string>> = {
      dashCommentNeedsSeparator: "dashCommentNeedsSeparator",
      extraQueryOpeners: "extraQueryOpeners",
      extraSetOperators: "extraSetOperators",
    };
    const completionDeclaredAt: Readonly<Record<keyof CompletionQuoting, string>> = {
      formatSegment: "formatSegment",
      readQuotedQualifier: "readQuotedQualifier",
    };
    const unplaced = (row: object, declaredAt: object, at: string) =>
      Object.keys(row)
        .filter((member) => !Object.hasOwn(declaredAt, member))
        .map((member) => `${at}${member}`);
    const placed = (declaration: object, declaredAt: object) =>
      Object.values(declaredAt).every((member) => Object.hasOwn(declaration, member));

    expect(
      SHIPPED_DATABASE_TYPES.flatMap((type) => {
        const row = SQL_GRAMMAR[type];
        return [
          ...unplaced(row, specDeclaredAt, ""),
          ...unplaced(row.grammar, grammarDeclaredAt, "grammar."),
          ...unplaced(row.grammar.script, scriptDeclaredAt, "grammar.script."),
          ...unplaced(statementRedaction(type), redactionDeclaredAt, "redaction."),
          ...unplaced(row.updateTarget, updateTargetDeclaredAt, "updateTarget."),
          ...unplaced(row.completion, completionDeclaredAt, "completion."),
        ].map((member) => `${type}.${member}`);
      }),
    ).toEqual([]);
    expect(
      differing((type, d) => {
        const { sqlText } = d;
        const redaction = Object.entries(redactionDeclaredAt).every(
          ([member, declaredMember]) =>
            Object.hasOwn(statementRedaction(type), member) === Object.hasOwn(sqlText.redaction, declaredMember),
        );
        return (
          placed(sqlText, specDeclaredAt) &&
          placed(sqlText.grammar, grammarDeclaredAt) &&
          placed(sqlText.grammar.script, scriptDeclaredAt) &&
          redaction &&
          placed(sqlText.updateTarget, updateTargetDeclaredAt) &&
          placed(sqlText.completion, completionDeclaredAt)
        );
      }),
    ).toEqual([]);
  });

  test("sqlWriting.inlineEdit is the row's, each type name set in its order and float64 as all where every key is", () => {
    expect(
      differing((type, d) => {
        const row = SQL_WRITING[type].inlineEdit;
        const edit = d.sqlWriting.inlineEdit;
        const float64 =
          row.float64TypeNames === "all"
            ? edit.float64TypeNames === "all"
            : edit.float64TypeNames !== "all" && sameList(edit.float64TypeNames, [...row.float64TypeNames]);
        return (
          sameList(edit.instantTypeNames, [...row.instantTypeNames]) &&
          sameList(edit.exactDecimalTypeNames, [...row.exactDecimalTypeNames]) &&
          float64
        );
      }),
    ).toEqual([]);
    // Vacuity: some engine lists its float64 names, and the lists hold more than one name, so their order is read.
    const edits = SHIPPED_DATABASE_TYPES.map((type) => declared(type).sqlWriting.inlineEdit);
    expect(edits.some((edit) => edit.float64TypeNames !== "all" && edit.float64TypeNames.length > 1)).toBe(true);
    expect(edits.some((edit) => edit.instantTypeNames.length > 1 && edit.exactDecimalTypeNames.length > 1)).toBe(true);
  });

  test("sqlWriting.export states the row's DDL types, standing-alone names, bare spellings, non-finite literals and insert form", () => {
    expect(
      differing((type, d) => {
        const row = SQL_WRITING[type].export;
        const facts = d.sqlWriting.export;
        return (
          sameValue(facts.ddlTypes, row.ddlTypes) &&
          sameList(Object.keys(facts.ddlTypes), TYPE_FAMILY_KINDS) &&
          sameList(facts.standsAlone, [...row.standsAlone]) &&
          sameList(
            facts.bareSpelling.map(({ name, spelling }) => `${name}=${spelling}`),
            Object.entries(row.bareSpelling).map(([name, spelling]) => `${name}=${spelling}`),
          ) &&
          sameValue(facts.nonFinite, row.nonFinite) &&
          facts.insertForm === row.insertForm
        );
      }),
    ).toEqual([]);
    // Vacuity: some engine states a bare spelling, a standing-alone name and a non-finite literal other than NULL; no two
    // legacy engines state different numeric DDL types since Oracle's move into its provider package (backlog PP395). No shipped engine writes its INSERT as a SELECT since the last that did moved into its package,
    // and one bare spelling is the most a legacy engine states since MySQL's move into its provider package, whose
    // manifest states its several.
    const facts = SHIPPED_DATABASE_TYPES.map((type) => declared(type).sqlWriting.export);
    // No legacy engine states a bare spelling, a standing-alone name or a non-finite literal other than NULL since
    // PostgreSQL's and DuckDB's moves into their provider packages (#3177), whose manifests state theirs; the census
    // holds them empty until the legacy declarations leave in M18a (backlog PP398).
    expect(facts.filter((fact) => fact.standsAlone.length > 0)).toEqual([]);
    expect(facts.some((fact) => fact.insertForm === "select")).toBe(false);
    expect(facts.filter((fact) => Object.values(fact.nonFinite).some((literal) => literal !== "NULL"))).toEqual([]);
  });

  test("sqlWriting.export.typeVocabulary is the row's, its bare type families grouped by kind and each pattern by its source and flags", () => {
    const pattern = ({ source, flags }: RegExp) => ({ source, flags });
    expect(
      differing((type, d) => {
        const row = SQL_WRITING[type].export.typeVocabulary;
        const vocabulary = d.sqlWriting.export.typeVocabulary;
        const families = vocabulary.bareTypeFamily as Readonly<Record<InferredKind, readonly string[]>>;
        const readBack = TYPE_FAMILY_KINDS.flatMap((kind) => families[kind].map((name) => [name, kind] as const));
        return (
          sameList(Object.keys(families), TYPE_FAMILY_KINDS) &&
          readBack.length === Object.keys(row.bareTypeFamily).length &&
          sameValue(Object.fromEntries(readBack), row.bareTypeFamily) &&
          sameValue(vocabulary.floatType, pattern(row.floatType)) &&
          sameValue(vocabulary.exactNumericType, pattern(row.exactNumericType)) &&
          sameValue(vocabulary.numericWrapper, pattern(row.numericWrapper))
        );
      }),
    ).toEqual([]);
    // Vacuity: the families span several kinds and the patterns carry flags, so neither is read back as a constant.
    const vocabulary = declared("libredb").sqlWriting.export.typeVocabulary;
    expect(TYPE_FAMILY_KINDS.filter((kind) => vocabulary.bareTypeFamily[kind].length > 0).length).toBeGreaterThan(3);
    expect(vocabulary.floatType.flags).toBe("i");
  });

  test("sqlWriting.export.createTableKey carries the row's note where the row has a key", () => {
    expect(
      differing((type, d) => {
        const row = SQL_WRITING[type].export.createTableKey;
        const key = d.sqlWriting.export.createTableKey;
        return row === undefined ? key === null : key !== null && key.note === row.note;
      }),
    ).toEqual([]);
    // No engine Studio bundles has a key the result cannot supply since Apache Cassandra's move into its provider
    // package (UNNAMED_SLOTS), so every row read here states none.
    expect(SHIPPED_DATABASE_TYPES.some((type) => declared(type).sqlWriting.export.createTableKey !== null)).toBe(false);
  });

  test("every name an SQL writing declaration states is a shared function's vocabulary name or its member's slot, and Studio's SQL writing function table binds it there to the function the engine's row runs", () => {
    const slots = DECLARED_SLOTS as Readonly<Record<string, { readonly path: string }>>;
    const sharedAt = (path: string, name: string) => {
      const slot = SQL_WRITING_SHARED_SLOTS[path];
      return slot !== undefined && (SHARED_SQL_WRITING_FUNCTIONS[slot] as readonly string[]).includes(name);
    };
    expect(
      SHIPPED_DATABASE_TYPES.flatMap((type) =>
        sqlWritingNames(declared(type)).flatMap(([path, name]) => {
          const held = valueAt(SQL_WRITING[type], path);
          const bound = sqlWritingBinding(type, path, name);
          const isSlot = slots[name]?.path === path;
          return (isSlot || sharedAt(path, name)) && typeof bound === "function" && bound === held
            ? []
            : [`${type}:${path}=${name}`];
        }),
      ),
    ).toEqual([]);
    // Vacuity: the schema states every slot of the table as a function member, and the declarations name them, most by
    // a shared function's vocabulary name and the rest by the slot's own name.
    expect(sorted(SQL_WRITING_FUNCTION_PATHS)).toEqual(sorted(tablePaths("SQL_WRITING")));
    expect(sorted(Object.keys(SQL_WRITING_SLOT_KINDS))).toEqual(sorted(tablePaths("SQL_WRITING")));
    expect(sorted(Object.keys(SQL_WRITING_SHARED_SLOTS))).toEqual(sorted(tablePaths("SQL_WRITING")));
    const names = SHIPPED_DATABASE_TYPES.flatMap((type) => sqlWritingNames(declared(type)));
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter(([path, name]) => sharedAt(path, name)).length).toBeGreaterThan(0);
    // No legacy declaration names a slot's own function since PostgreSQL's typed literal left with its move (#3177;
    // backlog PP398).
    expect(names.filter(([path, name]) => slots[name]?.path === path)).toEqual([]);
  });

  test("every function an SQL writing row holds is named at its slot by its engine's declaration, and no slot the row leaves empty is named", () => {
    expect(
      SHIPPED_DATABASE_TYPES.flatMap((type) =>
        functionPaths(SQL_WRITING[type], "").flatMap((path) => {
          const name = valueAt(declared(type).sqlWriting, path);
          const held = valueAt(SQL_WRITING[type], path);
          return typeof name === "string" && sqlWritingBinding(type, path, name) === held ? [] : [`${type}:${path}`];
        }),
      ),
    ).toEqual([]);
    expect(
      SHIPPED_DATABASE_TYPES.flatMap((type) =>
        sqlWritingNames(declared(type)).flatMap(([path, name]) =>
          typeof valueAt(SQL_WRITING[type], path) === "function" ? [] : [`${type}:${path}=${name}`],
        ),
      ),
    ).toEqual([]);
  });

  /**
   * The slots no shipped engine's declaration names and no row fills: the SQL generator table and select forms and the
   * export's declaration from a sample, which Studio binds only to its own engines' functions, and which no shipped
   * declaration states since the last engine stating each moved into a package that states none (the parity ledger's
   * open treeClickRequest and exportTypedLiterals gaps); the export's declared type rewrite and CREATE TABLE key, the
   * migration DDL's CREATE TABLE refusal and the agent overlay's grounding override, which only Apache Cassandra's
   * declaration named before its move into a package that states none of them (the parity ledger's
   * cassandra/exportTypedLiterals, cassandra/exportCreateTableKey, cassandra/migrationDdl and
   * cassandra/agentPlanningRules gaps); and the SQL generator quote, which MySQL's and Oracle's declarations named, and
   * the SQL generator select list, the temporal literal, the bound edit and the export's column writers, which Oracle's
   * declaration alone named until Oracle moved into its provider
   * package, whose manifest states none of them; and the placeholder, the typed literal, the CREATE TABLE key clauses and
   * every written migration DDL statement, which PostgreSQL's and DuckDB's legacy rows filled until both moved into their
   * provider packages (#3177), whose manifests name the shared functions instead (backlog PP398). The census holds the
   * list to exactly those slots, so it fails once a declaration names one again.
   */
  const UNNAMED_SLOTS: readonly DeclaredSlotName[] = [
    "placeholder",
    "typedLiteral",
    "createTablePrimaryKey",
    "createTableForeignKey",
    "columnDef",
    "createIndex",
    "dropIndex",
    "addForeignKey",
    "dropForeignKey",
    "addColumn",
    "dropColumn",
    "modifyColumn",
    "dropTable",
    "generatorQuote",
    "declareFromSample",
    "generatorTable",
    "generatorSelect",
    "rewriteDeclared",
    "createTableKeyClause",
    "createTableRefusal",
    "groundingOverride",
    "generatorSelectList",
    "temporalLiteral",
    "boundEdit",
    "columnWriters",
    // The catalog read's retry: PostgreSQL's legacy overlay, the one that named it, moved into its provider package
    // (#3177), whose manifest states none, since Studio binds no function at either slot (gap postgres/agentCatalogRetry).
    "retryMatches",
    "retryRewrite",
  ];

  test("every slot of the census's slot table is filled by some shipped row of its table, or named only by package engines' declarations, but the slots no shipped declaration names", () => {
    const names = Object.keys(DECLARED_SLOTS) as DeclaredSlotName[];

    const fills = (type: BundledEngineId, name: DeclaredSlotName) => {
      const row = moduleRow(DECLARED_SLOTS[name].table, type);
      return row !== undefined && typeof slotFunction(row, name) === "function";
    };
    // A slot that only bundled package engines' declarations name is filled by their packages, not by a row here: the
    // SDK refuses a package whose declaration names a slot without exporting its function (define-provider's
    // function-missing).
    const packageNamed = (name: DeclaredSlotName) =>
      shippedEngines().some(
        ({ layout, declaration }) =>
          layout === "package" &&
          valueAt(
            SLOT_SECTION[DECLARED_SLOTS[name].table](declaration as BundledDeclaration),
            DECLARED_SLOTS[name].path,
          ) === name,
      );

    // A slot Studio's SQL writing function table binds no function at is named by no declaration: insertDocuments,
    // whose one function left with MongoDB's move into its provider package. Its removal is the post-move sweep's
    // (m18a-parity-sweep, #3146); until then it is listed here, and refused here the day a row or a package fills it.
    const unbound: readonly DeclaredSlotName[] = ["insertDocuments"];
    expect(
      names.filter((name) => !SHIPPED_DATABASE_TYPES.some((type) => fills(type, name)) && !packageNamed(name)),
    ).toEqual(names.filter((name) => UNNAMED_SLOTS.includes(name) || unbound.includes(name)));
    expect(names.length).toBe(42);
    expect(names.filter((name) => DECLARED_SLOTS[name].table === "MIGRATION_DDL").length).toBe(12);
    expect(names.filter((name) => DECLARED_SLOTS[name].table === "SQL_GENERATOR_FORMS").length).toBe(4);
    expect(names.filter((name) => DECLARED_SLOTS[name].table === "AGENT_SERVER_OVERLAY").length).toBe(13);
  });

  test("every member of an SQL writing row has its member in the declaration", () => {
    const specDeclaredAt: Readonly<Record<keyof SqlWritingSpec, string>> = {
      escapeLiteral: "escapeLiteral",
      unescapeLiteral: "unescapeLiteral",
      quoteIdentifier: "quoteIdentifier",
      placeholder: "placeholder",
      temporalLiteral: "temporalLiteral",
      inlineEdit: "inlineEdit",
      export: "export",
      insertDocuments: "insertDocuments",
    };
    const inlineEditDeclaredAt: Readonly<Record<keyof InlineEditSpec, string>> = {
      instantTypeNames: "instantTypeNames",
      exactDecimalTypeNames: "exactDecimalTypeNames",
      float64TypeNames: "float64TypeNames",
      boundEdit: "boundEdit",
    };
    const exportDeclaredAt: Readonly<Record<keyof ExportSpec, string>> = {
      ddlTypes: "ddlTypes",
      standsAlone: "standsAlone",
      bareSpelling: "bareSpelling",
      typeVocabulary: "typeVocabulary",
      binaryLiteral: "binaryLiteral",
      nonFinite: "nonFinite",
      insertForm: "insertForm",
      rewriteDeclared: "rewriteDeclared",
      declareFromSample: "declareFromSample",
      typedLiteral: "typedLiteral",
      columnWriters: "columnWriters",
      createTableKey: "createTableKey",
    };
    const vocabularyDeclaredAt: Readonly<Record<keyof ExportTypeVocabulary, string>> = {
      bareTypeFamily: "bareTypeFamily",
      floatType: "floatType",
      exactNumericType: "exactNumericType",
      numericWrapper: "numericWrapper",
    };
    const kindDeclaredAt: Readonly<Record<InferredKind, string>> = {
      text: "text",
      integer: "integer",
      numeric: "numeric",
      boolean: "boolean",
      timestamp: "timestamp",
      binary: "binary",
    };
    const nonFiniteDeclaredAt: Readonly<Record<NonFiniteWord, string>> = {
      NaN: "NaN",
      Infinity: "Infinity",
      "-Infinity": "-Infinity",
    };
    const tableKeyDeclaredAt: Readonly<Record<keyof NonNullable<ExportSpec["createTableKey"]>, string>> = {
      note: "note",
      clause: "clause",
    };
    const unplaced = (row: object, declaredAt: object, at: string) =>
      Object.keys(row)
        .filter((member) => !Object.hasOwn(declaredAt, member))
        .map((member) => `${at}${member}`);
    const placed = (declaration: object, declaredAt: object) =>
      Object.values(declaredAt).every((member) => Object.hasOwn(declaration, member));

    expect(
      SHIPPED_DATABASE_TYPES.flatMap((type) => {
        const row = SQL_WRITING[type];
        const facts = row.export;
        return [
          ...unplaced(row, specDeclaredAt, ""),
          ...unplaced(row.inlineEdit, inlineEditDeclaredAt, "inlineEdit."),
          ...unplaced(facts, exportDeclaredAt, "export."),
          ...unplaced(facts.ddlTypes, kindDeclaredAt, "export.ddlTypes."),
          ...unplaced(facts.nonFinite, nonFiniteDeclaredAt, "export.nonFinite."),
          ...unplaced(facts.typeVocabulary, vocabularyDeclaredAt, "export.typeVocabulary."),
          ...(facts.createTableKey === undefined
            ? []
            : unplaced(facts.createTableKey, tableKeyDeclaredAt, "export.createTableKey.")),
        ].map((member) => `${type}.${member}`);
      }),
    ).toEqual([]);
    expect(
      differing((_type, d) => {
        const { sqlWriting } = d;
        const facts = sqlWriting.export;
        return (
          placed(sqlWriting, specDeclaredAt) &&
          placed(sqlWriting.inlineEdit, inlineEditDeclaredAt) &&
          placed(facts, exportDeclaredAt) &&
          placed(facts.ddlTypes, kindDeclaredAt) &&
          placed(facts.nonFinite, nonFiniteDeclaredAt) &&
          placed(facts.typeVocabulary, vocabularyDeclaredAt) &&
          placed(facts.typeVocabulary.bareTypeFamily, kindDeclaredAt) &&
          (facts.createTableKey === null || placed(facts.createTableKey, tableKeyDeclaredAt))
        );
      }),
    ).toEqual([]);
  });

  test("migrationDdl states the row's table DDL, its refusal line, its transaction wrapper and its reasons in order", () => {
    expect(
      differing((type, d) => {
        const row = MIGRATION_DDL[type];
        const ddl = d.migrationDdl;
        if (ddl.tableDdl !== row.tableDdl || !sameList(ddl.reasons, row.reasons)) return false;
        if (row.tableDdl === "refused") {
          return ddl.tableDdl === "refused" && ddl.refusal === row.refusal && ddl.transactionWrapper === null;
        }
        const wrapper = row.transactionWrapper;
        const stated = ddl.transactionWrapper;
        return wrapper === null
          ? stated === null
          : stated !== null && stated.begin === wrapper.begin && stated.commit === wrapper.commit;
      }),
    ).toEqual([]);
    // Vacuity: some engine refuses and some writes, and a written engine has no wrapper. No written declaration lists
    // more than one reason since DuckDB's move into its provider package, so the census holds one reason at most and
    // fails once a declaration lists more. One wrapper spelling is left among the bundled engines since SQL Server, the
    // engine that wrote another, moved into its provider package; each wrapper is held to its row above.
    const segments = SHIPPED_DATABASE_TYPES.map((type) => declared(type).migrationDdl);
    const written = segments.filter((ddl) => ddl.tableDdl === "written");
    expect(segments.some((ddl) => ddl.tableDdl === "refused")).toBe(true);
    // No legacy engine writes table DDL with no wrapper since Db2's move into its provider package, and no written
    // declaration lists more than one reason since DuckDB's.
    expect(written.filter((ddl) => ddl.reasons.length > 1)).toEqual([]);
  });

  test("migrationDdl.createTable states the row's create table form", () => {
    expect(
      differing((type, d) => {
        const row = MIGRATION_DDL[type];
        const ddl = d.migrationDdl;
        if (row.tableDdl === "refused") return ddl.tableDdl === "refused";
        return ddl.tableDdl === "written" && ddl.createTable.kind === row.createTable.kind;
      }),
    ).toEqual([]);
    // None Studio bundles refuses its CREATE TABLE since Apache Cassandra's move into its provider package (UNNAMED_SLOTS),
    // and none writes one since PostgreSQL's and DuckDB's (#3177): LibreDB refuses table DDL whole (backlog PP398).
    const kinds = SHIPPED_DATABASE_TYPES.flatMap((type) => {
      const ddl = declared(type).migrationDdl;
      return ddl.tableDdl === "written" ? [ddl.createTable.kind] : [];
    });
    expect(kinds).toEqual([]);
  });

  test("every name a migration DDL declaration states is a shared function's vocabulary name or its member's slot, and Studio's migration DDL function table binds it there to the function the engine's row runs", () => {
    const slots = DECLARED_SLOTS as Readonly<Record<string, { readonly table: SlotTable; readonly path: string }>>;
    const sharedAt = (path: string, name: string) => {
      const slot = slotNameAt("MIGRATION_DDL", path) as MigrationDdlSlot | undefined;
      return slot !== undefined && (SHARED_MIGRATION_DDL_FUNCTIONS[slot] as readonly string[]).includes(name);
    };
    expect(
      SHIPPED_DATABASE_TYPES.flatMap((type) =>
        migrationDdlNames(declared(type)).flatMap(([path, name]) => {
          const held = valueAt(MIGRATION_DDL[type], path);
          const bound = migrationDdlBinding(type, path, name);
          const isSlot = slots[name]?.table === "MIGRATION_DDL" && slots[name]?.path === path;
          return (isSlot || sharedAt(path, name)) && typeof bound === "function" && bound === held
            ? []
            : [`${type}:${path}=${name}`];
        }),
      ),
    ).toEqual([]);
    // Vacuity: the schema states every migration DDL slot of the table as a function member, and the declarations name
    // them, some by a shared function's vocabulary name and the rest by the slot's own name.
    expect(sorted(MIGRATION_DDL_FUNCTION_PATHS)).toEqual(sorted(tablePaths("MIGRATION_DDL")));
    expect(sorted(Object.keys(MIGRATION_DDL_SLOT_KINDS))).toEqual(sorted(tablePaths("MIGRATION_DDL")));
    // No legacy declaration names a migration DDL function since PostgreSQL's and DuckDB's moves into their provider
    // packages (#3177): LibreDB refuses table DDL whole (backlog PP398).
    const names = SHIPPED_DATABASE_TYPES.flatMap((type) => migrationDdlNames(declared(type)));
    expect(names).toEqual([]);
  });

  test("every function a migration DDL row holds is named at its slot by its engine's declaration, and no slot the row leaves empty is named", () => {
    expect(
      SHIPPED_DATABASE_TYPES.flatMap((type) =>
        functionPaths(MIGRATION_DDL[type], "").flatMap((path) => {
          const name = valueAt(declared(type).migrationDdl, path);
          const held = valueAt(MIGRATION_DDL[type], path);
          return typeof name === "string" && migrationDdlBinding(type, path, name) === held ? [] : [`${type}:${path}`];
        }),
      ),
    ).toEqual([]);
    expect(
      SHIPPED_DATABASE_TYPES.flatMap((type) =>
        migrationDdlNames(declared(type)).flatMap(([path, name]) =>
          typeof valueAt(MIGRATION_DDL[type], path) === "function" ? [] : [`${type}:${path}=${name}`],
        ),
      ),
    ).toEqual([]);
  });

  test("every member of a migration DDL row has its member in the declaration", () => {
    const refusedDeclaredAt: Readonly<Record<keyof TableDdlRefused, string>> = {
      tableDdl: "tableDdl",
      refusal: "refusal",
      transactionWrapper: "transactionWrapper",
      reasons: "reasons",
    };
    const writtenDeclaredAt: Readonly<Record<keyof TableDdlWritten, string>> = {
      tableDdl: "tableDdl",
      transactionWrapper: "transactionWrapper",
      createTable: "createTable",
      columnDef: "columnDef",
      createIndex: "createIndex",
      dropIndex: "dropIndex",
      addForeignKey: "addForeignKey",
      dropForeignKey: "dropForeignKey",
      addColumn: "addColumn",
      dropColumn: "dropColumn",
      modifyColumn: "modifyColumn",
      dropTable: "dropTable",
      reasons: "reasons",
    };
    const createTableRefusedAt: Readonly<Record<keyof Extract<CreateTableDdl, { kind: "refused" }>, string>> = {
      kind: "kind",
      createTableRefusal: "createTableRefusal",
    };
    const createTableWrittenAt: Readonly<Record<keyof Extract<CreateTableDdl, { kind: "written" }>, string>> = {
      kind: "kind",
      primaryKey: "primaryKey",
      foreignKey: "foreignKey",
    };
    const wrapperDeclaredAt: Readonly<Record<keyof NonNullable<TableDdlWritten["transactionWrapper"]>, string>> = {
      begin: "begin",
      commit: "commit",
    };
    const unplaced = (row: object, declaredAt: object, at: string) =>
      Object.keys(row)
        .filter((member) => !Object.hasOwn(declaredAt, member))
        .map((member) => `${at}${member}`);
    const placed = (declaration: object, declaredAt: object) =>
      Object.values(declaredAt).every((member) => Object.hasOwn(declaration, member));
    const createTableAt = (kind: CreateTableDdl["kind"]) =>
      kind === "refused" ? createTableRefusedAt : createTableWrittenAt;

    expect(
      SHIPPED_DATABASE_TYPES.flatMap((type) => {
        const row = MIGRATION_DDL[type];
        if (row.tableDdl === "refused")
          return unplaced(row, refusedDeclaredAt, "").map((member) => `${type}.${member}`);
        return [
          ...unplaced(row, writtenDeclaredAt, ""),
          ...unplaced(row.createTable, createTableAt(row.createTable.kind), "createTable."),
          ...(row.transactionWrapper === null
            ? []
            : unplaced(row.transactionWrapper, wrapperDeclaredAt, "transactionWrapper.")),
        ].map((member) => `${type}.${member}`);
      }),
    ).toEqual([]);
    expect(
      differing((_type, d) => {
        const ddl = d.migrationDdl;
        if (ddl.tableDdl === "refused") return placed(ddl, refusedDeclaredAt);
        return (
          placed(ddl, writtenDeclaredAt) &&
          placed(ddl.createTable, createTableAt(ddl.createTable.kind)) &&
          (ddl.transactionWrapper === null || placed(ddl.transactionWrapper, wrapperDeclaredAt))
        );
      }),
    ).toEqual([]);
  });

  test("sqlGenerators is null exactly where the engine has no SQL forms of its own, and states the row's count expression, COUNT(*) where it has none", () => {
    expect(
      differing((type, d) => {
        const row = sqlGeneratorRow(type);
        if (row === undefined) return d.sqlGenerators === null;
        return d.sqlGenerators !== null && d.sqlGenerators.countExpression === (row.countExpression ?? "COUNT(*)");
      }),
    ).toEqual([]);
    // Vacuity: some engine writes the shared forms. No legacy declaration states forms of its own since MySQL's and
    // Oracle's moves into their provider packages, so no count is held here (backlog PP395).
    const segments = SHIPPED_DATABASE_TYPES.map((type) => declared(type).sqlGenerators);
    expect(segments.some((segment) => segment === null)).toBe(true);
  });

  test("every name an SQL generator declaration states is its member's slot, and Studio's SQL generator function table binds it there to the function the engine's row runs", () => {
    const slots = DECLARED_SLOTS as Readonly<Record<string, { readonly table: SlotTable; readonly path: string }>>;
    expect(
      SHIPPED_DATABASE_TYPES.flatMap((type) =>
        sqlGeneratorNames(declared(type)).flatMap(([path, name]) => {
          const held = valueAt(sqlGeneratorRow(type), path);
          const kind = SQL_GENERATOR_SLOT_KINDS[path];
          const bound = kind === undefined ? undefined : SQL_GENERATOR_FUNCTIONS[kind][type]?.[name];
          const isSlot = slots[name]?.table === "SQL_GENERATOR_FORMS" && slots[name]?.path === path;
          return isSlot && typeof bound === "function" && bound === held ? [] : [`${type}:${path}=${name}`];
        }),
      ),
    ).toEqual([]);
    expect(sorted(Object.keys(SQL_GENERATOR_SLOT_KINDS))).toEqual(sorted(tablePaths("SQL_GENERATOR_FORMS")));
    // Vacuity: the schema states every SQL generator slot of the table as a function member, each form other than the
    // quoting is null on some row, and named on another but the forms of the slots no shipped declaration names.
    expect(sorted(SQL_GENERATORS_FUNCTION_PATHS)).toEqual(sorted(tablePaths("SQL_GENERATOR_FORMS")));
    const segments = SHIPPED_DATABASE_TYPES.flatMap((type) => {
      const segment = declared(type).sqlGenerators;
      return segment === null ? [] : [segment];
    });
    for (const form of ["table", "select", "selectList"] as const) {
      const unnamed = UNNAMED_SLOTS.some((name) => DECLARED_SLOTS[name].path === form);
      // No legacy segment leaves a form null since MySQL, the last that did, moved into its package (backlog PP394).
      expect({ form, named: segments.some((segment) => segment[form] !== null) }).toEqual({ form, named: !unnamed });
    }
  });

  test("every function an SQL generator row holds is named at its slot by its engine's declaration, and no slot the row leaves empty is named", () => {
    expect(
      SHIPPED_DATABASE_TYPES.flatMap((type) =>
        functionPaths(sqlGeneratorRow(type), "").flatMap((path) => {
          const name = slotNameAt("SQL_GENERATOR_FORMS", path);
          return name !== undefined && valueAt(declared(type).sqlGenerators, path) === name ? [] : [`${type}:${path}`];
        }),
      ),
    ).toEqual([]);
    expect(
      SHIPPED_DATABASE_TYPES.flatMap((type) =>
        sqlGeneratorNames(declared(type)).flatMap(([path, name]) =>
          typeof valueAt(sqlGeneratorRow(type), path) === "function" ? [] : [`${type}:${path}=${name}`],
        ),
      ),
    ).toEqual([]);
  });

  test("every member of an SQL generator row has its member in the declaration", () => {
    const declaredAt: Readonly<Record<keyof SqlEngineGenerators, string>> = {
      quote: "quote",
      table: "table",
      select: "select",
      selectList: "selectList",
      countExpression: "countExpression",
    };

    expect(
      SHIPPED_DATABASE_TYPES.flatMap((type) =>
        Object.keys(sqlGeneratorRow(type) ?? {})
          .filter((member) => !Object.hasOwn(declaredAt, member))
          .map((member) => `${type}.${member}`),
      ),
    ).toEqual([]);
    expect(
      differing((_type, d) => {
        const segment = d.sqlGenerators;
        return segment === null || Object.values(declaredAt).every((member) => Object.hasOwn(segment, member));
      }),
    ).toEqual([]);
  });

  test("editor.language.queryLanguage is the query language the engine's unconnected provider declares", () => {
    expect(differing((type, d) => d.editor.language.queryLanguage === CAPABILITIES[type].queryLanguage)).toEqual([]);
    // Vacuity: every query language is some shipped engine's, a legacy declaration's or a provider package's.
    const languages = shippedEngines().map(({ declaration }) => declaration.editor.language.queryLanguage);
    expect(sorted([...new Set(languages)])).toEqual(sorted(Object.keys(LANGUAGE_TAB_TYPES)));
  });

  test("a dialect-less engine's tabs take its query language's tab type, and a dialect engine's its dialect's name", () => {
    expect(differing((type, d) => resolveTabType(CAPABILITIES[type]) === declaredTabType(d))).toEqual([]);
    // Vacuity: some engine has a dialect, and every query language opens some shipped engine's tabs by its tab type:
    // a dialect-less legacy engine's, or a provider package engine's whose dialect, if it states one, is its own, of
    // which Studio bundles no record, so its tabs open under its query language's tab type.
    const dialectLess = SHIPPED_DATABASE_TYPES.map(declared).filter((d) => d.editor.dialect === null);
    expect(dialectLess.length).toBeLessThan(SHIPPED_DATABASE_TYPES.length);
    const packageTabTypes = shippedEngines()
      .filter(({ layout }) => layout === "package")
      .map(({ declaration }) => declaration.editor)
      .filter(({ dialect }) => dialect === null || !isQueryDialect(dialect.name))
      .map(({ language }) => language.queryLanguage)
      .filter(isQueryLanguage)
      .map((language) => LANGUAGE_TAB_TYPES[language]);
    expect(sorted([...new Set([...dialectLess.map(declaredTabType), ...packageTabTypes])])).toEqual(
      sorted(Object.values(LANGUAGE_TAB_TYPES)),
    );
  });

  test("editor.language.monacoId is the Monaco language Studio's editor renders the engine's tabs in", () => {
    expect(
      differing(
        (type, d) =>
          d.editor.language.monacoId === dialectEditorOf(declaredTabType(d))?.monacoId &&
          editorLanguageOf(CAPABILITIES[type]) === d.editor.language.monacoId,
      ),
    ).toEqual([]);
  });

  test("editor.language.accent and console are the EDITOR_LANGUAGES row's, a console registered under its own Monaco id", () => {
    const rows: Readonly<Record<string, EditorLanguageContribution>> = EDITOR_LANGUAGES;
    expect(
      differing((_type, d) => {
        const { monacoId, accent, console } = d.editor.language;
        const row = Object.hasOwn(rows, monacoId) ? rows[monacoId] : undefined;
        if (row === undefined || row.accent !== accent || console !== (row.console !== undefined)) return false;
        return row.console === undefined || row.console.spec.id === monacoId;
      }),
    ).toEqual([]);
    // Vacuity: the accents differ. No shipped language is a console dialect since the last console engine moved into its
    // provider package, so the console half is compared on rows that state none.
    const languages = SHIPPED_DATABASE_TYPES.map((type) => declared(type).editor.language);
    expect(sorted([...new Set(languages.map((language) => language.console))])).toEqual(["false"]);
    // One accent is left since PostgreSQL's and DuckDB's moves (#3177; backlog PP398).
    expect(new Set(languages.map((language) => language.accent)).size).toBe(1);
  });

  test("EDITOR_LANGUAGES and DIALECT_EDITORS are the editor language facts the declarations state, one per language and one per tab type", () => {
    const { languages, tabTypes } = derivedEditorLanguages();
    const rows: Readonly<Record<string, EditorLanguageContribution>> = EDITOR_LANGUAGES;

    // The registry holds every language the declarations state, and beside them the languages Studio holds of its own
    // (src/lib/db/held-editor-languages.ts), which no declaration need state.
    expect(sorted(Object.keys(EDITOR_LANGUAGES))).toEqual(sorted(Object.keys(HELD_EDITOR_LANGUAGES)));
    expect(Object.keys(languages).filter((monacoId) => !Object.hasOwn(HELD_EDITOR_LANGUAGES, monacoId))).toEqual([]);
    expect(
      Object.keys(languages).filter(
        (monacoId) =>
          languages[monacoId].accent !== rows[monacoId]?.accent ||
          languages[monacoId].console !== (rows[monacoId]?.console !== undefined),
      ),
    ).toEqual([]);
    expect(Object.fromEntries(Object.entries(tabTypes).map(([tabType, { monacoId }]) => [tabType, monacoId]))).toEqual(
      Object.fromEntries(Object.entries(DIALECT_EDITORS).map(([tabType, { monacoId }]) => [tabType, monacoId])),
    );
    // The legacy declarations state one editor language and one tab type, LibreDB's, since PostgreSQL's and DuckDB's
    // moves into their provider packages (#3177; backlog PP398).
    expect(Object.keys(languages)).toEqual(["libredb"]);
    expect(Object.keys(tabTypes)).toEqual(["libredb"]);
  });

  test("every member of an editor language row and of a tab type's editor row has its member in the declaration, or stays browser code", () => {
    const languageDeclaredAt: Readonly<Record<keyof EditorLanguageContribution, string | null>> = {
      monacoId: "monacoId",
      accent: "accent",
      console: "console",
      register: null,
      completions: null,
      format: null,
    };
    const tabEditorDeclaredAt: Readonly<Record<keyof DialectEditor, string>> = { monacoId: "monacoId" };
    const unplaced = (rows: Readonly<Record<string, object>>, declaredAt: object) =>
      Object.entries(rows).flatMap(([key, row]) =>
        Object.keys(row)
          .filter((member) => !Object.hasOwn(declaredAt, member))
          .map((member) => `${key}.${member}`),
      );
    const stated = Object.values(languageDeclaredAt).filter((member) => member !== null);

    expect(unplaced(EDITOR_LANGUAGES, languageDeclaredAt)).toEqual([]);
    expect(unplaced(DIALECT_EDITORS, tabEditorDeclaredAt)).toEqual([]);
    expect(differing((_type, d) => stated.every((member) => Object.hasOwn(d.editor.language, member)))).toEqual([]);
  });

  test("every claim of the policy and MCP segments is its member of the engine's legacy row in the grant register", () => {
    const policyMembers = Object.keys(POLICY_CLAIM_RECORDS) as (keyof PolicyClaims)[];
    const mcpMembers = Object.keys(MCP_CLAIM_RECORDS) as (keyof McpClaims)[];
    const readBack = [
      ...policyMembers.map(
        (member) =>
          [
            `policy.${member}`,
            differing((type, d) => sameValue(d.policy[member], POLICY_CLAIM_RECORDS[member][type])),
          ] as const,
      ),
      ...mcpMembers.map(
        (member) =>
          [`mcp.${member}`, differing((type, d) => d.mcp[member] === MCP_CLAIM_RECORDS[member][type])] as const,
      ),
    ];

    expect(readBack.filter(([, ids]) => ids.length > 0).map(([claim, ids]) => `${claim}: ${ids.join(", ")}`)).toEqual(
      [],
    );
    expect(readBack.length).toBe(11);
  });

  test("every fact of the safeguards segment is its provider's own declaration", () => {
    const facts = Object.keys(SAFEGUARD_FACTS) as (keyof Safeguards)[];
    const readBack = facts.map(
      (fact) =>
        [
          `safeguards.${fact}`,
          differing((type, d) => sameValue(d.safeguards[fact], SAFEGUARD_FACTS[fact](type))),
        ] as const,
    );
    const stated = (read: (d: BundledDeclaration) => boolean) =>
      SHIPPED_DATABASE_TYPES.filter((type) => read(declared(type)));

    expect(readBack.filter(([, ids]) => ids.length > 0).map(([fact, ids]) => `${fact}: ${ids.join(", ")}`)).toEqual([]);
    expect(readBack.length).toBe(3);
    // Vacuity: some provider declares no write reach and some does, with an editor proof among them. A gate is held on a planted provider's write reach: the census
    // reader writes it as the declaration states one.
    const paths = (d: BundledDeclaration) => Object.values(d.safeguards.writePaths);
    expect(stated((d) => paths(d).every((path) => path.reach === "open")).length).toBeGreaterThan(0);
    // No floor on an absent editor path: Kubernetes' move took the last bundled engine declaring one.
    const gate = { module: "src/lib/db/read-only-gate.ts", symbol: "refuseWrites" };
    const planted = declaredWritePaths(PLANTED, {
      editor: { reach: "gated", gate },
      objectEdit: { reach: "open" },
      maintenance: { reach: "open" },
      transaction: { reach: "absent" },
    });
    expect(planted).toEqual({
      editor: { reach: "gated", gate },
      objectEdit: { reach: "open" },
      maintenance: { reach: "open" },
      transaction: { reach: "absent", proof: null },
    });
    // No committed declaration states a metadata-only answer or refuses inline edits by column since Firestore moved
    // into its provider package; the segment reader still reads both facts, held by the exact-facts title after this one.
  });

  test("each declaration's safeguards segment holds exactly the facts the census reads back to the providers", () => {
    const facts = sorted(Object.keys(SAFEGUARD_FACTS));

    expect(sorted(Object.keys(SCHEMA.$defs.safeguards?.properties ?? {}))).toEqual(facts);
    expect(sorted(SCHEMA.$defs.safeguards?.required ?? [])).toEqual(facts);
    expect(differing((_type, d) => sameList(sorted(Object.keys(d.safeguards)), facts))).toEqual([]);
  });

  test("a declared write reach that misses a path is refused by name by the census, and the generator writes the authored safeguards whatever the provider declares", () => {
    // The first shipped engine, with a write reach planted on its capabilities: Kubernetes' move took the last bundled
    // provider declaring one.
    const type = SHIPPED_DATABASE_TYPES[0];
    if (type === undefined) throw new Error("no shipped engine");
    const open: WritePathReach = { reach: "open" };
    const partial = {
      editor: open,
      objectEdit: open,
      maintenance: open,
    } as unknown as ProviderCapabilities["writeReach"];
    const refusal = `${type}: the provider declares a write reach with no transaction path`;

    // The safeguards are authored, so the generator builds none from the provider: the census reads them back to it.
    expect(
      buildEngineDeclaration(type, { ...CAPABILITIES[type], writeReach: partial }, authored(type)).safeguards,
    ).toEqual(declared(type).safeguards);
    expect(() => declaredWritePaths(type, partial)).toThrow(refusal);
    // The documented absence stays open on every path.
    expect(Object.values(declaredWritePaths(type, undefined)).map((path) => path.reach)).toEqual([
      "open",
      "open",
      "open",
      "open",
    ]);
  });

  test("the validator admits a write reach claim exactly where it is Studio's summary of the write paths", () => {
    const validator = compileManifestValidator(readFileSync(SCHEMA_FILE));
    const gate = { module: "src/lib/db/read-only-gate.ts", symbol: "refuseWrites" };
    // The base is the SDK's minimal manifest's engine, planted under a name of no engine of Studio's.
    const base = admittedManifest(PLANTED).engines[0] as BundledDeclaration;
    const reaches: readonly WritePathReach[] = [
      { reach: "absent", proof: { module: "src/lib/db/read-policy.ts", symbol: "READS" } },
      { reach: "gated", gate },
      { reach: "open" },
    ];
    const combinations: Record<WritePath, WritePathReach>[] = reaches.flatMap((editor) =>
      reaches.flatMap((objectEdit) =>
        reaches.flatMap((maintenance) =>
          reaches.map((transaction) => ({ editor, objectEdit, maintenance, transaction })),
        ),
      ),
    );
    const wrong: string[] = [];
    for (const paths of combinations) {
      const summary = summarizeWriteReach(paths);
      for (const request of ["none", "guarded", "open"] as const) {
        const writePaths = Object.fromEntries(
          WRITE_PATHS.map((path) => [path, writePathEvidence(paths[path])]),
        ) as unknown as WritePaths;
        const changed: BundledDeclaration = {
          ...base,
          policy: { ...base.policy, writeReach: request },
          safeguards: { ...base.safeguards, writePaths },
        };
        if (validator.validateEngine(changed).admitted !== (request === summary)) {
          wrong.push(`${WRITE_PATHS.map((path) => paths[path].reach).join("/")} requesting ${request}`);
        }
      }
    }

    expect(combinations.length).toBe(81);
    expect(wrong).toEqual([]);
  });

  test("every claim of the connection, facets, agent and SQL text segments is the row of Studio's review record of it", () => {
    const readBack = Object.entries(SEGMENT_CLAIM_RECORDS).map(
      ([member, { request, record }]) => [member, differing((type, d) => sameValue(request(d), record(type)))] as const,
    );

    expect(readBack.filter(([, ids]) => ids.length > 0).map(([claim, ids]) => `${claim}: ${ids.join(", ")}`)).toEqual(
      [],
    );
    expect(readBack.map(([member]) => member)).toEqual([...SEGMENT_CLAIMS]);
  });

  test("each claim the census reads back is a member of the schema's engine declaration, following each oneOf branch", () => {
    // A dotted claim is walked member by member from the engine declaration. A member's schema reaches itself when it
    // refers to nothing, the definition its `$ref` names, and whatever each of its `oneOf` branches reaches, so a
    // nullable member and a union of definitions are both followed; each next member must be a property of one of the
    // schemas the previous one reached.
    const reached = (schema: SchemaMember): SchemaMember[] => [
      ...(schema.$ref === undefined ? [schema] : []),
      ...schemaRefs([schema]).flatMap((name) => reached((SCHEMA.$defs[name] ?? {}) as SchemaMember)),
      ...(schema.oneOf ?? []).flatMap(reached),
    ];
    const isMember = (claim: string): boolean => {
      let schemas = [SCHEMA.$defs.engineDeclaration as SchemaMember];
      for (const member of claim.split(".")) {
        const found = schemas.flatMap(({ properties }) =>
          properties !== undefined && Object.hasOwn(properties, member) ? [properties[member] as SchemaMember] : [],
        );
        if (found.length === 0) return false;
        schemas = found.flatMap(reached);
      }
      return true;
    };

    expect(Object.keys(SEGMENT_CLAIM_RECORDS).filter((claim) => !isMember(claim))).toEqual([]);
    expect(Object.keys(SEGMENT_CLAIM_RECORDS)).toEqual([...SEGMENT_CLAIMS]);
    expect(isMember("agent.overlay.dialect.catalogRead.unknown")).toBe(false);
    expect(isMember("agent.overlay.dialect.catalogRead")).toBe(true);
    // A member reached only through a `oneOf` branch, at a property or at the definition it names, is a member too,
    // and an unknown member under one is not.
    expect(isMember("agent.overlay.dialect.planEstimate.prefix")).toBe(true);
    expect(isMember("agent.overlay.dialect.planEstimate.kind")).toBe(true);
    expect(isMember("agent.overlay.dialect.planEstimate.unknown")).toBe(false);
    expect(isMember("agent.overlay.grounding")).toBe(true);
    expect(isMember("agent.overlay.dialect.catalogRead.declaredSchema")).toBe(true);
  });

  test("every claim of a declaration is read through a named grant", () => {
    const claims = [
      ...Object.keys(SCHEMA.$defs.policyClaims?.properties ?? {}).map((member) => `policy.${member}`),
      ...Object.keys(SCHEMA.$defs.mcpClaims?.properties ?? {}).map((member) => `mcp.${member}`),
      ...SEGMENT_CLAIMS,
      ...CONFIRMATION_GATE_CLAIMS,
    ];
    const members = Object.keys(legacyEngineGrants("libredb"));
    const named = Object.values(CLAIM_GRANTS).flat();

    expect(ungrantedClaims(claims, CLAIM_GRANTS, members, claimGrants)).toEqual([]);
    expect(claims).toHaveLength(23);
    expect(Object.keys(CLAIM_GRANTS).sort()).toEqual([...claims].sort());
    // Every member of an engine's grants holds the grant of a claim or is listed as holding none, never both.
    expect(
      members.filter((member) => !named.includes(member) && !Object.hasOwn(UNCLAIMED_GRANT_MEMBERS, member)),
    ).toEqual([]);
    expect(Object.keys(UNCLAIMED_GRANT_MEMBERS).filter((member) => named.includes(member))).toEqual([]);
    expect(Object.keys(UNCLAIMED_GRANT_MEMBERS).filter((member) => !members.includes(member))).toEqual([]);
    // Vacuity: a claim with no entry, and an entry naming a function the grant reader does not export, are named.
    expect(ungrantedClaims([...claims, "agent.unclaimed"], CLAIM_GRANTS, members, claimGrants)).toEqual([
      "agent.unclaimed: no grant named",
    ]);
    const misnamed = { ...CLAIM_GRANTS, "mcp.exposable": ["grantedExposure"] };
    expect(ungrantedClaims(claims, misnamed, members, claimGrants)).toEqual([
      "mcp.exposable: grantedExposure is neither a member of an engine's grants nor a function of the grant reader",
    ]);
    // A member removed from both lists is one neither names.
    const withoutOwnWords = Object.fromEntries(
      Object.entries(UNCLAIMED_GRANT_MEMBERS).filter(([member]) => member !== "ownWords"),
    );
    expect(members.filter((member) => !named.includes(member) && !Object.hasOwn(withoutOwnWords, member))).toEqual([
      "ownWords",
    ]);
  });

  test("each legacy engine's readOnlyEnforced grant is true exactly where the declaration's write reach is not open", () => {
    expect(
      differing((type, d) => legacyEngineGrants(type).readOnlyEnforced === (d.policy.writeReach !== "open")),
    ).toEqual([]);
    // No floor on an enforcing engine: Kubernetes' move took the last bundled engine whose grant enforces the mode.
    expect(SHIPPED_DATABASE_TYPES.filter((type) => !legacyEngineGrants(type).readOnlyEnforced).length).toBeGreaterThan(
      0,
    );
  });

  test("each declaration's policy and MCP segments hold exactly the claims the grant register's legacy rows review", () => {
    const policyMembers = sorted(Object.keys(POLICY_CLAIM_RECORDS));
    const mcpMembers = sorted(Object.keys(MCP_CLAIM_RECORDS));

    expect(sorted(Object.keys(SCHEMA.$defs.policyClaims?.properties ?? {}))).toEqual(policyMembers);
    expect(sorted(SCHEMA.$defs.policyClaims?.required ?? [])).toEqual(policyMembers);
    expect(sorted(Object.keys(SCHEMA.$defs.mcpClaims?.properties ?? {}))).toEqual(mcpMembers);
    expect(sorted(SCHEMA.$defs.mcpClaims?.required ?? [])).toEqual(mcpMembers);
    expect(
      differing(
        (_type, d) =>
          sameList(sorted(Object.keys(d.policy)), policyMembers) && sameList(sorted(Object.keys(d.mcp)), mcpMembers),
      ),
    ).toEqual([]);
  });

  test("MCP serves statements on exactly the engines the declarations' claims and Studio's agent execution record give it", () => {
    const executes = legacyRegisterEngines("agentExecution");
    const exposable = declaredRecord((d) => d.mcp.exposable);
    const statementRead = declaredRecord((d) => d.mcp.statementRead);
    const statementLanguage = declaredRecord((d) => d.agent.statementLanguage);
    const exposure: McpExposure = (engine) => {
      const type = engine.id as string as DatabaseType;
      return {
        agentExecution: executes.includes(type),
        exposable: exposable[type],
        statementRead: statementRead[type],
        statementLanguage: statementLanguage[type] as ReturnType<McpExposure>["statementLanguage"],
      };
    };
    // The languages the declarations request, each once: the schema names a form, not a list.
    const languages = [
      ...new Set(
        SHIPPED_DATABASE_TYPES.map((type) => statementLanguage[type]).filter(
          (language): language is AgentStatementLanguageId => language !== null,
        ),
      ),
    ];
    const served = languages.map(
      (language) => [language, mcpStatementEngines(language, servedEngines(), exposure)] as const,
    );

    expect(
      served.filter(([language, engines]) => !sameList(engines, mcpStatementEngines(language))).map(([l]) => l),
    ).toEqual([]);
    expect(languages.length).toBeGreaterThan(0);
    expect(served.some(([, engines]) => engines.length > 0)).toBe(true);
  });

  test("agent mode opens a workflow on exactly the engines the declarations' statement languages and readings and Studio's agent execution record give it", () => {
    const executes = legacyRegisterEngines("agentExecution");
    const languages = declaredRecord((d) => d.agent.statementLanguage) as Readonly<
      Record<DatabaseType, AgentStatementLanguageId | null>
    >;
    const readings = declaredRecord((d) => d.facets.agentReadings);
    // The SQL record is total over the workflows, so every workflow of every language is among its keys.
    const workflows = Object.keys(AGENT_WORKFLOW_VARIANTS.sql) as AgentRunWorkflowType[];
    const modes: readonly AgentRunMode[] = ["planning", "agent"];
    // Whether the workflow opens, read from the committed declaration and the register row alone, never from the
    // availability reader: plan mode opens everything, operations needs a reading, and a statement workflow needs a
    // declared language, an agent execution grant, the language's variant and every requirement that variant names.
    const expectedOpen = (type: DatabaseType, mode: AgentRunMode, workflow: AgentRunWorkflowType): boolean => {
      if (mode === "planning") return true;
      const reads = readings[type].length > 0;
      if (workflow === "operations") return reads;
      const language = languages[type];
      if (language === null || !executes.includes(type)) return false;
      const variant = Object.hasOwn(AGENT_WORKFLOW_VARIANTS[language], workflow)
        ? AGENT_WORKFLOW_VARIANTS[language][workflow]
        : undefined;
      if (variant === undefined) return false;
      return variant.requires.every((requirement) =>
        requirement === "agent-readings" ? reads : AGENT_REQUIREMENT_ENGINES[requirement].includes(type),
      );
    };
    const answers = SHIPPED_DATABASE_TYPES.flatMap((type) =>
      modes.flatMap((mode) =>
        workflows.map((workflow) => ({
          key: `${type} ${mode} ${workflow}`,
          expected: expectedOpen(type, mode, workflow),
          served: workflowAvailability(mode, workflow, servedEngineRecord(type)).open,
        })),
      ),
    );

    expect(answers.filter(({ expected, served }) => expected !== served).map(({ key }) => key)).toEqual([]);
    // Vacuity: some engine opens a statement workflow. None opens operations alone since Snowflake, the last that did,
    // moved into its provider package (backlog PP392).
    const statementWorkflows = workflows.filter((workflow) => workflow !== "operations");
    expect(
      SHIPPED_DATABASE_TYPES.some((type) =>
        statementWorkflows.some((workflow) => expectedOpen(type, "agent", workflow)),
      ),
    ).toBe(true);
  });

  test("connection.readsTrustMaterial is the engine's READS_TRUST_MATERIAL row", () => {
    expect(differing((type, d) => d.connection.readsTrustMaterial === READS_TRUST_MATERIAL[type])).toEqual([]);
    expect(SHIPPED_DATABASE_TYPES.filter((type) => declared(type).connection.readsTrustMaterial)).toEqual(
      SHIPPED_DATABASE_TYPES.filter((type) => READS_TRUST_MATERIAL[type]),
    );
  });

  test("id is the file's type-id", () => {
    expect(differing((type, d) => d.id === type)).toEqual([]);
  });
});

/** Whether two types are the same type, checked by the compiler. */
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

describe("the vocabularies", () => {
  const enumOf = (name: string): unknown[] => SCHEMA.$defs[name]?.enum ?? [];
  const contractFields = Object.keys(CONNECTION_FIELD_DESCRIPTORS);

  test("the schema's field names are the connection fields, and it names no seed-only field", () => {
    expect(sorted(enumOf("fieldName"))).toEqual(sorted(contractFields));
    expect(Object.hasOwn(SCHEMA.$defs, "seedOnlyFieldName")).toBe(false);
  });

  test("the schema's secret, identity and public lists are the storage layer's classes of those fields", () => {
    for (const fieldClass of ["secret", "identity", "public"] as const) {
      const expected = contractFields.filter((field) => FIELD_CLASSES[field as ConnectionField] === fieldClass);

      expect(sorted(enumOf(`${fieldClass}FieldName`))).toEqual(sorted(expected));
    }
    expect(
      sorted([...enumOf("secretFieldName"), ...enumOf("identityFieldName"), ...enumOf("publicFieldName")]),
    ).toEqual(sorted(contractFields));
  });

  test("the monitoring panels are MONITORING_PANELS and the agent readings CURATED_OPERATION_KINDS", () => {
    const panels = SCHEMA.$defs.monitoringPanels;

    expect(Object.keys(panels?.properties ?? {})).toEqual([...MONITORING_PANELS]);
    expect(panels?.required).toEqual([...MONITORING_PANELS]);
    expect(enumOf("agentReading")).toEqual([...CURATED_OPERATION_KINDS]);
  });

  test("the placeable fields are PLACEABLE_FIELDS and the select fields are those the descriptors draw as a select", () => {
    const selects = Object.entries(CONNECTION_FIELD_DESCRIPTORS)
      .filter(([, descriptor]) => descriptor.slot === "body" && descriptor.control.kind === "select")
      .map(([field]) => field);

    expect(sorted(enumOf("placeableFieldName"))).toEqual(sorted(PLACEABLE_FIELDS));
    expect(sorted(enumOf("selectFieldName"))).toEqual(sorted(selects));
  });

  test("the generated unions are Studio's own types", () => {
    const parity: [
      Equal<ManifestMaintenanceOperation, MaintenanceOperation>,
      Equal<FieldName, ConnectionField>,
      Equal<AgentCredentialForm, SeedAgentCredential["form"]>,
      Equal<ManifestFieldPlacement, FieldPlacement>,
      Equal<ManifestHostUriScheme, HostUriScheme>,
      Equal<ManifestCredentialWarning["kind"], CredentialWarning["kind"]>,
      Equal<JwtAccessClaim, Extract<CredentialWarning, { kind: "jwt" }>["access"][number]>,
      Equal<PlaceableFieldName, PlaceableField>,
      Equal<SelectFieldName, "authMethod">,
      Equal<HashRule, HashGrammar>,
      Equal<BracketRule, BracketGrammar>,
      Equal<BlockCommentRule, BlockCommentGrammar>,
      Equal<ProcedureBodies, ProceduralBlockGrammar>,
      Equal<ScriptUnit, ScriptGrammar["unit"]>,
      Equal<ScriptFacts["separatorLine"], ScriptGrammar["separatorLine"]>,
      Equal<FormatterLanguage, NonNullable<SqlGrammar["formatterLanguage"]>>,
      Equal<StatementRedaction["kind"], SqlRedaction["kind"]>,
      Equal<keyof DdlTypeSpellings, InferredKind>,
      Equal<keyof TypeFamilies, InferredKind>,
      Equal<keyof NonFiniteLiterals, NonFiniteWord>,
      Equal<InsertForm, ExportSpec["insertForm"]>,
      Equal<NonNullable<MigrationDdl>["tableDdl"], MigrationDdlSpec["tableDdl"]>,
      Equal<CreateTable["kind"], CreateTableDdl["kind"]>,
      Equal<WriteReachClaim, WriteReach>,
      Equal<keyof WritePaths, WritePath>,
      Equal<WritePathEvidence["reach"], WritePathReach["reach"]>,
      Equal<MetadataOnlyKind, MetadataKind>,
      Equal<Exclude<AgentCredentialFormClaim, "pair">, ProviderAgentCredentialForm>,
      Equal<Exclude<keyof MaintenanceSpec, "operation">, keyof MaintenanceOperationSpec>,
      Equal<Exclude<MaintenanceConfirmation, null>, NonNullable<MaintenanceOperationSpec["confirmation"]>>,
      Equal<keyof NonNullable<SqlDialect>, keyof SqlServerDialect>,
      Equal<CatalogKind, AgentCatalogKind>,
      Equal<keyof CatalogCompose, AgentCatalogKind>,
      Equal<PlanEstimateSessionMode["mode"], Extract<AgentPlanEstimate, { kind: "session-mode" }>["mode"]>,
    ] = [
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
    ];

    expect<readonly boolean[]>(parity).toEqual(Array.from({ length: 34 }, () => true));
    // The SDK names a statement language by its form, not Studio's list: every language of Studio's agent is a name
    // of that form, so a declaration may request each.
    const form = new RegExp(SCHEMA.$defs.statementLanguage?.pattern ?? "^$");
    const agentLanguages = Object.keys(AGENT_WORKFLOW_VARIANTS);
    expect(agentLanguages.filter((language) => !form.test(language))).toEqual([]);
    expect(agentLanguages).toContain("sql");
    // The register names a statement language by the same form, not Studio's list: every legacy row grants null or a
    // language agent mode holds a pack for, which is what agentLanguageOfGrant reads it as.
    const granted = Object.entries(legacyRegisterTable("statementLanguage")).filter(
      ([, language]) => language !== null,
    );
    expect(granted.filter(([, language]) => !Object.hasOwn(BUNDLED_CLIENT_PACKS, language as string))).toEqual([]);
    expect(granted.length).toBeGreaterThan(0);
  });

  test("the generic fence tags are Studio's", () => {
    const corpus: string[] = [
      ...GENERIC_FENCE_TAGS,
      ...BUNDLED_FENCE_TAGS.keys(),
      "SQL",
      "sh",
      "constructor",
      "__proto__",
      "toString",
      "",
      crypto.randomUUID(),
    ];
    expect(sorted(corpus.filter((tag) => isGenericFenceTag(tag)))).toEqual(
      sorted(enumOf("genericFenceTag").map(String)),
    );
    expect(GENERIC_FENCE_TAGS.length).toBeGreaterThan(0);
  });
});
