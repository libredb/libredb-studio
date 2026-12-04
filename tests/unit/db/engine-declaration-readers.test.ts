/**
 * Only the modules `DECLARATION_READERS` lists read an engine declaration or a projection of the declarations, only the
 * modules `CLAIM_READERS` lists read a claim, the only authored claims are the policy, MCP, connection and agent mode
 * claims, the SQL text's redaction and the confirmation gate's two, and every claim record Studio keeps in core is
 * written by hand (docs/providers/CONTRACT.md, clauses M-52, M-54, M-70, M-71, M-72, M-74, M-75, M-77, M-82 and M-83).
 *
 * A declaration's `policy` and `mcp` members, and the members of its other segments M-53 names, are claims: requests
 * Studio grants only as far as its review of each claim for the engine allows. A module that read a claim from a declaration
 * could hand a request to a gate as if it were granted, so every module that reads a declaration or a projection of the
 * declarations is listed here with the members it reads and why, and a listed member that is a claim fails here, with
 * the rule M-54 states for how a host grants one, unless `CLAIM_READERS` lists it: the policy, MCP, connection and
 * agent mode claims are authored and projected into one generated module, and read from it only by Studio's grant
 * reader, which grants each against Studio's review of the claim, which src/lib/db/claim-grants.ts states (clauses M-82
 * and M-83).
 *
 * The scan reads Studio's source under `src/`, and parses every `.ts` and `.tsx` file there with the TypeScript
 * compiler (a `.tsx` file as TSX). A file is a reader when its syntax tree holds `engine-declarations` or
 * `engine-catalog`, the directories every import, dynamic import, require or file path a module could read a
 * declaration or its projection by names, in a string literal, a template literal with no substitution, or the head, a
 * middle or the tail of a template literal with substitutions; when it reaches the SDK's `EngineDeclaration` type, by
 * importing or re-exporting it by name, naming it through a namespace import of the SDK, naming it in an inline import
 * type, or re-exporting with `export *` an SDK entry that exports it; when it lies under
 * `src/lib/db/engine-catalog/`, where the projection is built and generated; or when it is a module the catalog
 * generator writes elsewhere, the legacy agent overlay index under `src/lib/agent/languages/engines/`, whose paths
 * scripts/legacy-module-index.ts exports. A comment is trivia the parser attaches to
 * no node, so a path written in a comment is passed over whatever its quoting. The scan finds a reader, not what it
 * reads: each listed reader's members are declared here by hand.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { AUTHORED_MEMBERS } from "../../../scripts/generate-engine-declarations";
import { LEGACY_CLIENT_OVERLAYS_MODULE, LEGACY_SERVER_OVERLAYS_MODULE } from "../../../scripts/legacy-module-index";
import { CONFIRMATION_GATE_CLAIMS, SEGMENT_CLAIMS } from "./engine-declarations/claims";
import { claim, ENGINE_TABLE_INVENTORY, type InventoryEntry } from "./engine-declarations/inventory";

const ROOT = path.resolve(import.meta.dir, "../../..");
const SCHEMA_FILE = path.join(ROOT, "packages/provider-sdk/src/manifest/manifest.schema.json");

interface SourceText {
  readonly path: string;
  readonly text: string;
}

/** A module that reads a declaration or a projection of the declarations: the members it reads, and why. */
interface DeclarationReader {
  readonly path: string;
  readonly members: readonly string[];
  readonly reason: string;
}

/** The catalog's members, M-70: members every declaration authors, M-15. */
const CATALOG_MEMBERS = ["id", "location", "connection.connectBudgetMs"] as const;

/** The members of the data-only connection tables the connection module holds, M-71: authored members, M-15. */
const CONNECTION_TABLE_MEMBERS = [
  "connection.fields",
  "connection.seedOnly",
  "connection.refused",
  "connection.credentialWarnings",
] as const;

/** The members of the connection tables the connection flags module holds, the three compatibility.ts reads, M-71. */
const CONNECTION_FLAG_MEMBERS = [
  "connection.readsTrustMaterial",
  "connection.connectionString.accepted",
  "connection.connectionString.dialogOffersUri",
] as const;

/**
 * The members of the connection form the connection form module holds, M-72: authored members, M-15, each presentation
 * or a rule that only adds a refusal, none a claim.
 */
const CONNECTION_FORM_MEMBERS = [
  "displayName",
  "connection.defaults",
  "connection.tls",
  "connection.dialog",
  "connection.hostUriSchemes",
  "connection.fieldRules",
  "connection.hostHint",
  "connection.hostIdentity",
  "connection.import",
] as const;

/**
 * The members of the connection string the connection string module holds, M-74: authored members, M-15, each
 * presentation, a reader bound only to Studio's own function for that engine, or a seed check that only refuses earlier
 * what the provider refuses again when the connection opens, none a claim.
 */
const CONNECTION_STRING_MEMBERS = [
  "connection.connectionString.scheme",
  "connection.connectionString.urlTls",
  "connection.connectionString.paste",
  "connection.connectionString.seedCheck",
] as const;

/** The editor members each engine's execution UI is projected from, M-75: authored members, M-15. */
const EXECUTION_UI_MEMBERS = ["editor.commitKeyword", "editor.consentDeadline"] as const;

/** The editor member the fence aliases are projected from, M-75: an authored member, M-15. */
const FENCE_ALIAS_MEMBERS = ["editor.fenceAliases"] as const;

/**
 * The editor members the query dialects, the tab type editors and the editor languages are projected from, M-77:
 * authored members, M-15, each an offer, presentation or a mask that only adds to what history drops, none a claim.
 */
const QUERY_EDITOR_MEMBERS = ["editor.dialect", "editor.language"] as const;

/**
 * The SQL text members the SQL text is projected from, M-78: authored members, M-15, its redaction, a claim, never
 * among them. `readsSqlText` and an exempt form of the grammar are the confirmation gate's claims, which the gate
 * counts only as Studio grants them from the engine's register row for the grammar that row reviewed (S-8).
 */
const SQL_TEXT_MEMBERS = [
  "sqlText.readsSqlText",
  "sqlText.grammar",
  "sqlText.updateTarget",
  "sqlText.completion",
] as const;

/**
 * The SQL writing segment the SQL writing is projected from, M-79: an authored member, M-15, holding no claim, each
 * function a name bound only to Studio's own function for that engine.
 */
const SQL_WRITING_MEMBERS = ["sqlWriting"] as const;

/**
 * The migration DDL segment the migration DDL is projected from, M-80: an authored member, M-15, holding no claim, each
 * function a name bound only to Studio's own function for that engine.
 */
const MIGRATION_DDL_MEMBERS = ["migrationDdl"] as const;

/**
 * The SQL generator segment the SQL engine generator forms are projected from, M-81: an authored member, M-15, holding
 * no claim, each form a name bound only to Studio's own function for that engine.
 */
const SQL_GENERATOR_MEMBERS = ["sqlGenerators"] as const;

/** The connection claims a declaration authors and the claim requests carry, M-83, in `AUTHORED_MEMBERS` order. */
const CONNECTION_CLAIMS: readonly string[] = [
  "connection.sshTunnel",
  "connection.hostPathFields",
  "connection.opensLocalFile",
  "connection.serverLevelWithoutDatabase",
  "connection.agentCredential",
];

