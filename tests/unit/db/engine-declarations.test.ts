/**
 * One engine declaration per shipped type-id, its authored members written in it and every other member generated from
 * today's per-engine tables (docs/providers/CONTRACT.md, clauses M-9 and M-15), and the SDK schema's vocabularies held
 * to Studio's own tables.
 *
 * `scripts/generate-engine-declarations.ts` writes `src/lib/db/engine-declarations/<type-id>.json`, one
 * `#/$defs/engineDeclaration` of the provider manifest schema each. The authored members, `AUTHORED_MEMBERS`, are read
 * from the committed file and written back unchanged. The census that read each declaration back to the legacy rows
 * of the grant register went with those rows (#3204): no bundled declaration is left for it to read.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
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
  type HashRule,
  type HostUriScheme as ManifestHostUriScheme,
  type InsertForm,
  type JwtAccessClaim,
  type MaintenanceConfirmation,
  type MaintenanceOperation as ManifestMaintenanceOperation,
  type MaintenanceSpec,
  type MetadataOnlyKind,
  type MigrationDdl,
  type NonFiniteLiterals,
  type PlaceableFieldName,
  type PlanEstimateSessionMode,
  type ProcedureBodies,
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
import type { BundledDeclaration } from "../../../scripts/generate-engine-catalog";
import {
  AUTHORED_MEMBERS,
  type AuthoredMembers,
  authoredMembersOf,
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
import { entriesOf, legacyEngineIds, shippedEngines } from "../../helpers/shipped-engines";
import type { AgentCatalogKind, AgentPlanEstimate } from "@/lib/agent/composed-sql-primitives";
import type { SqlServerDialect } from "@/lib/agent/languages/pack";
import type { HostUriScheme } from "@/lib/connection-host-uri";
import { BUNDLED_STATEMENT_LANGUAGE_DATA } from "@/lib/db/engine-catalog/statement-language.generated";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import {
  CONNECTION_FIELD_DESCRIPTORS,
  type ConnectionField,
  type FieldPlacement,
  PLACEABLE_FIELDS,
  type PlaceableField,
  type SeedAgentCredential,
} from "@/lib/db/connection-fields";
import type { CredentialWarning } from "@/lib/db/credential-warnings";
import type { CreateTableDdl, MigrationDdlSpec } from "@/lib/db/migration-ddl/types";
import { MONITORING_PANELS } from "@/lib/db/engine-facets/types";
import { CURATED_OPERATION_KINDS } from "@/lib/db/operations/descriptors";
import type { SqlRedaction } from "@/lib/db/sql-grammar/types";
import type { MetadataKind } from "@libredb/provider-sdk/calls";
import type { WriteReach } from "@/lib/db/write-reach";
import type { ExportSpec, InferredKind } from "@/lib/db/sql-writing/types";
import type {
  AgentCredentialForm as ProviderAgentCredentialForm,
  MaintenanceOperation,
  MaintenanceOperationSpec,
  ProviderCapabilities,
  WritePath,
  WritePathReach,
} from "@/lib/db/types";
import type { NonFiniteWord } from "@/lib/non-finite";
import { isGenericFenceTag } from "@/lib/sql/fence-tags";
import { CONNECTION_FIELDS as FIELD_CLASSES } from "@/lib/storage/secret-fields";
import type { DatabaseType } from "@/lib/types";
import { BUNDLED_FENCE_TAGS } from "../../helpers/bundled-fence-tags";
import { censusOf } from "../../helpers/engine-census";
import { committedPackageEngine, committedPackageEngineDeclaration } from "../../helpers/committed-package-catalog";
import { AGENT_WORKFLOW_VARIANTS } from "../../helpers/bundled-agent-registry";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { legacyRows } from "../../helpers/legacy-rows";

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
 * LibreDB's declaration as its provider package states it (packages/provider-libredb), with its composed capabilities
 * and its authored members: the declaration generator's subject since LibreDB's move took the last committed
 * declaration, so the directory is empty (the legacy declarations and their generator go with backlog PP398).
 */
const LIBREDB = committedPackageEngineDeclaration("provider-libredb", "libredb") as unknown as BundledDeclaration;
const LIBREDB_CAPABILITIES = committedPackageEngine("provider-libredb", "libredb").capabilities;
const LIBREDB_AUTHORED = authoredMembersOf(LIBREDB, "libredb.json");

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