/**
 * The agent mode members a declaration authors and the claim requests carry, M-83, in `AUTHORED_MEMBERS` order: the
 * facets' agent readings, the agent's statement language, each a claim, and the agent's overlay, which holds the claim
 * that its catalog read is a command, `dialect.catalogRead.commandShaped`, the one member of it the claim projection
 * reads.
 */
const AGENT_MODE_CLAIMS: readonly string[] = ["facets.agentReadings", "agent.statementLanguage", "agent.overlay"];

/**
 * The segments and the connection and agent mode members the claim requests are projected from, M-82 and M-83:
 * authored members, M-15, every member a claim, read by the claim projection, its generated module and Studio's grant
 * reader alone (`CLAIM_READERS`).
 */
const CLAIM_REQUEST_MEMBERS: readonly string[] = ["policy", "mcp", ...CONNECTION_CLAIMS, ...AGENT_MODE_CLAIMS];

/**
 * The modules that may read a claim of a declaration, each with the members it reads them in: the claim projection and
 * its generated module, which carry each request as declared, and Studio's grant reader, which grants each against
 * Studio's review of the claim for the engine, which src/lib/db/claim-grants.ts states (docs/providers/CONTRACT.md,
 * clauses M-54 and M-82), so every gate reads a grant and never a request. A closed list: a reader of a claim not listed here fails.
 */
const CLAIM_READERS: Readonly<Record<string, readonly string[]>> = {
  "src/lib/db/claim-grants.ts": CLAIM_REQUEST_MEMBERS,
  "src/lib/db/engine-catalog/claims.generated.ts": CLAIM_REQUEST_MEMBERS,
  "src/lib/db/engine-catalog/projection.ts": CLAIM_REQUEST_MEMBERS,
  "src/lib/db/server-catalog-compose.ts": [...CLAIM_REQUEST_MEMBERS, "sqlText.redaction", "connection.declaredFields"],
};

/** The paths `CLAIM_READERS` lists, in its order, written out so a reader added to it is a reviewed change here too. */
const EXPECTED_CLAIM_READERS = [
  "src/lib/db/claim-grants.ts",
  "src/lib/db/engine-catalog/claims.generated.ts",
  "src/lib/db/engine-catalog/projection.ts",
  "src/lib/db/server-catalog-compose.ts",
];

/**
 * The statement language data a declaration authors, M-85, projected whole into its generated module. It is not a
 * claim: the row compiled from its confirmation counts its decides-alone only through the engine's grants
 * (`rowDecidesAlone`), and the agent reads its language only where the engine's grants grant it, which the register
 * row's review of the data's digest decides (M-87), so no reader hands the data to a gate as granted.
 */
const STATEMENT_LANGUAGE_MEMBERS = ["statementLanguageData"] as const;

/** Every module of Studio's source that reads a declaration or a projection of the declarations. */
const DECLARATION_READERS: readonly DeclarationReader[] = [
  {
    path: "src/lib/agent/engine-view.ts",
    members: ["objects", "editor.language"],
    reason:
      "the agent's view of a provider package's engine, read from its admitted declaration: the object model its grounding walks and whose foreign key claim it states, the name list of its completion table its model names as its grounding's address spelling, the query language its prose names, and its first relation kind's noun, its explain answer composed from the record as provider-meta composes it; none a claim, and each name held to Studio's tables",
  },
  {
    path: "src/lib/agent/languages/engines/legacy-client-overlays.generated.ts",
    members: [
      "id",
      "agent.overlay.dialect.catalogRead.compose",
      "agent.overlay.dialect.planEstimate",
      "agent.overlay.dialect.catalogCapture",
    ],
    reason:
      "the legacy agent overlay index: each legacy engine's client row, keyed by its declaration's id, saying which of its catalog read's composition, its plan estimate and its catalog capture its declared dialect states; its family is the language directory of its agent leg, never its declared statement language",
  },
  {
    path: "src/lib/agent/languages/engines/legacy-server-overlays.generated.ts",
    members: ["id"],
    reason:
      "the legacy agent overlay index: each legacy engine's server overlay, keyed by its declaration's id and imported from its agent leg, whose language directory is its family",
  },
  {
    path: "src/lib/agent/languages/pack.ts",
    members: ["id"],
    reason:
      "the engines whose generated claim request names a module language, keyed by the bundled engines' ids, `BundledEngineId`, read as a type only",
  },
  {
    path: "src/lib/db-ui-config.ts",
    members: ["id"],
    reason:
      "the connection dialog's icon and colour of each bundled engine, keyed by the bundled engines' ids, `BundledEngineId`, read as a type only",
  },
  {
    path: "src/lib/db/claim-grants.ts",
    members: [...CLAIM_REQUEST_MEMBERS, "sqlText.readsSqlText", "sqlText.grammar"],
    reason:
      "Studio's grant reader: each engine's policy, MCP, connection and agent mode claim requests, read from the claim requests, and each legacy engine's readsSqlText and exempt forms, read from the SQL text, each granted against Studio's review of the claim for the engine",
  },
  {
    path: "src/lib/db/client-capabilities.ts",
    members: ["editor.explainFormat", "editor.language", "editor.dialect"],
    reason:
      "the capabilities provider-meta answers a provider package's engine, composed from its record's client facts: its query language and explain format, each held to Studio's tables, its query dialect its own name; none a claim",
  },
  {
    path: "src/lib/db/compatibility.ts",
    members: [
      "id",
      "location",
      "connection.readsTrustMaterial",
      "connection.connectionString.accepted",
      "connection.connectionString.dialogOffersUri",
    ],
    reason:
      "the shipped engines and each engine's location, read from the engine catalog, and three connection records, read from the connection flags",
  },
  {
    path: "src/lib/db/connect-budget.ts",
    members: ["connection.connectBudgetMs"],
    reason: "each engine's connect budget, read from the engine catalog",
  },
  {
    path: "src/lib/db/connection-fields.ts",
    members: ["connection.fields", "connection.seedOnly", "connection.refused"],
    reason: "each engine's connection fields, seed-only fields and refused fields, read from the connection tables",
  },
  {
    path: "src/lib/db/connection-form.ts",
    members: CONNECTION_FORM_MEMBERS,
    reason:
      "each engine's connection form, composed from the connection form module and Studio's function table, which binds each named function",
  },
  {
    path: "src/lib/db/connection-string/index.ts",
    members: CONNECTION_STRING_MEMBERS,
    reason:
      "each engine's connection string, composed from the connection string module and Studio's connection string function table, which binds each named function",
  },
  {
    path: "src/lib/db/credential-warnings.ts",
    members: ["connection.credentialWarnings"],
    reason: "each engine's credential warnings, read from the connection tables",
  },
  {
    path: "src/lib/db/declared-field-roles.ts",
    members: [],
    reason:
      "the role lists of the fields an engine declares for itself, composed onto its record by ./server-catalog-compose and the legacy adapter from the entries each hands it and Studio's grant of their classes; it reads no member of a declaration by path and never an entry's class",
  },
  {
    path: "src/lib/db/editor-language/index.ts",
    members: ["editor.language"],
    reason:
      "each editor language's accent, console and console data, read from the generated editor language record and composed with Studio's code of each language or, for a console stated as data, from that data",
  },
  {
    path: "src/lib/db/engine-catalog/catalog.generated.ts",
    members: CATALOG_MEMBERS,
    reason: "the engine catalog, generated from the admitted declarations",
  },
  {
    path: "src/lib/db/engine-catalog/claims.generated.ts",
    members: CLAIM_REQUEST_MEMBERS,
    reason:
      "each engine's policy, MCP, connection and agent mode claim requests, generated from the admitted declarations",
  },
  {
    path: "src/lib/db/engine-catalog/connection-flags.generated.ts",
    members: CONNECTION_FLAG_MEMBERS,
    reason: "the connection tables compatibility.ts reads, generated from the admitted declarations",
  },
  {
    path: "src/lib/db/engine-catalog/connection-form.generated.ts",
    members: CONNECTION_FORM_MEMBERS,
    reason: "the connection forms, generated from the admitted declarations",
  },
  {
    path: "src/lib/db/engine-catalog/connection-string.generated.ts",
    members: CONNECTION_STRING_MEMBERS,
    reason: "the connection strings, generated from the admitted declarations",
  },
  {
    path: "src/lib/db/engine-catalog/connection.generated.ts",
    members: CONNECTION_TABLE_MEMBERS,
    reason: "the other data-only connection tables, generated from the admitted declarations",
  },
  {
    path: "src/lib/db/engine-catalog/editor.generated.ts",
    members: [...EXECUTION_UI_MEMBERS, ...FENCE_ALIAS_MEMBERS],
    reason: "each engine's execution UI and the fence aliases, generated from the admitted declarations",
  },
  {
    path: "src/lib/db/engine-catalog/legacy-engine-facets.generated.ts",
    members: ["id"],
    reason:
      "the legacy module index: each legacy engine's facets row, keyed by its declaration's id and imported from the module beside its provider",
  },
  {
    path: "src/lib/db/engine-catalog/legacy-migration-ddl.generated.ts",
    members: ["id", ...MIGRATION_DDL_MEMBERS],
    reason:
      "the legacy module index: each legacy engine's own migration DDL functions, at each slot its declaration names by the slot's own name",
  },
  {
    path: "src/lib/db/engine-catalog/legacy-providers.generated.ts",
    members: ["id"],
    reason:
      "the legacy provider index: each legacy engine's provider build, keyed by its declaration's id and loaded on demand from its entry module",
  },
  {
    path: "src/lib/db/engine-catalog/migration-ddl.generated.ts",
    members: MIGRATION_DDL_MEMBERS,
    reason: "each engine's migration DDL, generated from the admitted declarations",
  },
  {
    path: "src/lib/db/engine-catalog/projection.ts",
    members: [
      ...CATALOG_MEMBERS,
      ...CONNECTION_TABLE_MEMBERS,
      ...CONNECTION_FLAG_MEMBERS,
      ...CONNECTION_FORM_MEMBERS,
      ...CONNECTION_STRING_MEMBERS,
      ...EXECUTION_UI_MEMBERS,
      ...FENCE_ALIAS_MEMBERS,
      ...QUERY_EDITOR_MEMBERS,
      ...SQL_TEXT_MEMBERS,
      ...SQL_WRITING_MEMBERS,
      ...MIGRATION_DDL_MEMBERS,
      ...SQL_GENERATOR_MEMBERS,
      ...CLAIM_REQUEST_MEMBERS,
      ...STATEMENT_LANGUAGE_MEMBERS,
    ],
    reason:
      "projects the admitted declarations into the engine catalog, the connection tables, the connection forms, the connection strings, the execution UI and fence aliases, the query dialects, tab type editors and editor languages, the SQL text, the SQL writing, the migration DDL, the SQL generator forms, the claim requests and the statement language data",
  },
  {
    path: "src/lib/db/engine-catalog/query-editor.generated.ts",
    members: QUERY_EDITOR_MEMBERS,
    reason:
      "the query dialects, the tab type editors and the editor languages, generated from the admitted declarations",
  },
  {
    path: "src/lib/db/engine-catalog/sql-generators.generated.ts",
    members: SQL_GENERATOR_MEMBERS,
    reason: "each SQL engine's generator forms, generated from the admitted declarations",
  },
  {
    path: "src/lib/db/engine-catalog/sql-text.generated.ts",
    members: SQL_TEXT_MEMBERS,
    reason: "each engine's SQL text, generated from the admitted declarations",
  },
  {
    path: "src/lib/db/engine-catalog/sql-writing.generated.ts",
    members: SQL_WRITING_MEMBERS,
    reason: "each engine's SQL writing, generated from the admitted declarations",
  },
  {
    path: "src/lib/db/engine-catalog/statement-language.generated.ts",
    members: STATEMENT_LANGUAGE_MEMBERS,
    reason: "each engine's statement language data, generated from the admitted declarations",
  },
  {
    path: "src/lib/db/engine-facets/index.ts",
    members: ["id"],
    reason:
      "each bundled engine's facets row, keyed by the bundled engines' ids, `BundledEngineId`, read as a type only",
  },
  {
    path: "src/lib/db/execution-ui/index.ts",
    members: EXECUTION_UI_MEMBERS,
    reason: "each engine's execution UI, read from the generated execution UI record",
  },
  {
    path: "src/lib/db/held-editor-languages.ts",
    members: ["editor.language"],
    reason:
      "the editor languages Studio holds, with the accent and console each is drawn with: the generated editor language record's facts beside Studio's own json, read by the editor registry, admission's held names and the catalog's editor-language set rule",
  },
  {
    path: "src/lib/db/migration-ddl/index.ts",
    members: MIGRATION_DDL_MEMBERS,
    reason:
      "each engine's migration DDL row, composed from the generated migration DDL and Studio's migration DDL function table, which binds each named function",
  },
  {
    path: "src/lib/db/query-dialects.ts",
    members: ["editor.dialect"],
    reason: "each query dialect's row, read from the generated query dialect record",
  },
  {
    path: "src/lib/db/query-generators/index.ts",
    members: [...SQL_GENERATOR_MEMBERS, "editor.dialect"],
    reason:
      "each SQL engine's generator row, composed from the SQL generator forms its catalog entry states and Studio's SQL generator function table, which binds each named function, and each query dialect's generators, its row's request templates where the generated query dialect record states them",
  },
  {
    path: "src/lib/db/server-catalog-compose.ts",
    members: [
      ...CATALOG_MEMBERS,
      ...CONNECTION_TABLE_MEMBERS,
      ...CONNECTION_FLAG_MEMBERS,
      ...CONNECTION_FORM_MEMBERS,
      ...FENCE_ALIAS_MEMBERS,
      ...QUERY_EDITOR_MEMBERS,
      ...CLAIM_REQUEST_MEMBERS,
      "facets.maintenance",
      "facets.maintenanceSpecs",
      "facets.monitoring",
      "sqlText.readsSqlText",
      "sqlText.grammar",
      "sqlText.updateTarget",
      "sqlText.completion",
      "sqlText.redaction",
      "sqlText.paging",
      "sqlText.readQueryForms",
      "editor.schemaRefresh",
      "connection.hostEndpoint",
    ],
    reason:
      "composes the server's engine catalog from the admitted packages' declarations, with the projections Studio's own declarations are projected by, the bundled fence aliases and editor facts its set rules read them against, the claim requests and SQL text requests, the latter with its grammar's digest, it hands unread to Studio's grant reader, which grants each against Studio's review record, the maintenance and monitoring facets the host core checks a package session's calls against, the statement grammar the query route's gate reads a package engine's statements under, with only the exempt forms the engine's record grants (statementAsks), and the paging Studio writes, honoured only where those grants say a register row reviewed the grammar and read the text as SQL (composeHostPaging), the statements run_read_query says it runs, composed with that paging's words only where Studio writes its pages (composeReadQueryForms), the source of the pattern a statement re-reads the engine's object tree by, and the endpoint URL form of the engine's host, a form fact copied onto its record that loosens no gate; a null sqlText is read as the restrictive SQL text request, with no grammar digest, no statement grammar and no paging",
  },
  {
    path: "src/lib/db/server-catalog-slot.ts",
    members: [],
    reason:
      "the process's slot of the installed server catalog, kept under a registered symbol whose name holds engine-catalog; it reads no member of a declaration",
  },
  {
    path: "src/lib/db/server-catalog.ts",
    members: [],
    reason:
      "the types of the catalog entry and the seed-only template of every engine's record, which ./server-catalog-compose and the legacy adapter compose; it reads no member of a declaration",
  },
  {
    path: "src/lib/db/sql-grammar/index.ts",
    members: SQL_TEXT_MEMBERS,
    reason:
      "each engine's SQL grammar row, composed from the generated SQL text and Studio's grammar function table, which binds each named function",
  },
  {
    path: "src/lib/db/sql-writing/index.ts",
    members: SQL_WRITING_MEMBERS,
    reason:
      "each engine's SQL writing row, composed from the generated SQL writing and Studio's SQL writing function table, which binds each named function",
  },
  {
    path: "src/lib/db/studio-held-names.ts",
    members: ["editor.language.monacoId", "sqlText.grammar.formatterLanguage"],
    reason:
      "the names Studio holds that admission and the declaration generator hold a declaration to: the Monaco languages, read as the keys of the generated editor language record, and the formatter languages, read from the SQL grammar's FORMATTER_LANGUAGES",
  },
  {
    path: "src/lib/db/type-id.ts",
    members: ["id"],
    reason:
      "the type-id check's admitted type, the bundled engines' ids, `BundledEngineId`, read as a type only; the ids themselves it reads through compatibility.ts",
  },
  {
    path: "src/lib/editor/dialect-editors.ts",
    members: QUERY_EDITOR_MEMBERS,
    reason: "each tab type's editor language, read from the generated tab type editor record",
  },
  {
    path: "src/lib/engine-presentation.ts",
    members: ["id"],
    reason:
      "the read of a bundled engine's row of DB_UI_CONFIG, keyed by the bundled engines' ids, `BundledEngineId`, read as a type only",
  },
  {
    path: "src/lib/provider-host/held-names.ts",
    members: [
      "editor.explainFormat",
      "editor.language.queryLanguage",
      "editor.language.monacoId",
      "sqlText.grammar.formatterLanguage",
    ],
    reason:
      "the check that each name a declaration states only Studio's tables give meaning to is one of the names it is handed, which admission and the declaration generator run",
  },
  {
    path: "src/lib/provider-host/legacy-adapter/identity.ts",
    members: ["id"],
    reason:
      "the ids of the engines the legacy adapter serves, typed as the bundled engines' ids, `BundledEngineId`, read as a type only; the ids themselves it reads through compatibility.ts",
  },
  {
    path: "src/lib/provider-host/legacy-adapter/open.ts",
    members: ["id"],
    reason:
      "the legacy adapter's open, which builds a legacy engine's provider through the legacy provider index, keyed by the record's bundled id",
  },
  {
    path: "src/lib/provider-host/legacy-adapter/records.ts",
    members: [
      ...CATALOG_MEMBERS,
      ...CONNECTION_TABLE_MEMBERS,
      ...CONNECTION_FLAG_MEMBERS,
      "connection.tls",
      ...STATEMENT_LANGUAGE_MEMBERS,
      ...SQL_GENERATOR_MEMBERS,
      ...SQL_WRITING_MEMBERS,
      ...MIGRATION_DDL_MEMBERS,
      ...SQL_TEXT_MEMBERS,
    ],
    reason:
      "composes the legacy adapter's record of each of Studio's own engines from the generated catalog, connection tables and flags, its declared TLS modes, its statement language data, its declared SQL text and, for its client facts, its SQL generator forms, SQL writing and migration DDL, the members the server catalog's composer projects or holds of a package's declaration; its field rules, grants, grammar and its record's SQL writing row it reads from Studio's composed tables, never from a projection, the server's agent registries compose its language data only where its grants grant that language, and its SQL text is declared data the record hands on, which the gate never counts as a claim: it counts the record's grants",
  },
  {
    path: "src/lib/provider-host/sql-writing-names.ts",
    members: SQL_WRITING_MEMBERS,
    reason:
      "the check that each SQL writing function name a package's declaration states is one of Studio's shared SQL writing functions at its slot, the SDK's vocabulary, which admission runs",
  },
  {
    path: "src/lib/sql/read-query-forms.ts",
    members: ["id", "sqlText.readQueryForms"],
    reason:
      "the read query forms of each bundled engine, keyed by the bundled engines' ids, `BundledEngineId`, read as a type only, and a package engine's composed from the statements its declaration states, read as a type and handed by the composer",
  },
];