/** The schema's generic fence tags: the tags of a language several engines speak, which name no engine. */
const GENERIC_FENCE_TAGS: readonly string[] = (SCHEMA.$defs.genericFenceTag?.enum ?? []).map(String);

describe("the committed declarations", () => {
  test("the directory holds exactly one declaration per shipped type-id", () => {
    expect(declarationDirectoryProblems(entriesOf(DIRECTORY), SHIPPED_DATABASE_TYPES)).toEqual([]);
    expect(entriesOf(DIRECTORY).length).toBe(SHIPPED_DATABASE_TYPES.length);
  });

  test("a stray file and a missing one each fail by name", () => {
    // Two planted type-ids, the first missing: no type-id is shipped with a declaration since LibreDB's move.
    const shipped = ["acmeone", "acmetwo"] as unknown as readonly DatabaseType[];
    const missing = shipped[0];
    const entries = [...shipped.filter((type) => type !== missing).map((type) => `${type}.json`)];

    expect(declarationDirectoryProblems([...entries, "acmedb.json", "notes.txt"], shipped)).toEqual([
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
    // LibreDB's package declaration, since no committed declaration is left after its move.
    const subject = LIBREDB;
    expect(LIBREDB_AUTHORED).toEqual({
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
    expect(LIBREDB_AUTHORED.safeguards).toEqual(LIBREDB.safeguards);
    const credentialed = admittedManifest(PLANTED, (engine) => {
      engine.connection = { ...engine.connection, agentCredential: { form: "pair", supersededBy: [] } };
      engine.mcp = { ...engine.mcp, agentCredentialRequired: true };
    }).engines[0] as BundledDeclaration;
    expect(authoredMembersOf(credentialed, `${PLANTED}.json`).mcp.agentCredentialRequired).toBe(true);
    // The connection claims are requests an engine states in its declaration: every connection gate reads Studio's
    // grant of each, never the request.
    // PostgreSQL's declaration, whose tunnel offer, server level and pair credential these lines read, left core with
    // its move into its provider package (#3177); the embedded store's and a planted declaration's are read instead.
    expect(LIBREDB.connection.sshTunnel.offered).toBe(false);
    expect(LIBREDB_AUTHORED.connection.sshTunnel).toEqual(LIBREDB.connection.sshTunnel);
    expect(LIBREDB_AUTHORED.connection.serverLevelWithoutDatabase).toBe(false);
    expect(plantedAuthored().connection.opensLocalFile).toBe(true);
    expect(plantedHostAuthored().connection.hostPathFields).toEqual([...PLANTED_HOST_PATH_FIELDS]);
    expect(authoredMembersOf(credentialed, `${PLANTED}.json`).connection.agentCredential).toEqual({
      form: "pair",
      supersededBy: [],
    });
    expect(LIBREDB_AUTHORED.connection.agentCredential).toBeNull();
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
    // LibreDB's package declaration requests a statement language, so the authored agent member reads a request.
    expect(LIBREDB_AUTHORED.agent.statementLanguage).not.toBeNull();
    expect(plantedHostAuthored().facets.agentReadings).toEqual([]);
    // The SQL writing segment holds no claim, so the whole segment is authored.
    expect(LIBREDB_AUTHORED.sqlWriting).toEqual(LIBREDB.sqlWriting);
    // The redaction is a claim, authored as the engine's request: only Studio's grant of it reaches the query event log.
    expect(Object.keys(LIBREDB_AUTHORED.sqlText)).toEqual([
      "readsSqlText",
      "grammar",
      "redaction",
      "updateTarget",
      "completion",
    ]);
    // No committed declaration names a completion reader since PostgreSQL's moved into its provider package (#3177).
    expect(LIBREDB_AUTHORED.sqlText.redaction).toEqual(LIBREDB.sqlText.redaction);
    expect(LIBREDB_AUTHORED.sqlText.completion).toEqual({ formatSegment: null, readQuotedQualifier: null });
    // Every engine's host URI schemes are authored as they are declared. Databend was the last legacy engine that
    // declared one, so the list is empty on every declaration until another engine names a scheme.
    expect(
      differing((type, declaration) =>
        sameValue(authored(type).connection.hostUriSchemes, declaration.connection.hostUriSchemes),
      ),
    ).toEqual([]);
    expect(LIBREDB_AUTHORED.connection.defaults).toEqual(LIBREDB.connection.defaults);
    expect(LIBREDB_AUTHORED.location).toBe("embedded");
    expect(LIBREDB_AUTHORED.connection.connectBudgetMs).toBeNull();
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
    expect(LIBREDB_AUTHORED.editor.fenceAliases).toEqual(LIBREDB.editor.fenceAliases);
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

  // "a declaration's authored members are its committed file's, and every other member is the tables'" left with
  // LibreDB's move: the declaration generator builds only a declaration whose dialect, query language and Monaco id
  // Studio's legacy tables hold, and none is left since LibreDB's move took the last committed declaration (backlog
  // PP398).

  // "the declaration generator refuses, by engine and pointer, a declaration stating an explain format, query dialect,
  // query language, Monaco language or formatter language Studio does not hold" left with LibreDB's move: the
  // declaration generator builds only a declaration whose dialect, query language and Monaco id Studio's legacy tables
  // hold, and none is left since LibreDB's move took the last committed declaration (backlog PP398).

  test("a committed declaration lacking an authored member, or naming another id than its file, is refused by name", () => {
    // LibreDB's package declaration, since no committed declaration is left after its move.
    const committed = LIBREDB;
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
    // Statement language data is authored as stated: LibreDB's package states its language as data.
    expect(authoredMembersOf(committed, "libredb.json").statementLanguageData).toEqual(committed.statementLanguageData);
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
    expect(authoredMembersOf(LIBREDB, "libredb.json").sqlGenerators).toBeNull();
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
      expect({ type, data: legacyRows(BUNDLED_STATEMENT_LANGUAGE_DATA)[type] }).toEqual({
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
      ...LIBREDB_CAPABILITIES,
      supportsExplain: true,
      explainFormat: undefined,
    };
    // Crafted capabilities, as the capability child writes them: an explain format with no explain support.
    const unsupported: ProviderCapabilities = JSON.parse(
      JSON.stringify({ ...LIBREDB_CAPABILITIES, supportsExplain: false, explainFormat: "postgres-json" }),
    );

    expect(() => buildEditor("libredb", unformatted, LIBREDB_AUTHORED.editor)).toThrow(
      "libredb: the provider supports explain but declares no explain format",
    );
    expect(() => buildEditor(PLANTED, unsupported, plantedEditor(false))).toThrow(
      "acmedial: the provider declares an explain format but supports no explain",
    );
  });

  // "the generator refuses, by name, a declaration whose query dialect or query language is not the one its provider
  // declares" left with LibreDB's move: the declaration generator builds only a declaration whose dialect, query
  // language and Monaco id Studio's legacy tables hold, and none is left since LibreDB's move took the last committed
  // declaration (backlog PP398).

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

      // No shipped declaration is left to differ or go missing since LibreDB's move (backlog PP398): a stray one is
      // named, and the missing one is held by "a stray file and a missing one each fail by name".
      writeFileSync(path.join(out, "acmedb.json"), "{}\n");
      const stale = run("--check", "--out", out);
      expect(stale.exitCode).toBe(1);
      const report = stale.stderr.toString();
      expect(report).toContain("acmedb.json declares no shipped type-id");
      expect(report).toContain("bun run engines:generate");
      rmSync(path.join(out, "acmedb.json"));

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
    // A variable handed to the read reached the one legacy provider it built, which a list naming another engine
    // refused, so the child failed; no legacy provider is left to build since LibreDB's move, so the read answers none
    // whatever it is handed (backlog PP398).
    expect(await readEngineCapabilities({ LIBREDB_ENABLED_PROVIDERS: "postgres" })).toEqual({});
  });

  test("the capability read refuses, by name, a capability JSON cannot carry exactly", () => {
    const undefinedMember: ProviderCapabilities = { ...LIBREDB_CAPABILITIES, explainFormat: undefined };
    const functionMember = {
      ...LIBREDB_CAPABILITIES,
      createTable: () => undefined,
    } as unknown as ProviderCapabilities;

    expect(() => refuseInexactJson("libredb", LIBREDB_CAPABILITIES)).not.toThrow();
    for (const capabilities of [undefinedMember, functionMember]) {
      expect(() => refuseInexactJson("libredb", capabilities)).toThrow(
        "libredb: the provider's capabilities hold a value JSON cannot carry exactly",
      );
    }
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