/** The directory names every path a module could read a declaration or a projection of them by holds. */
const DECLARATION_DIRECTORIES = ["engine-declarations", "engine-catalog"] as const;

/** The directory of the catalog's own modules, every file of which is a reader. */
const CATALOG_DIRECTORY = "src/lib/db/engine-catalog/";

/** The SDK's entries an engine declaration's type is imported from. */
const SDK_MODULE = /^@libredb\/provider-sdk(\/|$)/;

/** The SDK's entries that export `EngineDeclaration`: `manifest`, and the root, which re-exports every entry. */
const SDK_DECLARATION_ENTRY = /^@libredb\/provider-sdk(\/manifest)?$/;

/** Every claim of an engine declaration, as a dotted member: the policy and MCP claims and the segment claims. */
function declarationClaims(): string[] {
  const schema = JSON.parse(readFileSync(SCHEMA_FILE, "utf8")) as {
    $defs: Record<string, { properties?: Record<string, unknown> }>;
  };
  const membersOf = (definition: string, segment: string) =>
    Object.keys(schema.$defs[definition]?.properties ?? {}).map((member) => `${segment}.${member}`);
  return [...membersOf("policyClaims", "policy"), ...membersOf("mcpClaims", "mcp"), ...SEGMENT_CLAIMS];
}

/** Whether `node` is a string or a template literal part whose text holds a declarations directory name. */
function namesADirectory(node: ts.Node): boolean {
  return (
    (ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)) &&
    DECLARATION_DIRECTORIES.some((directory) => node.text.includes(directory))
  );
}

/** Whether `node` is an import or an export declaration from one of the SDK's entries. */
function fromTheSdk(node: ts.Node): node is ts.ImportDeclaration | ts.ExportDeclaration {
  return (
    (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
    node.moduleSpecifier !== undefined &&
    ts.isStringLiteral(node.moduleSpecifier) &&
    SDK_MODULE.test(node.moduleSpecifier.text)
  );
}

/**
 * Whether `node` imports or re-exports the SDK's `EngineDeclaration`, as a type or a value, under its name or another.
 */
function importsTheDeclarationType(node: ts.Node): boolean {
  if (!fromTheSdk(node)) return false;
  const named = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
  return (
    named !== undefined &&
    (ts.isNamedImports(named) || ts.isNamedExports(named)) &&
    named.elements.some((element) => (element.propertyName ?? element.name).text === "EngineDeclaration")
  );
}

/** The names `source` binds the SDK's namespace to: each `sdk` of an `import * as sdk` from one of its entries. */
function sdkNamespaces(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const statement of source.statements) {
    if (!fromTheSdk(statement) || !ts.isImportDeclaration(statement)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings !== undefined && ts.isNamespaceImport(bindings)) names.add(bindings.name.text);
  }
  return names;
}

/**
 * Whether `node` names `EngineDeclaration` through one of `namespaces`, as the type `sdk.EngineDeclaration` does. The
 * SDK declares it an interface, so a type is the only place a namespace can name it.
 */
function namesTheDeclarationType(node: ts.Node, namespaces: ReadonlySet<string>): boolean {
  return (
    ts.isQualifiedName(node) &&
    ts.isIdentifier(node.left) &&
    namespaces.has(node.left.text) &&
    node.right.text === "EngineDeclaration"
  );
}

/**
 * Whether `node` re-exports everything an SDK entry that exports `EngineDeclaration` holds, as `export *` or
 * `export * as sdk` does.
 */
function reExportsTheDeclarationEntry(node: ts.Node): boolean {
  return (
    ts.isExportDeclaration(node) &&
    node.moduleSpecifier !== undefined &&
    ts.isStringLiteral(node.moduleSpecifier) &&
    SDK_DECLARATION_ENTRY.test(node.moduleSpecifier.text) &&
    (node.exportClause === undefined || ts.isNamespaceExport(node.exportClause))
  );
}

/** Whether `node` is an inline import type of `EngineDeclaration` from one of the SDK's entries. */
function importsTheDeclarationTypeInline(node: ts.Node): boolean {
  return (
    ts.isImportTypeNode(node) &&
    ts.isLiteralTypeNode(node.argument) &&
    ts.isStringLiteral(node.argument.literal) &&
    SDK_MODULE.test(node.argument.literal.text) &&
    node.qualifier !== undefined &&
    ts.isIdentifier(node.qualifier) &&
    node.qualifier.text === "EngineDeclaration"
  );
}

/** Whether `node` reaches the SDK's `EngineDeclaration`, in any of the ways the docblock lists. */
function reachesTheDeclarationType(node: ts.Node, namespaces: ReadonlySet<string>): boolean {
  return (
    importsTheDeclarationType(node) ||
    namesTheDeclarationType(node, namespaces) ||
    reExportsTheDeclarationEntry(node) ||
    importsTheDeclarationTypeInline(node)
  );
}

/**
 * The modules the catalog generator writes outside `CATALOG_DIRECTORY`, each a projection of the declarations that names
 * neither declaration directory: the legacy agent overlay index, which lives beside the agent registries that read it.
 */
const GENERATED_OUTSIDE_CATALOG: readonly string[] = [LEGACY_CLIENT_OVERLAYS_MODULE, LEGACY_SERVER_OVERLAYS_MODULE];

/** Whether `file` reads a declaration or a projection of the declarations, by the four rules of the docblock. */
function readsADeclaration(file: SourceText): boolean {
  if (file.path.startsWith(CATALOG_DIRECTORY) || GENERATED_OUTSIDE_CATALOG.includes(file.path)) return true;
  const kind = file.path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, false, kind);
  const namespaces = sdkNamespaces(source);
  let found = false;
  const visit = (node: ts.Node): void => {
    if (namesADirectory(node) || reachesTheDeclarationType(node, namespaces)) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Every `.ts` and `.tsx` file under `src/`, as repository-relative POSIX paths with their text. */
function sourceFiles(): SourceText[] {
  return readdirSync(path.join(ROOT, "src"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map((entry) => path.relative(ROOT, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort()
    .map((file) => ({ path: file, text: readFileSync(path.join(ROOT, file), "utf8") }));
}

/** What breaks the closed list over `files`: each reader `readers` lacks, then each listed path that reads nothing. */
function unlistedReaders(files: readonly SourceText[], readers: readonly DeclarationReader[]): string[] {
  const listed = new Set(readers.map((reader) => reader.path));
  const reading = files.filter((file) => readsADeclaration(file)).map((file) => file.path);
  return [
    ...reading
      .filter((file) => !listed.has(file))
      .map(
        (file) =>
          `${file} reads an engine declaration or a projection of the declarations, but DECLARATION_READERS does not list it`,
      ),
    ...[...listed]
      .filter((file) => !reading.includes(file))
      .map((file) => `${file} is listed in DECLARATION_READERS, but reads no engine declaration`),
  ];
}

/** Whether a member read and a claim overlap: the same member, or one holding the other. */
function overlaps(member: string, claim: string): boolean {
  return member === claim || claim.startsWith(`${member}.`) || member.startsWith(`${claim}.`);
}

/** What a listed reader that reads a claim `CLAIM_READERS` does not list for it breaks. */
const CLAIM_READ_RULE =
  "but a claim reaches a gate only as Studio's grant of it, read by the modules CLAIM_READERS lists (docs/providers/CONTRACT.md, clause M-54)";

/**
 * What an authored member holding a claim breaks, unless the claim is a policy or MCP claim, which only grants read.
 */
const AUTHORED_CLAIM_RULE =
  "but an authored member feeds a projection Studio reads, and a claim reaches a gate only as Studio's grant of it (docs/providers/CONTRACT.md, clause M-54)";

/**
 * Each listed member of `readers` that is, holds or lies inside a claim, with what that breaks, except a claim that
 * `allowed` lists for the reader's path.
 */
function claimReaders(
  readers: readonly DeclarationReader[],
  claims: readonly string[],
  allowed: Readonly<Record<string, readonly string[]>> = CLAIM_READERS,
): string[] {
  return readers.flatMap((reader) =>
    reader.members.flatMap((member) =>
      claims
        .filter((claim) => overlaps(member, claim))
        .filter(
          (claim) =>
            !(
              Object.hasOwn(allowed, reader.path) && (allowed[reader.path] ?? []).some((read) => overlaps(read, claim))
            ),
        )
        .map((claim) => `${reader.path} reads ${member}, which holds the claim ${claim}, ${CLAIM_READ_RULE}`),
    ),
  );
}

/** Each member of `authored` that is, holds or lies inside a claim, with what that breaks. */
function authoredClaims(authored: readonly string[], claims: readonly string[]): string[] {
  return authored.flatMap((member) =>
    claims
      .filter((claim) => overlaps(member, claim))
      .map((claim) => `${member} is authored, and it holds the claim ${claim}, ${AUTHORED_CLAIM_RULE}`),
  );
}

/**
 * The problems `authoredClaims` names, in `AUTHORED_MEMBERS` order, for the authored declared connection fields, the
 * authored connection and agent mode claims, the authored SQL text redaction and the authored `policy` and `mcp`
 * segments holding the claims `requested`.
 */
function authoredRequests(requested: readonly string[]): string[] {
  const members = ["connection.declaredFields", ...CONNECTION_CLAIMS, ...AGENT_MODE_CLAIMS, "sqlText.redaction"];
  return [...members, "policy", "mcp"].flatMap((member) =>
    requested
      .filter((claim) => claim === member || claim.startsWith(`${member}.`))
      .map((claim) => `${member} is authored, and it holds the claim ${claim}, ${AUTHORED_CLAIM_RULE}`),
  );
}

/** A per-engine record Studio keeps in core: its module and its module-level name. */
interface CoreRecord {
  readonly module: string;
  readonly name: string;
}

/** An inventory destination in the claim form: the member the engine requests, which the table grants. */
const CLAIM_DESTINATION =
  /^engine declaration: [\w.]+, the engine's request, which this table grants as Studio's review record of the claim$/;

/**
 * Why each of `records` is not written by hand, read from the module text `files` holds for it: its initializer, seen
 * through parentheses, `as`, `satisfies` and `Object.freeze`, must be a literal, a list or a record of them, or the
 * name of a module-level `const` of its own module written the same way. A call, an imported binding, a function, a
 * spread and a computed member are each named, so no projection, generated or computed, can feed a claim record.
 */
function computedClaimRecords(files: readonly SourceText[], records: readonly CoreRecord[]): string[] {
  return records.flatMap(({ module, name }) => {
    const file = files.find((candidate) => candidate.path === module);
    if (file === undefined) return [`${module} ${name} is not in the source read`];
    const source = ts.createSourceFile(module, file.text, ts.ScriptTarget.Latest, true);
    const constants = new Map<string, ts.Expression>();
    for (const statement of source.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      if ((statement.declarationList.flags & ts.NodeFlags.Const) === 0) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.initializer !== undefined) {
          constants.set(declaration.name.text, declaration.initializer);
        }
      }
    }
    const unwrapped = (expression: ts.Expression): ts.Expression => {
      let current = expression;
      for (;;) {
        if (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current)) {
          current = current.expression;
        } else if (
          ts.isCallExpression(current) &&
          current.expression.getText(source) === "Object.freeze" &&
          current.arguments.length === 1
        ) {
          current = current.arguments[0] as ts.Expression;
        } else {
          return current;
        }
      }
    };
    const visited = new Set<string>();
    const why = (expression: ts.Expression): string | null => {
      const node = unwrapped(expression);
      if (
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isNumericLiteral(node) ||
        node.kind === ts.SyntaxKind.TrueKeyword ||
        node.kind === ts.SyntaxKind.FalseKeyword ||
        node.kind === ts.SyntaxKind.NullKeyword ||
        (ts.isPrefixUnaryExpression(node) && ts.isNumericLiteral(node.operand))
      ) {
        return null;
      }
      if (ts.isArrayLiteralExpression(node)) {
        for (const element of node.elements) {
          const problem = ts.isSpreadElement(element)
            ? `it spreads ${element.expression.getText(source)}`
            : why(element);
          if (problem !== null) return problem;
        }
        return null;
      }
      if (ts.isObjectLiteralExpression(node)) {
        for (const member of node.properties) {
          let problem: string | null;
          if (ts.isSpreadAssignment(member)) problem = `it spreads ${member.expression.getText(source)}`;
          else if (ts.isShorthandPropertyAssignment(member)) problem = why(member.name);
          else if (ts.isPropertyAssignment(member) && !ts.isComputedPropertyName(member.name)) {
            problem = why(member.initializer);
          } else problem = `it computes the member ${member.getText(source)}`;
          if (problem !== null) return problem;
        }
        return null;
      }
      if (ts.isIdentifier(node)) {
        const initializer = constants.get(node.text);
        if (initializer === undefined) {
          return `it reads ${node.text}, which is no module-level const of ${module}`;
        }
        if (visited.has(node.text)) return null;
        visited.add(node.text);
        return why(initializer);
      }
      return `it is computed by ${node.getText(source).split("\n")[0]}`;
    };
    const initializer = constants.get(name);
    const problem = initializer === undefined ? "it is no module-level const of its module" : why(initializer);
    return problem === null ? [] : [`${module} ${name} is not written by hand: ${problem}`];
  });
}

describe("engine declaration readers", () => {
  // Parsing every file under src/ takes seconds on a CI runner under coverage, past bun's 5 s default, so this test
  // takes the 60 s bound the other whole-tree scans take (tests/unit/lib/agent/language-boundary.test.ts).
  test("only the modules DECLARATION_READERS lists read an engine declaration or a projection of the declarations", () => {
    const files = sourceFiles();

    expect(files.length).toBeGreaterThan(100);
    expect(unlistedReaders(files, DECLARATION_READERS)).toEqual([]);
    expect(unlistedReaders(files, [])).toEqual(
      DECLARATION_READERS.map(
        (reader) =>
          `${reader.path} reads an engine declaration or a projection of the declarations, but DECLARATION_READERS does not list it`,
      ),
    );
  }, 60_000);

  test("a listed reader reads a claim only where CLAIM_READERS lists it, so a declared claim reaches a gate only as Studio's grant of it", () => {
    const claims = declarationClaims();
    const requested = claims.filter(
      (claim) =>
        claim.startsWith("policy.") ||
        claim.startsWith("mcp.") ||
        CONNECTION_CLAIMS.includes(claim) ||
        AGENT_MODE_CLAIMS.some((member) => claim === member || claim.startsWith(`${member}.`)),
    );
    const planted: DeclarationReader[] = [
      { path: "src/lib/planted-policy.ts", members: ["policy.writeReach"], reason: "planted" },
      { path: "src/lib/planted-connection.ts", members: ["id", "connection.opensLocalFile"], reason: "planted" },
      { path: "src/lib/planted-segment.ts", members: ["mcp"], reason: "planted" },
    ];
    // The claim projection listed as reading a SQL text claim too: CLAIM_READERS lists only its policy, MCP, connection
    // and agent mode ones.
    const widened = DECLARATION_READERS.map((reader) =>
      reader.path === "src/lib/db/engine-catalog/projection.ts"
        ? { ...reader, members: [...reader.members, "sqlText.redaction"] }
        : reader,
    );

    expect(claimReaders(DECLARATION_READERS, claims)).toEqual([]);
    expect(Object.keys(CLAIM_READERS)).toEqual(EXPECTED_CLAIM_READERS);
    // Vacuity: with no reader listed, each listed one reads every policy, MCP, connection and agent mode claim, and
    // nothing else.
    const unlisted = claimReaders(DECLARATION_READERS, claims, {});
    expect([...new Set(unlisted.map((problem) => problem.split(" ")[0]))]).toEqual(EXPECTED_CLAIM_READERS);
    // The composition also reads each admitted declaration's redaction, which it hands to the grant reader.
    expect(unlisted).toHaveLength(EXPECTED_CLAIM_READERS.length * requested.length + 1);
    expect(claimReaders(widened, claims)).toEqual([
      `src/lib/db/engine-catalog/projection.ts reads sqlText.redaction, which holds the claim sqlText.redaction, ${CLAIM_READ_RULE}`,
    ]);
    // The authored claims are exactly the policy, MCP, connection and agent mode claims, the SQL text's redaction and
    // the classes of the declared connection fields, which no projection reads: the server catalog's composition hands
    // an admitted declaration's to the grant reader, and a legacy engine's request is its register row's, or none for
    // the declared fields, which the catalog generator refuses in a bundled declaration. Any other claim authored still
    // fails.
    const unprojected = ["sqlText.redaction", "connection.declaredFields"];
    expect(authoredClaims(AUTHORED_MEMBERS, claims)).toEqual(authoredRequests([...requested, ...unprojected]));
    // Vacuity: a whole segment authored holds every claim inside it.
    expect(authoredClaims([...AUTHORED_MEMBERS, "agent"], claims)).toEqual([
      ...authoredRequests([...requested, ...unprojected]),
      `agent is authored, and it holds the claim agent.statementLanguage, ${AUTHORED_CLAIM_RULE}`,
      `agent is authored, and it holds the claim agent.overlay.dialect.catalogRead.commandShaped, ${AUTHORED_CLAIM_RULE}`,
    ]);
    expect(claims).toContain("policy.writeReach");
    expect(claims).toContain("mcp.exposable");
    expect(claims).toContain("connection.opensLocalFile");
    expect(claims).toContain("agent.statementLanguage");
    expect(claims).toContain("facets.agentReadings");
    expect(claims).toContain("sqlText.redaction");
    expect(claims).toContain("agent.overlay.dialect.catalogRead.commandShaped");
    expect(requested).toHaveLength(19);
    expect(claimReaders(planted, claims)).toEqual([
      `src/lib/planted-policy.ts reads policy.writeReach, which holds the claim policy.writeReach, ${CLAIM_READ_RULE}`,
      `src/lib/planted-connection.ts reads connection.opensLocalFile, which holds the claim connection.opensLocalFile, ${CLAIM_READ_RULE}`,
      ...claims
        .filter((claim) => claim.startsWith("mcp."))
        .map((claim) => `src/lib/planted-segment.ts reads mcp, which holds the claim ${claim}, ${CLAIM_READ_RULE}`),
    ]);
  });

  test("the confirmation gate's claims are authored only in the SQL text, read only by its projection, its module, the SQL grammar, the two composers of the server's engine records and the grant reader, and counted by the gate only as its engine's grant, which only the legacy records read by id", () => {
    const gateClaims = (member: string) =>
      CONFIRMATION_GATE_CLAIMS.filter((claim) => overlaps(member, claim)).map(
        (claim) => `${member} is authored, and it holds the claim ${claim}, ${AUTHORED_CLAIM_RULE}`,
      );
    // The only authored members holding one of the gate's claims: readsSqlText, and the grammar, which holds the forms.
    expect(authoredClaims(AUTHORED_MEMBERS, CONFIRMATION_GATE_CLAIMS)).toEqual([
      ...gateClaims("sqlText.readsSqlText"),
      ...gateClaims("sqlText.grammar"),
    ]);
    expect(authoredClaims(AUTHORED_MEMBERS, CONFIRMATION_GATE_CLAIMS)).toHaveLength(2);
    // The only readers of them: the projection, its generated module and the SQL grammar that composes each row, the
    // two composers of the server's engine records, the server catalog's composition, which hands an admitted
    // package's grammar to the gate, which counts only the claims the engine's record grants (statementAsks in
    // src/lib/sql/dangerous-query.ts), and hands its SQL text request to the grant reader, which grants each claim
    // against the engine's register row, and the legacy records, each of which states its declared SQL text as data
    // the record hands on, never as a grant.
    const readers = [
      ...new Set(claimReaders(DECLARATION_READERS, CONFIRMATION_GATE_CLAIMS).map((problem) => problem.split(" ")[0])),
    ];
    expect(readers).toEqual([
      "src/lib/db/claim-grants.ts",
      "src/lib/db/engine-catalog/projection.ts",
      "src/lib/db/engine-catalog/sql-text.generated.ts",
      "src/lib/db/server-catalog-compose.ts",
      "src/lib/db/sql-grammar/index.ts",
      "src/lib/provider-host/legacy-adapter/records.ts",
    ]);
    // The gate counts each as its engine's grant: the server's gate reads it from the engine's record and the browser's
    // from the engine's catalog entry, which the record's grants compose. A legacy engine's grants are read by id
    // (`legacyEngineGrants`) only where the legacy records are composed. No module imports a review record of the
    // gate's claims.
    const vscodeFiles = readdirSync(path.join(ROOT, "vscode-extension/src"), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
      .map((entry) => path.relative(ROOT, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
      .map((file) => ({ path: file, text: readFileSync(path.join(ROOT, file), "utf8") }));
    const importsOf = (specifier: string) =>
      [...sourceFiles(), ...vscodeFiles].flatMap((file) => {
        const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, false);
        return source.statements.flatMap((statement) => {
          if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) return [];
          if (statement.moduleSpecifier.text !== specifier) return [];
          const bindings = statement.importClause?.namedBindings;
          const names =
            bindings !== undefined && ts.isNamedImports(bindings) ? bindings.elements.map((e) => e.name.text) : [];
          return [{ path: file.path, names }];
        });
      });
    expect(
      [...importsOf("@/lib/db/claim-grants"), ...importsOf("./claim-grants")]
        .filter((entry) => entry.names.includes("legacyEngineGrants"))
        .map((entry) => entry.path)
        .sort(),
    ).toEqual(["src/lib/provider-host/legacy-adapter/records.ts"]);
    expect(vscodeFiles.length).toBeGreaterThan(0);
    expect(importsOf("@/lib/db/confirmation-claim-review")).toEqual([]);
  }, 60_000);

  test("every claim record Studio keeps in core is written by hand, so no projection of the declarations can feed one", () => {
    const claimRecords = (inventory: readonly InventoryEntry[]) =>
      inventory.filter((entry) => CLAIM_DESTINATION.test(entry.destination));
    const records = claimRecords(ENGINE_TABLE_INVENTORY);
    const modules = [...new Set(records.map((record) => record.module))];
    const files = modules.map((module) => ({ path: module, text: readFileSync(path.join(ROOT, module), "utf8") }));

    // No claim table is left in the inventory, and no other claim record is left in core: the confirmation gate's
    // claims are each engine's register row's.
    expect(records).toEqual([]);
    expect(computedClaimRecords(files, records)).toEqual([]);
    // Vacuity: a claim table planted in the inventory is found by its destination.
    const plantedTable = { module: "src/lib/db/planted-claims.ts", name: "LITERAL", destination: claim("policy") };
    expect(claimRecords([...ENGINE_TABLE_INVENTORY, plantedTable])).toEqual([plantedTable]);

    const planted: SourceText = {
      path: "src/lib/db/planted-claims.ts",
      text: [
        'import { BUNDLED_CATALOG } from "./engine-catalog/catalog.generated";',
        'import { IMPORTED_ROW } from "./elsewhere";',
        'const ROW = Object.freeze({ reach: "none", sentence: null });',
        "const NESTED = [ROW, -1, `text`] as const;",
        "function helper(): boolean {",
        "  return true;",
        "}",
        "let REASSIGNED = true;",
        "export const LITERAL: Readonly<Record<string, unknown>> = Object.freeze({",
        "  postgres: ROW,",
        "  mysql: (NESTED satisfies readonly unknown[]) as readonly unknown[],",
        '  sqlite: { open: true, roots: Object.freeze(["a", 2, false]) },',
        "  NESTED,",
        "});",
        "export const COMPUTED = Object.fromEntries(Object.keys(BUNDLED_CATALOG).map((id) => [id, false]));",
        "export const IMPORTED = Object.freeze({ postgres: IMPORTED_ROW });",
        "export const HELPED = Object.freeze({ postgres: helper });",
        "export const SPREAD = Object.freeze({ ...LITERAL, mysql: true });",
        "export const LISTED = Object.freeze([...NESTED]);",
        'export const KEYED = Object.freeze({ ["postgres"]: true });',
        "export const MUTABLE = Object.freeze({ postgres: REASSIGNED });",
      ].join("\n"),
    };
    const name = (record: string) => ({ module: planted.path, name: record });

    expect(computedClaimRecords([planted], [name("LITERAL")])).toEqual([]);
    expect(
      computedClaimRecords(
        [planted],
        ["COMPUTED", "IMPORTED", "HELPED", "SPREAD", "LISTED", "KEYED", "MUTABLE", "ABSENT"].map(name),
      ),
    ).toEqual([
      "src/lib/db/planted-claims.ts COMPUTED is not written by hand: it is computed by Object.fromEntries(Object.keys(BUNDLED_CATALOG).map((id) => [id, false]))",
      "src/lib/db/planted-claims.ts IMPORTED is not written by hand: it reads IMPORTED_ROW, which is no module-level const of src/lib/db/planted-claims.ts",
      "src/lib/db/planted-claims.ts HELPED is not written by hand: it reads helper, which is no module-level const of src/lib/db/planted-claims.ts",
      "src/lib/db/planted-claims.ts SPREAD is not written by hand: it spreads LITERAL",
      "src/lib/db/planted-claims.ts LISTED is not written by hand: it spreads NESTED",
      'src/lib/db/planted-claims.ts KEYED is not written by hand: it computes the member ["postgres"]: true',
      "src/lib/db/planted-claims.ts MUTABLE is not written by hand: it reads REASSIGNED, which is no module-level const of src/lib/db/planted-claims.ts",
      "src/lib/db/planted-claims.ts ABSENT is not written by hand: it is no module-level const of its module",
    ]);
    expect(computedClaimRecords([], [name("LITERAL")])).toEqual([
      "src/lib/db/planted-claims.ts LITERAL is not in the source read",
    ]);
  });

  test("the scan finds each way a module could read a declaration or a projection, and passes over a backticked path in a comment", () => {
    const planted: SourceText[] = [
      { path: "src/lib/static.ts", text: 'import kafka from "@/lib/db/engine-declarations/kafka.json";\n' },
      { path: "src/lib/dynamic.ts", text: "const kafka = await import('./engine-declarations/kafka.json');\n" },
      { path: "src/lib/required.ts", text: 'const kafka = require("../db/engine-declarations/kafka.json");\n' },
      {
        path: "src/lib/read.ts",
        text: 'const kafka = readFileSync(path.join(root, "src/lib/db/engine-declarations", "kafka.json"), "utf8");\n',
      },
      {
        path: "src/lib/commented.ts",
        text: "// The facts are in `src/lib/db/engine-declarations/<type-id>.json`, which no gate reads.\nexport const X = 1;\n",
      },
      {
        path: "src/lib/templated.ts",
        text: "const declaration = await import(`@/lib/db/engine-declarations/${type}.json`);\n",
      },
      {
        path: "src/lib/untemplated.ts",
        text: 'const kafka = readFileSync(`src/lib/db/engine-declarations/kafka.json`, "utf8");\n',
      },
      { path: "src/lib/joined.ts", text: "const directory = path.join(root, `${base}/engine-declarations`);\n" },
      {
        path: "src/lib/apostrophes.ts",
        text: "// Studio's engine-declarations aren't read by any gate.\nexport const X = 1;\n",
      },
      { path: "src/lib/blocked.tsx", text: '/* "src/lib/db/engine-declarations" */\nexport const X = <div />;\n' },
      {
        path: "src/lib/catalog-reader.ts",
        text: 'import { BUNDLED_CATALOG } from "@/lib/db/engine-catalog/catalog.generated";\n',
      },
      {
        path: "src/lib/db/projection-reader.ts",
        text: 'import { projectCatalog } from "./engine-catalog/projection";\n',
      },
      {
        path: "src/lib/typed.ts",
        text: 'import type { EngineDeclaration } from "@libredb/provider-sdk/manifest";\n',
      },
      {
        path: "src/lib/renamed.ts",
        text: 'import { type EngineDeclaration as Declared } from "@libredb/provider-sdk";\n',
      },
      {
        path: "src/lib/namespaced.ts",
        text: 'import * as sdk from "@libredb/provider-sdk";\nexport type Declared = sdk.EngineDeclaration;\n',
      },
      {
        path: "src/lib/reexported.ts",
        text: 'export type { EngineDeclaration } from "@libredb/provider-sdk/manifest";\n',
      },
      { path: "src/lib/starred.ts", text: 'export * from "@libredb/provider-sdk/manifest";\n' },
      { path: "src/lib/starred-root.ts", text: 'export * as sdk from "@libredb/provider-sdk";\n' },
      {
        path: "src/lib/inline.ts",
        text: 'export type Declared = import("@libredb/provider-sdk/manifest").EngineDeclaration;\n',
      },
      {
        path: "src/lib/db/engine-catalog/placed.ts",
        text: "export const PLACED = 1;\n",
      },
      {
        path: "src/lib/other-namespace.ts",
        text: 'import * as sdk from "@libredb/provider-sdk";\nimport * as local from "./local";\nexport type Located = sdk.EngineLocation;\nexport type Declared = local.EngineDeclaration;\n',
      },
      {
        path: "src/lib/other-reexport.ts",
        text: 'export type { EngineLocation } from "@libredb/provider-sdk";\nexport type { EngineDeclaration } from "./local";\n',
      },
      {
        path: "src/lib/other-star.ts",
        text: 'export * from "./local";\nexport * from "@libredb/provider-sdk/sql";\n',
      },
      {
        path: "src/lib/other-inline.ts",
        text: 'export type Declared = import("./local").EngineDeclaration;\nexport type Located = import("@libredb/provider-sdk").EngineLocation;\n',
      },
      {
        path: "src/lib/other-type.ts",
        text: 'import type { EngineLocation } from "@libredb/provider-sdk/manifest";\nimport type { EngineDeclaration } from "./local";\n',
      },
      {
        path: "src/lib/catalog-commented.ts",
        text: "// Read from `src/lib/db/engine-catalog/catalog.generated.ts`.\nexport const X = 1;\n",
      },
    ];

    expect(unlistedReaders(planted, []).map((problem) => problem.split(" ")[0])).toEqual([
      "src/lib/static.ts",
      "src/lib/dynamic.ts",
      "src/lib/required.ts",
      "src/lib/read.ts",
      "src/lib/templated.ts",
      "src/lib/untemplated.ts",
      "src/lib/joined.ts",
      "src/lib/catalog-reader.ts",
      "src/lib/db/projection-reader.ts",
      "src/lib/typed.ts",
      "src/lib/renamed.ts",
      "src/lib/namespaced.ts",
      "src/lib/reexported.ts",
      "src/lib/starred.ts",
      "src/lib/starred-root.ts",
      "src/lib/inline.ts",
      "src/lib/db/engine-catalog/placed.ts",
    ]);
    expect(
      unlistedReaders(planted, [{ path: "src/lib/commented.ts", members: ["id"], reason: "planted" }]).at(-1),
    ).toBe("src/lib/commented.ts is listed in DECLARATION_READERS, but reads no engine declaration");
  });
});
