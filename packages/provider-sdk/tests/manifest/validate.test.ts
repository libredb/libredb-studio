/**
 * Every failure of a manifest is a named refusal, and no refusal carries a value of the manifest.
 *
 * Each case starts from the minimal fixture, changes one thing, and asserts the exact refusal list, so a change in how
 * ajv reports an error fails here rather than reaching a host as a different refusal.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  AGENT_CARD_TEXT_FILLS,
  AGENT_MCP_DESCRIPTION_BOUND,
  AGENT_MCP_READ_PAST_FILLS,
  AGENT_MCP_TEXT_FILLS,
  AGENT_READING_TEXT_FILLS,
  AGENT_STUDIO_CARD_CHANGES,
  AGENT_STUDIO_EVENT_KINDS,
  AGENT_STUDIO_READING_REFUSAL_CODES,
  AGENT_STUDIO_SHORTFALLS,
  AGENT_STUDIO_TOOL_NAMES,
  AGENT_TEXT_FILLS,
  AGENT_TOOL_NAMES,
  AGENT_WORKFLOW_TOOLS,
  type AgentCuratedReading,
  type AgentRecommendationCard,
  type AbsentReadingMember,
  absentReading,
  agentToolsNamedIn,
  compileManifestValidator,
  type ManifestRefusal,
  refusalSentence,
  type SchemaRefusal,
  SCHEMA_REFUSAL_RULES,
  type SchemaRefusalRule,
} from "@libredb/provider-sdk/manifest";
import { errorsOf, refusalsOf } from "../../src/manifest/validate";
import { boundedChild } from "../helpers/node-child";
import {
  commandCompletion,
  commandTokenizer,
  statementCompletion,
  statementTokenizer,
} from "../helpers/planted-completions";
import { plantedCard } from "../helpers/planted-reading";

const SCHEMA_BYTES = readFileSync(path.join(import.meta.dir, "../../src/manifest/manifest.schema.json"));
const validator = compileManifestValidator(SCHEMA_BYTES);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a draft manifest each case bends into a shape the schema refuses.
type Json = Record<string, any>;

/** A fresh copy of the minimal fixture, changed by `change`. */
function manifest(change: (draft: Json) => void = () => {}): Json {
  const draft = JSON.parse(readFileSync(path.join(import.meta.dir, "../fixtures/minimal-manifest.json"), "utf8"));
  change(draft);
  return draft;
}

function refusal(rule: SchemaRefusalRule, pointer: string, key?: string): SchemaRefusal {
  return key === undefined
    ? { code: "PROVIDER_SCHEMA_INVALID", rule, pointer }
    : { code: "PROVIDER_SCHEMA_INVALID", rule, pointer, key };
}

function refusalsFor(value: unknown): readonly ManifestRefusal[] {
  const verdict = validator.validate(value);
  return verdict.admitted ? [] : verdict.refusals;
}

const SEED_ONLY = {
  fields: ["database"],
  scope: "each",
  refusal: "{field} is ExampleDB only.",
};
const NATIVE = {
  package: "exampledb-native-linux-x64",
  version: "1.2.3",
  targets: [{ os: "linux", cpu: "x64", libc: "glibc", file: "dist/acme.linux-x64-gnu.node" }],
  nodeApi: 8,
};

/**
 * A grant of every claim an engine's `grants.grants` names, each in its claim's vocabulary: each member a grant may
 * leave out at a value that grants something, since its none stated is refused as default-stated (#3253).
 */
const EVERY_CLAIM = {
  writeReach: "none",
  readsFileAccessPosture: true,
  deniedFileAccessRefusal: null,
  singleWriterFile: true,
  readRootsRequired: true,
  agentCredentialForm: null,
  maskingExemptColumns: { column: "^acme_id$", reason: "An opaque id names no person." },
  exposable: true,
  statementRead: true,
  metadataReadChangesState: true,
  agentCredentialRequired: true,
  opensLocalFile: true,
  hostPathFields: ["acmeCertificatePath"],
  serverLevelWithoutDatabase: true,
  sshTunnel: null,
  agentCredential: { form: "pair", supersededBy: [] },
  statementLanguage: "acmeql",
  agentReadings: ["sessions"],
  catalogReadCommandShaped: true,
  servesOneSession: "The tree reads the editor's session.",
  agentExecution: true,
  ownWords: "code-only",
  redaction: { kind: "none" },
  readsSqlText: true,
  confirmExemptForms: [["DROP", "SNAPSHOT"]],
  decidesAlone: true,
  grammarSha256: null,
  languageSha256: "b".repeat(64),
  connectionFieldClasses: [{ field: "acmeCertificatePath", class: "identity" }],
  metadataEndpoint: true,
};

/**
 * The members of an engine's `grants.grants` a grant may leave out where it grants nothing for them, each read at its
 * absent reading (#3253); every other member is required.
 */
const GRANT_MEMBERS_LEFT_OUT = [
  "singleWriterFile",
  "maskingExemptColumns",
  "exposable",
  "statementRead",
  "hostPathFields",
  "agentCredential",
  "statementLanguage",
  "agentReadings",
  "catalogReadCommandShaped",
  "servesOneSession",
  "agentExecution",
  "confirmExemptForms",
  "decidesAlone",
  "languageSha256",
  "connectionFieldClasses",
  "metadataEndpoint",
] as const;

/** The connection of the fixture's one engine. */
const connectionOf = (m: Json): Json => m.engines[0].connection;

/**
 * The dialog of `connection`, stated as an empty record where the connection leaves it out, for a case that states a
 * member of it: the fixture's engine leaves its dialog out (#3252), and a dialog left empty is refused as too-few.
 */
const dialogIn = (connection: Json): Json => {
  connection.dialog ??= {};
  return connection.dialog;
};

/** The dialog of the fixture's one engine (`dialogIn`). */
const dialogOf = (m: Json): Json => dialogIn(connectionOf(m));

/**
 * The connection string record of the fixture's one engine, added empty for a case to state members in where the
 * fixture leaves it out (#3253): an engine that states none of its members leaves the record out.
 */
const connectionStringOf = (m: Json): Json => (m.engines[0].connection.connectionString ??= {});

/** The editor facts of the fixture's one engine. */
const editorOf = (m: Json): Json => m.engines[0].editor;

/** The SQL text facts of the fixture's one engine. */
const sqlTextOf = (m: Json): Json => m.engines[0].sqlText;

/** The SQL grammar facts of the fixture's one engine. */
const grammarOf = (m: Json): Json => m.engines[0].sqlText.grammar;

/** The pointer of the fixture's one engine's SQL text facts. */
const SQL_TEXT = "/engines/0/sqlText";

/** A trailing limit clause pattern matching `words` at a statement's end, with `flags`. */
function clause(words: string, flags = "i"): Json {
  return { source: `\\s+${words}\\s*$`, flags };
}

/** A grammar stating every fact the SDK's SqlGrammar may leave out, each with a value other than its absent reading. */
function everyGrammarFact(m: Json): void {
  Object.assign(grammarOf(m), {
    hash: "code",
    bracket: "subscript",
    blockComment: "nesting",
    alternateQuoting: true,
    doubleSlashComment: true,
    backslashAlwaysEscapes: true,
    tripleQuotedStrings: true,
    backtickBackslashEscapes: true,
    dollarTags: false,
    doubleQuoteBackslashEscapes: false,
    singleQuoteBackslashEscapes: true,
    rawStrings: true,
    hintsAreCode: true,
    lineCommentBackslashContinues: true,
    lineCommentEndsAtCarriageReturn: true,
    script: { blocks: "pl-sql", separatorLine: "/", unit: "batch", terminatedStatements: ["MERGE"] },
    trailingLimitClauses: [clause("BYPASS\\s+CACHE"), clause("ALLOW\\s+FILTERING", "iu")],
    nonNumericRowBounds: ["ALL", "$$$$"],
    confirmForms: [
      ["CREATE", "STAGE"],
      ["COPY", "INTO", "LOCATION"],
    ],
    confirmCodeForms: [
      ["SYSTEM", "FUNCTION"],
      { prefix: "SYSTEM$" },
      { wordThenLiteral: "USING" },
      { wordThenBody: "DO" },
      { quotedCall: "REFLECT" },
      { computedCall: "IDENTIFIER" },
      { dollarQuoted: true },
    ],
    confirmFormsWhen: [{ form: ["CREATE", "STAGE"], when: "URL" }],
    confirmExemptForms: [["ALTER", "SESSION", "SET"]],
    executingKeywords: ["ANALYZE"],
    formatterLanguage: "snowflake",
    completionWords: { keywords: ["ASOF JOIN", "QUALIFY"], functions: ["IFF", "TRY_CAST"] },
    confirmConfigKeys: ["spark.sql.defaultCatalog", "spark.sql.catalog."],
    explainExecutesWithAnalyze: true,
  });
}

/** A fresh copy of the SQL writing facts fixture: Studio's standard SQL writing stated whole, as an engine's own record. */
function sqlWritingFactsFixture(): Json {
  return JSON.parse(readFileSync(path.join(import.meta.dir, "../fixtures/sql-writing-facts.json"), "utf8"));
}

/**
 * The SQL writing facts of `engine`, for a case to edit: the minimal fixture's engine takes Studio's standard SQL
 * writing by name, so where it states the word, the facts fixture is stated in its place first.
 */
function writingFactsOf(engine: Json): Json {
  if (engine.sqlWriting === "standard") engine.sqlWriting = sqlWritingFactsFixture();
  return engine.sqlWriting;
}

/** The SQL writing facts of the fixture's one engine, as `writingFactsOf` answers them. */
const sqlWritingOf = (m: Json): Json => writingFactsOf(m.engines[0]);

/** The type vocabulary of the fixture's one engine's result export. */
const vocabularyOf = (m: Json): Json => sqlWritingOf(m).export.typeVocabulary;

/** The pointer of the fixture's one engine's SQL writing facts. */
const SQL_WRITING = "/engines/0/sqlWriting";

/** The pointer of the fixture's one engine's type vocabulary. */
const VOCABULARY = `${SQL_WRITING}/export/typeVocabulary`;

/** A type pattern of `source` with `flags`. */
function typePattern(source: string, flags = ""): Json {
  return { source, flags };
}

const SCHEMA_PATH = path.join(import.meta.dir, "../../src/manifest/manifest.schema.json");

interface WrapperCountDeps {
  readonly compileManifestValidator: typeof compileManifestValidator;
  readonly manifest: Json;
  readonly facts: Json;
  readonly readFileSync: typeof readFileSync;
}

interface WrapperCountReport {
  readonly sourceLength: number;
  readonly admitted: boolean;
}

/**
 * Runs in the child, from its text, with the schema's path as its name: the minimal fixture, stating the SQL writing
 * facts fixture in place of the standard word, whose wrapper pattern is
 * anchored, captures one group and fits the schema's length bound, yet takes 2 to the 50th steps to fail on the empty
 * string, since each of its 50 `(?:\B|\B)` alternations is retried before the group that can never match. Counting
 * that pattern's groups by running it against the empty string never returns, so the child is killed at its timeout.
 */
function runWrapperCount(deps: WrapperCountDeps, schemaPath: string): WrapperCountReport {
  const validator = deps.compileManifestValidator(deps.readFileSync(schemaPath));
  const manifest = JSON.parse(JSON.stringify(deps.manifest));
  manifest.engines[0].sqlWriting = JSON.parse(JSON.stringify(deps.facts));
  const source = `^${"(?:\\B|\\B)".repeat(50)}((?!))$`;
  manifest.engines[0].sqlWriting.export.typeVocabulary.numericWrapper = { source, flags: "" };
  return { sourceLength: source.length, admitted: validator.validate(manifest).admitted };
}

const wrapperCountChild = boundedChild({
  label: "wrapper-count",
  imports: [
    {
      from: path.join(import.meta.dir, "..", "..", "src", "manifest", "index.ts"),
      names: ["compileManifestValidator"],
    },
    { from: path.join(import.meta.dir, "..", "fixtures", "minimal-manifest.json"), defaultAs: "manifest" },
    { from: path.join(import.meta.dir, "..", "fixtures", "sql-writing-facts.json"), defaultAs: "facts" },
    { from: "node:fs", names: ["readFileSync"] },
  ],
  runCase: runWrapperCount,
  heapLimitMiB: 256,
  timeoutMs: 10_000,
});

beforeAll(() => wrapperCountChild.build(), 60_000);

afterAll(() => {
  wrapperCountChild.remove();
});

/**
 * SQL writing facts naming every hook a row may leave out, with a bound edit, every key float64, a standing-alone name,
 * a bare spelling, own non-finite literals, an INSERT written as a SELECT and a create table key whose note is two
 * comment lines.
 */
function everySqlWritingHook(m: Json): void {
  const writing = sqlWritingOf(m);
  writing.placeholder = "placeholder";
  Object.assign(writing.inlineEdit, { float64TypeNames: "all", boundEdit: "boundEdit" });
  Object.assign(writing.export, {
    standsAlone: ["varchar", "timestamp with time zone"],
    bareSpelling: [
      { name: "bit", spelling: "bit(64)" },
      { name: "time", spelling: "time(6)" },
    ],
    nonFinite: { NaN: "'NaN'::FLOAT", Infinity: "CAST('Infinity' AS DOUBLE)", "-Infinity": "-9e999" },
    insertForm: "select",
    declareFromSample: "declareFromSample",
    typedLiteral: "typedLiteral",
    createTableKey: { note: "-- One key.\n-- Confirm it.\n", clause: "createTableKeyClause" },
  });
}

/** The migration DDL of the fixture's one engine. */
const migrationDdlOf = (m: Json): Json => m.engines[0].migrationDdl;

/** The pointer of the fixture's one engine's migration DDL. */
const MIGRATION_DDL = "/engines/0/migrationDdl";

/** The members of a migration DDL segment that writes table DDL, in the schema's order. */
const WRITTEN_MIGRATION_DDL_MEMBERS = [
  "tableDdl",
  "transactionWrapper",
  "createTable",
  "columnDef",
  "createIndex",
  "dropIndex",
  "addForeignKey",
  "dropForeignKey",
  "addColumn",
  "dropColumn",
  "modifyColumn",
  "dropTable",
] as const;

/**
 * A migration DDL segment that writes table DDL, its wrapper BEGIN; and COMMIT; and its CREATE TABLE written, every slot
 * naming Studio's standard shared function.
 */
function writtenMigrationDdl(): Json {
  return {
    tableDdl: "written",
    transactionWrapper: { begin: "BEGIN;", commit: "COMMIT;" },
    createTable: {
      kind: "written",
      primaryKey: "createTablePrimaryKeyStandard",
      foreignKey: "createTableForeignKeyStandard",
    },
    columnDef: "columnDefStandard",
    createIndex: "createIndexStandard",
    dropIndex: "dropIndexStandard",
    addForeignKey: "addForeignKeyStandard",
    dropForeignKey: "dropForeignKeyStandard",
    addColumn: "addColumnStandard",
    dropColumn: "dropColumnStandard",
    modifyColumn: "modifyColumnStandard",
    dropTable: "dropTableStandard",
  };
}

/** A written migration DDL segment as a bundled engine's declaration states it, each function named by its slot. */
function ownNamedMigrationDdl(): Json {
  return {
    ...writtenMigrationDdl(),
    createTable: { kind: "written", primaryKey: "createTablePrimaryKey", foreignKey: "createTableForeignKey" },
    columnDef: "columnDef",
    createIndex: "createIndex",
    dropIndex: "dropIndex",
    addForeignKey: "addForeignKey",
    dropForeignKey: "dropForeignKey",
    addColumn: "addColumn",
    dropColumn: "dropColumn",
    modifyColumn: "modifyColumn",
    dropTable: "dropTable",
  };
}

/** A declined change at a migration DDL slot, the one comment line Studio writes in the statement's place. */
function declined(line: string): Json {
  return { decline: line };
}

/** A migration DDL segment that refuses table DDL, with its one comment line. */
function refusedMigrationDdl(): Json {
  return {
    tableDdl: "refused",
    refusal: "-- ExampleDB: Cannot generate table DDL. A bucket holds documents, not rows with declared columns.",
  };
}

/** The editor language of the fixture's one engine. */
const languageOf = (m: Json): Json => m.engines[0].editor.language;

/** The pointer of the fixture's one engine's editor language. */
const LANGUAGE = "/engines/0/editor/language";

/** The policy claims of the fixture's one engine. */
const policyOf = (m: Json): Json => m.engines[0].policy;

/** The pointer of the fixture's one engine's policy claims. */
const POLICY = "/engines/0/policy";

/** The MCP claims of the fixture's one engine. */
const mcpOf = (m: Json): Json => m.engines[0].mcp;

/** The pointer of the fixture's one engine's MCP claims. */
const MCP = "/engines/0/mcp";

/** The safeguards of the fixture's one engine. */
const safeguardsOf = (m: Json): Json => m.engines[0].safeguards;

/** The write paths of the fixture's one engine. */
const writePathsOf = (m: Json): Json => m.engines[0].safeguards.writePaths;

/** The pointer of the fixture's one engine's safeguards. */
const SAFEGUARDS = "/engines/0/safeguards";

/** The pointer of the fixture's one engine's write paths. */
const WRITE_PATHS = `${SAFEGUARDS}/writePaths`;

/** The pointer of the fixture's one engine's metadata-only answer. */
const METADATA_ONLY = `${SAFEGUARDS}/metadataOnly`;

/** A module and an export that keep a write path's answer, as a package names them. */
const WRITE_PROOF = { module: "src/exampledb/read-policy.ts", symbol: "EXAMPLEDB_READS" };

/** The four write paths, each with the reach `reach` gives it. */
function writePaths(reach: (path: string) => Json): Json {
  return Object.fromEntries(["editor", "objectEdit", "maintenance", "transaction"].map((path) => [path, reach(path)]));
}

/** Every write path open, the paths the write reach `open` is the summary of. */
const openPaths = (): Json => writePaths(() => ({ reach: "open" }));

/**
 * Every write path absent, the editor naming its proof and the others leaving it out: the paths the write reach `none`
 * is the summary of.
 */
const absentPaths = (): Json =>
  writePaths((path) => (path === "editor" ? { reach: "absent", proof: { ...WRITE_PROOF } } : { reach: "absent" }));

/** The editor path gated and the others absent: the paths the write reach `guarded` is the summary of. */
const guardedPaths = (): Json => ({ ...absentPaths(), editor: { reach: "gated", gate: { ...WRITE_PROOF } } });

/** A metadata-only operation named `operation` whose columns are `columns`, each a name. */
function metadataOperation(operation: string, columns: readonly string[] = ["name"]): Json {
  return { operation, columns: columns.map((column) => ({ column, kind: "name" })) };
}

/** A masking exemption whose column pattern is `column`. */
function maskingExemption(column: string): Json {
  return { column, reason: "The address is a register number, not a stored value." };
}

/** An inline edit refusal whose type pattern is `type`. */
function inlineEditRefusal(type: string): Json {
  return { type, reason: "Large object columns are refused, since a cell shows only part of one." };
}

/** The facets of the fixture's one engine. */
const facetsOf = (m: Json): Json => m.engines[0].facets;

/** The maintenance specs of the fixture's one engine. */
const maintenanceSpecsOf = (m: Json): Json[] => m.engines[0].facets.maintenanceSpecs;

/** The pointer of the fixture's one engine's maintenance specs. */
const MAINTENANCE_SPECS = "/engines/0/facets/maintenanceSpecs";

/** Labels stating every member a presentation's labels require, each a short word. */
function presentationLabels(): Json {
  return {
    entityName: "Topic",
    entityNamePlural: "Topics",
    rowName: "Message",
    rowNamePlural: "Messages",
    selectAction: "Read",
    generateAction: "Generate Read Request",
    analyzeAction: "Analyze Topic",
    vacuumAction: "Compact Topic",
    searchPlaceholder: "Search topics...",
    analyzeGlobalLabel: "Analyze",
    analyzeGlobalTitle: "Not available",
    analyzeGlobalDesc: "No statistics to update.",
    vacuumGlobalLabel: "Compact",
    vacuumGlobalTitle: "Not available",
    vacuumGlobalDesc: "Studio does not trigger it.",
  };
}

/**
 * A maintenance spec for `operation`, labelled `label` and placed as stated, then `rest`: a placement it does not offer
 * is left out, as are its title and description, the members a spec states only where it has them (#3252), and every
 * other member is at its none.
 */
function maintenanceSpec(operation: string, label: string, perEntity: boolean, global: boolean, rest: Json = {}): Json {
  return {
    operation,
    label,
    ...(perEntity ? { perEntity } : {}),
    ...(global ? { global } : {}),
    confirmation: null,
    preview: false,
    kinds: null,
    ...rest,
  };
}

/** The members a maintenance spec leaves out at their none, each with that none (#3252). */
const SPEC_LEFT_OUT_AT: Readonly<Record<string, unknown>> = {
  perEntity: false,
  global: false,
  title: null,
  description: null,
};

/** `spec` with `members` assigned over it, a member that `SPEC_LEFT_OUT_AT` leaves out at its none left out instead. */
function respecified(spec: Json, members: Json): void {
  for (const [member, value] of Object.entries(members)) {
    if (Object.hasOwn(SPEC_LEFT_OUT_AT, member) && SPEC_LEFT_OUT_AT[member] === value) delete spec[member];
    else spec[member] = value;
  }
}

/**
 * The fixture's one engine offering five maintenance operations, each with a spec of one shipped shape, in the list's
 * order: both placements (vacuum), the whole database only (check), one row only with its kinds, a typed target, a
 * description and a preview (release), a whole-database card with its title, description and typed confirmation
 * (compact), and placed nowhere (kill). The engine's object model states the release spec's kinds (`statingKinds`).
 */
function withMaintenance(m: Json): void {
  statingKinds(m, ["collection", "materialized_query_table", "file-format"]);
  facetsOf(m).maintenance = ["vacuum", "check", "release", "compact", "kill"];
  facetsOf(m).maintenanceSpecs = [
    maintenanceSpec("vacuum", "Vacuum", true, true),
    maintenanceSpec("check", "Check Database", false, true),
    maintenanceSpec("release", "Release", true, false, {
      description: "Releases the collection from memory, so a search on it fails until it is loaded again.",
      confirmation: "typed-target",
      preview: true,
      kinds: ["collection", "materialized_query_table", "file-format"],
    }),
    maintenanceSpec("compact", "Compact", false, true, {
      title: "Compact Revisions",
      description: "Discards every revision older than the current one.",
      confirmation: "typed",
    }),
    maintenanceSpec("kill", "Kill", false, false),
  ];
}

/** A refusal sentence a test states as an engine's denied file access refusal. */
const DENIED_FILE_ACCESS_REFUSAL =
  "Kafka connections require an administrator because this client cannot confine file access.";

/**
 * Every claim of the fixture's one engine at its restrictive value, the value under which every gate that reads the
 * claim refuses, withholds or keeps apart the most, and every write path open, the paths the write reach `open` is the
 * summary of; but the agent credential requirement, false, since the agent credential form request none takes no seed
 * agent credential, so the engine states none and requires none. A claim whose absence reads its restrictive value is
 * left out, its one spelling of that value (#3252).
 */
function restrictiveClaims(m: Json): void {
  policyOf(m).writeReach = "open";
  policyOf(m).deniedFileAccessRefusal = DENIED_FILE_ACCESS_REFUSAL;
  policyOf(m).agentCredentialForm = "none";
  for (const claim of ["readsFileAccessPosture", "singleWriterFile", "readRootsRequired", "maskingExemptColumns"]) {
    delete policyOf(m)[claim];
  }
  safeguardsOf(m).writePaths = openPaths();
  for (const claim of ["exposable", "statementRead", "metadataReadChangesState"]) delete mcpOf(m)[claim];
  // A form request of none takes no seed agent credential (agent-credential-without-form), so none is required of the
  // engine either (agent-credential-form-missing): the two restrictive values do not stand together.
  delete connectionOf(m).agentCredential;
  mcpOf(m).agentCredentialRequired = false;
}

/** The agent segment of the fixture's one engine. */
const agentOf = (m: Json): Json => m.engines[0].agent;

/** The SQL dialect of the fixture's one engine's agent overlay. */
const sqlDialectOf = (m: Json): Json => m.engines[0].agent.overlay.dialect;

/** A Create Table form, every member written out: an auto-increment key clause, column constraints and five types. */
function createTableForm(): Json {
  return {
    autoIncrement: { clause: "PRIMARY KEY AUTOINCREMENT", sequence: false },
    columnConstraints: true,
    keyType: "INTEGER",
    types: ["INTEGER", "TEXT", "REAL", "BLOB", "NUMERIC(10, 2)"],
  };
}

/** The pointer of the fixture's one engine's agent overlay. */
const OVERLAY = "/engines/0/agent/overlay";

/** The pointer of the fixture's one engine's SQL dialect. */
const DIALECT = `${OVERLAY}/dialect`;

/** The pointer of the fixture's one engine's object model. */
const OBJECTS = "/engines/0/objects";

/** The object model of the fixture's one engine. */
const objectsOf = (m: Json): Json => m.engines[0].objects;

/** An object kind `id`, a relation with columns and nothing else, stating the members a kind must, then `rest`. */
function objectKind(id: string, rest: Json = {}): Json {
  return {
    id,
    role: "relation",
    label: "Item",
    labelPlural: "Items",
    hasColumns: true,
    enumeratedBy: null,
    machineNames: null,
    ...rest,
  };
}

/** `objectKind`'s kind `id` with no columns, then `rest`. */
function columnlessKind(id: string, rest: Json = {}): Json {
  const kind = objectKind(id, rest);
  delete kind.hasColumns;
  return kind;
}

/**
 * A small object model, every required member written out: one schema level, a kind `item`, a kind `part` attached to
 * it, and no row action, since an engine that declares one names the function that writes its request
 * (`withRowAction`).
 */
function objectModel(): Json {
  return {
    containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
    containerPathShapes: "exact",
    containerNameSpelling: null,
    objectKinds: [objectKind("item"), columnlessKind("part", { role: "attached", attachedTo: "item" })],
    containersNameKinds: false,
    tablesAreDerivedGroupings: false,
    agentWalkScope: null,
    schemaDiffScope: null,
  };
}

/**
 * Each of `kinds` stated in the fixture's one engine's object model, after the kinds it already states; an engine that
 * states no model first states `objectModel()`, since a kind the declaration names is one its model states.
 */
function statingKinds(m: Json, kinds: readonly string[]): void {
  m.engines[0].objects ??= objectModel();
  objectsOf(m).objectKinds.push(...kinds.map((kind) => objectKind(kind)));
}

/**
 * The names a dialect row states for its three request functions: the tree click's, Generate Query's and a row
 * action's.
 */
const ROW_ACTION_REQUEST_FUNCTIONS = Object.freeze({
  table: "treeClickRequest",
  select: "generateQueryRequest",
  rowAction: "rowActionRequest",
});

/**
 * The fixture's one engine, which states `objectModel()`, declaring `actions` as its model's row actions (one row
 * action `inspect` on `item` where none are given), and its editor a dialect row named `acmecli` that names the three
 * request functions, so the function that writes a row action's request is named.
 */
function withRowAction(m: Json, actions?: readonly Json[]): void {
  objectsOf(m).rowActions = actions ?? [{ id: "inspect", label: "Inspect", kinds: ["item"], activates: false }];
  editorOf(m).dialect = { ...dialect(), name: "acmecli", requestFunctions: { ...ROW_ACTION_REQUEST_FUNCTIONS } };
}

/** The fixture with its package offering `objects.tree` and its one engine stating `objectModel()`, then `change`. */
const modelled = (change: (m: Json) => void = () => {}) =>
  manifest((m) => {
    m.calls.objects.tree = "offered";
    m.engines[0].objects = objectModel();
    change(m);
  });

/** The pointer of the fixture's one engine's statement language data. */
const LANGUAGE_DATA = "/engines/0/statementLanguageData";

/** The pointer of the confirmation part of the fixture's one engine's statement language data. */
const CONFIRMATION = `${LANGUAGE_DATA}/confirmation`;

/**
 * Statement language data named `name` whose confirmation is a request language that names no operation, decides
 * alone, stays out of the safety analysis, which it leaves out, and bounds no statement.
 */
function languageData(name: string): Json {
  return {
    name,
    confirmation: {
      operations: [],
      reader: "names-no-operation",
      decidesAlone: true,
      maxTextBytes: null,
    },
    agent: null,
  };
}

/** The confirmation part of the fixture's one engine's statement language data. */
const confirmationOf = (m: Json): Json => m.engines[0].statementLanguageData.confirmation;

/** The pointer of the request form of the fixture's one engine's statement language data. */
const REQUEST = `${LANGUAGE_DATA}/agent/request`;

/** A refusal of a request form, its code `code` and a sentence naming it. */
const requestRefusal = (code: string): Json => ({ code, sentence: `The request is refused as ${code}.` });

/**
 * A request form in every shape the vocabulary has: a selector naming two reads, a common integer check with a default,
 * a read refusing a key, a required name with its refused names and prefixes, an optional name, an enumeration and an
 * optional integer, so every key of every read is ruled exactly once.
 */
function requestForm(): Json {
  return {
    kind: "json-object",
    maxCharacters: 4096,
    refusals: {
      tooLong: requestRefusal("too-long"),
      empty: requestRefusal("empty"),
      notAnObject: requestRefusal("not-an-object"),
      repeatedKey: requestRefusal("repeated-key"),
      unknownKey: requestRefusal("unknown-key"),
    },
    keys: ["read", "topic", "after", "limit", "mode"],
    selector: { key: "read", refusal: requestRefusal("not-a-read") },
    common: [
      {
        key: "limit",
        absent: null,
        rule: { kind: "integer", minimum: 1, maximum: 500, default: 50, refusal: requestRefusal("limit") },
      },
    ],
    reads: [
      {
        value: "topics",
        refuses: [{ key: "topic", refusal: requestRefusal("topic-not-taken") }],
        checks: [
          {
            key: "after",
            absent: null,
            rule: {
              kind: "name",
              characters: [
                { from: "a", to: "z" },
                { from: ".", to: "." },
              ],
              minLength: 1,
              maxLength: 249,
              refused: [{ names: [".", ".."], prefixes: [], refusal: requestRefusal("cursor") }],
              refusal: requestRefusal("cursor"),
            },
          },
          {
            key: "mode",
            absent: null,
            rule: { kind: "enumeration", values: ["fast", "slow"], refusal: requestRefusal("mode") },
          },
        ],
      },
      {
        value: "offsets",
        refuses: [{ key: "mode", refusal: requestRefusal("mode-not-taken") }],
        checks: [
          {
            key: "topic",
            absent: requestRefusal("topic-required"),
            rule: {
              kind: "name",
              characters: [
                { from: "a", to: "z" },
                { from: "_", to: "_" },
                { from: "-", to: "-" },
              ],
              minLength: 1,
              maxLength: 249,
              refused: [
                { names: ["internal"], prefixes: [], refusal: requestRefusal("internal") },
                { names: [], prefixes: ["_", "connect-"], refusal: requestRefusal("withheld") },
              ],
              refusal: requestRefusal("topic"),
            },
          },
          {
            key: "after",
            absent: null,
            rule: {
              kind: "integer",
              minimum: 0,
              maximum: 2147483647,
              refusal: requestRefusal("cursor"),
            },
          },
        ],
      },
    ],
  };
}

/**
 * A request form of kind text: a bound, the two refusals of a text, a reader at the function table and the closed list
 * of the reader's refusals, and no key.
 */
function textForm(): Json {
  return {
    kind: "text",
    maxCharacters: 256,
    refusals: { tooLong: requestRefusal("too-long"), empty: requestRefusal("empty") },
    reader: "readAcmeText",
    readerRefusals: { failed: requestRefusal("unreadable"), answered: [requestRefusal("not-a-get")] },
  };
}

/** The pointer of the text of the fixture's one engine's statement language data. */
const TEXT = `${LANGUAGE_DATA}/agent/text`;

/**
 * An agent text in both shapes a text takes: plain strings, and each text Studio fills a value into written as parts,
 * every part naming a fill its text takes.
 */
function agentText(): Json {
  return {
    copy: {
      subject: "an Acme cluster",
      noun: "read request",
      writes: "every write and every read of a record",
      reached: "the broker",
      defect: "your read request",
    },
    investigation: {
      classifierDescription: "a question about the cluster's topics that is answered from what the run establishes",
      objective: "Your objective is a question about this cluster. Answer it from what you establish.",
      toolDescription: 'Run one bounded read, written as one JSON object such as {"read": "topics"}.',
      toolRule: 'Read the cluster with run_read_query, one JSON request at a time: {"read": "topics"}.',
    },
    posture: {
      qualifier: ["metadata only, ", { fill: "rows" }, " rows and ", { fill: "seconds" }, " s per read"],
      title: "Agent mode reads the cluster's topics",
      body: ["Each read is bounded to ", { fill: "rows" }, " rows and ", { fill: "seconds" }, " seconds."],
      handover: ["An answer is never run in your editor, however many of its ", { fill: "rows" }, " rows it holds."],
    },
    grounding: {
      omissionAdvice: 'Read any topic with run_read_query, for example {"read": "offsets", "topic": "orders"}.',
      ungrounded: ["So nothing about this cluster has been established for you: not one ", { fill: "noun" }, " name."],
    },
    advice: {
      rowCap: ["Ask for at most ", { fill: "allowed" }, ' rows: write "limit": ', { fill: "allowed" }, " or less."],
      shape: "The request's shape falls outside what a bounded read may be.",
    },
  };
}

/**
 * A data analysis group of an agent text: its three texts as plain strings, the rule naming the workflow's read and
 * present_answer, and no plan statement.
 */
function dataAnalysis(): Json {
  return {
    classifierDescription: "a question about the cluster's data that one read answers",
    objective: "Your objective is a question about this cluster's data. Answer it with the read that is the answer.",
    toolRule:
      "Read the cluster with run_read_query. When you have the answer, call present_answer with the artifact id of the read that IS the answer.",
  };
}

/** The pointer of the MCP statement tool of the fixture's one engine's statement language data. */
const MCP_PART = `${LANGUAGE_DATA}/agent/mcp`;

/**
 * An MCP statement tool as data: its texts in both shapes a text takes, the description and the way past a cut result
 * written as parts naming every fill they take.
 */
function agentMcp(): Json {
  return {
    tool: "run_acme_read",
    holdsNoTables: true,
    text: {
      title: "Run a read-only Acme read",
      description: ["Run one read-only Acme read. Runs on ", { fill: "engines" }, ". ", { fill: "limits" }, "."],
      fewerFields: "An Acme read's columns are fixed, so none can be left out",
      readPast: ["read past the ", { fill: "shown" }, ' rows returned, set "after" to the last name among them.'],
      rowOverCap: "One row of this result is larger than the 32 KiB result limit. Read a narrower listing.",
    },
  };
}

/**
 * The fixture's statement language data `acmeread`, whose agent part states the form, the text and the MCP tool,
 * changed by `change`.
 */
function agentManifest(change: (agent: Json) => void = () => {}): Json {
  const changed = kafkaManifest();
  agentOf(changed).statementLanguage = "acmeread";
  changed.engines[0].statementLanguageData = {
    ...languageData("acmeread"),
    agent: { request: requestForm(), text: agentText(), mcp: agentMcp() },
  };
  change(changed.engines[0].statementLanguageData.agent);
  return changed;
}

/**
 * The Kafka fixture speaking `acmeread`, whose statement language data states the request form of `requestForm`,
 * changed by `change`, and the text of `agentText`.
 */
function requestManifest(change: (form: Json) => void = () => {}): Json {
  return agentManifest((agent) => change(agent.request));
}

/** The Kafka fixture speaking `acmeread`, whose statement language data states the text of `agentText`, changed by `change`. */
function textManifest(change: (text: Json) => void): Json {
  return agentManifest((agent) => change(agent.text));
}

/**
 * The Kafka fixture speaking `acmeread`, whose statement language data states the MCP tool of `agentMcp`, changed by
 * `change`.
 */
function mcpManifest(change: (mcp: Json) => void): Json {
  return agentManifest((agent) => change(agent.mcp));
}

/**
 * An SQL dialect in every shape a shipped engine gives one: a catalog read with a schema fold, a retry, the command
 * claim and a row mapper; a prefix estimating plan; a profile with an uncountable type pattern; statistics with a probe
 * and a note; and a capture with its kinds and kind words. Each function is named by the slot it fills.
 */
function sqlDialect(): Json {
  return {
    catalogRead: {
      compose: {
        columns: "catalogColumns",
        relations: "catalogRelations",
        indexes: "catalogIndexes",
        statistics: "catalogStatistics",
      },
      declaredSchema: "declaredSchema",
      retry: { matches: "retryMatches", rewrite: "retryRewrite" },
      commandShaped: true,
      mapRows: "mapRows",
    },
    planEstimate: { kind: "prefix", prefix: "EXPLAIN (FORMAT JSON)" },
    profileComposition: {
      shapeTests: { email: "emailShapeTest", digitRun: "digitRunShapeTest" },
      incomparableType: { source: "\\b(jsonb?|xml)\\b", flags: "i" },
      uncountableType: { source: "\\b(text|ntext|image)\\b", flags: "i" },
    },
    statistics: {
      probe: "SELECT 1 FROM sqlite_schema WHERE name = 'sqlite_stat1'",
      build: "statisticsBuild",
      limitNote: "The engine keeps no column distribution.",
    },
    catalogCapture: {
      kinds: ["columns", "relations", "indexes"],
      build: "captureBuild",
      kindWords: [
        { word: "r", kind: "table" },
        { word: "v", kind: "view" },
        { word: "S", kind: "sequence" },
      ],
    },
  };
}

/**
 * The fixture's one engine as an SQL engine whose overlay gives `sqlDialect()`, its object model stating the capture's
 * kind words (`statingKinds`).
 */
function withSqlDialect(m: Json): void {
  statingKinds(m, ["table", "view", "sequence"]);
  m.engines[0].agent = { statementLanguage: "sql", overlay: { dialect: sqlDialect() } };
}

/** The fixture's one engine as `withSqlDialect` makes it, then changed by `change`. */
const dialected = (change: (m: Json) => void) =>
  manifest((m) => {
    withSqlDialect(m);
    change(m);
  });

/** One missing-key row per member of the part `of` returns, named `<name>.<member>` and refused at `pointer`. */
function missingRows(
  name: string,
  of: (m: Json) => Json,
  pointer: string,
  members: readonly string[],
): (readonly [string, (m: Json) => boolean, string, string])[] {
  return members.map((member) => [`${name}.${member}`, (m: Json) => delete of(m)[member], pointer, member] as const);
}

/** A fresh copy of the Kafka-shaped fixture, whose one engine is `kafka`. */
function kafkaManifest(): Json {
  return JSON.parse(readFileSync(path.join(import.meta.dir, "../fixtures/kafka-manifest.json"), "utf8"));
}

/**
 * A dialect row named `kubectl` that offers nothing, masks `flags`, its mask left out where `flags` is null, and states
 * no request templates.
 */
function dialect(flags: unknown[] | null = ["--token"]): Json {
  return {
    name: "kubectl",
    ...(flags === null ? {} : { historyMask: { credentialFlags: flags } }),
  };
}

/** A paste reader named `pasteReader`, not a catch-all, naming `formats`. */
function paste(formats: unknown[] = ["exampledb://"]): Json {
  return { reader: "pasteReader", formats, claims: ["exampledb://"] };
}

/**
 * A paste that reads a URL form of `schemes`, each `[scheme, defaultPort, tls]` with a null TLS mode left out, naming
 * no reader and listing each scheme as `<scheme>://` among its formats, a catch-all only where `catchAll` says so; the
 * form reads no user and no database and names no query parameter unless `members` says so.
 */
function urlFormPaste(schemes: [string, number, string | null][], members: Json = {}, catchAll = false): Json {
  return {
    ...(catchAll ? { catchAll: true } : {}),
    formats: schemes.map(([scheme]) => `${scheme}://`),
    urlForm: {
      schemes: schemes.map(([scheme, defaultPort, tls]) => ({ scheme, defaultPort, ...(tls === null ? {} : { tls }) })),
      ...members,
    },
  };
}

/** The minimal engine reshaped for a host that is an endpoint URL: a host field and no port field or default port. */
function urlHosted(m: Json): void {
  connectionOf(m).fields = ["host", "user", "password", "database"];
  delete connectionOf(m).defaults;
}

/**
 * A field rule for `field` that states only what `members` gives: its required sentence, its format and its character
 * range left out.
 */
function fieldRule(field: string, members: Json = {}): Json {
  return { field, ...members };
}

/** A format whose pattern is `source` with `flags`, refused with a generated sentence. */
function format(source: string, flags = ""): Json {
  return { pattern: { source, flags }, sentence: randomUUID() };
}

/** The sign-in select Snowflake declares for itself (#3309), as {@link signInShaped} declares it. */
const SIGN_IN_SELECT = {
  name: "authMethod",
  class: "public",
  cacheKey: true,
  resolvable: true,
  fingerprint: false,
  agentIdentity: true,
  dialog: { control: { kind: "select", offerNone: false }, save: "always", icon: "key" },
};

/**
 * The fixture's engine shaped like Snowflake's sign-in: a select it declares for itself, `authMethod`, whose choices are
 * `keypair` and `pat`, a private key shown only on `keypair`, a password shown only on `pat`, and `keypair` as the
 * absent value.
 */
function signInShaped(m: Json): void {
  const connection = connectionOf(m);
  connection.fields = ["host", "user", "authMethod", "privateKey", "password", "warehouse"];
  connection.declaredFields = [SIGN_IN_SELECT];
  dialogIn(connection).labels = [{ field: "authMethod", text: "Sign-in" }];
  dialogIn(connection).options = [
    {
      field: "authMethod",
      choices: [
        { value: "keypair", label: "Key pair" },
        { value: "pat", label: "Programmatic access token" },
      ],
    },
  ];
  dialogIn(connection).shownWhen = [
    { field: "privateKey", when: { field: "authMethod", equals: "keypair" } },
    { field: "password", when: { field: "authMethod", equals: "pat" } },
  ];
  dialogIn(connection).absentValues = [{ field: "authMethod", value: "keypair" }];
}

/** How the dialog draws a declared field the cases below do not look at: a free text box, saved as typed, no icon. */
const TEXT_DIALOG = {
  control: { kind: "text", typing: "free" },
  save: "typed",
};

/**
 * The fixture with `entries` declared for its engine alone, each name appended to its fields and, unless `labelled` is
 * false, labelled in its dialog.
 */
function declaringFields(entries: Json[], labelled = true): Json {
  return manifest((m) => {
    connectionOf(m).fields.push(...entries.map(({ name }) => name));
    connectionOf(m).declaredFields = entries;
    if (labelled) dialogOf(m).labels = entries.map(({ name }) => ({ field: name, text: `The ${name}` }));
  });
}

describe("schema refusals", () => {
  test.each([
    ["at the top level", (m: Json) => (m.bogus = 1), ""],
    ["in an engine", (m: Json) => (m.engines[0].bogus = 1), "/engines/0"],
    ["in a connection", (m: Json) => (m.engines[0].connection.bogus = 1), "/engines/0/connection"],
    ["in a native package", (m: Json) => (m.runtime.native = [{ ...NATIVE, bogus: 1 }]), "/runtime/native/0"],
    ["in an editor", (m: Json) => (editorOf(m).bogus = 1), "/engines/0/editor"],
    [
      "in a consent deadline",
      (m: Json) => (editorOf(m).consentDeadline = { chip: "c", sentence: "s", bogus: 1 }),
      "/engines/0/editor/consentDeadline",
    ],
    ["in a dialect row", (m: Json) => (editorOf(m).dialect = { ...dialect(), bogus: 1 }), "/engines/0/editor/dialect"],
    [
      "in a history mask",
      (m: Json) => (editorOf(m).dialect = { ...dialect(), historyMask: { credentialFlags: ["--token"], bogus: 1 } }),
      "/engines/0/editor/dialect/historyMask",
    ],
    ["in an editor language", (m: Json) => (languageOf(m).bogus = "sql"), LANGUAGE],
  ])("an unknown key %s is refused as unknown-key at its pointer", (_where, change, pointer) => {
    expect(refusalsFor(manifest(change))).toEqual([refusal("unknown-key", pointer, "bogus")]);
  });

  test.each([
    ["contract", (m: Json) => delete m.contract, "", "contract"],
    ["engines", (m: Json) => delete m.engines, "", "engines"],
    ["connection.fields", (m: Json) => delete m.engines[0].connection.fields, "/engines/0/connection", "fields"],
    [
      "facets.monitoring.storage",
      (m: Json) => delete m.engines[0].facets.monitoring.storage,
      "/engines/0/facets/monitoring",
      "storage",
    ],
    ["editor", (m: Json) => delete m.engines[0].editor, "/engines/0", "editor"],
    ...["commitKeyword", "consentDeadline", "dialect"].map(
      (member) => [`editor.${member}`, (m: Json) => delete editorOf(m)[member], "/engines/0/editor", member] as const,
    ),
    ...["chip", "sentence"].map(
      (member) =>
        [
          `editor.consentDeadline.${member}`,
          (m: Json) => {
            editorOf(m).consentDeadline = { chip: "c", sentence: "s" };
            delete editorOf(m).consentDeadline[member];
          },
          "/engines/0/editor/consentDeadline",
          member,
        ] as const,
    ),
    ...["name"].map(
      (member) =>
        [
          `editor.dialect.${member}`,
          (m: Json) => {
            editorOf(m).dialect = dialect();
            delete editorOf(m).dialect[member];
          },
          "/engines/0/editor/dialect",
          member,
        ] as const,
    ),
    [
      "editor.dialect.historyMask.credentialFlags",
      (m: Json) => (editorOf(m).dialect = { ...dialect(), historyMask: {} }),
      "/engines/0/editor/dialect/historyMask",
      "credentialFlags",
    ],
    ...["readsSqlText", "grammar", "redaction", "updateTarget", "completion"].map(
      (member) => [`sqlText.${member}`, (m: Json) => delete sqlTextOf(m)[member], SQL_TEXT, member] as const,
    ),
    ...[
      "hash",
      "bracket",
      "blockComment",
      "alternateQuoting",
      "doubleSlashComment",
      "backslashAlwaysEscapes",
      "tripleQuotedStrings",
      "backtickBackslashEscapes",
      "dollarTags",
      "doubleQuoteBackslashEscapes",
      "singleQuoteBackslashEscapes",
      "rawStrings",
      "hintsAreCode",
      "lineCommentBackslashContinues",
      "lineCommentEndsAtCarriageReturn",
      "script",
      "trailingLimitClauses",
      "nonNumericRowBounds",
      "formatterLanguage",
      "confirmConfigKeys",
      "explainExecutesWithAnalyze",
    ].map(
      (member) =>
        [`sqlText.grammar.${member}`, (m: Json) => delete grammarOf(m)[member], `${SQL_TEXT}/grammar`, member] as const,
    ),
    ...["blocks", "separatorLine", "unit", "terminatedStatements"].map(
      (member) =>
        [
          `sqlText.grammar.script.${member}`,
          (m: Json) => delete grammarOf(m).script[member],
          `${SQL_TEXT}/grammar/script`,
          member,
        ] as const,
    ),
    ...["dashCommentNeedsSeparator"].map(
      (member) =>
        [
          `sqlText.updateTarget.${member}`,
          (m: Json) => delete sqlTextOf(m).updateTarget[member],
          `${SQL_TEXT}/updateTarget`,
          member,
        ] as const,
    ),
    [
      "sqlText.completion.formatSegment",
      (m: Json) => delete sqlTextOf(m).completion.formatSegment,
      `${SQL_TEXT}/completion`,
      "formatSegment",
    ],
    ["editor.language", (m: Json) => delete editorOf(m).language, "/engines/0/editor", "language"],
    ...missingRows("editor.language", languageOf, LANGUAGE, ["queryLanguage", "monacoId", "accent"]),
    ["policy", (m: Json) => delete m.engines[0].policy, "/engines/0", "policy"],
    ["mcp", (m: Json) => delete m.engines[0].mcp, "/engines/0", "mcp"],
    ["safeguards", (m: Json) => delete m.engines[0].safeguards, "/engines/0", "safeguards"],
    // A policy or MCP claim an engine may leave out is read in the optional claims of the policy and MCP segments.
    ...missingRows("policy", policyOf, POLICY, ["writeReach", "agentCredentialForm"]),
    // An inline edit refusal an engine may leave out is read in the optional facts of the safeguards.
    ...missingRows("safeguards", safeguardsOf, SAFEGUARDS, ["writePaths", "metadataOnly"]),
    ...missingRows("safeguards.writePaths", writePathsOf, WRITE_PATHS, [
      "editor",
      "objectEdit",
      "maintenance",
      "transaction",
    ]),
    ...missingRows("facets", facetsOf, "/engines/0/facets", ["monitoring"]),
    ...missingRows(
      "facets.maintenanceSpecs[0]",
      (m) => {
        withMaintenance(m);
        return maintenanceSpecsOf(m)[0] as Json;
      },
      `${MAINTENANCE_SPECS}/0`,
      ["operation", "label", "confirmation", "preview", "kinds"],
    ),
    ...missingRows(
      "agent.overlay.dialect",
      (m) => {
        withSqlDialect(m);
        return sqlDialectOf(m);
      },
      DIALECT,
      ["catalogRead", "catalogCapture"],
    ),
    ...missingRows(
      "agent.overlay.dialect.catalogRead",
      (m) => {
        withSqlDialect(m);
        return sqlDialectOf(m).catalogRead;
      },
      `${DIALECT}/catalogRead`,
      ["compose"],
    ),
    ...missingRows(
      "agent.overlay.dialect.catalogRead.compose",
      (m) => {
        withSqlDialect(m);
        return sqlDialectOf(m).catalogRead.compose;
      },
      `${DIALECT}/catalogRead/compose`,
      ["columns", "relations", "indexes", "statistics"],
    ),
    ...missingRows(
      "agent.overlay.dialect.catalogRead.retry",
      (m) => {
        withSqlDialect(m);
        return sqlDialectOf(m).catalogRead.retry;
      },
      `${DIALECT}/catalogRead/retry`,
      ["matches", "rewrite"],
    ),
    ...missingRows(
      "agent.overlay.dialect.profileComposition",
      (m) => {
        withSqlDialect(m);
        return sqlDialectOf(m).profileComposition;
      },
      `${DIALECT}/profileComposition`,
      ["shapeTests", "incomparableType"],
    ),
    ...missingRows(
      "agent.overlay.dialect.profileComposition.shapeTests",
      (m) => {
        withSqlDialect(m);
        return sqlDialectOf(m).profileComposition.shapeTests;
      },
      `${DIALECT}/profileComposition/shapeTests`,
      ["email", "digitRun"],
    ),
    ...missingRows(
      "agent.overlay.dialect.profileComposition.incomparableType",
      (m) => {
        withSqlDialect(m);
        return sqlDialectOf(m).profileComposition.incomparableType;
      },
      `${DIALECT}/profileComposition/incomparableType`,
      ["source", "flags"],
    ),
    ...missingRows(
      "agent.overlay.dialect.statistics",
      (m) => {
        withSqlDialect(m);
        return sqlDialectOf(m).statistics;
      },
      `${DIALECT}/statistics`,
      ["build"],
    ),
    ...missingRows(
      "agent.overlay.dialect.catalogCapture",
      (m) => {
        withSqlDialect(m);
        return sqlDialectOf(m).catalogCapture;
      },
      `${DIALECT}/catalogCapture`,
      ["kinds", "build", "kindWords"],
    ),
    ...missingRows(
      "agent.overlay.dialect.catalogCapture.kindWords[0]",
      (m) => {
        withSqlDialect(m);
        return sqlDialectOf(m).catalogCapture.kindWords[0];
      },
      `${DIALECT}/catalogCapture/kindWords/0`,
      ["word", "kind"],
    ),
  ])("a missing %s is refused as missing-key", (_name, change, pointer, key) => {
    expect(refusalsFor(manifest(change))).toEqual([refusal("missing-key", pointer, key)]);
  });

  // The SQL writing is the standard word or the engine's own facts (#3253): a facts record missing a member fits
  // neither form, so the refusal is one no-variant at the segment, as a migration DDL's is.
  test.each([
    ...missingRows("sqlWriting", sqlWritingOf, SQL_WRITING, [
      "escapeLiteral",
      "unescapeLiteral",
      "quoteIdentifier",
      "placeholder",
      "temporalLiteral",
      "inlineEdit",
      "export",
    ]),
    ...missingRows("sqlWriting.inlineEdit", (m) => sqlWritingOf(m).inlineEdit, `${SQL_WRITING}/inlineEdit`, [
      "instantTypeNames",
      "exactDecimalTypeNames",
      "float64TypeNames",
      "boundEdit",
    ]),
    ...missingRows("sqlWriting.export", (m) => sqlWritingOf(m).export, `${SQL_WRITING}/export`, [
      "ddlTypes",
      "standsAlone",
      "bareSpelling",
      "typeVocabulary",
      "binaryLiteral",
      "nonFinite",
      "insertForm",
      "typedLiteral",
    ]),
    ...missingRows(
      "sqlWriting.export.ddlTypes",
      (m) => sqlWritingOf(m).export.ddlTypes,
      `${SQL_WRITING}/export/ddlTypes`,
      ["text", "integer", "numeric", "boolean", "timestamp", "binary"],
    ),
    ...missingRows(
      "sqlWriting.export.nonFinite",
      (m) => sqlWritingOf(m).export.nonFinite,
      `${SQL_WRITING}/export/nonFinite`,
      ["NaN", "Infinity", "-Infinity"],
    ),
    ...missingRows("sqlWriting.export.typeVocabulary", vocabularyOf, VOCABULARY, [
      "bareTypeFamily",
      "floatType",
      "exactNumericType",
    ]),
    ...missingRows(
      "sqlWriting.export.typeVocabulary.bareTypeFamily",
      (m) => vocabularyOf(m).bareTypeFamily,
      `${VOCABULARY}/bareTypeFamily`,
      ["text", "numeric"],
    ),
    ...missingRows(
      "sqlWriting.export.typeVocabulary.floatType",
      (m) => vocabularyOf(m).floatType,
      `${VOCABULARY}/floatType`,
      ["source", "flags"],
    ),
    ...missingRows(
      "sqlWriting.export.bareSpelling entry",
      (m) => {
        sqlWritingOf(m).export.bareSpelling = [{ name: "bit", spelling: "bit(64)" }];
        return sqlWritingOf(m).export.bareSpelling[0];
      },
      `${SQL_WRITING}/export/bareSpelling/0`,
      ["name", "spelling"],
    ),
    ...missingRows(
      "sqlWriting.export.createTableKey",
      (m) => {
        everySqlWritingHook(m);
        return sqlWritingOf(m).export.createTableKey;
      },
      `${SQL_WRITING}/export/createTableKey`,
      ["note", "clause"],
    ),
  ])("a missing %s fits no form of the SQL writing: one no-variant refusal at the segment", (_name, change) => {
    expect(refusalsFor(manifest(change))).toEqual([refusal("no-variant", SQL_WRITING)]);
  });

  test.each([
    ["a location outside the vocabulary", (m: Json) => (m.engines[0].location = "remote"), "/engines/0/location"],
    [
      "a TLS mode outside the vocabulary",
      (m: Json) => (m.engines[0].connection.tls = { modes: ["disable", "prefer"] }),
      "/engines/0/connection/tls/modes/1",
    ],
    [
      "a monitoring offer outside the vocabulary",
      (m: Json) => (m.engines[0].facets.monitoring.overview = "stub"),
      "/engines/0/facets/monitoring/overview",
    ],
  ])("%s is refused as value-not-allowed", (_name, change, pointer) => {
    expect(refusalsFor(manifest(change))).toEqual([refusal("value-not-allowed", pointer)]);
  });

  test.each([
    ["an upper-case engine id", (m: Json) => (m.engines[0].id = "Foo"), "/engines/0/id"],
    ["a contract with no minor", (m: Json) => (m.contract = "1"), "/contract"],
    ["an entry that climbs out of the package", (m: Json) => (m.runtime.entry = "../escape.mjs"), "/runtime/entry"],
    [
      "an image without a full sha256 digest",
      (m: Json) =>
        (m.compatibility[0].tested[0].image = { repository: "docker.io/exampledb/server", digest: "sha256:abc" }),
      "/compatibility/0/tested/0/image/digest",
    ],
    [
      "a refusal template naming {value}",
      (m: Json) => (m.engines[0].connection.seedOnly = { ...SEED_ONLY, refusal: "{value} is ExampleDB only." }),
      "/engines/0/connection/seedOnly/refusal",
    ],
  ])("%s is refused as pattern-mismatch", (_name, change, pointer) => {
    expect(refusalsFor(manifest(change))).toEqual([refusal("pattern-mismatch", pointer)]);
  });

  test("an empty engine list is refused as too-few", () => {
    expect(refusalsFor(manifest((m) => (m.engines = [])))).toEqual([refusal("too-few", "/engines")]);
  });

  test("a list longer than its maxItems is refused as too-many", () => {
    const changed = manifest((m) => {
      m.engines = Array.from({ length: 65 }, (_, index) => ({ ...structuredClone(m.engines[0]), id: `db${index}` }));
    });

    expect(refusalsFor(changed)).toEqual([refusal("too-many", "/engines")]);
  });

  test("a field listed twice is refused as duplicate at the second", () => {
    const changed = manifest((m) => m.engines[0].connection.fields.push("host"));

    expect(refusalsFor(changed)).toEqual([refusal("duplicate", "/engines/0/connection/fields/5")]);
  });

  test.each([
    ["every mode", ["disable", "require", "verify-system", "verify-ca", "verify-full"]],
    ["the two verifying against Studio's trust store or the connection's CA", ["verify-system", "verify-full"]],
    ["one mode", ["disable"]],
    ["no mode", []],
  ])("TLS modes in the provider contract's order, %s, are admitted", (_name, modes) => {
    const changed = manifest((m) => (connectionOf(m).tls = { modes }));

    expect(refusalsFor(changed)).toEqual([]);
    expect(validator.validateEngine(changed.engines[0]).admitted).toBe(true);
  });

  test("a TLS mode outside the provider contract's modes is refused as value-not-allowed at its own pointer", () => {
    const changed = manifest((m) => (connectionOf(m).tls = { modes: ["disable", "prefer", "verify-full"] }));

    expect(refusalsFor(changed)).toEqual([refusal("value-not-allowed", "/engines/0/connection/tls/modes/1")]);
  });

  test("a TLS mode listed twice is refused as duplicate at the second", () => {
    const changed = manifest((m) => (connectionOf(m).tls = { modes: ["require", "require"] }));

    expect(refusalsFor(changed)).toEqual([refusal("duplicate", "/engines/0/connection/tls/modes/1")]);
  });

  test.each(["offered", "not-offered"])("a TLS offer stated as the word %s is refused as wrong-type", (word) => {
    const changed = manifest((m) => (connectionOf(m).tls = word));

    expect(refusalsFor(changed)).toEqual([refusal("wrong-type", "/engines/0/connection/tls")]);
  });

  test("a TLS offer with no modes member is refused as missing-key, and one with another member as unknown-key", () => {
    const empty = manifest((m) => (connectionOf(m).tls = {}));
    const extra = manifest((m) => (connectionOf(m).tls = { modes: [], extra: 1 }));

    expect(refusalsFor(empty)).toEqual([refusal("missing-key", "/engines/0/connection/tls", "modes")]);
    expect(refusalsFor(extra)).toEqual([refusal("unknown-key", "/engines/0/connection/tls", "extra")]);
  });

  test.each([0, 70000])("port %d is refused as out-of-range", (port) => {
    const changed = manifest((m) => (m.engines[0].connection.defaults.port = port));

    expect(refusalsFor(changed)).toEqual([refusal("out-of-range", "/engines/0/connection/defaults/port")]);
  });

  test("a display name longer than 64 characters is refused as out-of-range", () => {
    const changed = manifest((m) => (m.engines[0].displayName = "x".repeat(65)));

    expect(refusalsFor(changed)).toEqual([refusal("out-of-range", "/engines/0/displayName")]);
  });

  test("a string where a list belongs is refused as wrong-type", () => {
    const changed = manifest((m) => (m.engines[0].connection.fields = "host"));

    expect(refusalsFor(changed)).toEqual([refusal("wrong-type", "/engines/0/connection/fields")]);
  });

  test("a value that is not an object is refused as wrong-type at the top level", () => {
    expect(refusalsFor("manifest")).toEqual([refusal("wrong-type", "")]);
  });

  test("a failed variant is one no-variant refusal and nothing under it", () => {
    const changed = manifest((m) => (m.engines[0].connection.sshTunnel = { offered: false }));

    expect(refusalsFor(changed)).toEqual([refusal("no-variant", "/engines/0/connection/sshTunnel")]);
  });

  test("a version claim of no known kind is one no-variant refusal", () => {
    const changed = manifest((m) => (m.compatibility[0].versions = { kind: "rnage", from: "1", to: "2" }));

    expect(refusalsFor(changed)).toEqual([refusal("no-variant", "/compatibility/0/versions")]);
  });

  test.each([
    ["a label longer than 128 characters", "labels", "x".repeat(129)],
    ["an empty label", "labels", ""],
    ["a hint longer than 2000 characters", "hints", "x".repeat(2001)],
    ["an empty hint", "hints", ""],
    ["a placeholder longer than 256 characters", "placeholders", "x".repeat(257)],
  ])("%s is refused as out-of-range", (_name, list, text) => {
    const changed = manifest((m) => (dialogOf(m)[list] = [{ field: "user", text }]));

    expect(refusalsFor(changed)).toEqual([refusal("out-of-range", `/engines/0/connection/dialog/${list}/0/text`)]);
  });

  test("an empty placeholder is admitted: it means the field shows no example", () => {
    const changed = manifest((m) => (dialogOf(m).placeholders = [{ field: "user", text: "" }]));

    expect(refusalsFor(changed)).toEqual([]);
  });

  test("a dialog stating a placement is refused as an unknown key: a declared field states advanced in its own dialog (#3309)", () => {
    const changed = manifest((m) => (dialogOf(m).placement = [{ field: "host", where: "open" }]));

    expect(refusalsFor(changed)).toEqual([refusal("unknown-key", "/engines/0/connection/dialog", "placement")]);
  });

  test("choices for a field that is not a select are refused as options-not-select", () => {
    const changed = manifest(
      (m) => (dialogOf(m).options = [{ field: "database", choices: [{ value: "a", label: "A" }] }]),
    );

    expect(refusalsFor(changed)).toEqual([
      refusal("options-not-select", "/engines/0/connection/dialog/options/0/field"),
    ]);
  });

  test("an options entry with no choice is refused as too-few", () => {
    const changed = manifest((m) => {
      connectionOf(m).fields.push("authMethod");
      dialogOf(m).options = [{ field: "authMethod", choices: [] }];
    });

    expect(refusalsFor(changed)).toEqual([refusal("too-few", "/engines/0/connection/dialog/options/0/choices")]);
  });

  test("a dialog order naming a field twice is refused as duplicate at the second", () => {
    const changed = manifest((m) => (dialogOf(m).order = ["user", "host", "user"]));

    expect(refusalsFor(changed)).toEqual([refusal("duplicate", "/engines/0/connection/dialog/order/2")]);
  });

  test("a condition with a second key is refused as unknown-key", () => {
    const changed = manifest((m) => {
      signInShaped(m);
      dialogOf(m).shownWhen[0].when.in = ["keypair", "pat"];
    });

    expect(refusalsFor(changed)).toEqual([
      refusal("unknown-key", "/engines/0/connection/dialog/shownWhen/0/when", "in"),
    ]);
  });

  test("a URI scheme other than http or https is refused as value-not-allowed", () => {
    const changed = manifest((m) => (connectionOf(m).hostUriSchemes = ["https", "ftp"]));

    expect(refusalsFor(changed)).toEqual([refusal("value-not-allowed", "/engines/0/connection/hostUriSchemes/1")]);
  });

  test("the three credential warning kinds are admitted, a pair with an empty password among them", () => {
    const changed = manifest(
      (m) =>
        (connectionOf(m).credentialWarnings = [
          { kind: "pair", user: "root", password: "", message: randomUUID() },
          { kind: "pair", user: "admin", password: randomUUID(), message: randomUUID() },
          { kind: "jwt", noExp: true, access: ["m", "absent"], message: randomUUID() },
          { kind: "jwt", noExp: true, access: [], message: randomUUID() },
          { kind: "no-secret", message: randomUUID() },
        ]),
    );

    expect(refusalsFor(changed)).toEqual([]);
  });

  test.each([
    ["of no known kind", { kind: "default", message: "m" }],
    ["of the jwt kind with noExp false", { kind: "jwt", noExp: false, access: [], message: "m" }],
    ["of the jwt kind naming one access claim twice", { kind: "jwt", noExp: true, access: ["m", "m"], message: "m" }],
    ["of the pair kind with no user", { kind: "pair", password: "", message: "m" }],
  ])("a credential warning %s is one no-variant refusal", (_name, warning) => {
    const changed = manifest((m) => (connectionOf(m).credentialWarnings = [warning]));

    expect(refusalsFor(changed)).toEqual([refusal("no-variant", "/engines/0/connection/credentialWarnings/0")]);
  });

  test("refused entries, each a field with its sentence, are admitted", () => {
    const changed = manifest(
      (m) =>
        (connectionOf(m).refused = [
          { field: "apiKeyId", refusal: randomUUID() },
          { field: "apiKeySecret", refusal: "x".repeat(2000) },
        ]),
    );

    expect(refusalsFor(changed)).toEqual([]);
  });

  test("a refused entry without its sentence is refused as missing-key", () => {
    const changed = manifest((m) => (connectionOf(m).refused = [{ field: "warehouse" }]));

    expect(refusalsFor(changed)).toEqual([refusal("missing-key", "/engines/0/connection/refused/0", "refusal")]);
  });

  test.each([
    ["an empty sentence", ""],
    ["a sentence longer than 2000 characters", "x".repeat(2001)],
  ])("a refused entry with %s is refused as out-of-range", (_name, sentence) => {
    const changed = manifest((m) => (connectionOf(m).refused = [{ field: "warehouse", refusal: sentence }]));

    expect(refusalsFor(changed)).toEqual([refusal("out-of-range", "/engines/0/connection/refused/0/refusal")]);
  });

  test("a refused entry with a third key is refused as unknown-key", () => {
    const changed = manifest(
      (m) => (connectionOf(m).refused = [{ field: "warehouse", refusal: randomUUID(), value: randomUUID() }]),
    );

    expect(refusalsFor(changed)).toEqual([refusal("unknown-key", "/engines/0/connection/refused/0", "value")]);
  });

  test("a field rule with a pattern and a range, and an import, are admitted", () => {
    const changed = manifest((m) => {
      connectionOf(m).fieldRules = [
        fieldRule("host", {
          required: randomUUID(),
          format: format("^[a-z]+$"),
          charRange: { min: 3, max: 512, sentence: randomUUID() },
        }),
        fieldRule("database", { format: format("^\\p{L}+$", "u") }),
        fieldRule("user", { required: randomUUID() }),
      ];
      connectionOf(m).import = { label: "Import kubeconfig", importer: "importer" };
    });

    expect(refusalsFor(changed)).toEqual([]);
  });

  test("a field rule's pattern longer than 512 characters is refused as out-of-range", () => {
    const long = manifest(
      (m) => (connectionOf(m).fieldRules = [fieldRule("host", { format: format("a".repeat(513)) })]),
    );
    const empty = manifest((m) => (connectionOf(m).fieldRules = [fieldRule("host", { format: format("") })]));
    const longest = manifest(
      (m) => (connectionOf(m).fieldRules = [fieldRule("host", { format: format("a".repeat(512)) })]),
    );

    expect(refusalsFor(long)).toEqual([
      refusal("out-of-range", "/engines/0/connection/fieldRules/0/format/pattern/source"),
    ]);
    expect(refusalsFor(empty)).toEqual([
      refusal("out-of-range", "/engines/0/connection/fieldRules/0/format/pattern/source"),
    ]);
    expect(refusalsFor(longest)).toEqual([]);
  });

  test("a field rule's pattern with a flag other than u is refused as value-not-allowed", () => {
    for (const flags of ["g", "y", "ui", "i"]) {
      const changed = manifest(
        (m) => (connectionOf(m).fieldRules = [fieldRule("host", { format: format("^a$", flags) })]),
      );

      expect(refusalsFor(changed)).toEqual([
        refusal("value-not-allowed", "/engines/0/connection/fieldRules/0/format/pattern/flags"),
      ]);
    }
  });

  test.each([
    ["an empty required sentence", { required: "" }, "/required"],
    ["a required sentence longer than 2000 characters", { required: "x".repeat(2001) }, "/required"],
    [
      "an empty format sentence",
      { format: { pattern: { source: "^a$", flags: "" }, sentence: "" } },
      "/format/sentence",
    ],
    ["a range minimum below 0", { charRange: { min: -1, max: 3, sentence: "s" } }, "/charRange/min"],
    ["a range maximum of 0", { charRange: { min: 0, max: 0, sentence: "s" } }, "/charRange/max"],
    ["a range maximum above 65535", { charRange: { min: 0, max: 65536, sentence: "s" } }, "/charRange/max"],
  ])("a field rule with %s is refused as out-of-range", (_name, members, under) => {
    const changed = manifest((m) => (connectionOf(m).fieldRules = [fieldRule("host", members)]));

    expect(refusalsFor(changed)).toEqual([refusal("out-of-range", `/engines/0/connection/fieldRules/0${under}`)]);
  });

  test("a fractional range minimum is refused as wrong-type", () => {
    const changed = manifest(
      (m) => (connectionOf(m).fieldRules = [fieldRule("host", { charRange: { min: 1.5, max: 3, sentence: "s" } })]),
    );

    expect(refusalsFor(changed)).toEqual([refusal("wrong-type", "/engines/0/connection/fieldRules/0/charRange/min")]);
  });

  test("a field rule with a key of no check is refused as unknown-key", () => {
    const fifth = manifest(
      (m) => (connectionOf(m).fieldRules = [fieldRule("host", { required: "r", message: randomUUID() })]),
    );

    expect(refusalsFor(fifth)).toEqual([refusal("unknown-key", "/engines/0/connection/fieldRules/0", "message")]);
  });

  test("an importer named in another form is refused as pattern-mismatch", () => {
    const changed = manifest((m) => (connectionOf(m).import = { label: "Import", importer: "import-kubeconfig" }));

    expect(refusalsFor(changed)).toEqual([refusal("pattern-mismatch", "/engines/0/connection/import/importer")]);
  });

  test("an import without its importer is refused as missing-key, and a label longer than 128 characters as out-of-range", () => {
    const noImporter = manifest((m) => (connectionOf(m).import = { label: "Import" }));
    const longLabel = manifest((m) => (connectionOf(m).import = { label: "x".repeat(129), importer: "importer" }));

    expect(refusalsFor(noImporter)).toEqual([refusal("missing-key", "/engines/0/connection/import", "importer")]);
    expect(refusalsFor(longLabel)).toEqual([refusal("out-of-range", "/engines/0/connection/import/label")]);
  });

  test("a connection string with a scheme, a paste reader and a seed check is admitted", () => {
    const full = manifest((m) => {
      Object.assign(connectionStringOf(m), {
        scheme: "exampledb",
        paste: paste(["exampledb://", "Server=\u2026 (ADO.NET)", "x".repeat(128)]),
        seedCheck: "seedCheck",
      });
    });
    const catchAll = manifest((m) => {
      Object.assign(connectionStringOf(m), { scheme: "exampledb+srv", paste: { ...paste(), catchAll: true } });
    });

    expect(refusalsFor(manifest())).toEqual([]);
    expect(refusalsFor(full)).toEqual([]);
    expect(refusalsFor(catchAll)).toEqual([]);
  });

  test("a connection string scheme that is not a lower-case URI scheme is refused as pattern-mismatch", () => {
    for (const scheme of ["Postgres", "pg sql", "1db", "", "a".repeat(33), "postgres://"]) {
      const changed = manifest((m) => Object.assign(connectionStringOf(m), { scheme, paste: paste() }));

      expect(refusalsFor(changed)).toEqual([
        refusal("pattern-mismatch", "/engines/0/connection/connectionString/scheme"),
      ]);
    }
    const longest = manifest((m) => Object.assign(connectionStringOf(m), { scheme: "a".repeat(32), paste: paste() }));

    expect(refusalsFor(longest)).toEqual([]);
  });

  test("a seed check named in another form is refused as pattern-mismatch", () => {
    // The check is a bare function name, with no null branch since an engine not checked leaves it out (#3252).
    const seedCheck = manifest((m) => (connectionStringOf(m).seedCheck = "Seed"));

    expect(refusalsFor(seedCheck)).toEqual([
      refusal("pattern-mismatch", "/engines/0/connection/connectionString/seedCheck"),
    ]);
  });

  test("a paste reader named in another form is refused as pattern-mismatch", () => {
    const changed = manifest((m) => (connectionStringOf(m).paste = { ...paste(), reader: "paste-reader" }));

    expect(refusalsFor(changed)).toEqual([
      refusal("pattern-mismatch", "/engines/0/connection/connectionString/paste/reader"),
    ]);
  });

  test("a paste's URL form is one to eight schemes, each a lower-case scheme, a port from 1 to 65535 and a TLS mode where it sets one, with a parameter name or null", () => {
    const at = "/engines/0/connection/connectionString/paste/urlForm";
    const withForm = (change: (form: Json) => void) =>
      manifest((m) => {
        const pasted = urlFormPaste([["exampledb", 7443, "require"]], { queryParameter: "ticket" });
        change(pasted.urlForm);
        connectionStringOf(m).paste = { ...pasted, formats: pasted.urlForm.schemes.map((s: Json) => `${s.scheme}://`) };
      });
    const schemes = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ scheme: `exampledb${index}`, defaultPort: 1 }));

    expect(refusalsFor(withForm(() => {}))).toEqual([]);
    expect(refusalsFor(withForm((form) => (form.schemes = schemes(8))))).toEqual([]);
    expect(
      refusalsFor(
        withForm((form) => {
          form.schemes[0].defaultPort = 65535;
          delete form.schemes[0].tls;
        }),
      ),
    ).toEqual([]);
    expect(refusalsFor(withForm((form) => (form.queryParameter = `t${"x".repeat(63)}`)))).toEqual([]);
    expect(refusalsFor(withForm((form) => (form.schemes = [])))).toEqual([
      refusal("too-few", "/engines/0/connection/connectionString/paste/formats"),
      refusal("too-few", `${at}/schemes`),
    ]);
    expect(refusalsFor(withForm((form) => (form.schemes = schemes(9))))).toEqual([
      refusal("too-many", `${at}/schemes`),
    ]);
    for (const defaultPort of [0, 65536]) {
      expect(refusalsFor(withForm((form) => (form.schemes[0].defaultPort = defaultPort)))).toEqual([
        refusal("out-of-range", `${at}/schemes/0/defaultPort`),
      ]);
    }
    expect(refusalsFor(withForm((form) => (form.schemes[0].tls = "verify")))).toEqual([
      refusal("value-not-allowed", `${at}/schemes/0/tls`),
    ]);
    for (const scheme of ["ExampleDB", "1db", "a".repeat(33)]) {
      expect(refusalsFor(withForm((form) => (form.schemes[0].scheme = scheme)))).toEqual([
        refusal("pattern-mismatch", `${at}/schemes/0/scheme`),
      ]);
    }
    for (const parameter of [`t${"x".repeat(64)}`, "a ticket", "1ticket"]) {
      expect(refusalsFor(withForm((form) => (form.queryParameter = parameter)))).toEqual([
        refusal("pattern-mismatch", `${at}/queryParameter`),
      ]);
    }
    expect(refusalsFor(withForm((form) => (form.order = 1)))).toEqual([refusal("unknown-key", at, "order")]);
    const schemeless = manifest(
      (m) => (connectionStringOf(m).paste = { formats: ["exampledb://"], urlForm: { queryParameter: "ticket" } }),
    );
    expect(refusalsFor(schemeless)).toEqual([refusal("missing-key", at, "schemes")]);
  });

  test("a paste with no format is refused as too-few, and one naming a format twice as duplicate", () => {
    const none = manifest((m) => (connectionStringOf(m).paste = paste([])));
    const twice = manifest((m) => (connectionStringOf(m).paste = paste(["exampledb://", "exampledb://"])));
    const many = manifest(
      (m) => (connectionStringOf(m).paste = paste(Array.from({ length: 17 }, (_, index) => `f${index}://`))),
    );

    expect(refusalsFor(none)).toEqual([refusal("too-few", "/engines/0/connection/connectionString/paste/formats")]);
    expect(refusalsFor(twice)).toEqual([
      refusal("duplicate", "/engines/0/connection/connectionString/paste/formats/1"),
    ]);
    expect(refusalsFor(many)).toEqual([refusal("too-many", "/engines/0/connection/connectionString/paste/formats")]);
  });

  test("a paste format longer than 128 characters is refused as out-of-range", () => {
    for (const format of ["x".repeat(129), ""]) {
      const changed = manifest((m) => (connectionStringOf(m).paste = paste([format])));

      expect(refusalsFor(changed)).toEqual([
        refusal("out-of-range", "/engines/0/connection/connectionString/paste/formats/0"),
      ]);
    }
  });

  test("a paste with a key it does not name is refused as unknown-key", () => {
    const fourth = manifest((m) => (connectionStringOf(m).paste = { ...paste(), order: 1 }));

    expect(refusalsFor(fourth)).toEqual([
      refusal("unknown-key", "/engines/0/connection/connectionString/paste", "order"),
    ]);
  });

  test("an editor with a consent deadline, fence aliases, an explain format and a dialect with a history mask is admitted", () => {
    const full = manifest((m) => {
      m.engines[0].editor = {
        commitKeyword: "EXEC",
        consentDeadline: { chip: "x".repeat(128), sentence: "y".repeat(2000) },
        fenceAliases: ["exampleql", `q${"a".repeat(31)}`],
        explainFormat: "postgres-json",
        dialect: dialect(["--token", "--client-key", `--${"a".repeat(63)}`]),
        language: { queryLanguage: "json", monacoId: "kubectl", accent: "border-hue-sky/40" },
      };
    });

    expect(refusalsFor(manifest())).toEqual([]);
    expect(refusalsFor(kafkaManifest())).toEqual([]);
    expect(refusalsFor(full)).toEqual([]);
  });

  test("a commit keyword that is not one word is refused as pattern-mismatch", () => {
    for (const keyword of ["COMMIT WORK", "1COMMIT", "", "A".repeat(33), "COMMIT;"]) {
      const changed = manifest((m) => (editorOf(m).commitKeyword = keyword));

      expect(refusalsFor(changed)).toEqual([refusal("pattern-mismatch", "/engines/0/editor/commitKeyword")]);
    }
    const longest = manifest((m) => (editorOf(m).commitKeyword = `C${"o_1".repeat(10)}T`));

    expect(refusalsFor(longest)).toEqual([]);
  });

  test("a consent deadline chip longer than 128 characters or a sentence longer than 2000 is refused as out-of-range", () => {
    const longChip = manifest((m) => (editorOf(m).consentDeadline = { chip: "x".repeat(129), sentence: "s" }));
    const longSentence = manifest((m) => (editorOf(m).consentDeadline = { chip: "c", sentence: "y".repeat(2001) }));
    const empty = manifest((m) => (editorOf(m).consentDeadline = { chip: "", sentence: "" }));

    expect(refusalsFor(longChip)).toEqual([refusal("out-of-range", "/engines/0/editor/consentDeadline/chip")]);
    expect(refusalsFor(longSentence)).toEqual([refusal("out-of-range", "/engines/0/editor/consentDeadline/sentence")]);
    expect(refusalsFor(empty)).toEqual([
      refusal("out-of-range", "/engines/0/editor/consentDeadline/chip"),
      refusal("out-of-range", "/engines/0/editor/consentDeadline/sentence"),
    ]);
  });

  test("a fence alias that is not a lower-case tag is refused as pattern-mismatch, one listed twice as duplicate, and a seventeenth as too-many", () => {
    for (const alias of ["PgSQL", "pg-sql", "1sql", "", `q${"a".repeat(32)}`]) {
      const changed = manifest((m) => (editorOf(m).fenceAliases = [alias]));

      expect(refusalsFor(changed)).toEqual([refusal("pattern-mismatch", "/engines/0/editor/fenceAliases/0")]);
    }
    const twice = manifest((m) => (editorOf(m).fenceAliases = ["exampleql", "exampleql"]));
    const many = manifest((m) => (editorOf(m).fenceAliases = Array.from({ length: 17 }, (_, index) => `q${index}`)));

    expect(refusalsFor(twice)).toEqual([refusal("duplicate", "/engines/0/editor/fenceAliases/1")]);
    expect(refusalsFor(many)).toEqual([refusal("too-many", "/engines/0/editor/fenceAliases")]);
  });

  test("an explain format, a query dialect, a query language, a Monaco language or a formatter language of its form is admitted whatever it names", () => {
    for (const name of ["exampleql", "example-plan", "e", `e${"x".repeat(30)}`]) {
      const named = manifest((m) => {
        editorOf(m).explainFormat = name;
        editorOf(m).dialect = { ...dialect(), name: name.replace("-", "") };
        languageOf(m).queryLanguage = name.replace("-", "");
        languageOf(m).monacoId = name;
        grammarOf(m).formatterLanguage = name.replace("-", "");
      });

      expect(refusalsFor(named)).toEqual([]);
    }
    // An engine that offers no explain leaves its explain format out (#3252).
    expect(refusalsFor(manifest((m) => delete editorOf(m).explainFormat))).toEqual([]);
  });

  test("an explain format, a query dialect, a query language, a Monaco language or a formatter language not of its form is refused as pattern-mismatch at its own pointer", () => {
    const cases: [(m: Json, name: string) => void, string, readonly string[]][] = [
      [
        (m, name) => (editorOf(m).explainFormat = name),
        "/engines/0/editor/explainFormat",
        ["Example", "-x", "example_plan", "x-", "a--b"],
      ],
      [
        (m, name) => (editorOf(m).dialect = { ...dialect(), name }),
        "/engines/0/editor/dialect/name",
        ["Example", "-x", "example-ql", "1x"],
      ],
      [
        (m, name) => (languageOf(m).queryLanguage = name),
        `${LANGUAGE}/queryLanguage`,
        ["Example", "-x", "example-ql", ""],
      ],
      [(m, name) => (languageOf(m).monacoId = name), `${LANGUAGE}/monacoId`, ["Example", "-x", "example_plan", "x-"]],
      [
        (m, name) => (grammarOf(m).formatterLanguage = name),
        `${SQL_TEXT}/grammar/formatterLanguage`,
        ["Example", "-x", "example_ql"],
      ],
    ];
    for (const [change, pointer, names] of cases) {
      for (const name of names) {
        expect(refusalsFor(manifest((m) => change(m, name)))).toEqual([refusal("pattern-mismatch", pointer)]);
      }
    }
    const long = `e${"x".repeat(32)}`;

    expect(refusalsFor(manifest((m) => (editorOf(m).explainFormat = long)))).toEqual([
      refusal("out-of-range", "/engines/0/editor/explainFormat"),
    ]);
    expect(refusalsFor(manifest((m) => (languageOf(m).monacoId = long)))).toEqual([
      refusal("out-of-range", `${LANGUAGE}/monacoId`),
    ]);
    expect(refusalsFor(manifest((m) => (languageOf(m).queryLanguage = long)))).toEqual([
      refusal("pattern-mismatch", `${LANGUAGE}/queryLanguage`),
    ]);
  });

  test("a history mask with no flag is refused as too-few, and a flag that is not a long option as pattern-mismatch", () => {
    const none = manifest((m) => (editorOf(m).dialect = dialect([])));
    const many = manifest(
      (m) => (editorOf(m).dialect = dialect(Array.from({ length: 33 }, (_, index) => `--f${index}`))),
    );
    const twice = manifest((m) => (editorOf(m).dialect = dialect(["--token", "--token"])));

    expect(refusalsFor(none)).toEqual([refusal("too-few", "/engines/0/editor/dialect/historyMask/credentialFlags")]);
    expect(refusalsFor(many)).toEqual([refusal("too-many", "/engines/0/editor/dialect/historyMask/credentialFlags")]);
    expect(refusalsFor(twice)).toEqual([
      refusal("duplicate", "/engines/0/editor/dialect/historyMask/credentialFlags/1"),
    ]);
    for (const flag of ["-t", "--Token", "token", "--", `--${"a".repeat(64)}`]) {
      const changed = manifest((m) => (editorOf(m).dialect = dialect([flag])));

      expect(refusalsFor(changed)).toEqual([
        refusal("pattern-mismatch", "/engines/0/editor/dialect/historyMask/credentialFlags/0"),
      ]);
    }
  });

  test("a SQL text segment with every grammar fact stated, a command redaction and update target words is admitted", () => {
    const full = manifest((m) => {
      everyGrammarFact(m);
      sqlTextOf(m).redaction = { kind: "command", reader: "redactionReader" };
      sqlTextOf(m).updateTarget = {
        dashCommentNeedsSeparator: true,
        extraQueryOpeners: ["PIVOT", "FROM"],
        extraSetOperators: ["MINUS"],
        selectListHeads: ["top"],
      };
    });
    const quoted = ['"', "`", "[", null].map((nameQuote) =>
      manifest((m) => (sqlTextOf(m).redaction = { kind: "sql", nameQuote })),
    );
    const noKeys = manifest((m) => (grammarOf(m).confirmConfigKeys = []));

    expect(refusalsFor(full)).toEqual([]);
    for (const changed of quoted) expect(refusalsFor(changed)).toEqual([]);
    expect(refusalsFor(noKeys)).toEqual([]);
  });

  test("a package engine states its completion quoting as data: a bare name pattern and the words it quotes, and the quote it reads back", () => {
    const COMPLETION = `${SQL_TEXT}/completion`;
    const quoting = { quote: '"', bareName: "^[a-z_][a-z0-9_]*$", quotedWords: ["select", "user"] };
    const stating = (completion: unknown) => manifest((m) => (sqlTextOf(m).completion = completion));
    const both = stating({ formatSegment: quoting, readQuotedQualifier: { quote: '"' } });
    expect(refusalsFor(both)).toEqual([]);
    expect(validator.validateEngine(both.engines[0]).admitted).toBe(true);
    expect(refusalsFor(stating({ formatSegment: null, readQuotedQualifier: { quote: '"' } }))).toEqual([]);
    // Names quoted on offer are read back: a segment quoting that leaves its quoted qualifier reading out is refused.
    expect(refusalsFor(stating({ formatSegment: quoting }))).toEqual([
      refusal("completion-quoting-unread", `${COMPLETION}/readQuotedQualifier`),
    ]);
    expect(refusalSentence(refusal("completion-quoting-unread", `${COMPLETION}/readQuotedQualifier`))).toBe(
      `The completion at ${COMPLETION}/readQuotedQualifier reads no quoted qualifier back, though its completions offer quoted names: state the quote it reads.`,
    );
    // The bare name pattern is a whole-name pattern that compiles and that every runtime reads alike.
    for (const [bareName, rule] of [
      ["[a-z]+", "pattern-mismatch"],
      ["^[a-z+$", "pattern-invalid"],
      ["^(?i:[a-z])+$", "pattern-not-portable"],
    ] as const) {
      const pointer = `${COMPLETION}/formatSegment${rule === "pattern-mismatch" ? "" : "/bareName"}`;
      expect(
        refusalsFor(stating({ formatSegment: { ...quoting, bareName }, readQuotedQualifier: { quote: '"' } })),
      ).toEqual([refusal(rule === "pattern-mismatch" ? "no-variant" : rule, pointer)]);
    }
    // A quote other than the double quote, a word twice, and another member fit no form of the slot.
    for (const formatSegment of [
      { ...quoting, quote: "`" },
      { ...quoting, quotedWords: ["user", "user"] },
      { ...quoting, fold: "lower" },
    ]) {
      expect(refusalsFor(stating({ formatSegment, readQuotedQualifier: { quote: '"' } }))).toEqual([
        refusal("no-variant", `${COMPLETION}/formatSegment`),
      ]);
    }
  });

  test("a trailing limit clause longer than 512 characters is refused as out-of-range", () => {
    const words = (length: number) => "A".repeat(length - "\\s+\\s*$".length);
    const long = manifest((m) => (grammarOf(m).trailingLimitClauses = [clause(words(513))]));
    const longest = manifest((m) => (grammarOf(m).trailingLimitClauses = [clause(words(512))]));

    expect(refusalsFor(long)).toEqual([refusal("out-of-range", `${SQL_TEXT}/grammar/trailingLimitClauses/0/source`)]);
    expect(refusalsFor(longest)).toEqual([]);
  });

  test("a trailing limit clause whose flags are not i or iu is refused as value-not-allowed", () => {
    for (const flags of ["g", "", "im", "u", "ig"]) {
      const changed = manifest((m) => (grammarOf(m).trailingLimitClauses = [clause("LIMIT", flags)]));

      expect(refusalsFor(changed)).toEqual([
        refusal("value-not-allowed", `${SQL_TEXT}/grammar/trailingLimitClauses/0/flags`),
      ]);
    }
    const unicode = manifest((m) => (grammarOf(m).trailingLimitClauses = [clause("LIMIT", "iu")]));

    expect(refusalsFor(unicode)).toEqual([]);
  });

  test("a trailing limit clause that does not open with \\s+ and close with \\s*$ is refused as pattern-mismatch", () => {
    for (const source of ["BYPASS\\s+CACHE\\s*$", "\\s+BYPASS\\s+CACHE", "\\s*BYPASS\\s*$", " BYPASS\\s*$"]) {
      const changed = manifest((m) => (grammarOf(m).trailingLimitClauses = [{ source, flags: "i" }]));

      expect(refusalsFor(changed)).toEqual([
        refusal("pattern-mismatch", `${SQL_TEXT}/grammar/trailingLimitClauses/0/source`),
      ]);
    }
  });

  test("an engine's paging is optional and one of the forms the host writes", () => {
    const PAGING = `${SQL_TEXT}/paging`;
    const ending = (source: string, flags = "i"): Json => ({ source, flags });
    const paged = (paging: Json) => manifest((m) => (sqlTextOf(m).paging = paging));

    expect(refusalsFor(manifest())).toEqual([]);
    expect(refusalsFor(paged({ clause: "limit-offset" }))).toEqual([]);
    expect(refusalsFor(paged({ clause: "offset-limit" }))).toEqual([]);
    expect(
      refusalsFor(paged({ clause: "limit-offset", unpagedEndings: [ending("\\bKEEP\\s+[A-Z]+\\s*$", "iu")] })),
    ).toEqual([]);
    expect(refusalsFor(paged({ clause: "top" }))).toEqual([refusal("value-not-allowed", `${PAGING}/clause`)]);
    expect(refusalsFor(paged({}))).toEqual([refusal("missing-key", PAGING, "clause")]);
    expect(refusalsFor(paged({ clause: "limit-offset", bogus: 1 }))).toEqual([refusal("unknown-key", PAGING, "bogus")]);
    const nine = Array.from({ length: 9 }, (_, index) => ending(`\\bKEEP${index}\\s*$`));
    expect(refusalsFor(paged({ clause: "limit-offset", unpagedEndings: nine }))).toEqual([
      refusal("too-many", `${PAGING}/unpagedEndings`),
    ]);
    expect(refusalsFor(paged({ clause: "limit-offset", unpagedEndings: nine.slice(0, 8) }))).toEqual([]);
    expect(
      refusalsFor(paged({ clause: "limit-offset", unpagedEndings: [ending("\\bKEEP\\s*$"), ending("\\bKEEP\\s*$")] })),
    ).toEqual([refusal("duplicate", `${PAGING}/unpagedEndings/1`)]);
    expect(refusalsFor(paged({ clause: "limit-offset", unpagedEndings: [ending("\\bKEEP\\s*")] }))).toEqual([
      refusal("pattern-mismatch", `${PAGING}/unpagedEndings/0/source`),
    ]);
    const long = `\\bKEEP${"A".repeat(512 - "\\bKEEP$".length + 1)}$`;
    expect(refusalsFor(paged({ clause: "limit-offset", unpagedEndings: [ending(long)] }))).toEqual([
      refusal("out-of-range", `${PAGING}/unpagedEndings/0/source`),
    ]);
    expect(refusalsFor(paged({ clause: "limit-offset", unpagedEndings: [ending(long.slice(1))] }))).toEqual([]);
    for (const flags of ["g", "", "im", "u", "ig"]) {
      expect(refusalsFor(paged({ clause: "limit-offset", unpagedEndings: [ending("\\bKEEP$", flags)] }))).toEqual([
        refusal("value-not-allowed", `${PAGING}/unpagedEndings/0/flags`),
      ]);
    }
    // One engine read alone holds the member to the same forms.
    expect(validator.validateEngine(paged({ clause: "limit-offset" }).engines[0]).admitted).toBe(true);
  });

  test("an engine's read query forms are optional and hold its statements as one bounded line", () => {
    const FORMS = `${SQL_TEXT}/readQueryForms`;
    const stating = (forms: unknown) =>
      manifest((m) => {
        sqlTextOf(m).paging = { clause: "limit-offset" };
        sqlTextOf(m).readQueryForms = forms;
      });

    expect("readQueryForms" in sqlTextOf(manifest())).toBe(false);
    expect(refusalsFor(stating({ statements: "a SELECT (a WITH is fine), VALUES, or EXPLAIN" }))).toEqual([]);
    expect(validator.validateEngine(stating({ statements: "a SELECT, or EXPLAIN" }).engines[0]).admitted).toBe(true);
    expect(refusalsFor(stating({}))).toEqual([refusal("missing-key", FORMS, "statements")]);
    expect(refusalsFor(stating({ statements: "a SELECT", paging: "LIMIT n OFFSET m" }))).toEqual([
      refusal("unknown-key", FORMS, "paging"),
    ]);
    expect(refusalsFor(stating({ statements: 1 }))).toEqual([refusal("wrong-type", `${FORMS}/statements`)]);
    expect(refusalsFor(stating({ statements: "" }))).toEqual([refusal("out-of-range", `${FORMS}/statements`)]);
    expect(refusalsFor(stating({ statements: "a".repeat(257) }))).toEqual([
      refusal("out-of-range", `${FORMS}/statements`),
    ]);
    expect(refusalsFor(stating({ statements: "a".repeat(256) }))).toEqual([]);
    // A line break, a C1 control, a line separator, a bidi override, a bidi isolate and a direction mark.
    for (const character of ["\u000a", "\u0085", "\u2028", "\u202e", "\u2066", "\u200f"]) {
      expect(refusalsFor(stating({ statements: `a SELECT${character}, or VALUES` }))).toEqual([
        refusal("pattern-mismatch", `${FORMS}/statements`),
      ]);
    }
  });

  test("a page clause of limit is admitted beside readQueryForms", () => {
    const limited = manifest((m) => {
      sqlTextOf(m).paging = { clause: "limit" };
      sqlTextOf(m).readQueryForms = { statements: "a SELECT" };
    });

    expect(refusalsFor(limited)).toEqual([]);
    expect(validator.validateEngine(limited.engines[0]).admitted).toBe(true);
  });

  test("read query forms stated without paging are refused as read-query-forms-without-paging, at their pointer", () => {
    const FORMS = `${SQL_TEXT}/readQueryForms`;
    const unpaged = manifest((m) => (sqlTextOf(m).readQueryForms = { statements: "a SELECT" }));

    expect(refusalsFor(unpaged)).toEqual([refusal("read-query-forms-without-paging", FORMS)]);
    expect(validator.validateEngine(unpaged.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("read-query-forms-without-paging", "/sqlText/readQueryForms")],
    });
    expect(refusalsFor(manifest((m) => (sqlTextOf(m).paging = { clause: "limit-offset" })))).toEqual([]);
    expect(refusalSentence(refusal("read-query-forms-without-paging", FORMS))).toBe(
      `The read query forms at ${FORMS} state no paging words, and the engine states no SQL paging whose clause would give them theirs: state sqlText.paging, or sessionPaging where the engine's session writes its own page.`,
    );
  });

  test("read query forms of an engine whose session writes its own page state their paging words as sessionPaging, with no SQL paging", () => {
    const FORMS = `${SQL_TEXT}/readQueryForms`;
    const SESSION = `${FORMS}/sessionPaging`;
    const stating = (sessionPaging: unknown) =>
      manifest((m) => (sqlTextOf(m).readQueryForms = { statements: "a SELECT (a WITH is fine)", sessionPaging }));
    const paging = "ORDER BY ... OFFSET m ROWS FETCH NEXT n ROWS ONLY";

    expect(refusalsFor(stating({ paging, pagesWithOffset: true }))).toEqual([]);
    expect(
      refusalsFor(
        stating({
          paging,
          pagesWithOffset: true,
          rowLimit: { own: "FETCH FIRST, OFFSET ... FETCH or ROWNUM", add: "FETCH FIRST n ROWS ONLY" },
        }),
      ),
    ).toEqual([]);
    expect(refusalsFor(stating({ paging: "LIMIT n, and for the next page add WHERE k > the last k" }))).toEqual([]);
    expect(validator.validateEngine(stating({ paging, pagesWithOffset: true }).engines[0]).admitted).toBe(true);
    expect(refusalsFor(stating({ pagesWithOffset: true }))).toEqual([refusal("missing-key", SESSION, "paging")]);
    expect(refusalsFor(stating({ paging, pagesWithOffset: true, clause: "limit" }))).toEqual([
      refusal("unknown-key", SESSION, "clause"),
    ]);
    expect(refusalsFor(stating({ paging: "", pagesWithOffset: true }))).toEqual([
      refusal("out-of-range", `${SESSION}/paging`),
    ]);
    expect(refusalsFor(stating({ paging: "a".repeat(257), pagesWithOffset: true }))).toEqual([
      refusal("out-of-range", `${SESSION}/paging`),
    ]);
    expect(refusalsFor(stating({ paging: "a".repeat(256), pagesWithOffset: true }))).toEqual([]);
    // The claim is true or left out, so a text is neither its one value nor its type.
    expect(refusalsFor(stating({ paging, pagesWithOffset: "yes" }))).toEqual([
      refusal("value-not-allowed", `${SESSION}/pagesWithOffset`),
      refusal("wrong-type", `${SESSION}/pagesWithOffset`),
    ]);
    expect(refusalsFor(stating({ paging, pagesWithOffset: true, rowLimit: { own: "FETCH FIRST" } }))).toEqual([
      refusal("missing-key", `${SESSION}/rowLimit`, "add"),
    ]);
    expect(
      refusalsFor(stating({ paging, pagesWithOffset: true, rowLimit: { own: "a".repeat(129), add: "FETCH FIRST" } })),
    ).toEqual([refusal("out-of-range", `${SESSION}/rowLimit/own`)]);
    // A line break, a C1 control, a line separator, a bidi override, a bidi isolate and a direction mark, in each line.
    for (const character of ["\u000a", "\u0085", "\u2028", "\u202e", "\u2066", "\u200f"]) {
      expect(refusalsFor(stating({ paging: `ORDER BY${character} k`, pagesWithOffset: true }))).toEqual([
        refusal("pattern-mismatch", `${SESSION}/paging`),
      ]);
      expect(
        refusalsFor(stating({ paging, pagesWithOffset: true, rowLimit: { own: "FETCH", add: `FETCH${character}` } })),
      ).toEqual([refusal("pattern-mismatch", `${SESSION}/rowLimit/add`)]);
    }
  });

  test("read query forms that state sessionPaging beside SQL paging are refused as read-query-forms-two-pagings, at their pointer", () => {
    const FORMS = `${SQL_TEXT}/readQueryForms`;
    const both = manifest((m) => {
      sqlTextOf(m).paging = { clause: "limit-offset" };
      sqlTextOf(m).readQueryForms = {
        statements: "a SELECT",
        sessionPaging: { paging: "LIMIT n OFFSET m", pagesWithOffset: true },
      };
    });

    expect(refusalsFor(both)).toEqual([refusal("read-query-forms-two-pagings", `${FORMS}/sessionPaging`)]);
    expect(validator.validateEngine(both.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("read-query-forms-two-pagings", "/sqlText/readQueryForms/sessionPaging")],
    });
    expect(refusalSentence(refusal("read-query-forms-two-pagings", `${FORMS}/sessionPaging`))).toBe(
      `The session paging at ${FORMS}/sessionPaging is stated beside SQL paging, whose clause already gives the read query forms their paging words: state one of the two.`,
    );
  });

  describe("sqlStatements", () => {
    const STATEMENTS = "/engines/0/sqlStatements";
    const WINDOW = `${STATEMENTS}/previewTimeWindow`;
    /** Every fact stated, in neutral words no engine of Studio's writes. */
    const every = (): Json => ({
      identifierQuoting: "double-always",
      terminator: "none",
      previewTimeWindow: {
        column: "acme_at",
        since: "acme_now() - 7",
        note: "Reads the newest window of the table.",
        examples: ["SELECT {column} FROM {table}", "Narrow the window to read less."],
      },
      writtenIn: "Acme SQL, never its native requests",
      selectRowBound: "top",
      constantPredicate: false,
      multiRowInsert: false,
      countExpression: "ACME_COUNT(*)",
      requestFunctions: { table: "acmeTreeClick", select: "acmeGenerateQuery" },
    });
    /** Every fact at its none value, which the member left out reads as, and the written-in words left out. */
    const none = (): Json => ({
      identifierQuoting: null,
      terminator: "semicolon",
      previewTimeWindow: null,
      selectRowBound: "limit",
      constantPredicate: true,
      multiRowInsert: true,
      countExpression: "COUNT(*)",
      requestFunctions: null,
    });
    const stating = (facts: unknown, change: (draft: Json) => void = () => {}) =>
      manifest((m) => {
        m.engines[0].sqlStatements = facts;
        // A row bound at the head is stated beside the TOP clause the update target reader steps past
        // (select-row-bound-unread), which the case below leaves out on purpose.
        if ((facts as Json | null)?.selectRowBound === "top") sqlTextOf(m).updateTarget.selectListHeads = ["top"];
        change(m);
      });

    test("an engine's SQL statement facts are admitted with each fact stated or at its none value", () => {
      expect("sqlStatements" in manifest().engines[0]).toBe(false);
      expect(refusalsFor(manifest())).toEqual([]);
      expect(refusalsFor(stating(every()))).toEqual([]);
      expect(validator.validateEngine(stating(every()).engines[0]).admitted).toBe(true);
      // Each fact stated alone, the others at their none values.
      for (const quoting of ["double", "backtick", "double-always", "backtick-always"]) {
        expect([quoting, refusalsFor(stating({ ...none(), identifierQuoting: quoting }))]).toEqual([quoting, []]);
      }
      expect(refusalsFor(stating({ ...none(), terminator: "none" }))).toEqual([]);
      expect(refusalsFor(stating({ ...none(), previewTimeWindow: every().previewTimeWindow }))).toEqual([]);
      expect(refusalsFor(stating({ ...none(), writtenIn: every().writtenIn }))).toEqual([]);
      // A window with no example lines, which leaves them out, and at each bound's longest.
      const longest = { column: "c".repeat(128), since: "s".repeat(256), note: "n".repeat(512) };
      expect(refusalsFor(stating({ ...none(), previewTimeWindow: longest }))).toEqual([]);
      const eight = Array.from({ length: 8 }, () => "e".repeat(512));
      expect(refusalsFor(stating({ ...none(), previewTimeWindow: { ...longest, examples: eight } }))).toEqual([]);
    });

    test("sqlStatements states its select row bound", () => {
      // A bound at the head is a fact stated alone; a bound after the WHERE is the none value.
      expect(refusalsFor(stating({ ...none(), selectRowBound: "top" }))).toEqual([]);
      expect(refusalsFor(stating({ ...every(), selectRowBound: "limit" }))).toEqual([]);
      expect(refusalsFor(stating({ ...every(), selectRowBound: "rownum" }))).toEqual([
        refusal("value-not-allowed", `${STATEMENTS}/selectRowBound`),
      ]);
      const unstated = every();
      delete unstated.selectRowBound;
      expect(refusalsFor(stating(unstated))).toEqual([refusal("missing-key", STATEMENTS, "selectRowBound")]);
    });

    test("sqlStatements states whether the grammar takes a constant predicate and a multi-row INSERT", () => {
      // A grammar taking neither is a fact stated alone; a grammar taking both is the none value.
      expect(refusalsFor(stating({ ...none(), constantPredicate: false }))).toEqual([]);
      expect(refusalsFor(stating({ ...none(), multiRowInsert: false }))).toEqual([]);
      expect(refusalsFor(stating({ ...every(), constantPredicate: true, multiRowInsert: true }))).toEqual([]);
      for (const member of ["constantPredicate", "multiRowInsert"]) {
        expect(refusalsFor(stating({ ...every(), [member]: "false" }))).toEqual([
          refusal("wrong-type", `${STATEMENTS}/${member}`),
        ]);
        const unstated = every();
        delete unstated[member];
        expect(refusalsFor(stating(unstated))).toEqual([refusal("missing-key", STATEMENTS, member)]);
      }
    });

    test("an SQL engine's statement facts state its count expression, COUNT(*) where it has none of its own", () => {
      // A count of the engine's own is a fact stated alone; COUNT(*) is the none value.
      expect(refusalsFor(stating({ ...none(), countExpression: "COUNT_BIG(*)" }))).toEqual([]);
      expect(refusalsFor(stating({ ...every(), countExpression: "COUNT(*)" }))).toEqual([]);
      const unstated = every();
      delete unstated.countExpression;
      expect(refusalsFor(stating(unstated))).toEqual([refusal("missing-key", STATEMENTS, "countExpression")]);
      // One aggregate call over every row, so it fills one expression and never adds a clause or a statement.
      for (const count of ["COUNT(id)", "COUNT(*) FROM t; DROP TABLE t; --", "1", "count (*)"]) {
        expect([count, refusalsFor(stating({ ...every(), countExpression: count }))]).toEqual([
          count,
          [refusal("pattern-mismatch", `${STATEMENTS}/countExpression`)],
        ]);
      }
      expect(refusalsFor(stating({ ...every(), countExpression: `${"C".repeat(62)}(*)` }))).toEqual([
        refusal("out-of-range", `${STATEMENTS}/countExpression`),
      ]);
      expect(refusalsFor(stating({ ...every(), countExpression: null }))).toEqual([
        refusal("wrong-type", `${STATEMENTS}/countExpression`),
      ]);
    });

    test("an SQL engine's statement facts name its own tree request functions or none", () => {
      const REQUESTS = `${STATEMENTS}/requestFunctions`;
      // The package's own tree click and Generate Query are a fact stated alone, the two named together.
      expect(refusalsFor(stating({ ...none(), requestFunctions: every().requestFunctions }))).toEqual([]);
      expect(refusalsFor(stating({ ...every(), requestFunctions: null }))).toEqual([]);
      const unstated = every();
      delete unstated.requestFunctions;
      expect(refusalsFor(stating(unstated))).toEqual([refusal("missing-key", STATEMENTS, "requestFunctions")]);
      expect(refusalsFor(stating({ ...every(), requestFunctions: { table: "acmeTreeClick" } }))).toEqual([
        refusal("missing-key", REQUESTS, "select"),
      ]);
      expect(refusalsFor(stating({ ...every(), requestFunctions: { table: "acmeTreeClick", select: null } }))).toEqual([
        refusal("wrong-type", `${REQUESTS}/select`),
      ]);
      expect(
        refusalsFor(stating({ ...every(), requestFunctions: { ...every().requestFunctions, count: "acmeCount" } })),
      ).toEqual([refusal("unknown-key", REQUESTS, "count")]);
      expect(
        refusalsFor(stating({ ...every(), requestFunctions: { table: "Tree-click", select: "acmeGenerateQuery" } })),
      ).toEqual([refusal("pattern-mismatch", `${REQUESTS}/table`)]);
      // Beside a dialect row naming request functions, the object's requests would have two writers.
      const besideDialect = stating(every(), (m) => {
        editorOf(m).dialect = {
          ...dialect(),
          requestFunctions: { table: "dialectTreeClick", select: "dialectGenerateQuery" },
        };
      });
      expect(refusalsFor(besideDialect)).toEqual([refusal("sql-requests-beside-dialect", REQUESTS)]);
      expect(
        refusalsFor(stating({ ...every(), requestFunctions: null }, (m) => (editorOf(m).dialect = dialect()))),
      ).toEqual([]);
      expect(refusalSentence(refusal("sql-requests-beside-dialect", REQUESTS))).toBe(
        `The request functions at ${REQUESTS} are named beside a dialect row that names request functions, and an object's requests have one writer.`,
      );
    });

    test("a TOP row bound is stated beside the TOP clause the engine's update target reader steps past", () => {
      const BOUND = `${STATEMENTS}/selectRowBound`;
      const unread = (facts: Json) => stating(facts, (m) => delete sqlTextOf(m).updateTarget.selectListHeads);
      // Generate Query writes SELECT TOP 100, and a reader that does not step past TOP refuses every edit of its rows.
      expect(refusalsFor(unread({ ...none(), selectRowBound: "top" }))).toEqual([
        refusal("select-row-bound-unread", BOUND),
      ]);
      expect(refusalsFor(unread(every()))).toEqual([refusal("select-row-bound-unread", BOUND)]);
      expect(validator.validateEngine(unread(every()).engines[0])).toEqual({
        admitted: false,
        refusals: [refusal("select-row-bound-unread", "/sqlStatements/selectRowBound")],
      });
      // An engine with no SQL text has no reader to step past it either.
      expect(refusalsFor(stating(every(), (m) => delete m.engines[0].sqlText))).toEqual([
        refusal("select-row-bound-unread", BOUND),
      ]);
      // Beside the clause it is admitted; the clause is a fact of the grammar, stated with any bound or none.
      expect(refusalsFor(stating(every()))).toEqual([]);
      expect(refusalsFor(stating({ ...every(), selectRowBound: "limit" }))).toEqual([]);
      expect(refusalsFor(manifest((m) => (sqlTextOf(m).updateTarget.selectListHeads = ["top"])))).toEqual([]);
      expect(refusalSentence(refusal("select-row-bound-unread", BOUND))).toBe(
        `The row bound at ${BOUND} writes TOP at the head of Generate Query's SELECT, which the engine's update target reader does not step past, so no row of that statement could be edited inline: state top in sqlText.updateTarget.selectListHeads.`,
      );
    });

    test("sqlStatements states a FETCH FIRST row bound", () => {
      // A bound after the WHERE in the standard's own words is a fact stated alone, beside every other fact or none.
      expect(refusalsFor(stating({ ...none(), selectRowBound: "fetch-first" }))).toEqual([]);
      expect(refusalsFor(stating({ ...every(), selectRowBound: "fetch-first" }))).toEqual([]);
      expect(validator.validateEngine(stating({ ...none(), selectRowBound: "fetch-first" }).engines[0]).admitted).toBe(
        true,
      );
      expect(refusalsFor(stating({ ...none(), selectRowBound: "FETCH FIRST" }))).toEqual([
        refusal("value-not-allowed", `${STATEMENTS}/selectRowBound`),
      ]);
    });

    test("an engine's SQL statement facts outside their forms are refused by the schema's rules, at their pointer", () => {
      const window = (change: Json): Json => ({
        ...every(),
        previewTimeWindow: { ...every().previewTimeWindow, ...change },
      });
      const cases: readonly (readonly [Json, SchemaRefusal])[] = [
        [{ ...every(), identifierQuoting: "bracket" }, refusal("value-not-allowed", `${STATEMENTS}/identifierQuoting`)],
        [{ ...every(), terminator: "semicolon-always" }, refusal("value-not-allowed", `${STATEMENTS}/terminator`)],
        // The words are the agent text's written-in form, left out where the engine states none.
        [{ ...every(), writtenIn: "" }, refusal("out-of-range", `${STATEMENTS}/writtenIn`)],
        [{ ...every(), writtenIn: "w".repeat(2049) }, refusal("out-of-range", `${STATEMENTS}/writtenIn`)],
        [{ ...every(), dialect: "acme" }, refusal("unknown-key", STATEMENTS, "dialect")],
        [window({ column: "" }), refusal("out-of-range", `${WINDOW}/column`)],
        [window({ column: "c".repeat(129) }), refusal("out-of-range", `${WINDOW}/column`)],
        [window({ since: "s".repeat(257) }), refusal("out-of-range", `${WINDOW}/since`)],
        [window({ note: "n".repeat(513) }), refusal("out-of-range", `${WINDOW}/note`)],
        [window({ examples: [""] }), refusal("out-of-range", `${WINDOW}/examples/0`)],
        [
          window({ examples: Array.from({ length: 9 }, (_, index) => `e${index}`) }),
          refusal("too-many", `${WINDOW}/examples`),
        ],
        [window({ bound: "x" }), refusal("unknown-key", WINDOW, "bound")],
      ];
      for (const [facts, expected] of cases) {
        expect([facts, refusalsFor(stating(facts))]).toEqual([facts, [expected]]);
      }
      for (const member of [
        "identifierQuoting",
        "terminator",
        "previewTimeWindow",
        "selectRowBound",
        "constantPredicate",
        "multiRowInsert",
      ]) {
        const facts = every();
        delete facts[member];
        expect(refusalsFor(stating(facts))).toEqual([refusal("missing-key", STATEMENTS, member)]);
      }
      for (const member of ["column", "since", "note"]) {
        const facts = every();
        delete facts.previewTimeWindow[member];
        expect(refusalsFor(stating(facts))).toEqual([refusal("missing-key", WINDOW, member)]);
      }
    });

    test("a preview window's bound holding a semicolon or a comment opener, and a line break or a direction character in any of its texts or in the written-in words, is refused as pattern-mismatch", () => {
      const window = (change: Json): Json => ({
        ...every(),
        previewTimeWindow: { ...every().previewTimeWindow, ...change },
      });
      for (const since of ["acme_now(); DROP TABLE t", ";", "acme_now() - 7;"]) {
        expect(refusalsFor(stating(window({ since })))).toEqual([refusal("pattern-mismatch", `${WINDOW}/since`)]);
      }
      // A comment opener would comment out the rest of the one statement, its ORDER BY with it.
      for (const since of [
        "acme_now() -- 7",
        "--",
        "acme_now()--",
        "acme_now() /* 7 */",
        "/*",
        "acme_now()/*",
        "acme_now() # 7",
        "#",
        "acme_now()#",
      ]) {
        expect([since, refusalsFor(stating(window({ since })))]).toEqual([
          since,
          [refusal("pattern-mismatch", `${WINDOW}/since`)],
        ]);
      }
      // A lone minus, slash or star, and a comment closer, open nothing.
      for (const since of ["acme_now() - 7", "acme_now() / 7 * 2", "acme_now() - -7", "a */ b", "a - / b", "-/-*"]) {
        expect([since, refusalsFor(stating(window({ since })))]).toEqual([since, []]);
      }
      // A line break, a C1 control, a line separator, a bidi override, a bidi isolate and a direction mark.
      for (const character of ["\u000a", "\u0085", "\u2028", "\u202e", "\u2066", "\u200f"]) {
        const text = `acme${character}text`;
        expect(refusalsFor(stating(window({ column: text })))).toEqual([
          refusal("pattern-mismatch", `${WINDOW}/column`),
        ]);
        expect(refusalsFor(stating(window({ since: text })))).toEqual([refusal("pattern-mismatch", `${WINDOW}/since`)]);
        expect(refusalsFor(stating(window({ note: text })))).toEqual([refusal("pattern-mismatch", `${WINDOW}/note`)]);
        expect(refusalsFor(stating(window({ examples: ["fine", text] })))).toEqual([
          refusal("pattern-mismatch", `${WINDOW}/examples/1`),
        ]);
        expect(refusalsFor(stating({ ...every(), writtenIn: text }))).toEqual([
          refusal("pattern-mismatch", `${STATEMENTS}/writtenIn`),
        ]);
      }
      // A semicolon is the bound's alone: the note and the examples are comment lines, where it ends nothing.
      expect(
        refusalsFor(stating(window({ note: "Reads a window; widen it to read more.", examples: ["a; b"] }))),
      ).toEqual([]);
    });

    test("SQL statement facts stated for an engine whose query language is not SQL are refused as sql-statements-without-sql, at their pointer", () => {
      const other = stating(every(), (m) => (languageOf(m).queryLanguage = "acmeql"));

      expect(refusalsFor(other)).toEqual([refusal("sql-statements-without-sql", STATEMENTS)]);
      expect(validator.validateEngine(other.engines[0])).toEqual({
        admitted: false,
        refusals: [refusal("sql-statements-without-sql", "/sqlStatements")],
      });
      // Vacuity: the same engine stating none is admitted.
      expect(refusalsFor(manifest((m) => (languageOf(m).queryLanguage = "acmeql")))).toEqual([]);
      expect(refusalSentence(refusal("sql-statements-without-sql", STATEMENTS))).toBe(
        `The SQL statement facts at ${STATEMENTS} are stated for an engine whose query language is not SQL, which no reader reads them for.`,
      );
    });

    test("written-in words stated beside statement language data are refused as written-in-beside-language-data, at their pointer", () => {
      const beside = (facts: Json) =>
        stating(facts, (m) => (m.engines[0].statementLanguageData = languageData("acmeql")));

      expect(refusalsFor(beside(every()))).toEqual([
        refusal("written-in-beside-language-data", `${STATEMENTS}/writtenIn`),
      ]);
      expect(validator.validateEngine(beside(every()).engines[0])).toEqual({
        admitted: false,
        refusals: [refusal("written-in-beside-language-data", "/sqlStatements/writtenIn")],
      });
      // The other facts stand beside such data: only the words have another home.
      const unwritten = every();
      delete unwritten.writtenIn;
      expect(refusalsFor(beside(unwritten))).toEqual([]);
      expect(refusalSentence(refusal("written-in-beside-language-data", `${STATEMENTS}/writtenIn`))).toBe(
        `The written-in words at ${STATEMENTS}/writtenIn are stated beside statement language data, whose agent text states them.`,
      );
    });

    test("SQL statement facts that state nothing are refused as sql-statements-empty, at their pointer", () => {
      expect(refusalsFor(stating(none()))).toEqual([refusal("sql-statements-empty", STATEMENTS)]);
      expect(validator.validateEngine(stating(none()).engines[0])).toEqual({
        admitted: false,
        refusals: [refusal("sql-statements-empty", "/sqlStatements")],
      });
      expect(refusalSentence(refusal("sql-statements-empty", STATEMENTS))).toBe(
        `The SQL statement facts at ${STATEMENTS} state nothing: an engine that states none leaves the member out.`,
      );
    });
  });

  test("an engine's forms are optional: a Create Table form left out where it offers none, and its inline row edit and test data each offered or not", () => {
    const stating = (forms: Json) => manifest((m) => (sqlWritingOf(m).forms = forms));
    const every = (): Json => ({ createTable: createTableForm(), inlineRowEdit: "offered", testData: "offered" });

    expect("forms" in sqlWritingOf(manifest())).toBe(false);
    expect(refusalsFor(stating(every()))).toEqual([]);
    expect(validator.validateEngine(stating(every()).engines[0]).admitted).toBe(true);
    expect(refusalsFor(stating({ inlineRowEdit: "offered", testData: "not-offered" }))).toEqual([]);
    for (const member of ["autoIncrement", "columnConstraints"]) {
      const form = createTableForm();
      delete form[member];
      expect([member, refusalsFor(stating({ ...every(), createTable: form }))]).toEqual([member, []]);
    }
    // The SQL writing is the standard word or the engine's own facts (#3253), so forms of the wrong shape fit neither
    // form of the writing: a member missing, an unknown key, a value outside its words and one of another type are
    // each one no-variant refusal at the segment.
    const misshapen: Json[] = [];
    for (const member of ["inlineRowEdit", "testData"]) {
      const forms = every();
      delete forms[member];
      misshapen.push(forms, { ...every(), [member]: "yes" });
    }
    for (const member of ["keyType", "types"]) {
      const form = createTableForm();
      delete form[member];
      misshapen.push({ ...every(), createTable: form });
    }
    for (const member of ["clause", "sequence"]) {
      const form = createTableForm();
      delete form.autoIncrement[member];
      misshapen.push({ ...every(), createTable: form });
    }
    misshapen.push(
      { ...every(), bogus: 1 },
      { ...every(), createTable: { ...createTableForm(), bogus: 1 } },
      { ...every(), createTable: "CREATE TABLE" },
      { ...every(), createTable: { ...createTableForm(), columnConstraints: "yes" } },
    );
    for (const forms of misshapen) {
      expect([forms, refusalsFor(stating(forms))]).toEqual([forms, [refusal("no-variant", SQL_WRITING)]]);
    }
    // An engine that leaves its SQL writing out has no place to state the forms its writing would write,
    // and refuses table DDL, since it has no identifier quoting to write a migration with.
    const unwritten = manifest((m) => {
      delete m.engines[0].sqlWriting;
      m.engines[0].migrationDdl = refusedMigrationDdl();
    });
    expect(refusalsFor(unwritten)).toEqual([]);
  });

  test("a temporal literal stated as data is a template per kind holding {text} once, which ends no statement, or null", () => {
    const TEMPORAL = `${SQL_WRITING}/temporalLiteral`;
    const stating = (temporal: unknown) => manifest((m) => (sqlWritingOf(m).temporalLiteral = temporal));
    const both = {
      date: "TO_DATE('{text}', 'YYYY-MM-DD')",
      timestamp: "TO_TIMESTAMP('{text}', 'YYYY-MM-DD HH24:MI:SS')",
    };
    expect(refusalsFor(stating(both))).toEqual([]);
    expect(validator.validateEngine(stating(both).engines[0]).admitted).toBe(true);
    expect(refusalsFor(stating({ date: null, timestamp: "CONVERT(DATETIME2, '{text}', 120)" }))).toEqual([]);
    // A template with no fill, two fills, a statement end, a comment opener, a line break or over 128 characters, and data
    // missing a kind or stating another, fit no form of the member, and so no form of the SQL writing, the standard word
    // or the engine's facts (#3253): one no-variant refusal at the segment.
    for (const template of [
      "TO_DATE('x')",
      "TO_DATE('{text}', '{text}')",
      "TO_DATE('{text}'); DROP TABLE t",
      "TO_DATE('{text}') -- x",
      "TO_DATE('{text}') /* x */",
      "TO_DATE(\n'{text}')",
      "TO_DATE('{text}')\u2028",
      `'{text}'${"x".repeat(121)}`,
    ]) {
      expect(refusalsFor(stating({ ...both, date: template }))).toEqual([refusal("no-variant", SQL_WRITING)]);
    }
    expect(refusalsFor(stating({ ...both, date: `'{text}'${"x".repeat(120)}` }))).toEqual([]);
    expect(refusalsFor(stating({ date: both.date }))).toEqual([refusal("no-variant", SQL_WRITING)]);
    expect(refusalsFor(stating({ ...both, time: both.date }))).toEqual([refusal("no-variant", SQL_WRITING)]);
    // Data stating neither kind states nothing, and is refused at its pointer: an engine that states none states null.
    expect(refusalsFor(stating({ date: null, timestamp: null }))).toEqual([
      refusal("temporal-literal-empty", TEMPORAL),
    ]);
    expect(refusalSentence(refusal("temporal-literal-empty", TEMPORAL))).toBe(
      `The temporal literal at ${TEMPORAL} states no template for either kind: an engine that writes every date and timestamp as quoted text states null.`,
    );
  });

  test("a Create Table form's identifier byte bound, which it may leave out, is a whole number of bytes from 1 to 1024", () => {
    const bounded = (bound: unknown) =>
      manifest((m) => {
        sqlWritingOf(m).forms = {
          createTable: { ...createTableForm(), maxIdentifierBytes: bound },
          inlineRowEdit: "offered",
          testData: "offered",
        };
      });
    for (const bound of [1, 63, 1024]) expect(refusalsFor(bounded(bound))).toEqual([]);
    for (const bound of [0, 1025]) {
      expect(refusalsFor(bounded(bound))).toEqual([refusal("no-variant", SQL_WRITING)]);
    }
    for (const bound of [63.5, "63", null]) {
      expect(refusalsFor(bounded(bound))).toEqual([refusal("no-variant", SQL_WRITING)]);
    }
  });

  test("a Create Table form's types and key clause are bounded spellings, and its key type is one of its types", () => {
    const FORM = `${SQL_WRITING}/forms/createTable`;
    const stating = (change: (form: Json) => void) =>
      manifest((m) => {
        const form = createTableForm();
        change(form);
        sqlWritingOf(m).forms = { createTable: form, inlineRowEdit: "offered", testData: "offered" };
      });
    // A quote, a semicolon, a comment opener, a line break, a line or paragraph separator, and a second argument list.
    const ESCAPES = ["TEXT'", 'TEXT"', "TEXT;", "TEXT -- x", "TEXT /* x", "TEXT\nDROP", "TEXT\u2028", "TEXT\u2029"];
    for (const spelling of [...ESCAPES, "NUMERIC(10)(2)", "NUMERIC(10, (2))", " TEXT", "TEXT  NOT"]) {
      expect(refusalsFor(stating((form) => (form.types[0] = spelling)))).toEqual([refusal("no-variant", SQL_WRITING)]);
      expect(refusalsFor(stating((form) => (form.autoIncrement.clause = spelling)))).toEqual([
        refusal("no-variant", SQL_WRITING),
      ]);
    }
    expect(refusalsFor(stating((form) => (form.types[0] = `T${"A".repeat(64)}`)))).toEqual([
      refusal("no-variant", SQL_WRITING),
    ]);
    const clause = `GENERATED ALWAYS AS IDENTITY ${"A".repeat(96 - "GENERATED ALWAYS AS IDENTITY ".length)}`;
    expect(refusalsFor(stating((form) => (form.autoIncrement.clause = clause)))).toEqual([]);
    expect(refusalsFor(stating((form) => (form.autoIncrement.clause = `${clause}A`)))).toEqual([
      refusal("no-variant", SQL_WRITING),
    ]);
    // The key type is one of the listed types, read as written.
    for (const keyType of ["BIGINT", "integer"]) {
      expect(refusalsFor(stating((form) => (form.keyType = keyType)))).toEqual([
        refusal("create-table-key-type-unlisted", `${FORM}/keyType`),
      ]);
    }
    expect(refusalsFor(stating((form) => (form.keyType = "TEXT")))).toEqual([]);
    expect(refusalsFor(stating((form) => (form.types = [...form.types, "TEXT"])))).toEqual([
      refusal("no-variant", SQL_WRITING),
    ]);
    // The code rules read only a manifest the schema admits.
    expect(refusalsFor(stating((form) => (form.types = [])))).toEqual([refusal("no-variant", SQL_WRITING)]);
    const many = Array.from({ length: 33 }, (_, index) => `T${index}`);
    expect(refusalsFor(stating((form) => Object.assign(form, { types: many, keyType: "T0" })))).toEqual([
      refusal("no-variant", SQL_WRITING),
    ]);
    expect(refusalsFor(stating((form) => Object.assign(form, { types: many.slice(0, 32), keyType: "T0" })))).toEqual(
      [],
    );
    expect(refusalSentence(refusal("create-table-key-type-unlisted", `${FORM}/keyType`))).toBe(
      `The Create Table form's key type at ${FORM}/keyType is not one of the types the form lists.`,
    );
  });

  test("an engine's schema refresh pattern is optional, compiles, and holds no group a runtime does not read", () => {
    const AT = "/engines/0/editor/schemaRefresh";
    const refreshing = (pattern: Json) => manifest((m) => (editorOf(m).schemaRefresh = pattern));

    expect("schemaRefresh" in editorOf(manifest())).toBe(false);
    expect(refusalsFor(refreshing({ source: "(CREATE|DROP|ALTER)\\b", flags: "i" }))).toEqual([]);
    expect(validator.validateEngine(refreshing({ source: "^\\s*CREATE\\b", flags: "i" }).engines[0]).admitted).toBe(
      true,
    );
    for (const flags of ["", "iu", "g", "im"]) {
      expect(refusalsFor(refreshing({ source: "CREATE", flags }))).toEqual([
        refusal("value-not-allowed", `${AT}/flags`),
      ]);
    }
    expect(refusalsFor(refreshing({ source: "(CREATE", flags: "i" }))).toEqual([
      refusal("pattern-invalid", `${AT}/source`),
    ]);
    for (const source of ["(?<verb>CREATE)\\b", "(?i:CREATE)\\b", "(?-i:CREATE)\\b"]) {
      expect(refusalsFor(refreshing({ source, flags: "i" }))).toEqual([
        refusal("pattern-not-portable", `${AT}/source`),
      ]);
    }
    // A lookbehind and an escaped or bracketed parenthesis are read by every runtime.
    for (const source of ["(?<=^|;)\\s*CREATE", "\\(?<CREATE", "[(?<]CREATE"]) {
      expect(refusalsFor(refreshing({ source, flags: "i" }))).toEqual([]);
    }
    expect(refusalsFor(refreshing({ source: "", flags: "i" }))).toEqual([refusal("out-of-range", `${AT}/source`)]);
    expect(refusalsFor(refreshing({ source: "C".repeat(2049), flags: "i" }))).toEqual([
      refusal("out-of-range", `${AT}/source`),
    ]);
    expect(refusalsFor(refreshing({ source: "C".repeat(2048), flags: "i" }))).toEqual([]);
    expect(refusalsFor(refreshing({ source: "CREATE" }))).toEqual([refusal("missing-key", AT, "flags")]);
    expect(refusalsFor(refreshing({ source: "CREATE", flags: "i", bogus: 1 }))).toEqual([
      refusal("unknown-key", AT, "bogus"),
    ]);
  });

  test("a stated column profile withholding is admitted only as true", () => {
    const AT = "/engines/0/editor/withholdsColumnProfile";
    const withholding = (claim: unknown) => manifest((m) => (editorOf(m).withholdsColumnProfile = claim));

    expect("withholdsColumnProfile" in editorOf(manifest())).toBe(false);
    expect(refusalsFor(withholding(true))).toEqual([]);
    expect(validator.validateEngine(withholding(true).engines[0]).admitted).toBe(true);
    for (const claim of ["true", 1, null]) {
      expect(refusalsFor(withholding(claim))).toEqual([refusal("value-not-allowed", AT)]);
    }
    // False is what leaving the claim out already means.
    expect(refusalsFor(withholding(false))).toEqual([refusal("default-stated", AT)]);
  });

  test("a stated schema diagram withholding is admitted only as true", () => {
    const AT = "/engines/0/editor/withholdsSchemaDiagram";
    const withholding = (claim: unknown) => manifest((m) => (editorOf(m).withholdsSchemaDiagram = claim));

    expect("withholdsSchemaDiagram" in editorOf(manifest())).toBe(false);
    expect(refusalsFor(withholding(true))).toEqual([]);
    expect(validator.validateEngine(withholding(true).engines[0]).admitted).toBe(true);
    for (const claim of ["true", 1, null]) {
      expect(refusalsFor(withholding(claim))).toEqual([refusal("value-not-allowed", AT)]);
    }
    // False is what leaving the claim out already means.
    expect(refusalsFor(withholding(false))).toEqual([refusal("default-stated", AT)]);
  });

  test("editor.implicitCommit states upper-case word sequences", () => {
    const AT = "/engines/0/editor/implicitCommit";
    const committing = (implicitCommit: Json) => manifest((m) => (editorOf(m).implicitCommit = implicitCommit));

    expect("implicitCommit" in editorOf(manifest())).toBe(false);
    const stated = committing({ statements: ["CREATE", "ALTER"], exceptions: ["CREATE TEMPORARY"] });
    expect(refusalsFor(stated)).toEqual([]);
    expect(validator.validateEngine(stated.engines[0]).admitted).toBe(true);
    // Three words is the longest sequence SANDBOX reads; an implicit commit with no exception leaves its exceptions out
    // (#3252).
    expect(refusalsFor(committing({ statements: ["PREPARE TRANSACTION", "BEGIN NOT ATOMIC"] }))).toEqual([]);
    for (const sequence of ["create", "Create Temporary", "", "CREATE  TEMPORARY", " CREATE", "CREATE ", "A B C D"]) {
      expect([sequence, refusalsFor(committing({ statements: [sequence] }))]).toEqual([
        sequence,
        [refusal("pattern-mismatch", `${AT}/statements/0`)],
      ]);
      expect([sequence, refusalsFor(committing({ statements: ["CREATE"], exceptions: [sequence] }))]).toEqual([
        sequence,
        [refusal("pattern-mismatch", `${AT}/exceptions/0`)],
      ]);
    }
    const words = Array.from({ length: 65 }, (_, index) => `W${index}`);
    expect(refusalsFor(committing({ statements: words }))).toEqual([refusal("too-many", `${AT}/statements`)]);
    expect(refusalsFor(committing({ statements: ["CREATE"], exceptions: words }))).toEqual([
      refusal("too-many", `${AT}/exceptions`),
    ]);
    expect(refusalsFor(committing({ statements: words.slice(0, 64), exceptions: words.slice(0, 64) }))).toEqual([]);
    expect(refusalsFor(committing({ statements: [] }))).toEqual([refusal("too-few", `${AT}/statements`)]);
    expect(refusalsFor(committing({ statements: ["CREATE", "CREATE"] }))).toEqual([
      refusal("duplicate", `${AT}/statements/1`),
    ]);
    // No exception is what leaving the list out already means.
    expect(refusalsFor(committing({ statements: ["CREATE"], exceptions: [] }))).toEqual([
      refusal("default-stated", `${AT}/exceptions`),
    ]);
    expect(refusalsFor(committing({ statements: ["CREATE"], bogus: 1 }))).toEqual([
      refusal("unknown-key", AT, "bogus"),
    ]);
  });

  test("an object model may state whether the engine declares foreign keys", () => {
    for (const claim of [true, false]) {
      expect(refusalsFor(modelled((m) => (objectsOf(m).declaresForeignKeys = claim)))).toEqual([]);
    }
    expect("declaresForeignKeys" in objectsOf(modelled())).toBe(false);
    expect(refusalsFor(modelled((m) => (objectsOf(m).declaresForeignKeys = "no")))).toEqual([
      refusal("wrong-type", `${OBJECTS}/declaresForeignKeys`),
    ]);
  });

  test("a keyword that is not one upper-case word is refused as pattern-mismatch, and an empty keyword sequence as too-few", () => {
    for (const word of ["drop", "DROP TABLE", "1DROP", "", `D${"A".repeat(64)}`]) {
      const changed = manifest((m) => (grammarOf(m).confirmForms = [[word]]));

      expect(refusalsFor(changed)).toEqual([refusal("pattern-mismatch", `${SQL_TEXT}/grammar/confirmForms/0/0`)]);
    }
    const empty = manifest((m) => (grammarOf(m).confirmForms = [[]]));
    const many = manifest((m) => (grammarOf(m).confirmExemptForms = [Array.from({ length: 17 }, () => "SET")]));
    const opener = manifest((m) => (sqlTextOf(m).updateTarget.extraQueryOpeners = ["pivot"]));
    const terminated = manifest((m) => (grammarOf(m).script.terminatedStatements = ["Merge"]));
    const executing = manifest((m) => (grammarOf(m).executingKeywords = ["analyze"]));

    expect(refusalsFor(empty)).toEqual([refusal("too-few", `${SQL_TEXT}/grammar/confirmForms/0`)]);
    expect(refusalsFor(many)).toEqual([refusal("too-many", `${SQL_TEXT}/grammar/confirmExemptForms/0`)]);
    expect(refusalsFor(opener)).toEqual([refusal("pattern-mismatch", `${SQL_TEXT}/updateTarget/extraQueryOpeners/0`)]);
    expect(refusalsFor(executing)).toEqual([refusal("pattern-mismatch", `${SQL_TEXT}/grammar/executingKeywords/0`)]);
    expect(refusalsFor(terminated)).toEqual([
      refusal("pattern-mismatch", `${SQL_TEXT}/grammar/script/terminatedStatements/0`),
    ]);
  });

  test("first-skip is a select list head", () => {
    for (const heads of [["first-skip"], ["top", "first-skip"]]) {
      expect(refusalsFor(manifest((m) => (sqlTextOf(m).updateTarget.selectListHeads = heads)))).toEqual([]);
    }
  });

  test("a code form of no listed shape is refused as no-variant", () => {
    for (const form of [
      { prefix: "x", extra: 1 },
      { dollarQuoted: false },
      { prefix: "SYSTEM$", quotedCall: "A" },
      [],
    ]) {
      const changed = manifest((m) => (grammarOf(m).confirmCodeForms = [form]));

      expect(refusalsFor(changed)).toEqual([refusal("no-variant", `${SQL_TEXT}/grammar/confirmCodeForms/0`)]);
    }
  });

  test("a redaction of no listed kind, a name quote outside the vocabulary and a reader that is not a function name are each one refusal at the redaction", () => {
    for (const redaction of [
      { kind: "masked" },
      { kind: "sql", nameQuote: "'" },
      { kind: "sql" },
      { kind: "command", reader: "Redact" },
      { kind: "command", reader: null },
      { kind: "none", nameQuote: null },
    ]) {
      const changed = manifest((m) => (sqlTextOf(m).redaction = redaction));

      expect(refusalsFor(changed)).toEqual([refusal("no-variant", `${SQL_TEXT}/redaction`)]);
    }
  });

  test("a grammar rule or a script separator outside its vocabulary is refused", () => {
    const cases: [(m: Json) => void, string][] = [
      [(m) => (grammarOf(m).hash = "slash"), "/grammar/hash"],
      [(m) => (grammarOf(m).bracket = "array"), "/grammar/bracket"],
      [(m) => (grammarOf(m).blockComment = "nested"), "/grammar/blockComment"],
      [(m) => (grammarOf(m).script.separatorLine = "go"), "/grammar/script/separatorLine"],
      [(m) => (grammarOf(m).script.unit = "script"), "/grammar/script/unit"],
    ];
    for (const [change, pointer] of cases) {
      expect(refusalsFor(manifest(change))).toEqual([refusal("value-not-allowed", `${SQL_TEXT}${pointer}`)]);
    }
  });

  test("a body form stating no opener, no body start, a keyword that is not one upper-case word, a body start holding END, CASE or a word twice, or a member of its own is refused", () => {
    const START = ["BEGIN"];
    for (const blocks of [
      "plpgsql",
      { openers: [], bodyStart: START },
      {},
      { openers: [["execute", "BLOCK"]], bodyStart: START },
      { openers: [[]], bodyStart: START },
      { openers: [["EXECUTE", "BLOCK"]], bodyStart: START, declarationsAfter: "as" },
      { openers: [["EXECUTE", "BLOCK"]], bodyStart: START, closers: ["END"] },
      // The body start is required: a form that left it out would read where a body opens by a default.
      { openers: [["EXECUTE", "BLOCK"]] },
      { openers: [["EXECUTE", "BLOCK"]], bodyStart: [] },
      { openers: [["EXECUTE", "BLOCK"]], bodyStart: ["begin"] },
      { openers: [["EXECUTE", "BLOCK"]], bodyStart: "BEGIN" },
      // A word that opens or closes a level by itself cannot also start a body: the start is read before the END that
      // would close it, so an END start opened levels nothing closes. A start is one sequence, so no word comes twice.
      { openers: [["EXECUTE", "BLOCK"]], bodyStart: ["END"] },
      { openers: [["EXECUTE", "BLOCK"]], bodyStart: ["CASE"] },
      { openers: [["EXECUTE", "BLOCK"]], bodyStart: ["BEGIN", "END"] },
      { openers: [["EXECUTE", "BLOCK"]], bodyStart: ["BEGIN", "CASE"] },
      { openers: [["EXECUTE", "BLOCK"]], bodyStart: ["BEGIN", "BEGIN"] },
    ]) {
      const changed = manifest((m) => (grammarOf(m).script.blocks = blocks));

      expect(refusalsFor(changed)).toEqual([refusal("no-variant", `${SQL_TEXT}/grammar/script/blocks`)]);
    }
    for (const bodyStart of [["BEGIN"], ["BEGIN", "ATOMIC"], ["ENDING"], ["BEGIN", "CASES"]]) {
      const stated = manifest((m) => (grammarOf(m).script.blocks = { openers: [["EXECUTE", "BLOCK"]], bodyStart }));

      expect(refusalsFor(stated)).toEqual([]);
    }
  });

  test("a row bound value holding whitespace is refused as pattern-mismatch, and a word listed twice in a set as duplicate at the later", () => {
    for (const bound of ["A B", "", " ALL", "x".repeat(33)]) {
      const changed = manifest((m) => (grammarOf(m).nonNumericRowBounds = [bound]));

      expect(refusalsFor(changed)).toEqual([refusal("pattern-mismatch", `${SQL_TEXT}/grammar/nonNumericRowBounds/0`)]);
    }
    const twice = manifest((m) => (sqlTextOf(m).updateTarget.extraSetOperators = ["MINUS", "EXCEPT", "MINUS"]));
    const twiceForm = manifest(
      (m) =>
        (grammarOf(m).confirmForms = [
          ["CREATE", "STAGE"],
          ["CREATE", "STAGE"],
        ]),
    );
    const twiceKey = manifest((m) => (grammarOf(m).confirmConfigKeys = ["spark.sql.a", "spark.sql.a"]));
    const badKey = manifest((m) => (grammarOf(m).confirmConfigKeys = ["spark sql"]));
    const keyword = manifest(
      (m) => (grammarOf(m).completionWords = { keywords: ["ASOF  JOIN"], functions: ["IFF", "IFF"] }),
    );

    expect(refusalsFor(twice)).toEqual([refusal("duplicate", `${SQL_TEXT}/updateTarget/extraSetOperators/2`)]);
    expect(refusalsFor(manifest((m) => (sqlTextOf(m).updateTarget.selectListHeads = ["top", "top"])))).toEqual([
      refusal("duplicate", `${SQL_TEXT}/updateTarget/selectListHeads/1`),
    ]);
    // A head is one of the forms Studio reads, named as the schema names it.
    for (const head of ["TOP", "first", "limit"]) {
      expect(refusalsFor(manifest((m) => (sqlTextOf(m).updateTarget.selectListHeads = [head])))).toEqual([
        refusal("value-not-allowed", `${SQL_TEXT}/updateTarget/selectListHeads/0`),
      ]);
    }
    expect(refusalsFor(twiceForm)).toEqual([refusal("duplicate", `${SQL_TEXT}/grammar/confirmForms/1`)]);
    expect(refusalsFor(twiceKey)).toEqual([refusal("duplicate", `${SQL_TEXT}/grammar/confirmConfigKeys/1`)]);
    expect(refusalsFor(badKey)).toEqual([refusal("pattern-mismatch", `${SQL_TEXT}/grammar/confirmConfigKeys/0`)]);
    expect(refusalsFor(keyword)).toEqual([
      refusal("duplicate", `${SQL_TEXT}/grammar/completionWords/functions/1`),
      refusal("pattern-mismatch", `${SQL_TEXT}/grammar/completionWords/keywords/0`),
    ]);
  });

  test("an SQL writing segment with every hook named, a create table key, a bare spelling and every key float64 is admitted", () => {
    const full = manifest(everySqlWritingHook);
    const flagged = ["", "i", "u", "iu"].map((flags) =>
      manifest((m) => {
        vocabularyOf(m).floatType.flags = flags;
        vocabularyOf(m).numericWrapper = typePattern("^Nullable\\((.*)\\)$", flags);
      }),
    );
    const longest = manifest((m) => {
      sqlWritingOf(m).inlineEdit.instantTypeNames = [`d${"a".repeat(63)}`];
      sqlWritingOf(m).export.standsAlone = [`a${" b".repeat(31)}c`];
      sqlWritingOf(m).export.ddlTypes.text = `N${"A".repeat(63)}`;
      sqlWritingOf(m).export.nonFinite.NaN = `'${"x".repeat(61)}'`;
    });

    expect(refusalsFor(full)).toEqual([]);
    for (const changed of flagged) expect(refusalsFor(changed)).toEqual([]);
    expect(refusalsFor(longest)).toEqual([]);
  });

  test("an inline edit type name that is not one lower-case word fits no form of the SQL writing", () => {
    for (const name of ["Timestamp", "timestamp with time zone", "", "1date", "date-time", `d${"a".repeat(64)}`]) {
      const instant = manifest((m) => (sqlWritingOf(m).inlineEdit.instantTypeNames = [name]));
      const exact = manifest((m) => (sqlWritingOf(m).inlineEdit.exactDecimalTypeNames = ["numeric", name]));

      expect(refusalsFor(instant)).toEqual([refusal("no-variant", SQL_WRITING)]);
      expect(refusalsFor(exact)).toEqual([refusal("no-variant", SQL_WRITING)]);
    }
  });

  test("a declared type name that is not lower-case words separated by single spaces fits no form of the SQL writing", () => {
    for (const name of ["Text", "a  b", "decimal(10)", " text", "text ", "a\tb", ""]) {
      const alone = manifest((m) => (sqlWritingOf(m).export.standsAlone = [name]));
      const spelled = manifest((m) => (sqlWritingOf(m).export.bareSpelling = [{ name, spelling: "bit(64)" }]));
      const family = manifest((m) => (vocabularyOf(m).bareTypeFamily.boolean = [name]));

      expect(refusalsFor(alone)).toEqual([refusal("no-variant", SQL_WRITING)]);
      expect(refusalsFor(spelled)).toEqual([refusal("no-variant", SQL_WRITING)]);
      expect(refusalsFor(family)).toEqual([refusal("no-variant", SQL_WRITING)]);
    }
    const long = manifest((m) => (sqlWritingOf(m).export.standsAlone = ["a".repeat(65)]));

    expect(refusalsFor(long)).toEqual([refusal("no-variant", SQL_WRITING)]);
  });

  test("a DDL type, a bare spelling or a non-finite literal that would not stay on its line fits no form of the SQL writing", () => {
    for (const spelling of ["TEXT;", "TEXT\nDROP TABLE t", "TEXT\r", "1TEXT", ""]) {
      const ddl = manifest((m) => (sqlWritingOf(m).export.ddlTypes.text = spelling));
      const bare = manifest((m) => (sqlWritingOf(m).export.bareSpelling = [{ name: "bit", spelling }]));

      expect(refusalsFor(ddl)).toEqual([refusal("no-variant", SQL_WRITING)]);
      expect(refusalsFor(bare)).toEqual([refusal("no-variant", SQL_WRITING)]);
    }
    for (const literal of ["NULL\n", " NULL", "NULL ", "NULL ", "", "é", "x".repeat(65)]) {
      const changed = manifest((m) => (sqlWritingOf(m).export.nonFinite["-Infinity"] = literal));

      expect(refusalsFor(changed)).toEqual([refusal("no-variant", SQL_WRITING)]);
    }
  });

  test("a create table key note that is not whole comment lines fits no form of the SQL writing", () => {
    const keyed = (note: string) =>
      manifest((m) => (sqlWritingOf(m).export.createTableKey = { note, clause: "createTableKeyClause" }));
    for (const note of ["CREATE TABLE x;\n", "-- a", "-- a\nDROP TABLE t;\n", "-- a\r\n", "-- a b\n", "--a\n", ""]) {
      expect(refusalsFor(keyed(note))).toEqual([refusal("no-variant", SQL_WRITING)]);
    }
    const long = keyed(`-- ${"a".repeat(1021)}\n`);
    const longest = keyed(`-- ${"a".repeat(1020)}\n`);

    expect(refusalsFor(long)).toEqual([refusal("no-variant", SQL_WRITING)]);
    expect(refusalsFor(longest)).toEqual([]);
  });

  test("a type pattern longer than 512 characters, or not written with ^ and $, fits no form of the SQL writing", () => {
    const long = manifest((m) => (vocabularyOf(m).floatType = typePattern(`^${"a".repeat(511)}$`, "i")));
    const longest = manifest((m) => (vocabularyOf(m).floatType = typePattern(`^${"a".repeat(510)}$`, "i")));

    expect(refusalsFor(long)).toEqual([refusal("no-variant", SQL_WRITING)]);
    expect(refusalsFor(longest)).toEqual([]);
    for (const source of ["real$", "^real", "real", "$^", "^"]) {
      const changed = manifest((m) => (vocabularyOf(m).exactNumericType = typePattern(source, "i")));
      expect([source, refusalsFor(changed)]).toEqual([source, [refusal("no-variant", SQL_WRITING)]]);
    }
  });

  test("a type pattern whose flags are not none, i, u or iu fits no form of the SQL writing", () => {
    for (const flags of ["g", "m", "y", "gi", "s", "d", "ui"]) {
      const changed = manifest((m) => (vocabularyOf(m).numericWrapper = typePattern("^Nullable\\((.*)\\)$", flags)));

      expect(refusalsFor(changed)).toEqual([refusal("no-variant", SQL_WRITING)]);
    }
  });

  test("float64 type names that are neither a list nor all fit no form of the SQL writing", () => {
    for (const names of ["some", true, null, ["Double"], ["double", "double"]]) {
      const changed = manifest((m) => (sqlWritingOf(m).inlineEdit.float64TypeNames = names));

      expect(refusalsFor(changed)).toEqual([refusal("no-variant", SQL_WRITING)]);
    }
  });

  test("an insert form outside values and select fits no form of the SQL writing", () => {
    for (const form of ["merge", "VALUES", ""]) {
      const changed = manifest((m) => (sqlWritingOf(m).export.insertForm = form));

      expect(refusalsFor(changed)).toEqual([refusal("no-variant", SQL_WRITING)]);
    }
  });

  test("a hook that is not a function name or null, and a type name listed twice in one list, fit no form of the SQL writing", () => {
    const hook = manifest((m) => (sqlWritingOf(m).export.typedLiteral = "Typed literal"));
    const required = manifest((m) => (sqlWritingOf(m).escapeLiteral = null));
    const instant = manifest((m) => (sqlWritingOf(m).inlineEdit.instantTypeNames = ["date", "timestamp", "date"]));
    const alone = manifest((m) => (sqlWritingOf(m).export.standsAlone = ["text", "text"]));
    const family = manifest((m) => vocabularyOf(m).bareTypeFamily.integer.push("year"));
    const spelled = manifest(
      (m) =>
        (sqlWritingOf(m).export.bareSpelling = [
          { name: "bit", spelling: "bit(64)" },
          { name: "bit", spelling: "bit(64)" },
        ]),
    );

    expect(refusalsFor(hook)).toEqual([refusal("no-variant", SQL_WRITING)]);
    expect(refusalsFor(required)).toEqual([refusal("no-variant", SQL_WRITING)]);
    expect(refusalsFor(instant)).toEqual([refusal("no-variant", SQL_WRITING)]);
    expect(refusalsFor(alone)).toEqual([refusal("no-variant", SQL_WRITING)]);
    expect(refusalsFor(family)).toEqual([refusal("no-variant", SQL_WRITING)]);
    expect(refusalsFor(spelled)).toEqual([refusal("no-variant", SQL_WRITING)]);
  });

  test("a migration DDL segment that refuses table DDL, one that writes it with a transaction wrapper, and one whose CREATE TABLE is refused are admitted", () => {
    const transaction = manifest(
      (m) => (migrationDdlOf(m).transactionWrapper = { begin: "BEGIN TRANSACTION;", commit: "COMMIT;" }),
    );
    const createTableRefused = manifest((m) => {
      Object.assign(migrationDdlOf(m), {
        transactionWrapper: null,
        createTable: { kind: "refused", createTableRefusal: declined("-- ExampleDB: Cannot create a table here.") },
      });
    });
    const refused = manifest((m) => (m.engines[0].migrationDdl = refusedMigrationDdl()));

    expect(migrationDdlOf(manifest())).toEqual(writtenMigrationDdl());
    expect(refusalsFor(manifest())).toEqual([]);
    expect(refusalsFor(kafkaManifest())).toEqual([]);
    expect(migrationDdlOf(kafkaManifest()).tableDdl).toBe("refused");
    expect(refusalsFor(transaction)).toEqual([]);
    expect(refusalsFor(createTableRefused)).toEqual([]);
    expect(refusalsFor(refused)).toEqual([]);
  });

  test("a migration DDL refusal that is not one comment line is one no-variant refusal at the segment", () => {
    const refusing = (line: string) =>
      manifest((m) => (m.engines[0].migrationDdl = { ...refusedMigrationDdl(), refusal: line }));
    for (const line of [
      "ExampleDB: Cannot generate table DDL.",
      "--ExampleDB: Cannot generate table DDL.",
      "-- ",
      "-- ExampleDB.\nDROP TABLE t;",
      "-- ExampleDB.\r",
      "-- ExampleDB.\u2028DROP TABLE t;",
      "-- ExampleDB.\u2029",
      "-- ExampleDB.\u0085",
      "-- ExampleDB.\u000b",
      "-- ExampleDB. \u202eLBT PORD",
      "-- ExampleDB. \u2066isolated\u2069",
      `-- ${"a".repeat(1022)}`,
    ]) {
      expect(refusalsFor(refusing(line))).toEqual([refusal("no-variant", MIGRATION_DDL)]);
    }
    expect(refusalsFor(refusing("-- ExampleDB: Cannot generate table DDL. Rows have no columns."))).toEqual([]);
    expect(refusalsFor(refusing(`-- ${"a".repeat(1021)}`))).toEqual([]);
  });

  test("a transaction wrapper statement that is not words ending in one semicolon is one no-variant refusal at the segment", () => {
    const wrapping = (wrapper: unknown) => manifest((m) => (migrationDdlOf(m).transactionWrapper = wrapper));
    for (const begin of [
      "BEGIN",
      "BEGIN; DROP TABLE t;",
      "BEGIN;\n",
      "BEGIN;;",
      " BEGIN;",
      "BEGIN  TRANSACTION;",
      "BEGIN ;",
      `${"A".repeat(64)};`,
    ]) {
      expect(refusalsFor(wrapping({ begin, commit: "COMMIT;" }))).toEqual([refusal("no-variant", MIGRATION_DDL)]);
    }
    expect(refusalsFor(wrapping({ begin: "BEGIN;", commit: "COMMIT ;" }))).toEqual([
      refusal("no-variant", MIGRATION_DDL),
    ]);
    expect(refusalsFor(wrapping({ begin: "BEGIN;", commit: "COMMIT;", rollback: "ROLLBACK;" }))).toEqual([
      refusal("no-variant", MIGRATION_DDL),
    ]);
    expect(refusalsFor(wrapping({ begin: "BEGIN;" }))).toEqual([refusal("no-variant", MIGRATION_DDL)]);
    expect(refusalsFor(wrapping({ begin: "START TRANSACTION;", commit: "COMMIT WORK;" }))).toEqual([]);
    expect(refusalsFor(wrapping({ begin: `${"A".repeat(63)};`, commit: "COMMIT;" }))).toEqual([]);
    expect(refusalsFor(wrapping(null))).toEqual([]);
  });

  test("a migration DDL member of the other form, a missing one or an unknown one is one no-variant refusal at the segment", () => {
    const segment = (value: Json) => manifest((m) => (m.engines[0].migrationDdl = value));
    const without = (value: Json, member: string) => {
      const rest = { ...value };
      delete rest[member];
      return rest;
    };
    const refused = refusedMigrationDdl();
    const written = writtenMigrationDdl();
    const changed: Json[] = [
      { ...refused, transactionWrapper: { begin: "BEGIN;", commit: "COMMIT;" } },
      { ...refused, columnDef: "columnDef" },
      { ...refused, createTable: written.createTable },
      { ...written, refusal: refused.refusal },
      { ...written, dropTable: "Drop_table" },
      { ...written, dropTable: null },
      { ...written, columnDef: declined("-- ExampleDB: Cannot define a column.") },
      { ...written, tableDdl: "refused" },
      { ...refused, tableDdl: "written" },
      { ...written, tableDdl: "partial" },
      { ...written, bogus: "bogus" },
      ...WRITTEN_MIGRATION_DDL_MEMBERS.map((member) => without(written, member)),
      ...["tableDdl", "refusal"].map((member) => without(refused, member)),
    ];

    for (const value of changed) {
      expect(refusalsFor(segment(value))).toEqual([refusal("no-variant", MIGRATION_DDL)]);
    }
    expect(refusalsFor(segment(written))).toEqual([]);
    expect(refusalsFor(segment(refused))).toEqual([]);
    expect(refusalsFor(segment({ ...written, dropTable: declined("-- ExampleDB: Cannot drop a table.") }))).toEqual([]);
  });

  test("a create table of no listed kind, or with a member of the other kind, is one no-variant refusal at the segment", () => {
    const creating = (createTable: Json | null) => manifest((m) => (migrationDdlOf(m).createTable = createTable));
    for (const createTable of [
      { kind: "partial", primaryKey: "createTablePrimaryKey", foreignKey: "createTableForeignKey" },
      { kind: "refused", createTableRefusal: "createTableRefusal", primaryKey: "createTablePrimaryKey" },
      { kind: "refused", primaryKey: "createTablePrimaryKey" },
      { kind: "written", primaryKey: "createTablePrimaryKey" },
      { kind: "written", primaryKey: "createTablePrimaryKey", foreignKey: "createTableForeignKey", note: "n" },
      { kind: "written", createTableRefusal: "createTableRefusal" },
      { primaryKey: "createTablePrimaryKey", foreignKey: "createTableForeignKey" },
      null,
    ]) {
      expect(refusalsFor(creating(createTable))).toEqual([refusal("no-variant", MIGRATION_DDL)]);
    }
    expect(
      refusalsFor(creating({ kind: "refused", createTableRefusal: declined("-- ExampleDB: Cannot create a table.") })),
    ).toEqual([]);
    expect(
      refusalsFor(
        creating({
          kind: "written",
          primaryKey: "createTablePrimaryKeyStandard",
          foreignKey: "createTableForeignKeyInside",
        }),
      ),
    ).toEqual([]);
  });

  test("a migration slot that is a declined change is admitted at every slot but columnDef", () => {
    const writtenDeclines = manifest((m) =>
      Object.assign(migrationDdlOf(m), {
        createTable: {
          kind: "written",
          primaryKey: declined("-- ExampleDB: Cannot declare a primary key."),
          foreignKey: declined("-- ExampleDB: Cannot declare a foreign key."),
        },
        createIndex: declined("-- ExampleDB: Cannot create an index."),
        dropIndex: declined("-- ExampleDB: Cannot drop an index."),
        addForeignKey: declined("-- ExampleDB: Cannot add a foreign key on {column}."),
        dropForeignKey: declined("-- ExampleDB: Cannot drop a foreign key."),
        addColumn: declined("-- ExampleDB: Cannot add a column."),
        dropColumn: declined('-- ExampleDB: Cannot drop column "{name}"; {name} stays.'),
        modifyColumn: declined('-- ExampleDB: Cannot alter column "{name}".'),
        dropTable: declined("-- ExampleDB: Cannot drop a table."),
      }),
    );
    const refusedDeclines = manifest((m) =>
      Object.assign(migrationDdlOf(m), {
        createTable: { kind: "refused", createTableRefusal: declined("-- ExampleDB: Cannot create a table.") },
        createIndex: declined("-- ExampleDB: Cannot create an index."),
        dropIndex: declined("-- ExampleDB: Cannot drop an index."),
        addForeignKey: declined("-- ExampleDB: Cannot add a foreign key."),
        dropForeignKey: declined("-- ExampleDB: Cannot drop a foreign key."),
        addColumn: declined("-- ExampleDB: Cannot add a column."),
        dropColumn: declined("-- ExampleDB: Cannot drop a column."),
        modifyColumn: declined("-- ExampleDB: Cannot alter a column."),
        dropTable: declined("-- ExampleDB: Cannot drop a table."),
      }),
    );
    const mixed = manifest((m) =>
      Object.assign(migrationDdlOf(m), {
        transactionWrapper: null,
        createTable: {
          kind: "written",
          primaryKey: "createTablePrimaryKeyStandard",
          foreignKey: "createTableForeignKeyInside",
        },
        addForeignKey: declined("-- ExampleDB: Cannot add a foreign key on {column}. Recreate the table."),
        dropForeignKey: declined("-- ExampleDB: Cannot drop a foreign key directly. Requires table recreation."),
        modifyColumn: declined('-- ExampleDB: Cannot alter column "{name}". Recreate the table.'),
      }),
    );
    const longest = manifest((m) => (migrationDdlOf(m).dropTable = declined(`-- ${"a".repeat(1021)}`)));

    for (const admitted of [writtenDeclines, refusedDeclines, mixed, longest]) {
      expect(refusalsFor(admitted)).toEqual([]);
      expect(validator.validateEngine(admitted.engines[0]).admitted).toBe(true);
    }
    // The legacy shape, every slot named by its own name, is still a form the schema admits for a declaration.
    const legacy = manifest((m) => (m.engines[0].migrationDdl = ownNamedMigrationDdl()));
    expect(validator.validateEngine(legacy.engines[0]).admitted).toBe(true);
  });

  test("a declined change that is not one comment line with braces only in fills is one no-variant refusal at the segment", () => {
    const declining = (value: unknown) => manifest((m) => (migrationDdlOf(m).dropTable = value));
    for (const line of [
      "ExampleDB: Cannot drop a table.",
      "--ExampleDB: Cannot drop a table.",
      "-- ",
      `-- ${"a".repeat(1022)}`,
      "-- ExampleDB.\nDROP TABLE t;",
      "-- ExampleDB.\r",
      "-- ExampleDB.\u2028DROP TABLE t;",
      "-- ExampleDB.\u2029",
      "-- ExampleDB.\u0007",
      "-- ExampleDB.\u0085",
      "-- ExampleDB. \u202eLBT PORD",
      "-- ExampleDB. \u200f",
      "-- ExampleDB { drop",
      "-- ExampleDB } drop",
      "-- ExampleDB {}",
      "-- ExampleDB {Name}",
      "-- ExampleDB {1name}",
      "-- ExampleDB {name",
      `-- ExampleDB {${"a".repeat(33)}}`,
    ]) {
      expect([line, refusalsFor(declining(declined(line)))]).toEqual([line, [refusal("no-variant", MIGRATION_DDL)]]);
    }
    for (const value of [{}, { decline: "-- ExampleDB.", note: "n" }, { line: "-- ExampleDB." }, { decline: null }]) {
      expect(refusalsFor(declining(value))).toEqual([refusal("no-variant", MIGRATION_DDL)]);
    }
    // columnDef writes a fragment of the column list, never a line of its own, so it takes no declined change.
    expect(
      refusalsFor(manifest((m) => (migrationDdlOf(m).columnDef = declined("-- ExampleDB: Cannot define a column.")))),
    ).toEqual([refusal("no-variant", MIGRATION_DDL)]);
    expect(refusalsFor(declining(declined(`-- ExampleDB {${"a".repeat(32)}}`)))).toEqual([
      refusal("migration-decline-fill-unknown", `${MIGRATION_DDL}/dropTable`),
    ]);
  });

  test("a migration slot names a shared form or states a decline, and any other name is refused at its slot", () => {
    const own = `acme${randomUUID().replaceAll("-", "")}`;
    const naming = manifest((m) =>
      Object.assign(migrationDdlOf(m), {
        createTable: {
          kind: "written",
          primaryKey: "createTablePrimaryKeyStandard",
          foreignKey: "addForeignKeyStandard",
        },
        // A column or drop slot a package may name its own function at admits its own names.
        columnDef: "columnDef",
        addColumn: own,
        dropTable: "toString",
      }),
    );
    expect(refusalsFor(naming)).toEqual([
      refusal("value-not-allowed", `${MIGRATION_DDL}/createTable/foreignKey`),
      refusal("value-not-allowed", `${MIGRATION_DDL}/dropTable`),
    ]);
    // A refused CREATE TABLE lists no shared function, so its slot admits only a declined change.
    const refusalNamed = manifest(
      (m) => (migrationDdlOf(m).createTable = { kind: "refused", createTableRefusal: "createTableRefusal" }),
    );
    expect(refusalsFor(refusalNamed)).toEqual([
      refusal("value-not-allowed", `${MIGRATION_DDL}/createTable/createTableRefusal`),
    ]);
    // Every slot named by its own name: one refusal per slot a package may not name its own function at.
    const ownNamed = manifest((m) => (m.engines[0].migrationDdl = ownNamedMigrationDdl()));
    expect(refusalsFor(ownNamed)).toEqual(
      ["addForeignKey", "createIndex", "createTable/foreignKey", "createTable/primaryKey", "dropTable"].map((slot) =>
        refusal("value-not-allowed", `${MIGRATION_DDL}/${slot}`),
      ),
    );
    expect(refusalsFor(manifest())).toEqual([]);
  });

  test("a package's own SQL writing or migration function named like a shared function of another slot is refused at its slot", () => {
    const own = `acme${randomUUID().replaceAll("-", "")}`;
    const colliding = manifest((m) => {
      Object.assign(migrationDdlOf(m), {
        columnDef: "dropColumnStandard",
        dropIndex: "dropForeignKeyBare",
        modifyColumn: "createTablePrimaryKeyStandard",
        dropColumn: own,
      });
      Object.assign(sqlWritingOf(m).export, { typedLiteral: "literalStandard", declareFromSample: own });
      sqlWritingOf(m).inlineEdit.boundEdit = "placeholderDollar";
      sqlWritingOf(m).export.createTableKey = { note: "-- One key.\n", clause: "binaryZeroX" };
    });
    expect(refusalsFor(colliding)).toEqual([
      refusal("function-name-shared", `${MIGRATION_DDL}/columnDef`),
      refusal("function-name-shared", `${MIGRATION_DDL}/dropIndex`),
      refusal("function-name-shared", `${MIGRATION_DDL}/modifyColumn`),
      refusal("function-name-shared", `${SQL_WRITING}/export/createTableKey/clause`),
      refusal("function-name-shared", `${SQL_WRITING}/export/typedLiteral`),
      refusal("function-name-shared", `${SQL_WRITING}/inlineEdit/boundEdit`),
    ]);
    expect(refusalSentence(refusal("function-name-shared", `${MIGRATION_DDL}/columnDef`))).toBe(
      `The function name at ${MIGRATION_DDL}/columnDef is a shared function of another slot, so Studio could not tell the package's own function from it: name the package's function apart from every shared name.`,
    );
    // A declared engine's own names are not a package's: the rule is the manifest's.
    expect(validator.validateEngine(colliding.engines[0]).admitted).toBe(true);
  });

  test("the shared migration DDL vocabulary names the bare drops at their slots", () => {
    const bare = manifest((m) =>
      Object.assign(migrationDdlOf(m), {
        dropIndex: "dropIndexBare",
        dropForeignKey: "dropForeignKeyBare",
        dropTable: "dropTableBare",
      }),
    );
    expect(refusalsFor(bare)).toEqual([]);
    // Each bare form is a name at its own slot only.
    const elsewhere = manifest((m) =>
      Object.assign(migrationDdlOf(m), {
        dropIndex: "dropTableBare",
        dropForeignKey: "dropIndexBare",
        dropTable: "dropForeignKeyBare",
      }),
    );
    expect(refusalsFor(elsewhere)).toEqual([
      refusal("function-name-shared", `${MIGRATION_DDL}/dropForeignKey`),
      refusal("function-name-shared", `${MIGRATION_DDL}/dropIndex`),
      refusal("value-not-allowed", `${MIGRATION_DDL}/dropTable`),
    ]);
  });

  test("a declared engine may name its own migration function, which only a package's manifest is refused", () => {
    const ownNamed = manifest((m) => (m.engines[0].migrationDdl = ownNamedMigrationDdl()));
    const refusalNamed = manifest(
      (m) => (migrationDdlOf(m).createTable = { kind: "refused", createTableRefusal: "createTableRefusal" }),
    );
    expect(validator.validateEngine(ownNamed.engines[0]).admitted).toBe(true);
    expect(validator.validateEngine(refusalNamed.engines[0]).admitted).toBe(true);
    expect(refusalsFor(ownNamed)).not.toEqual([]);
    expect(refusalsFor(refusalNamed)).not.toEqual([]);
  });

  test("a declined change naming a fill its slot does not take is refused at the slot", () => {
    const filling = manifest((m) =>
      Object.assign(migrationDdlOf(m), {
        createTable: {
          kind: "written",
          primaryKey: declined("-- ExampleDB: Cannot declare a key on {column}."),
          foreignKey: "createTableForeignKeyStandard",
        },
        addForeignKey: declined("-- ExampleDB: Cannot add a foreign key on {name}."),
        dropColumn: declined("-- ExampleDB: Cannot drop {column}, {name} stays."),
        modifyColumn: declined("-- ExampleDB: Cannot alter {name}; {name} stays."),
      }),
    );
    expect(refusalsFor(filling)).toEqual([
      refusal("migration-decline-fill-unknown", `${MIGRATION_DDL}/addForeignKey`),
      refusal("migration-decline-fill-unknown", `${MIGRATION_DDL}/createTable/primaryKey`),
      refusal("migration-decline-fill-unknown", `${MIGRATION_DDL}/dropColumn`),
    ]);
    expect(validator.validateEngine(filling.engines[0])).toEqual({
      admitted: false,
      refusals: [
        refusal("migration-decline-fill-unknown", "/migrationDdl/addForeignKey"),
        refusal("migration-decline-fill-unknown", "/migrationDdl/createTable/primaryKey"),
        refusal("migration-decline-fill-unknown", "/migrationDdl/dropColumn"),
      ],
    });
    const refusedCreate = manifest(
      (m) =>
        (migrationDdlOf(m).createTable = {
          kind: "refused",
          createTableRefusal: declined("-- ExampleDB: Cannot create {name}."),
        }),
    );
    expect(refusalsFor(refusedCreate)).toEqual([
      refusal("migration-decline-fill-unknown", `${MIGRATION_DDL}/createTable/createTableRefusal`),
    ]);
    // A refused CREATE TABLE's line may name the table, which no other slot fills.
    const namingTable = manifest(
      (m) =>
        (migrationDdlOf(m).createTable = {
          kind: "refused",
          createTableRefusal: declined("-- ExampleDB: Cannot create {table}."),
        }),
    );
    expect(refusalsFor(namingTable)).toEqual([]);
    expect(refusalsFor(manifest((m) => (migrationDdlOf(m).dropIndex = declined("-- ExampleDB: {table}."))))).toEqual([
      refusal("migration-decline-fill-unknown", `${MIGRATION_DDL}/dropIndex`),
    ]);
  });

  test("a written migration DDL beside no SQL writing is refused at the segment", () => {
    const written = manifest((m) => delete m.engines[0].sqlWriting);
    const refused = manifest((m) => {
      delete m.engines[0].sqlWriting;
      m.engines[0].migrationDdl = refusedMigrationDdl();
    });
    expect(refusalsFor(written)).toEqual([refusal("migration-ddl-without-sql-writing", MIGRATION_DDL)]);
    expect(validator.validateEngine(written.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("migration-ddl-without-sql-writing", "/migrationDdl")],
    });
    expect(refusalsFor(refused)).toEqual([]);
    expect(validator.validateEngine(refused.engines[0]).admitted).toBe(true);
  });

  test("a DDL type or a bare spelling that is more than one type at the top level fits no form of the SQL writing", () => {
    const ddl = (spelling: string) => manifest((m) => (sqlWritingOf(m).export.ddlTypes.text = spelling));
    const bare = (spelling: string) =>
      manifest((m) => (sqlWritingOf(m).export.bareSpelling = [{ name: "bit", spelling }]));
    for (const spelling of [
      "INT, x INT",
      "NUMBER(19), y INT",
      "INT)",
      "(INT)",
      "INT(",
      "INT()",
      "INT(1)(2)",
      "INT(1, )",
      "INT  X",
      "INT ",
      "INT,",
      "Array(Nullable(String))",
    ]) {
      expect(refusalsFor(ddl(spelling))).toEqual([refusal("no-variant", SQL_WRITING)]);
      expect(refusalsFor(bare(spelling))).toEqual([refusal("no-variant", SQL_WRITING)]);
    }
    for (const spelling of [
      "DECIMAL(38, 9)",
      "DECIMAL(38,9)",
      "TIMESTAMP(6) WITH TIME ZONE",
      "Map(String, String)",
      "CHARACTER VARYING(255)",
      "NVARCHAR(MAX)",
      "bit varying",
    ]) {
      expect(refusalsFor(ddl(spelling))).toEqual([]);
      expect(refusalsFor(bare(spelling))).toEqual([]);
    }
    expect(refusalsFor(ddl(`T${"A".repeat(64)}`))).toEqual([refusal("no-variant", SQL_WRITING)]);
  });

  test("an engine declaration may leave out sqlText, sqlWriting and migrationDdl", () => {
    const members = ["sqlText", "sqlWriting", "migrationDdl"] as const;
    const leaving = (leftOut: readonly string[]) =>
      manifest((m) => {
        for (const member of leftOut) delete m.engines[0][member];
      });
    const all = leaving(members);

    expect(refusalsFor(all)).toEqual([]);
    expect(validator.validateEngine(all.engines[0]).admitted).toBe(true);
    // A written migration DDL quotes its names with the engine's SQL writing, so SQL writing leaves with it.
    for (const leftOut of [["sqlText"], ["migrationDdl"], ["sqlWriting", "migrationDdl"]]) {
      const alone = leaving(leftOut);
      expect(refusalsFor(alone)).toEqual([]);
      expect(validator.validateEngine(alone.engines[0]).admitted).toBe(true);
    }
    expect(refusalsFor(manifest((m) => (m.engines[0].sqlText = false)))).toEqual([refusal("wrong-type", SQL_TEXT)]);
    // The SQL writing is the standard word or the engine's own facts, so a value of neither shape fits no form.
    expect(refusalsFor(manifest((m) => (m.engines[0].sqlWriting = false)))).toEqual([
      refusal("no-variant", SQL_WRITING),
    ]);
    expect(refusalsFor(manifest((m) => (m.engines[0].migrationDdl = false)))).toEqual([
      refusal("no-variant", MIGRATION_DDL),
    ]);
  });

  test("an engine's grants member is optional, and where present it states the register's grant members but for those it may leave out", () => {
    const at = "/engines/0/grants";
    const granting = (change: (grant: Json) => void = () => {}) =>
      manifest((m) => {
        const grant: Json = { grants: structuredClone(EVERY_CLAIM) };
        change(grant);
        m.engines[0].grants = grant;
      });
    const reasoned = granting((grant) => (grant.reasons = { writeReach: randomUUID(), agentExecution: randomUUID() }));
    const unknownClaim = granting((grant) => (grant.grants.writesEverything = true));
    const missingClaim = granting((grant) => delete grant.grants.readsSqlText);
    const unknownReason = granting((grant) => (grant.reasons = { writesEverything: randomUUID() }));
    const noClaims = manifest((m) => (m.engines[0].grants = { reasons: {} }));
    const marker = randomUUID();
    const outsideEnum = granting((grant) => {
      grant.grants.writeReach = "everywhere";
      grant.reasons = { writeReach: marker };
    });
    const engineOf = (m: Json): Json => m.engines[0];
    const leftOut: readonly string[] = GRANT_MEMBERS_LEFT_OUT;
    const kept = Object.keys(EVERY_CLAIM).filter((member) => !leftOut.includes(member));
    const keptAlone = granting((grant) => {
      for (const member of leftOut) delete grant.grants[member];
    });

    expect("grants" in engineOf(manifest())).toBe(false);
    expect(refusalsFor(manifest())).toEqual([]);
    expect(refusalsFor(granting())).toEqual([]);
    expect(validator.validateEngine(engineOf(granting())).admitted).toBe(true);
    expect(refusalsFor(reasoned)).toEqual([]);
    expect(refusalsFor(unknownClaim)).toEqual([refusal("unknown-key", `${at}/grants`, "writesEverything")]);
    expect(refusalsFor(missingClaim)).toEqual([refusal("missing-key", `${at}/grants`, "readsSqlText")]);
    expect(refusalsFor(unknownReason)).toEqual([refusal("unknown-key", `${at}/reasons`, "writesEverything")]);
    expect(refusalsFor(noClaims)).toEqual([refusal("missing-key", at, "grants")]);
    expect(refusalsFor(outsideEnum)).toEqual([refusal("value-not-allowed", `${at}/grants/writeReach`)]);
    // A grant of the fourteen members it may not leave out alone is admitted, and each of them left out is missing.
    expect(kept).toHaveLength(14);
    expect(refusalsFor(keptAlone)).toEqual([]);
    expect(
      kept.map((member) => [
        member,
        refusalsFor(
          granting((grant) => {
            for (const absent of [...leftOut, member]) delete grant.grants[absent];
          }),
        ),
      ]),
    ).toEqual(kept.map((member) => [member, [refusal("missing-key", `${at}/grants`, member)]]));
    const text = JSON.stringify([unknownClaim, missingClaim, unknownReason, noClaims, outsideEnum].map(refusalsFor));
    expect(text).not.toContain("everywhere");
    expect(text).not.toContain(marker);
  });

  test("an engine's presentation is optional, its icon takes only the closed shape form, and its colour only an identity token", () => {
    const at = "/engines/0/presentation";
    const presenting = (change: (presentation: Json) => void = () => {}) =>
      manifest((m) => {
        const presentation: Json = {
          labels: presentationLabels(),
          icon: {
            shapes: [
              { circle: { cx: 8.5, cy: 4, r: 2 } },
              { ellipse: { cx: 9, cy: 12, rx: 5, ry: 2 } },
              { rect: { x: 17.5, y: 3, width: 4, height: 5.5, rx: 1 } },
              { path: { d: "M6 13.5a4.5 4.5 0 0 1 4.5 4.5", fill: "none" } },
              { polyline: { points: "14 2 14 8 20 8" } },
              { circle: { cx: 13.5, cy: 17, r: 1.6, fill: "currentColor" } },
            ],
          },
          color: "hue-green",
        };
        change(presentation);
        m.engines[0].presentation = presentation;
      });
    const shape = (index: number, value: Json) => presenting((p) => (p.icon.shapes[index] = value));
    const engineOf = (m: Json): Json => m.engines[0];

    expect("presentation" in engineOf(manifest())).toBe(false);
    expect(refusalsFor(manifest())).toEqual([]);
    expect(refusalsFor(presenting())).toEqual([]);
    expect(validator.validateEngine(engineOf(presenting())).admitted).toBe(true);
    expect(refusalsFor(manifest((m) => (m.engines[0].presentation = {})))).toEqual([]);
    expect(refusalsFor(presenting((p) => delete p.labels))).toEqual([]);
    expect(refusalsFor(presenting((p) => (p.extra = true)))).toEqual([refusal("unknown-key", at, "extra")]);

    const shapes = `${at}/icon/shapes`;
    expect(refusalsFor(shape(0, { star: { cx: 1, cy: 1, r: 1 } }))).toEqual([refusal("no-variant", `${shapes}/0`)]);
    expect(refusalsFor(shape(0, { circle: { cx: 1, cy: 1, r: 1, onLoad: "x" } }))).toEqual([
      refusal("no-variant", `${shapes}/0`),
    ]);
    expect(refusalsFor(shape(1, { circle: { cx: 1, cy: 1, r: 1 }, path: { d: "M0 0" } }))).toEqual([
      refusal("no-variant", `${shapes}/1`),
    ]);
    expect(refusalsFor(shape(3, { path: { d: "M0 0<script>" } }))).toEqual([refusal("no-variant", `${shapes}/3`)]);
    expect(refusalsFor(shape(3, { path: { d: "M1e2 0" } }))).toEqual([refusal("no-variant", `${shapes}/3`)]);
    expect(refusalsFor(shape(3, { path: { d: "L1 1" } }))).toEqual([refusal("no-variant", `${shapes}/3`)]);
    expect(refusalsFor(shape(3, { path: { d: `M${"1".repeat(512)}` } }))).toEqual([
      refusal("no-variant", `${shapes}/3`),
    ]);
    expect(refusalsFor(shape(4, { polyline: { points: "1 1 x" } }))).toEqual([refusal("no-variant", `${shapes}/4`)]);
    expect(refusalsFor(shape(0, { circle: { cx: 25, cy: 1, r: 1 } }))).toEqual([refusal("no-variant", `${shapes}/0`)]);
    expect(refusalsFor(shape(0, { circle: { cx: -1, cy: 1, r: 1 } }))).toEqual([refusal("no-variant", `${shapes}/0`)]);
    expect(refusalsFor(shape(0, { circle: { cx: 1, cy: 1, r: 1, fill: "red" } }))).toEqual([
      refusal("no-variant", `${shapes}/0`),
    ]);
    expect(refusalsFor(shape(0, { circle: { cx: 1, cy: 1, r: 1, stroke: "red" } }))).toEqual([
      refusal("no-variant", `${shapes}/0`),
    ]);
    expect(
      refusalsFor(presenting((p) => (p.icon.shapes = Array.from({ length: 25 }, () => p.icon.shapes[0])))),
    ).toEqual([refusal("too-many", shapes)]);
    expect(refusalsFor(presenting((p) => (p.icon.shapes = [])))).toEqual([refusal("too-few", shapes)]);
    expect(refusalsFor(presenting((p) => (p.icon.markup = "<svg/>")))).toEqual([
      refusal("unknown-key", `${at}/icon`, "markup"),
    ]);

    expect(refusalsFor(presenting((p) => (p.color = "hue-olive-alt")))).toEqual([
      refusal("value-not-allowed", `${at}/color`),
    ]);
    expect(refusalsFor(presenting((p) => (p.color = "text-hue-green")))).toEqual([
      refusal("value-not-allowed", `${at}/color`),
    ]);
    expect(refusalsFor(presenting((p) => (p.color = "hue-pink-alt")))).toEqual([]);
    expect(refusalsFor(presenting((p) => (p.color = "hue-olive")))).toEqual([]);
  });

  test("a shape may state that it is not stroked, only where it is filled", () => {
    const shapes = "/engines/0/presentation/icon/shapes";
    const SHAPES: readonly [string, Json][] = [
      ["circle", { cx: 8.5, cy: 4, r: 2 }],
      ["ellipse", { cx: 9, cy: 12, rx: 5, ry: 2 }],
      ["rect", { x: 17.5, y: 3, width: 4, height: 5.5 }],
      ["path", { d: "M6 13.5a4.5 4.5 0 0 1 4.5 4.5" }],
      ["polyline", { points: "14 2 14 8 20 8" }],
    ];
    const drawing = (members: Json) =>
      manifest((m) => {
        m.engines[0].presentation = {
          icon: { shapes: SHAPES.map(([kind, shape]) => ({ [kind]: { ...shape, ...members } })) },
        };
      });

    expect(refusalsFor(drawing({ fill: "currentColor", stroke: "none" }))).toEqual([]);
    expect(validator.validateEngine(drawing({ fill: "currentColor", stroke: "none" }).engines[0]).admitted).toBe(true);
    // Unfilled, by default or by its own fill, a shape that is not stroked would draw nothing.
    for (const members of [{ stroke: "none" }, { fill: "none", stroke: "none" }]) {
      expect(refusalsFor(drawing(members))).toEqual(
        SHAPES.map(([kind], index) => refusal("icon-stroke-unfilled", `${shapes}/${index}/${kind}/stroke`)),
      );
    }
    expect(refusalSentence(refusal("icon-stroke-unfilled", `${shapes}/0/circle/stroke`))).toBe(
      `The icon shape at ${shapes}/0/circle/stroke states that it is not stroked but is not filled, with the mark's colour or a fixed colour, so it would draw nothing.`,
    );
    // The one value is none: any other text is no form of the shape.
    for (const stroke of ["currentColor", "red", "", "url(#acme)"]) {
      expect(refusalsFor(drawing({ fill: "currentColor", stroke }))).toEqual(
        SHAPES.map((_, index) => refusal("no-variant", `${shapes}/${index}`)),
      );
    }
  });

  test("a fill that is neither none, currentColor nor an upper-case hex colour is refused", () => {
    const shapes = "/engines/0/presentation/icon/shapes";
    const filled = (fill: string) =>
      manifest((m) => {
        m.engines[0].presentation = { icon: { shapes: [{ circle: { cx: 8.5, cy: 4, r: 2, fill } }] } };
      });

    for (const fill of ["none", "currentColor", "#0175F6", "#000000", "#FFFFFF"]) {
      expect([fill, refusalsFor(filled(fill))]).toEqual([fill, []]);
    }
    // A colour is written as six upper-case hex digits after a hash, the one spelling Studio draws as stated.
    for (const fill of ["red", "#0175f6", "#FFF", "#0175F60", "#0175F6 ", "rgb(1,117,246)", "url(#acme)", ""]) {
      expect([fill, refusalsFor(filled(fill))]).toEqual([fill, [refusal("no-variant", `${shapes}/0`)]]);
    }
  });

  test("an unstroked shape with a fixed colour is admitted", () => {
    const SHAPES: readonly [string, Json][] = [
      ["circle", { cx: 8.5, cy: 4, r: 2 }],
      ["ellipse", { cx: 9, cy: 12, rx: 5, ry: 2 }],
      ["rect", { x: 17.5, y: 3, width: 4, height: 5.5 }],
      ["path", { d: "M6 13.5a4.5 4.5 0 0 1 4.5 4.5" }],
      ["polyline", { points: "14 2 14 8 20 8" }],
    ];
    const coloured = manifest((m) => {
      m.engines[0].presentation = {
        icon: { shapes: SHAPES.map(([kind, shape]) => ({ [kind]: { ...shape, fill: "#0175F6", stroke: "none" } })) },
      };
    });

    expect(refusalsFor(coloured)).toEqual([]);
    expect(validator.validateEngine(coloured.engines[0]).admitted).toBe(true);
  });

  test("a presentation's labels are bounded display text: every required label, each within its bound, with no control or direction character", () => {
    const at = "/engines/0/presentation/labels";
    const labelled = (change: (labels: Json) => void) =>
      manifest((m) => {
        const labels = presentationLabels();
        change(labels);
        m.engines[0].presentation = { labels };
      });
    const bounds: Readonly<Record<string, number>> = {
      entityName: 32,
      selectAction: 48,
      searchPlaceholder: 80,
      analyzeGlobalTitle: 96,
      analyzeGlobalDesc: 512,
      reindexGlobalLabel: 48,
      reindexGlobalTitle: 96,
      tableStatsCaption: 512,
    };

    expect(
      refusalsFor(
        labelled((labels) =>
          Object.assign(labels, {
            vacuumActionOperation: "optimize",
            reindexGlobalLabel: "Reindex",
            reindexGlobalTitle: "Rebuild",
            reindexGlobalDesc: "Rebuilds every index.",
            slowQueriesEmptyState: "No slow queries.",
            sessionsEmptyState: "No sessions.",
            tableStatsCaption: "Counts are estimates.",
          }),
        ),
      ),
    ).toEqual([]);
    for (const [member, bound] of Object.entries(bounds)) {
      expect(refusalsFor(labelled((labels) => (labels[member] = "a".repeat(bound))))).toEqual([]);
      expect(refusalsFor(labelled((labels) => (labels[member] = "a".repeat(bound + 1))))).toEqual([
        refusal("out-of-range", `${at}/${member}`),
      ]);
    }
    expect(refusalsFor(labelled((labels) => (labels.entityName = "")))).toEqual([
      refusal("out-of-range", `${at}/entityName`),
    ]);
    for (const character of ["\n", "\u2028", "\u202E", "\u200F"]) {
      expect(refusalsFor(labelled((labels) => (labels.entityName = `Top${character}ic`)))).toEqual([
        refusal("pattern-mismatch", `${at}/entityName`),
      ]);
    }
    expect(refusalsFor(labelled((labels) => delete labels.rowName))).toEqual([refusal("missing-key", at, "rowName")]);
    expect(refusalsFor(labelled((labels) => (labels.statementLanguage = randomUUID())))).toEqual([
      refusal("unknown-key", at, "statementLanguage"),
    ]);
    expect(refusalsFor(labelled((labels) => (labels.vacuumActionOperation = "compact")))).toEqual([
      refusal("value-not-allowed", `${at}/vacuumActionOperation`),
    ]);
  });

  test("an engine's cautions are optional, and each slot is a declared count value", () => {
    const at = "/engines/0/cautions";
    const marker = `m${randomUUID().replaceAll("-", "")}`;
    const counted = () => ({
      id: "quiet-plant",
      sentence: `The broker sent nothing for {seconds} seconds (${marker}).`,
      sentenceOne: `The broker sent nothing for {seconds} second (${marker}).`,
      values: [{ name: "seconds", kind: "count" }],
    });
    const fixed = () => ({ id: "empty-map", sentence: `No register map is declared (${marker}).` });
    const cautioned = (change: (cautions: Json[]) => void = () => {}) =>
      manifest((m) => {
        const cautions: Json[] = [counted(), fixed()];
        change(cautions);
        m.engines[0].cautions = cautions;
      });
    const engineOf = (m: Json): Json => m.engines[0];

    expect("cautions" in engineOf(manifest())).toBe(false);
    expect(refusalsFor(cautioned())).toEqual([]);
    expect(validator.validateEngine(engineOf(cautioned())).admitted).toBe(true);
    // Two slots of two values, a slot written twice, and a sentence of exactly 600 code units are admitted.
    expect(
      refusalsFor(
        cautioned((c) => {
          c[1] = {
            id: "dropped",
            sentence: "{dropped} of {total} entries were dropped; {dropped} is the count.",
            values: [
              { name: "dropped", kind: "count" },
              { name: "total", kind: "count" },
            ],
          };
        }),
      ),
    ).toEqual([]);
    expect(refusalsFor(cautioned((c) => (c[1].sentence = "a".repeat(600))))).toEqual([]);

    // The schema's own rules.
    // An empty list is what leaving the cautions out already means.
    expect(refusalsFor(manifest((m) => (m.engines[0].cautions = [])))).toEqual([refusal("default-stated", at)]);
    expect(
      refusalsFor(
        cautioned((c) => c.splice(0, 2, ...Array.from({ length: 17 }, (_, i) => ({ ...fixed(), id: `c${i}` })))),
      ),
    ).toEqual([refusal("too-many", at)]);
    expect(refusalsFor(cautioned((c) => (c[0].id = "Quiet_plant")))).toEqual([
      refusal("pattern-mismatch", `${at}/0/id`),
    ]);
    expect(refusalsFor(cautioned((c) => (c[1].sentence = "a".repeat(601))))).toEqual([
      refusal("out-of-range", `${at}/1/sentence`),
    ]);
    expect(refusalsFor(cautioned((c) => (c[1].sentence = "")))).toEqual([refusal("out-of-range", `${at}/1/sentence`)]);
    for (const sentence of ["A lone { brace.", "A lone } brace.", "A {Seconds} slot.", "A { seconds } slot.", "{}"]) {
      expect(refusalsFor(cautioned((c) => (c[1].sentence = sentence)))).toEqual([
        refusal("pattern-mismatch", `${at}/1/sentence`),
      ]);
    }
    for (const character of ["\n", "\u0085", "\u2028", "\u202E", "\u200F", "\u2066"]) {
      expect(refusalsFor(cautioned((c) => (c[1].sentence = `Quiet${character}plant.`)))).toEqual([
        refusal("pattern-mismatch", `${at}/1/sentence`),
      ]);
    }
    expect(refusalsFor(cautioned((c) => (c[0].sentenceOne = "One {seconds\n}.")))).toEqual([
      refusal("pattern-mismatch", `${at}/0/sentenceOne`),
    ]);
    expect(refusalsFor(cautioned((c) => (c[0].extra = marker)))).toEqual([refusal("unknown-key", `${at}/0`, "extra")]);
    expect(refusalsFor(cautioned((c) => delete c[0].sentence))).toEqual([
      refusal("missing-key", `${at}/0`, "sentence"),
    ]);
    expect(refusalsFor(cautioned((c) => (c[0].values = [])))).toEqual([refusal("default-stated", `${at}/0/values`)]);
    expect(
      refusalsFor(
        cautioned((c) => {
          c[1].values = ["a", "b", "c", "d", "e"].map((name) => ({ name, kind: "count" }));
          c[1].sentence = "{a}{b}{c}{d}{e}";
        }),
      ),
    ).toEqual([refusal("too-many", `${at}/1/values`)]);
    expect(refusalsFor(cautioned((c) => (c[0].values[0].kind = "text")))).toEqual([
      refusal("value-not-allowed", `${at}/0/values/0/kind`),
    ]);
    expect(refusalsFor(cautioned((c) => (c[0].values[0].name = "Seconds")))).toEqual([
      refusal("pattern-mismatch", `${at}/0/values/0/name`),
    ]);
    expect(refusalsFor(cautioned((c) => (c[0].values[0].unit = "s")))).toEqual([
      refusal("unknown-key", `${at}/0/values/0`, "unit"),
    ]);

    // The rules the schema cannot state, each at its pointer.
    expect(refusalsFor(cautioned((c) => (c[1].id = "quiet-plant")))).toEqual([
      refusal("caution-id-duplicate", `${at}/1/id`),
    ]);
    expect(refusalsFor(cautioned((c) => (c[1].sentence = "Nothing for {minutes} minutes.")))).toEqual([
      refusal("caution-slot-undeclared", `${at}/1/sentence`),
    ]);
    expect(refusalsFor(cautioned((c) => (c[0].sentenceOne = "Nothing for {seconds} {unit}.")))).toEqual([
      refusal("caution-slot-undeclared", `${at}/0/sentenceOne`),
    ]);
    expect(refusalsFor(cautioned((c) => (c[0].sentence = "The broker sent nothing.")))).toEqual([
      refusal("caution-value-unslotted", `${at}/0/values/0`),
    ]);
    expect(refusalsFor(cautioned((c) => (c[0].sentenceOne = "The broker sent nothing for one second.")))).toEqual([
      refusal("caution-sentence-one-unslotted", `${at}/0/sentenceOne`),
    ]);
    expect(
      refusalsFor(
        cautioned((c) => {
          c[1].sentence = "{a} and {a}.";
          c[1].values = [
            { name: "a", kind: "count" },
            { name: "a", kind: "count" },
          ];
        }),
      ),
    ).toEqual([refusal("caution-value-duplicate", `${at}/1/values/1/name`)]);
    expect(refusalsFor(cautioned((c) => (c[1].sentenceOne = "No register map.")))).toEqual([
      refusal("caution-sentence-one-unread", `${at}/1/sentenceOne`),
    ]);
    expect(
      refusalsFor(
        cautioned((c) => {
          c[0].sentence = "{seconds} and {more}.";
          c[0].values.push({ name: "more", kind: "count" });
        }),
      ),
    ).toEqual([refusal("caution-sentence-one-unread", `${at}/0/sentenceOne`)]);

    // No refusal carries the sentence or the id.
    const refused = refusalsFor(
      cautioned((c) => {
        c[1].id = "quiet-plant";
        c[1].sentence = `{${marker.slice(0, 20)}} ${marker}`;
      }),
    );
    expect(refused.map((item) => (item as SchemaRefusal).rule)).toEqual([
      "caution-id-duplicate",
      "caution-slot-undeclared",
    ]);
    for (const item of refused) {
      expect(JSON.stringify(item)).not.toContain(marker.slice(0, 20));
      expect(refusalSentence(item)).not.toContain(marker.slice(0, 20));
      expect(refusalSentence(item)).not.toContain("quiet-plant");
    }
    expect(refusalSentence(refusal("caution-id-duplicate", `${at}/1/id`))).toBe(
      "The caution id at /engines/0/cautions/1/id repeats the id of an earlier caution of the engine.",
    );
    expect(refusalSentence(refusal("caution-value-duplicate", `${at}/1/values/1/name`))).toBe(
      "The caution value name at /engines/0/cautions/1/values/1/name repeats the name of an earlier value of its caution.",
    );
    expect(refusalSentence(refusal("caution-slot-undeclared", `${at}/1/sentence`))).toBe(
      "The caution sentence at /engines/0/cautions/1/sentence holds a slot that names no value its caution declares.",
    );
    expect(refusalSentence(refusal("caution-value-unslotted", `${at}/0/values/0`))).toBe(
      "The caution value at /engines/0/cautions/0/values/0 has no slot in its caution's sentence, so Studio would never show it.",
    );
    expect(refusalSentence(refusal("caution-sentence-one-unread", `${at}/1/sentenceOne`))).toBe(
      "The one-count sentence at /engines/0/cautions/1/sentenceOne is stated for a caution whose values are not exactly one count, so Studio never shows it.",
    );
    expect(refusalSentence(refusal("caution-sentence-one-unslotted", `${at}/0/sentenceOne`))).toBe(
      "The one-count sentence at /engines/0/cautions/0/sentenceOne has no slot for its caution's one value.",
    );
  });

  test("an editor language with Studio's query language, Monaco language and accent is admitted, and a console language too", () => {
    const consoleLanguage = manifest((m) =>
      Object.assign(languageOf(m), {
        queryLanguage: "json",
        monacoId: "milvus",
        accent: "border-hue-teal/40",
      }),
    );
    const alt = manifest((m) => (languageOf(m).accent = "border-hue-teal-alt/40"));
    const cypher = manifest((m) =>
      Object.assign(languageOf(m), {
        queryLanguage: "cypher",
        monacoId: "graph-cypher",
        accent: "border-hue-violet/40",
      }),
    );

    expect(languageOf(manifest())).toStrictEqual({
      queryLanguage: "sql",
      monacoId: "sql",
      accent: "border-hue-blue/40",
    });
    expect(refusalsFor(manifest())).toEqual([]);
    expect(languageOf(kafkaManifest()).monacoId).toBe("json");
    expect(refusalsFor(kafkaManifest())).toEqual([]);
    expect(refusalsFor(consoleLanguage)).toEqual([]);
    expect(refusalsFor(alt)).toEqual([]);
    expect(refusalsFor(cypher)).toEqual([]);
  });

  test("an accent that is not one border hue class of Studio's palette, or is a status hue, is refused as pattern-mismatch", () => {
    const accenting = (accent: string) => manifest((m) => (languageOf(m).accent = accent));
    for (const accent of [
      "border-hue-amber/40",
      "border-hue-rose-alt/40",
      "border-hue-emerald/40",
      "border-hue-blue/40 bg-red-500",
      "border-hue-blue/50",
      "border-hue-blue-tint/40",
      "text-hue-blue/40",
      "border-hue-Blue/40",
      "border-hue-blue/40\n",
      "border-hue-/40",
      "border-hue-blue-alt-alt/40",
    ]) {
      expect(refusalsFor(accenting(accent))).toEqual([refusal("pattern-mismatch", `${LANGUAGE}/accent`)]);
    }
    expect(refusalsFor(accenting("border-hue-teal-alt/40"))).toEqual([]);
    expect(refusalsFor(accenting(`border-hue-${"a".repeat(18)}/40`))).toEqual([]);
    expect(refusalsFor(accenting(`border-hue-${"a".repeat(19)}/40`))).toEqual([
      refusal("out-of-range", `${LANGUAGE}/accent`),
    ]);
  });

  test("an editor language that states a tab type, a console dialect id or a console flag is refused as unknown-key", () => {
    const tabType = manifest((m) => (languageOf(m).tabType = "sql"));
    const consoleDialect = manifest((m) => (languageOf(m).consoleDialect = "sql"));
    const flag = manifest((m) => (languageOf(m).console = "yes"));

    expect(refusalsFor(tabType)).toEqual([refusal("unknown-key", LANGUAGE, "tabType")]);
    expect(refusalsFor(consoleDialect)).toEqual([refusal("unknown-key", LANGUAGE, "consoleDialect")]);
    // Whether a language is a console is whether it states console data (#3252).
    expect(refusalsFor(flag)).toEqual([refusal("unknown-key", LANGUAGE, "console")]);
  });

  test("an editor language may state its console dialect and routes, within bounds", () => {
    const CONSOLE_DATA = `${LANGUAGE}/consoleData`;
    const ROUTES = `${CONSOLE_DATA}/routes`;
    const text = (...names: string[]) => names.map((name) => ({ name, kind: "text" }));
    const named = (...names: string[]) => names.map((name) => ({ name, kind: "name" }));
    // A route whose params are the names its template writes, left out where it writes none, and which takes no query
    // key unless `rest` states one.
    const route = (method: string, template: string, op: string, rest: Json = {}): Json => {
      const params = [...template.matchAll(/\{([^}]*)\}/g)].map((match) => match[1] ?? "");
      return {
        method,
        template,
        op,
        class: "read",
        ...(params.length === 0 ? {} : { params: named(...params) }),
        body: "none",
        ...rest,
      };
    };
    // A read-only table: one GET method, every route a read with no body, and neither the short form nor body comments.
    const readTable = (): Json => ({
      dialect: {
        methods: ["GET"],
        pathPrefix: "/",
        commentMarkers: ["#"],
        maxTextBytes: 4096,
        maxDepth: 32,
        maxNodes: 4096,
        maxNumericLeaves: 262_144,
        maxScalarLeaves: 32_768,
      },
      routes: [
        route("GET", "probe", "probe", { query: text("deviceType") }),
        route("GET", "{device}/probe", "probe", { query: text("deviceType") }),
        route("GET", "{device}/sample", "sample", { query: text("path", "from", "to", "count", "deviceType") }),
        route("GET", "asset/{assetIds}", "asset"),
      ],
    });
    // A Qdrant-shaped table: two methods, a point id, word kinds with their words, bodies, and body comments.
    const wordTable = (): Json => ({
      dialect: {
        methods: ["GET", "POST"],
        pathPrefix: "/",
        shortForm: true,
        commentMarkers: ["#", "//"],
        bodyComments: true,
        maxTextBytes: 1_048_576,
        maxDepth: 32,
        maxNodes: 4096,
        maxNumericLeaves: 262_144,
        maxScalarLeaves: 32_768,
      },
      routes: [
        route("GET", "", "telemetry"),
        route("POST", "collections/{collection_name}/points/{id}", "retrieve", {
          params: [
            { name: "collection_name", kind: "name" },
            { name: "id", kind: "point-id" },
          ],
          query: [
            { name: "consistency", kind: "positive-int-or-words", words: ["majority", "quorum", "all"] },
            { name: "with", kind: "word-list", words: ["queued", "completed", "idle_segments"] },
            { name: "timeout", kind: "positive-int" },
          ],
          body: "optional",
        }),
        route("POST", "collections/{collection_name}/points/search", "points/search", {
          class: "destructive",
          body: "required",
        }),
      ],
    });
    const stating = (data: Json, change: (data: Json) => void = () => {}) =>
      manifest((m) => {
        change(data);
        Object.assign(languageOf(m), {
          queryLanguage: "json",
          monacoId: "exampleconsole",
          consoleData: data,
        });
      });

    expect(refusalsFor(stating(readTable()))).toEqual([]);
    expect(refusalsFor(stating(wordTable()))).toEqual([]);

    // The schema's bounds, each refused at its own pointer.
    const schemaCases: [(data: Json) => void, SchemaRefusal][] = [
      [(d) => (d.routes[0].class = "admin-only"), refusal("value-not-allowed", `${ROUTES}/0/class`)],
      [
        (d) => (d.routes = Array.from({ length: 65 }, (_, index) => route("GET", `r${index}`, "read"))),
        refusal("too-many", ROUTES),
      ],
      [(d) => (d.routes = []), refusal("too-few", ROUTES)],
      [(d) => Object.assign(d.routes[0], { template: "a//b" }), refusal("pattern-mismatch", `${ROUTES}/0/template`)],
      [(d) => Object.assign(d.routes[0], { template: "{a" }), refusal("pattern-mismatch", `${ROUTES}/0/template`)],
      [(d) => (d.routes[0].method = "FETCH"), refusal("value-not-allowed", `${ROUTES}/0/method`)],
      [(d) => (d.dialect.methods = ["FETCH"]), refusal("value-not-allowed", `${CONSOLE_DATA}/dialect/methods/0`)],
      [(d) => (d.dialect.maxTextBytes = 1_048_577), refusal("out-of-range", `${CONSOLE_DATA}/dialect/maxTextBytes`)],
      [(d) => (d.dialect.maxDepth = 0), refusal("out-of-range", `${CONSOLE_DATA}/dialect/maxDepth`)],
      [(d) => (d.dialect.pathPrefix = "v1"), refusal("pattern-mismatch", `${CONSOLE_DATA}/dialect/pathPrefix`)],
      [
        (d) => (d.dialect.commentMarkers = [";"]),
        refusal("value-not-allowed", `${CONSOLE_DATA}/dialect/commentMarkers/0`),
      ],
      [(d) => (d.dialect.id = "exampleconsole"), refusal("unknown-key", `${CONSOLE_DATA}/dialect`, "id")],
      [(d) => (d.routes[0].op = `a${"b".repeat(64)}`), refusal("pattern-mismatch", `${ROUTES}/0/op`)],
      [
        (d) => Object.assign(d.routes[3], { template: "asset/{__proto__}", params: named("__proto__") }),
        refusal("pattern-mismatch", `${ROUTES}/3/params/0/name`),
      ],
      [(d) => (d.routes[0].schema = {}), refusal("unknown-key", `${ROUTES}/0`, "schema")],
      [(d) => (d.routes[0].query[0].kind = "uint64"), refusal("value-not-allowed", `${ROUTES}/0/query/0/kind`)],
      [(d) => (d.routes[0].body = "maybe"), refusal("value-not-allowed", `${ROUTES}/0/body`)],
    ];
    for (const [change, expected] of schemaCases) {
      expect(refusalsFor(stating(readTable(), change))).toContainEqual(expected);
    }
    expect(refusalsFor(stating(readTable(), (d) => (d.routes[0].class = "admin-only")))).toEqual([
      refusal("value-not-allowed", `${ROUTES}/0/class`),
    ]);

    // The rules the schema cannot state, each at its own pointer.
    const codeCases: [(data: Json) => void, SchemaRefusal[]][] = [
      [(d) => (d.routes[0].method = "POST"), [refusal("console-route-method-undeclared", `${ROUTES}/0/method`)]],
      [(d) => d.routes.push(route("GET", "probe", "again")), [refusal("console-route-duplicate", `${ROUTES}/4`)]],
      [(d) => delete d.routes[1].params, [refusal("console-route-params-mismatch", `${ROUTES}/1/params`)]],
      [(d) => (d.routes[0].params = named("device")), [refusal("console-route-params-mismatch", `${ROUTES}/0/params`)]],
      [
        (d) => Object.assign(d.routes[3], { template: "asset/{a}/{a}", params: named("a") }),
        [refusal("console-route-params-mismatch", `${ROUTES}/3/params`)],
      ],
      [
        (d) => (d.routes[3].params = named("assetIds", "assetIds")),
        [refusal("console-key-duplicate", `${ROUTES}/3/params/1/name`)],
      ],
      [
        (d) => (d.routes[2].query = text("path", "to", "path")),
        [refusal("console-key-duplicate", `${ROUTES}/2/query/2/name`)],
      ],
      [
        (d) => (d.routes[0].query = [{ name: "deviceType", kind: "word-list" }]),
        [refusal("console-query-words", `${ROUTES}/0/query/0`)],
      ],
      [
        (d) => (d.routes[0].query = [{ name: "deviceType", kind: "text", words: ["a"] }]),
        [refusal("console-query-words", `${ROUTES}/0/query/0`)],
      ],
    ];
    for (const [change, expected] of codeCases) {
      expect(refusalsFor(stating(readTable(), change))).toEqual(expected);
    }
    for (const rule of [
      "console-route-method-undeclared",
      "console-route-duplicate",
      "console-route-params-mismatch",
      "console-key-duplicate",
      "console-query-words",
    ] as const) {
      expect(refusalSentence(refusal(rule, `${ROUTES}/0`))).toContain(`${ROUTES}/0`);
    }
  });

  test("a connect budget left out or within 30,000 to 300,000 ms is admitted", () => {
    const budgeting = (budget: unknown) => manifest((m) => (connectionOf(m).connectBudgetMs = budget));

    expect(Object.hasOwn(connectionOf(manifest()), "connectBudgetMs")).toBe(false);
    expect(refusalsFor(manifest())).toEqual([]);
    expect(Object.hasOwn(connectionOf(kafkaManifest()), "connectBudgetMs")).toBe(false);
    expect(refusalsFor(kafkaManifest())).toEqual([]);
    for (const budget of [30_000, 140_000, 300_000]) expect(refusalsFor(budgeting(budget))).toEqual([]);
  });

  test("a connect budget below 30,000 ms or above 300,000 ms is refused as out-of-range at the connection's connectBudgetMs", () => {
    for (const budget of [29_999, 300_001, 0]) {
      const changed = manifest((m) => (connectionOf(m).connectBudgetMs = budget));
      expect(refusalsFor(changed)).toEqual([refusal("out-of-range", "/engines/0/connection/connectBudgetMs")]);
    }
  });

  test("a connect budget that is not a whole number is refused as wrong-type", () => {
    for (const budget of [45_000.5, "70000", true]) {
      const changed = manifest((m) => (connectionOf(m).connectBudgetMs = budget));
      expect(refusalsFor(changed)).toEqual([refusal("wrong-type", "/engines/0/connection/connectBudgetMs")]);
    }
  });

  test("a policy and an MCP segment at every claim's restrictive value are admitted", () => {
    const restrictive = kafkaManifest();
    restrictiveClaims(restrictive);

    // The minimal fixture states the three claims whose absence reads true as false, and leaves the others out.
    expect(policyOf(manifest())).toEqual({
      writeReach: "open",
      readsFileAccessPosture: false,
      readRootsRequired: false,
      agentCredentialForm: "pair",
    });
    expect(writePathsOf(manifest())).toEqual(openPaths());
    expect(mcpOf(manifest())).toEqual({
      metadataReadChangesState: false,
      agentCredentialRequired: false,
    });
    expect(Object.hasOwn(connectionOf(manifest()), "readsTrustMaterial")).toBe(false);
    expect(refusalsFor(manifest())).toEqual([]);
    expect(policyOf(kafkaManifest()).writeReach).toBe("none");
    expect(mcpOf(kafkaManifest())).toEqual({
      exposable: true,
      statementRead: true,
      metadataReadChangesState: false,
      agentCredentialRequired: false,
    });
    expect(refusalsFor(kafkaManifest())).toEqual([]);
    expect(policyOf(restrictive)).toEqual({
      writeReach: "open",
      deniedFileAccessRefusal: DENIED_FILE_ACCESS_REFUSAL,
      agentCredentialForm: "none",
    });
    expect(refusalsFor(restrictive)).toEqual([]);
  });

  test("an engine whose connection, facets, agent and SQL text claims are at their restrictive values is admitted", () => {
    const restrictive = kafkaManifest();
    Object.assign(connectionOf(restrictive), {
      opensLocalFile: true,
      // An engine that opens a local file and lists connectionString accepts the string (#3253).
      connectionString: { ...connectionOf(restrictive).connectionString, accepted: true },
      sshTunnel: { offered: false, refusal: "Kafka does not run through an SSH tunnel. Turn the tunnel off." },
      seedOnly: {
        fields: ["acmeCertificatePath"],
        scope: "each",
        refusal: "{field} is Kafka only.",
      },
      // Kafka's own declared fields, and one more it declares with no dialog: its host path field.
      declaredFields: [
        ...connectionOf(restrictive).declaredFields,
        {
          name: "acmeCertificatePath",
          class: "identity",
          cacheKey: true,
          fingerprint: false,
          agentIdentity: false,
          dialog: null,
        },
      ],
      hostPathFields: ["acmeCertificatePath"],
    });
    // No agent credential is the restrictive value, and absence is its one spelling.
    delete connectionOf(restrictive).agentCredential;
    // Its two gates read the server level at opposite values, and a server level is admitted only where the server-level
    // rules hold, which they do not on a local-file engine: none, the restrictive value at the choice of database, and
    // absence is its one spelling.
    delete connectionOf(restrictive).serverLevel;
    // No statement language is the restrictive value, and leaving the agent out is its one spelling (#3252).
    delete restrictive.engines[0].agent;
    // No agent reading is the restrictive value, and absence is its one spelling (#3252).
    delete restrictive.engines[0].facets.agentReadings;
    sqlTextOf(restrictive).redaction = { kind: "none" };

    expect(refusalsFor(restrictive)).toEqual([]);
    expect(validator.validateEngine(restrictive.engines[0]).admitted).toBe(true);
  });

  test("a write reach outside the claim's values is refused as value-not-allowed", () => {
    for (const reach of ["partial", "OPEN"]) {
      const changed = manifest((m) => (policyOf(m).writeReach = reach));

      expect(refusalsFor(changed)).toEqual([refusal("value-not-allowed", `${POLICY}/writeReach`)]);
    }
    for (const [reach, paths] of [
      ["none", absentPaths()],
      ["guarded", guardedPaths()],
      ["open", openPaths()],
    ] as const) {
      const admitted = manifest((m) => {
        policyOf(m).writeReach = reach;
        safeguardsOf(m).writePaths = paths;
      });

      expect(refusalsFor(admitted)).toEqual([]);
    }
  });

  test("an agent credential form outside the claim's values is refused as value-not-allowed, and null as wrong-type beside it", () => {
    for (const form of ["user", "PAIR", "secret"]) {
      const changed = manifest((m) => (policyOf(m).agentCredentialForm = form));

      expect(refusalsFor(changed)).toEqual([refusal("value-not-allowed", `${POLICY}/agentCredentialForm`)]);
    }
    expect(refusalsFor(manifest((m) => (policyOf(m).agentCredentialForm = null)))).toEqual([
      refusal("value-not-allowed", `${POLICY}/agentCredentialForm`),
      refusal("wrong-type", `${POLICY}/agentCredentialForm`),
    ]);
    for (const form of ["pair", "token", "service-account-key", "dedicated-user", "none"]) {
      expect(refusalsFor(manifest((m) => (policyOf(m).agentCredentialForm = form)))).toEqual([]);
    }
  });

  test("a masking exemption or inline edit refusal whose pattern or reason is empty or past its bound is refused as out-of-range", () => {
    const masking = (exemption: Json) => manifest((m) => (policyOf(m).maskingExemptColumns = exemption));
    const inline = (stated: Json) => manifest((m) => (safeguardsOf(m).inlineEditRefusedColumns = stated));
    const MASKING = `${POLICY}/maskingExemptColumns`;
    const INLINE = `${SAFEGUARDS}/inlineEditRefusedColumns`;

    expect(refusalsFor(masking(maskingExemption("^")))).toEqual([refusal("out-of-range", `${MASKING}/column`)]);
    expect(refusalsFor(masking(maskingExemption(`^${"a".repeat(511)}$`)))).toEqual([
      refusal("out-of-range", `${MASKING}/column`),
    ]);
    expect(refusalsFor(masking({ column: "^address$", reason: "" }))).toEqual([
      refusal("out-of-range", `${MASKING}/reason`),
    ]);
    expect(refusalsFor(masking({ column: "^address$", reason: "x".repeat(2001) }))).toEqual([
      refusal("out-of-range", `${MASKING}/reason`),
    ]);
    expect(refusalsFor(inline(inlineEditRefusal("")))).toEqual([refusal("out-of-range", `${INLINE}/type`)]);
    expect(refusalsFor(inline(inlineEditRefusal("a".repeat(513))))).toEqual([
      refusal("out-of-range", `${INLINE}/type`),
    ]);
    expect(refusalsFor(inline({ type: "^BLOB$", reason: "" }))).toEqual([refusal("out-of-range", `${INLINE}/reason`)]);
    expect(refusalsFor(inline({ type: "^BLOB$", reason: "x".repeat(2001) }))).toEqual([
      refusal("out-of-range", `${INLINE}/reason`),
    ]);
    expect(refusalsFor(masking({ column: `^${"a".repeat(510)}$`, reason: "x".repeat(2000) }))).toEqual([]);
    expect(refusalsFor(inline({ type: "a".repeat(512), reason: "x".repeat(2000) }))).toEqual([]);
  });

  test("a write path that is not one of the three reaches, or whose gate or proof is not a .ts module under src with an export name, is refused as no-variant at the path", () => {
    const proof = (module: string, symbol = "EXAMPLEDB_READS") => ({ reach: "absent", proof: { module, symbol } });
    const refused = [
      { reach: "partial" },
      { reach: "open", proof: { ...WRITE_PROOF } },
      { reach: "gated" },
      { reach: "gated", gate: null },
      ...["lib/x.ts", "src/../x.ts", "src/./x.ts", "src/x.js", "src/x.d.ts", "/src/x.ts", "src/", "src/x"].map(
        (module) => proof(module),
      ),
      proof("src/x.ts", "a-b"),
      proof("src/x.ts", "1a"),
      { reach: "gated", gate: { module: "src/x.ts", symbol: "a-b" } },
      { reach: "absent", proof: { ...WRITE_PROOF, bogus: 1 } },
    ];
    for (const path of refused) {
      const changed = manifest((m) => (writePathsOf(m).editor = path));

      expect(refusalsFor(changed)).toEqual([refusal("no-variant", `${WRITE_PATHS}/editor`)]);
    }
    // A proof stated as null is its absent reading stated, whatever the reach beside it (#3252).
    expect(refusalsFor(manifest((m) => (writePathsOf(m).editor = { reach: "open", proof: null })))).toEqual([
      refusal("no-variant", `${WRITE_PATHS}/editor`),
      refusal("default-stated", `${WRITE_PATHS}/editor/proof`),
    ]);
    // An absent path that names no proof is admitted by its shape; the editor's is refused by editor-write-path-unproven.
    expect(refusalsFor(manifest((m) => (writePathsOf(m).objectEdit = { reach: "absent" })))).toEqual([]);
    const admitted = [
      { reach: "absent", proof: { module: "src/a/b-c_d.ts", symbol: "_X1" } },
      { reach: "gated", gate: { module: "src/readOnlyGate.ts", symbol: "refuseWrites" } },
      { reach: "open" },
    ];
    for (const path of admitted) {
      expect(refusalsFor(manifest((m) => (writePathsOf(m).editor = path)))).toEqual([]);
    }
  });

  test("a metadata-only answer with no operation or an operation with no column is refused as too-few, and a kind outside name, count and flag as value-not-allowed", () => {
    const answering = (operations: unknown) => manifest((m) => (safeguardsOf(m).metadataOnly = operations));
    const valueKind = metadataOperation("window", ["name"]);
    valueKind.columns[0].kind = "value";

    expect(refusalsFor(answering([]))).toEqual([refusal("too-few", METADATA_ONLY)]);
    expect(refusalsFor(answering([metadataOperation("window", [])]))).toEqual([
      refusal("too-few", `${METADATA_ONLY}/0/columns`),
    ]);
    expect(refusalsFor(answering([valueKind]))).toEqual([
      refusal("value-not-allowed", `${METADATA_ONLY}/0/columns/0/kind`),
    ]);
    expect(
      refusalsFor(
        answering([
          {
            operation: "topics",
            columns: [
              { column: "topic", kind: "name" },
              { column: "partitions", kind: "count" },
            ],
          },
          { operation: "brokers", columns: [{ column: "offline", kind: "flag" }] },
        ]),
      ),
    ).toEqual([]);
  });

  test("a metadata operation or column name outside its pattern is refused as pattern-mismatch", () => {
    const answering = (operation: Json) => manifest((m) => (safeguardsOf(m).metadataOnly = [operation]));

    for (const operation of [" window", "window ", "win/dow", "1window", ""]) {
      expect(refusalsFor(answering(metadataOperation(operation)))).toEqual([
        refusal("pattern-mismatch", `${METADATA_ONLY}/0/operation`),
      ]);
    }
    for (const column of ["1st", "a-b", "a b", ""]) {
      expect(refusalsFor(answering(metadataOperation("window", [column])))).toEqual([
        refusal("pattern-mismatch", `${METADATA_ONLY}/0/columns/0/column`),
      ]);
    }
    for (const operation of ["OBJECT ENCODING", "lease timetolive", "load_state", "list-buckets", "edgeNode", "x"]) {
      expect(refusalsFor(answering(metadataOperation(operation)))).toEqual([]);
    }
  });

  test("the machine redaction, billed compute and the write paths are no claims, each refused as unknown-key where it is not a member", () => {
    const redaction = manifest((m) => (safeguardsOf(m).machineRedaction = { maskedNameKinds: ["secrets"] }));
    const billed = manifest((m) => (safeguardsOf(m).resumesBilledCompute = true));
    const paths = manifest((m) => (policyOf(m).writePaths = openPaths()));

    expect(refusalsFor(redaction)).toEqual([refusal("unknown-key", SAFEGUARDS, "machineRedaction")]);
    expect(refusalsFor(billed)).toEqual([refusal("unknown-key", SAFEGUARDS, "resumesBilledCompute")]);
    expect(refusalsFor(paths)).toEqual([refusal("unknown-key", POLICY, "writePaths")]);
  });

  test("a claim that is not of its type is refused as wrong-type", () => {
    const exposable = manifest((m) => (mcpOf(m).exposable = "yes"));
    const posture = manifest((m) => (policyOf(m).readsFileAccessPosture = 1));
    const refusalFlag = manifest((m) => (policyOf(m).deniedFileAccessRefusal = false));

    // A claim stated only as one value answers wrong-type for another type, beside value-not-allowed for its one value.
    expect(refusalsFor(exposable)).toEqual([
      refusal("value-not-allowed", `${MCP}/exposable`),
      refusal("wrong-type", `${MCP}/exposable`),
    ]);
    expect(refusalsFor(posture)).toEqual([
      refusal("value-not-allowed", `${POLICY}/readsFileAccessPosture`),
      refusal("wrong-type", `${POLICY}/readsFileAccessPosture`),
    ]);
    expect(refusalsFor(refusalFlag)).toEqual([refusal("wrong-type", `${POLICY}/deniedFileAccessRefusal`)]);
  });

  test("a trust material claim stated as anything but true is refused as value-not-allowed", () => {
    // True or left out (#3252): its false is refused as default-stated in the optional facts of the connection.
    const trust = manifest((m) => (connectionOf(m).readsTrustMaterial = null));

    expect(refusalsFor(trust)).toEqual([refusal("value-not-allowed", "/engines/0/connection/readsTrustMaterial")]);
  });

  test("a denied file access refusal that is empty or longer than 2000 characters is refused as out-of-range", () => {
    const refusing = (sentence: string) =>
      manifest((m) => {
        delete policyOf(m).readsFileAccessPosture;
        policyOf(m).deniedFileAccessRefusal = sentence;
      });

    expect(refusalsFor(refusing(""))).toEqual([refusal("out-of-range", `${POLICY}/deniedFileAccessRefusal`)]);
    expect(refusalsFor(refusing("x".repeat(2001)))).toEqual([
      refusal("out-of-range", `${POLICY}/deniedFileAccessRefusal`),
    ]);
    expect(refusalsFor(refusing("x".repeat(2000)))).toEqual([]);
  });

  test("read-only enforcement, Studio's agent execution record and the trust material are no claims, each refused as unknown-key", () => {
    const readOnly = manifest((m) => (policyOf(m).readOnlyEnforced = true));
    const execution = manifest((m) => (mcpOf(m).agentExecution = true));
    const trust = manifest((m) => (policyOf(m).readsTrustMaterial = false));

    expect(refusalsFor(readOnly)).toEqual([refusal("unknown-key", POLICY, "readOnlyEnforced")]);
    expect(refusalsFor(execution)).toEqual([refusal("unknown-key", MCP, "agentExecution")]);
    expect(refusalsFor(trust)).toEqual([refusal("unknown-key", POLICY, "readsTrustMaterial")]);
  });

  test("every shipped shape of a maintenance spec is admitted", () => {
    const shaped = manifest(withMaintenance);
    const kafka = kafkaManifest();
    withMaintenance(kafka);

    expect(refusalsFor(shaped)).toEqual([]);
    expect(validator.validateEngine(shaped.engines[0]).admitted).toBe(true);
    expect(refusalsFor(kafka)).toEqual([]);
    expect(refusalsFor(manifest())).toEqual([]);
    expect(refusalsFor(kafkaManifest())).toEqual([]);
  });

  test("a maintenance spec whose label, title or description is empty or past its bound is refused as out-of-range", () => {
    for (const [member, index, bound] of [
      ["label", 0, 128],
      ["title", 3, 128],
      ["description", 3, 2000],
    ] as const) {
      for (const text of ["", "x".repeat(bound + 1)]) {
        const changed = manifest((m) => {
          withMaintenance(m);
          maintenanceSpecsOf(m)[index][member] = text;
        });

        expect(refusalsFor(changed)).toEqual([refusal("out-of-range", `${MAINTENANCE_SPECS}/${index}/${member}`)]);
      }
      const longest = manifest((m) => {
        withMaintenance(m);
        maintenanceSpecsOf(m)[index][member] = "x".repeat(bound);
      });

      expect(refusalsFor(longest)).toEqual([]);
    }
  });

  test("a maintenance spec's operation or confirmation outside its vocabulary is refused as value-not-allowed", () => {
    const operation = manifest((m) => {
      withMaintenance(m);
      maintenanceSpecsOf(m)[0].operation = "truncate";
    });

    expect(refusalsFor(operation)).toEqual([refusal("value-not-allowed", `${MAINTENANCE_SPECS}/0/operation`)]);
    for (const confirmation of ["typed-name", "TYPED"]) {
      const changed = manifest((m) => {
        withMaintenance(m);
        maintenanceSpecsOf(m)[3].confirmation = confirmation;
      });

      expect(refusalsFor(changed)).toEqual([refusal("value-not-allowed", `${MAINTENANCE_SPECS}/3/confirmation`)]);
    }
  });

  test("a maintenance spec member that is not of its type is refused as wrong-type", () => {
    for (const [member, value] of [
      ["preview", null],
      ["kinds", "table"],
    ] as const) {
      const changed = manifest((m) => {
        withMaintenance(m);
        maintenanceSpecsOf(m)[2][member] = value;
      });

      expect(refusalsFor(changed)).toEqual([refusal("wrong-type", `${MAINTENANCE_SPECS}/2/${member}`)]);
    }
  });

  test("a maintenance spec's placement stated as anything but true is refused as value-not-allowed", () => {
    // A placement the spec does not offer is left out (#3252), so its one stated value is true.
    for (const member of ["perEntity", "global"]) {
      const changed = manifest((m) => {
        withMaintenance(m);
        maintenanceSpecsOf(m)[0][member] = "yes";
      });

      expect(refusalsFor(changed)).toEqual([refusal("value-not-allowed", `${MAINTENANCE_SPECS}/0/${member}`)]);
    }
  });

  test("an object kind a maintenance spec names outside its pattern is refused as pattern-mismatch, an empty kind list as too-few and a repeated kind as duplicate", () => {
    const KINDS = `${MAINTENANCE_SPECS}/2/kinds`;
    const withKinds = (kinds: unknown[]) =>
      manifest((m) => {
        withMaintenance(m);
        maintenanceSpecsOf(m)[2].kinds = kinds;
      });

    for (const kind of ["Table", "1table", "table kind"]) {
      expect(refusalsFor(withKinds([kind]))).toEqual([refusal("pattern-mismatch", `${KINDS}/0`)]);
    }
    expect(refusalsFor(withKinds([]))).toEqual([refusal("too-few", KINDS)]);
    expect(refusalsFor(withKinds(["table", "table"]))).toEqual([refusal("duplicate", `${KINDS}/1`)]);
  });

  test("a maintenance spec member Studio's spec has none of is refused as unknown-key", () => {
    for (const key of ["destructive", "confirmed"]) {
      const changed = manifest((m) => {
        withMaintenance(m);
        maintenanceSpecsOf(m)[1][key] = true;
      });

      expect(refusalsFor(changed)).toEqual([refusal("unknown-key", `${MAINTENANCE_SPECS}/1`, key)]);
    }
  });

  test("more maintenance specs than there are operations are refused as too-many", () => {
    const changed = manifest((m) => {
      withMaintenance(m);
      facetsOf(m).maintenanceSpecs = Array.from({ length: 12 }, () => maintenanceSpec("vacuum", "Vacuum", true, true));
    });

    expect(refusalsFor(changed)).toEqual([refusal("too-many", MAINTENANCE_SPECS)]);
  });

  test("every shipped shape of an agent overlay is admitted", () => {
    const shaped = dialected(() => {});
    const bare = dialected((m) => {
      for (const member of ["declaredSchema", "retry", "commandShaped", "mapRows"]) {
        delete sqlDialectOf(m).catalogRead[member];
      }
      delete sqlDialectOf(m).profileComposition.uncountableType;
      delete sqlDialectOf(m).statistics.probe;
      delete sqlDialectOf(m).statistics.limitNote;
      sqlDialectOf(m).catalogCapture.kindWords = [];
    });
    const sessionMode = dialected(
      (m) => (sqlDialectOf(m).planEstimate = { kind: "session-mode", mode: "estimate-plan" }),
    );
    const composesNothing = dialected(
      (m) => (agentOf(m).overlay.dialect = { catalogRead: null, catalogCapture: null }),
    );
    for (const admitted of [shaped, bare, sessionMode, composesNothing, manifest(), kafkaManifest()]) {
      expect(refusalsFor(admitted)).toEqual([]);
      expect(validator.validateEngine(admitted.engines[0]).admitted).toBe(true);
    }
  });

  test("an agent overlay member Studio's declaration has no place for is refused as unknown-key", () => {
    for (const key of ["workflowToolRules", "answerNotADataRead", "executes", "family"]) {
      const changed = dialected((m) => (agentOf(m).overlay[key] = null));

      expect(refusalsFor(changed)).toEqual([refusal("unknown-key", OVERLAY, key)]);
    }
    const views = dialected((m) => (sqlDialectOf(m).catalogRead.compose.views = "catalogViews"));

    expect(refusalsFor(views)).toEqual([refusal("unknown-key", `${DIALECT}/catalogRead/compose`, "views")]);
  });

  test("a capture kind or pattern flag outside its vocabulary is refused as value-not-allowed", () => {
    const kind = dialected((m) => (sqlDialectOf(m).catalogCapture.kinds = ["columns", "tables"]));
    const flag = dialected((m) => (sqlDialectOf(m).profileComposition.incomparableType.flags = "g"));

    expect(refusalsFor(kind)).toEqual([refusal("value-not-allowed", `${DIALECT}/catalogCapture/kinds/1`)]);
    expect(refusalsFor(flag)).toEqual([
      refusal("value-not-allowed", `${DIALECT}/profileComposition/incomparableType/flags`),
    ]);
  });

  test("an agent overlay member that is not of its type is refused as wrong-type", () => {
    const words = dialected((m) => (sqlDialectOf(m).catalogCapture.kindWords = { r: "table" }));
    const unsupported = dialected((m) => (sqlDialectOf(m).catalogRead = "unsupported"));

    expect(refusalsFor(words)).toEqual([refusal("wrong-type", `${DIALECT}/catalogCapture/kindWords`)]);
    expect(refusalsFor(unsupported)).toEqual([refusal("wrong-type", `${DIALECT}/catalogRead`)]);
  });

  test("a catalog read's command claim stated as anything but true is refused as value-not-allowed", () => {
    const command = dialected((m) => (sqlDialectOf(m).catalogRead.commandShaped = "yes"));

    expect(refusalsFor(command)).toEqual([refusal("value-not-allowed", `${DIALECT}/catalogRead/commandShaped`)]);
  });

  test("a function name, kind word or kind word's kind outside its pattern is refused as pattern-mismatch", () => {
    const name = dialected((m) => (sqlDialectOf(m).catalogRead.compose.columns = "Columns"));
    const word = dialected((m) => (sqlDialectOf(m).catalogCapture.kindWords[0].word = "1r"));
    const kind = dialected((m) => (sqlDialectOf(m).catalogCapture.kindWords[0].kind = "Table"));

    expect(refusalsFor(name)).toEqual([refusal("pattern-mismatch", `${DIALECT}/catalogRead/compose/columns`)]);
    expect(refusalsFor(word)).toEqual([refusal("pattern-mismatch", `${DIALECT}/catalogCapture/kindWords/0/word`)]);
    expect(refusalsFor(kind)).toEqual([refusal("pattern-mismatch", `${DIALECT}/catalogCapture/kindWords/0/kind`)]);
  });

  test("an estimating plan that is neither an EXPLAIN prefix nor the session mode is refused as no-variant", () => {
    const estimate = (planEstimate: Json) => dialected((m) => (sqlDialectOf(m).planEstimate = planEstimate));

    for (const planEstimate of [
      { kind: "prefix", prefix: "SHOW PLAN" },
      { kind: "prefix", prefix: "explain" },
      { kind: "prefix", prefix: "EXPLAIN  (FORMAT JSON)" },
      { kind: "prefix", prefix: `EXPLAIN ${"x".repeat(121)}` },
      { kind: "session-mode", mode: "execute" },
      { kind: "prefix" },
    ]) {
      expect(refusalsFor(estimate(planEstimate))).toEqual([refusal("no-variant", `${DIALECT}/planEstimate`)]);
    }
    for (const prefix of [
      "EXPLAIN",
      "EXPLAIN QUERY PLAN",
      "EXPLAIN json = 1, indexes = 1",
      `EXPLAIN ${"x".repeat(120)}`,
    ]) {
      expect(refusalsFor(estimate({ kind: "prefix", prefix }))).toEqual([]);
    }
  });

  test("a statistics probe or note or a profile type pattern that is empty or past its bound is refused as out-of-range", () => {
    const STATISTICS = `${DIALECT}/statistics`;
    const SOURCE = `${DIALECT}/profileComposition/incomparableType/source`;
    for (const [member, bound] of [
      ["probe", 2000],
      ["limitNote", 2000],
    ] as const) {
      for (const text of ["", "x".repeat(bound + 1)]) {
        expect(refusalsFor(dialected((m) => (sqlDialectOf(m).statistics[member] = text)))).toEqual([
          refusal("out-of-range", `${STATISTICS}/${member}`),
        ]);
      }
      expect(refusalsFor(dialected((m) => (sqlDialectOf(m).statistics[member] = "x".repeat(bound))))).toEqual([]);
    }
    for (const source of ["", "x".repeat(513)]) {
      expect(
        refusalsFor(dialected((m) => (sqlDialectOf(m).profileComposition.incomparableType.source = source))),
      ).toEqual([refusal("out-of-range", SOURCE)]);
    }
    expect(
      refusalsFor(dialected((m) => (sqlDialectOf(m).profileComposition.incomparableType.source = "x".repeat(512)))),
    ).toEqual([]);
  });

  test("a capture's kinds that are none, more than the catalog's or repeated, and too many kind words, are refused", () => {
    const CAPTURE = `${DIALECT}/catalogCapture`;
    const kinds = (list: string[]) => dialected((m) => (sqlDialectOf(m).catalogCapture.kinds = list));
    const words = Array.from({ length: 65 }, (_, index) => ({ word: `w${index}`, kind: "table" }));

    expect(refusalsFor(kinds([]))).toEqual([refusal("too-few", `${CAPTURE}/kinds`)]);
    expect(refusalsFor(kinds(["columns", "relations", "indexes", "statistics", "columns"]))).toEqual([
      refusal("too-many", `${CAPTURE}/kinds`),
      refusal("duplicate", `${CAPTURE}/kinds/4`),
    ]);
    expect(refusalsFor(kinds(["columns", "columns"]))).toEqual([refusal("duplicate", `${CAPTURE}/kinds/1`)]);
    expect(refusalsFor(dialected((m) => (sqlDialectOf(m).catalogCapture.kindWords = words)))).toEqual([
      refusal("too-many", `${CAPTURE}/kindWords`),
    ]);
    expect(refusalsFor(dialected((m) => (sqlDialectOf(m).catalogCapture.kindWords = words.slice(1))))).toEqual([]);
  });

  test("a catalog read that claims no command, the claim's restrictive value, is admitted", () => {
    const restrictive = dialected((m) => delete sqlDialectOf(m).catalogRead.commandShaped);

    expect(refusalsFor(restrictive)).toEqual([]);
    expect(validator.validateEngine(restrictive.engines[0]).admitted).toBe(true);
  });

  test("a statement language's confirmation states its operations, its reader kind, whether it decides alone, whether the safety analysis may read it and its byte bound, and names no function", () => {
    const stated = (change: (confirmation: Json) => void) =>
      manifest((m) => {
        m.engines[0].statementLanguageData = languageData("acmeql");
        change(confirmationOf(m));
      });

    for (const admitted of [
      stated(() => {}),
      stated((c) => {
        delete c.decidesAlone;
        Object.assign(c, { safetyAnalysis: true, maxTextBytes: 1 });
      }),
      stated((c) => (c.maxTextBytes = 16777216)),
    ]) {
      expect(refusalsFor(admitted)).toEqual([]);
      expect(validator.validateEngine(admitted.engines[0]).admitted).toBe(true);
    }

    for (const key of ["read", "refuse", "typedConfirmation"]) {
      expect(refusalsFor(stated((c) => (c[key] = "readStatement")))).toEqual([
        refusal("unknown-key", CONFIRMATION, key),
      ]);
    }
    for (const key of ["operations", "reader", "maxTextBytes"]) {
      expect(refusalsFor(stated((c) => delete c[key]))).toEqual([refusal("missing-key", CONFIRMATION, key)]);
    }
    for (const key of ["name", "confirmation", "agent"]) {
      const lacking = manifest((m) => {
        m.engines[0].statementLanguageData = languageData("acmeql");
        delete m.engines[0].statementLanguageData[key];
      });
      expect(refusalsFor(lacking)).toEqual([refusal("missing-key", LANGUAGE_DATA, key)]);
    }

    expect(refusalsFor(stated((c) => (c.reader = "parses-statement")))).toEqual([
      refusal("value-not-allowed", `${CONFIRMATION}/reader`),
    ]);
    expect(refusalsFor(stated((c) => (c.decidesAlone = "yes")))).toEqual([
      refusal("value-not-allowed", `${CONFIRMATION}/decidesAlone`),
      refusal("wrong-type", `${CONFIRMATION}/decidesAlone`),
    ]);
    expect(refusalsFor(stated((c) => (c.safetyAnalysis = null)))).toEqual([
      refusal("value-not-allowed", `${CONFIRMATION}/safetyAnalysis`),
      refusal("wrong-type", `${CONFIRMATION}/safetyAnalysis`),
    ]);
    for (const bound of [0, 16777217]) {
      expect(refusalsFor(stated((c) => (c.maxTextBytes = bound)))).toEqual([
        refusal("out-of-range", `${CONFIRMATION}/maxTextBytes`),
      ]);
    }
    expect(refusalsFor(stated((c) => (c.maxTextBytes = 1.5)))).toEqual([
      refusal("wrong-type", `${CONFIRMATION}/maxTextBytes`),
    ]);
    for (const operation of ["lease  revoke", "1drop", " drop", "drop "]) {
      expect(refusalsFor(stated((c) => (c.operations = [operation])))).toEqual([
        refusal("pattern-mismatch", `${CONFIRMATION}/operations/0`),
      ]);
    }
    expect(refusalsFor(stated((c) => (c.operations = [`d${"r".repeat(64)}`])))).toEqual([
      refusal("out-of-range", `${CONFIRMATION}/operations/0`),
    ]);
    expect(refusalsFor(stated((c) => (c.operations = ["drop", "drop"])))).toEqual([
      refusal("duplicate", `${CONFIRMATION}/operations/1`),
    ]);
  });

  test("several failures are each refused, ordered by pointer", () => {
    const changed = manifest((m) => {
      m.bogus = true;
      m.engines[0].location = "remote";
      m.engines[0].connection.tls = { modes: ["maybe"] };
    });

    expect(refusalsFor(changed)).toEqual([
      refusal("unknown-key", "", "bogus"),
      refusal("value-not-allowed", "/engines/0/connection/tls/modes/0"),
      refusal("value-not-allowed", "/engines/0/location"),
    ]);
  });
});

describe("rules the schema cannot state", () => {
  const second = (m: Json) => ({ ...structuredClone(m.engines[0]), id: "otherdb" });

  test("two engines with one id are refused as engine-id-duplicate at the second", () => {
    const changed = manifest((m) => m.engines.push(structuredClone(m.engines[0])));

    expect(refusalsFor(changed)).toEqual([refusal("engine-id-duplicate", "/engines/1/id")]);
  });

  test("an engine with no compatibility entry is refused as compatibility-engine-missing", () => {
    const changed = manifest((m) => m.engines.push(second(m)));

    expect(refusalsFor(changed)).toEqual([refusal("compatibility-engine-missing", "/engines/1/id")]);
  });

  test("a compatibility entry for an undeclared engine is refused as compatibility-engine-undeclared", () => {
    const changed = manifest((m) =>
      m.compatibility.push({ ...structuredClone(m.compatibility[0]), engine: "ghostdb" }),
    );

    expect(refusalsFor(changed)).toEqual([refusal("compatibility-engine-undeclared", "/compatibility/1/engine")]);
  });

  test("a compatibility entry's notes are bounded, and a relative names a declared engine", () => {
    const relative = (m: Json, notes: string[]) =>
      m.compatibility.push({ ...structuredClone(m.compatibility[0]), product: "Example Relative", notes });
    const full = Array.from({ length: 8 }, () => "n".repeat(300));

    expect(refusalsFor(manifest((m) => relative(m, full)))).toEqual([]);
    expect(refusalsFor(manifest((m) => relative(m, [...full, "a ninth note"])))).toEqual([
      refusal("too-many", "/compatibility/1/notes"),
    ]);
    expect(refusalsFor(manifest((m) => relative(m, ["n".repeat(301)])))).toEqual([
      refusal("out-of-range", "/compatibility/1/notes/0"),
    ]);
    expect(refusalsFor(manifest((m) => relative(m, [""])))).toEqual([
      refusal("out-of-range", "/compatibility/1/notes/0"),
    ]);
    expect(refusalsFor(manifest((m) => relative(m, ["first line\nsecond line"])))).toEqual([
      refusal("pattern-mismatch", "/compatibility/1/notes/0"),
    ]);
    expect(
      refusalsFor(
        manifest((m) => {
          relative(m, ["a note"]);
          m.compatibility[1].engine = "ghostdb";
        }),
      ),
    ).toEqual([refusal("compatibility-engine-undeclared", "/compatibility/1/engine")]);
  });

  test("a range endpoint missing from the tested versions is refused as compatibility-endpoint-untested", () => {
    const fromUntested = manifest((m) => (m.compatibility[0].versions = { kind: "range", from: "2.0", to: "2.4" }));
    const toUntested = manifest((m) => (m.compatibility[0].versions = { kind: "range", from: "2.4", to: "2.9" }));
    const bothTested = manifest((m) => {
      m.compatibility[0].versions = { kind: "range", from: "2.0", to: "2.4" };
      m.compatibility[0].tested.unshift({ version: "2.0" });
    });

    expect(refusalsFor(fromUntested)).toEqual([
      refusal("compatibility-endpoint-untested", "/compatibility/0/versions/from"),
    ]);
    expect(refusalsFor(toUntested)).toEqual([
      refusal("compatibility-endpoint-untested", "/compatibility/0/versions/to"),
    ]);
    expect(refusalsFor(bothTested)).toEqual([]);
  });

  test("a refused field that is also declared is refused as refused-field-declared", () => {
    const changed = manifest(
      (m) =>
        (m.engines[0].connection.refused = [
          { field: "warehouse", refusal: randomUUID() },
          { field: "user", refusal: randomUUID() },
        ]),
    );

    expect(refusalsFor(changed)).toEqual([refusal("refused-field-declared", "/engines/0/connection/refused/1")]);
  });

  test("a refused field may name a field another engine declares for itself, but no member core reads itself (#3309)", () => {
    const refusing = (fields: string[]) =>
      manifest((m) => (m.engines[0].connection.refused = fields.map((field) => ({ field, refusal: randomUUID() }))));

    // A name of the declared field form outside the contract's vocabulary, such as one Kubernetes declares, refuses a
    // connection that sets it, as a contract field's refusal does.
    expect(refusalsFor(refusing(["namespaces", "tlsServerName"]))).toEqual([]);
    // A member of a stored connection core reads itself, or a name of Object.prototype, is no field to refuse.
    expect(refusalsFor(refusing(["namespaces", "seedId", "constructor"]))).toEqual([
      refusal("refused-field-reserved", "/engines/0/connection/refused/1"),
      refusal("refused-field-reserved", "/engines/0/connection/refused/2"),
    ]);
    expect(refusalSentence(refusal("refused-field-reserved", "/engines/0/connection/refused/1"))).toBe(
      "The refused field at /engines/0/connection/refused/1 names a member core reads itself: a member or server marker of a stored or listed connection, or a name of Object.prototype.",
    );
    // A name of neither form is refused by the schema.
    expect(refusalsFor(refusing(["Not-A-Field"]))).toEqual([
      refusal("no-variant", "/engines/0/connection/refused/0/field"),
    ]);
  });

  test("two refused entries naming one field are refused as refused-field-duplicate at the second", () => {
    const changed = manifest(
      (m) =>
        (m.engines[0].connection.refused = [
          { field: "warehouse", refusal: randomUUID() },
          { field: "apiKeyId", refusal: randomUUID() },
          { field: "warehouse", refusal: randomUUID() },
        ]),
    );

    expect(refusalsFor(changed)).toEqual([refusal("refused-field-duplicate", "/engines/0/connection/refused/2")]);
  });

  test("a seed-only field the engine neither takes nor declares is refused as seed-only-field-undeclared", () => {
    const changed = manifest(
      (m) => (m.engines[0].connection.seedOnly = { ...SEED_ONLY, fields: ["database", "warehouse"] }),
    );

    expect(refusalsFor(changed)).toEqual([
      refusal("seed-only-field-undeclared", "/engines/0/connection/seedOnly/fields/1"),
    ]);
    expect(refusalSentence(refusal("seed-only-field-undeclared", "/engines/0/connection/seedOnly/fields/1"))).toBe(
      "The seed-only field at /engines/0/connection/seedOnly/fields/1 is neither one of the engine's connection fields nor a field the engine declares with no dialog.",
    );
  });

  test("read roots are a member of the connection record: a manifest that lists agentReadRoots as a field, as a seed-only field or as a declared field is refused by name", () => {
    const asField = manifest((m) => m.engines[0].connection.fields.push("agentReadRoots"));
    const asSeedOnly = manifest(
      (m) => (m.engines[0].connection.seedOnly = { ...SEED_ONLY, fields: ["agentReadRoots"] }),
    );
    const asDeclared = manifest((m) => {
      m.engines[0].connection.seedOnly = { ...SEED_ONLY, fields: ["agentReadRoots"] };
      m.engines[0].connection.declaredFields = [
        {
          name: "agentReadRoots",
          class: "public",
          cacheKey: true,
          fingerprint: false,
          agentIdentity: false,
          dialog: null,
        },
      ];
    });

    expect(refusalsFor(asField)).toEqual([refusal("field-not-declared", "/engines/0/connection/fields/5")]);
    expect(refusalsFor(asSeedOnly)).toEqual([
      refusal("seed-only-field-undeclared", "/engines/0/connection/seedOnly/fields/0"),
    ]);
    expect(refusalsFor(asDeclared)).toEqual([
      refusal("declared-field-reserved", "/engines/0/connection/declaredFields/0/name"),
    ]);
    const definitions = JSON.parse(SCHEMA_BYTES.toString("utf8")).$defs;
    expect(Object.hasOwn(definitions, "seedOnlyFieldName")).toBe(false);
    expect(definitions.connectionRecordMember.enum).toContain("agentReadRoots");
    expect(definitions.fieldName.enum).not.toContain("agentReadRoots");
    expect(definitions.publicFieldName.enum).not.toContain("agentReadRoots");
  });

  test("a declared field names its class, and a declared name that is a core field, a record member, a seed-only field or a prototype name is refused", () => {
    const declaring = (entries: Json[]) =>
      manifest((m) => {
        m.engines[0].connection.fields.push(...entries.map(({ name }) => name));
        m.engines[0].connection.declaredFields = entries.map((entry) => ({ dialog: TEXT_DIALOG, ...entry }));
        dialogOf(m).labels = entries.map(({ name }) => ({ field: name, text: name }));
      });
    const DECLARED = "/engines/0/connection/declaredFields";

    // Admitted: a declared field of each class, its name among the engine's fields.
    expect(
      refusalsFor(
        declaring([
          {
            name: "brokerMode",
            class: "identity",
            cacheKey: false,
            fingerprint: false,
            agentIdentity: false,
          },
          {
            name: "shownNote",
            class: "public",
            cacheKey: false,
            fingerprint: false,
            agentIdentity: false,
          },
          {
            name: "tenantToken",
            class: "secret",
            cacheKey: true,
            fingerprint: false,
            agentIdentity: false,
          },
        ]),
      ),
    ).toEqual([]);
    // The entry's own members: a missing class, a class outside the three, an unknown member, a name of another form.
    expect(
      refusalsFor(
        manifest((m) => {
          m.engines[0].connection.fields.push("brokerMode");
          m.engines[0].connection.declaredFields = [
            {
              name: "brokerMode",
              cacheKey: false,
              fingerprint: false,
              agentIdentity: false,
              dialog: TEXT_DIALOG,
            },
          ];
          dialogOf(m).labels = [{ field: "brokerMode", text: "Broker mode" }];
        }),
      ),
    ).toEqual([refusal("missing-key", `${DECLARED}/0`, "class")]);
    expect(
      refusalsFor(
        declaring([
          {
            name: "brokerMode",
            class: "nested",
            cacheKey: false,
            fingerprint: false,
            agentIdentity: false,
          },
        ]),
      ),
    ).toEqual([refusal("value-not-allowed", `${DECLARED}/0/class`)]);
    expect(
      refusalsFor(
        declaring([
          {
            name: "brokerMode",
            class: "public",
            cacheKey: false,
            fingerprint: false,
            agentIdentity: false,
            roles: [],
          },
        ]),
      ),
    ).toEqual([refusal("unknown-key", `${DECLARED}/0`, "roles")]);
    expect(
      refusalsFor(
        manifest((m) => {
          m.engines[0].connection.fields.push("Broker_mode");
          m.engines[0].connection.declaredFields = [
            {
              name: "Broker_mode",
              class: "public",
              cacheKey: false,
              fingerprint: false,
              agentIdentity: false,
              dialog: TEXT_DIALOG,
            },
          ];
        }),
      ),
    ).toEqual([
      refusal("pattern-mismatch", `${DECLARED}/0/name`),
      refusal("no-variant", "/engines/0/connection/fields/5"),
    ]);
    // A name core already owns: a connection field, a member of the stored record (read roots among them), a server
    // marker core sets on a listed connection in code, and a name of Object.prototype, each refused at the entry's name.
    for (const name of [
      "warehouse",
      "agentReadRoots",
      "sshTunnel",
      "roles",
      "literal",
      "kubernetesSecret",
      "sharedWithNonAdminRoles",
      "access",
      "grantLevel",
      "constructor",
      "toString",
    ]) {
      const reserved = manifest((m) => {
        if (!m.engines[0].connection.fields.includes(name)) m.engines[0].connection.fields.push(name);
        m.engines[0].connection.declaredFields = [
          {
            name,
            class: "public",
            cacheKey: false,
            fingerprint: false,
            agentIdentity: false,
            dialog: TEXT_DIALOG,
          },
        ];
      });
      const refusals = refusalsFor(reserved).filter(
        (found) => "rule" in found && found.rule === "declared-field-reserved",
      );
      expect({ name, refusals }).toEqual({
        name,
        refusals: [refusal("declared-field-reserved", `${DECLARED}/0/name`)],
      });
    }
    expect(refusalSentence(refusal("declared-field-reserved", `${DECLARED}/0/name`))).toBe(
      `The declared field name at ${DECLARED}/0/name is a name core reads itself: a connection field, a member or server marker of a stored or listed connection, or a name of Object.prototype.`,
    );
    // A name declared twice is refused at the second entry.
    expect(
      refusalsFor(
        manifest((m) => {
          m.engines[0].connection.fields.push("brokerMode");
          m.engines[0].connection.declaredFields = [
            {
              name: "brokerMode",
              class: "public",
              cacheKey: false,
              fingerprint: false,
              agentIdentity: false,
              dialog: TEXT_DIALOG,
            },
            {
              name: "brokerMode",
              class: "identity",
              cacheKey: false,
              fingerprint: false,
              agentIdentity: false,
              dialog: TEXT_DIALOG,
            },
          ];
          dialogOf(m).labels = [{ field: "brokerMode", text: "Broker mode" }];
        }),
      ),
    ).toEqual([refusal("declared-field-duplicate", `${DECLARED}/1/name`)]);
    expect(refusalSentence(refusal("declared-field-duplicate", `${DECLARED}/1/name`))).toBe(
      `The declared field name at ${DECLARED}/1/name is declared by an earlier entry.`,
    );
  });

  test("a declared name in fields needs one declaration and a declaration needs its name in fields", () => {
    const undeclared = manifest((m) => m.engines[0].connection.fields.push("brokerMode"));
    const unlisted = manifest((m) => {
      m.engines[0].connection.declaredFields = [
        {
          name: "brokerMode",
          class: "identity",
          cacheKey: false,
          fingerprint: false,
          agentIdentity: false,
          dialog: TEXT_DIALOG,
        },
      ];
    });

    expect(refusalsFor(undeclared)).toEqual([refusal("field-not-declared", "/engines/0/connection/fields/5")]);
    expect(refusalSentence(refusal("field-not-declared", "/engines/0/connection/fields/5"))).toBe(
      "The connection field at /engines/0/connection/fields/5 is not a field of the provider contract and no entry of the engine's declaredFields declares it.",
    );
    // An unlisted entry has no label either, since a label may name only a field the engine takes.
    expect(refusalsFor(unlisted)).toEqual([
      refusal("declared-field-label-missing", "/engines/0/connection/declaredFields/0"),
      refusal("declared-field-unlisted", "/engines/0/connection/declaredFields/0/name"),
    ]);
    expect(refusalSentence(refusal("declared-field-unlisted", "/engines/0/connection/declaredFields/0/name"))).toBe(
      "The declared field at /engines/0/connection/declaredFields/0/name is not one of the engine's connection fields.",
    );
    // A core field needs no declaration, and the fixture leaves the declarations out.
    expect(refusalsFor(manifest())).toEqual([]);
    expect(manifest().engines[0].connection.declaredFields).toBeUndefined();
  });

  test("a declared field names how the dialog draws and saves it", () => {
    const DECLARED = "/engines/0/connection/declaredFields";
    const select = { control: { kind: "select", offerNone: true }, save: "trimmed", icon: "globe" };
    const textarea = { control: { kind: "textarea", rows: 8 }, save: "nonEmpty" };
    const admitted = manifest((m) => {
      const connection = connectionOf(m);
      connection.fields.push("tenantRegion", "tenantPhrase", "routeMap");
      connection.declaredFields = [
        {
          name: "tenantRegion",
          class: "identity",
          cacheKey: false,
          fingerprint: false,
          agentIdentity: false,
          dialog: select,
        },
        {
          name: "tenantPhrase",
          class: "secret",
          cacheKey: true,
          fingerprint: false,
          agentIdentity: false,
          dialog: {
            control: { kind: "text", typing: "verbatim", monospace: true },
            save: "nonEmpty",
            icon: "key",
          },
        },
        {
          name: "routeMap",
          class: "public",
          cacheKey: false,
          fingerprint: false,
          agentIdentity: false,
          dialog: textarea,
        },
      ];
      dialogIn(connection).labels = [
        { field: "tenantRegion", text: "Region" },
        { field: "tenantPhrase", text: "Phrase" },
        { field: "routeMap", text: "Route map" },
      ];
      dialogIn(connection).options = [{ field: "tenantRegion", choices: [{ value: "eu", label: "Europe" }] }];
    });
    // Admitted: a declared field of each control, a select with its choices, every field labelled.
    expect(refusalsFor(admitted)).toEqual([]);

    // The dialog member is required, and each of its members.
    expect(
      refusalsFor(
        declaringFields([
          {
            name: "brokerMode",
            class: "public",
            cacheKey: false,
            fingerprint: false,
            agentIdentity: false,
          },
        ]),
      ),
    ).toEqual([refusal("missing-key", `${DECLARED}/0`, "dialog")]);
    // A dialog is an object or null, so a dialog that is neither a well-formed one nor null is one no-variant refusal
    // at the member, as every nullable member of the schema is refused.
    const { save: _save, ...withoutSave } = TEXT_DIALOG;
    expect(
      refusalsFor(
        declaringFields([
          {
            name: "brokerMode",
            class: "public",
            cacheKey: false,
            fingerprint: false,
            agentIdentity: false,
            dialog: withoutSave,
          },
        ]),
      ),
    ).toEqual([refusal("no-variant", `${DECLARED}/0/dialog`)]);
    // A control outside the three, a text box asking to be masked, a compact text box (the smaller box with no label
    // association, which would draw a declared secret unmasked), and a text area of one row or of 21 rows.
    for (const control of [
      { kind: "toggle", choices: ["a"], unset: "a" },
      { ...TEXT_DIALOG.control, typing: "secret" },
      { ...TEXT_DIALOG.control, compact: true },
      { kind: "textarea", rows: 1 },
      { kind: "textarea", rows: 21 },
    ]) {
      const refusals = refusalsFor(
        declaringFields([
          {
            name: "brokerMode",
            class: "public",
            cacheKey: false,
            fingerprint: false,
            agentIdentity: false,
            dialog: { ...TEXT_DIALOG, control },
          },
        ]),
      );
      expect({ control, refusals }).toEqual({
        control,
        refusals: [refusal("no-variant", `${DECLARED}/0/dialog`)],
      });
    }
    // A save rule and an icon outside the dialog's own.
    expect(
      refusalsFor(
        declaringFields([
          {
            name: "brokerMode",
            class: "public",
            cacheKey: false,
            fingerprint: false,
            agentIdentity: false,
            dialog: { ...TEXT_DIALOG, save: "upper" },
          },
        ]),
      ),
    ).toEqual([refusal("no-variant", `${DECLARED}/0/dialog`)]);
    expect(
      refusalsFor(
        declaringFields([
          {
            name: "brokerMode",
            class: "public",
            cacheKey: false,
            fingerprint: false,
            agentIdentity: false,
            dialog: { ...TEXT_DIALOG, icon: "rocket" },
          },
        ]),
      ),
    ).toEqual([refusal("no-variant", `${DECLARED}/0/dialog`)]);
  });

  test("a declared field needs a label, a declared select needs its choices, and a declared secret is a text box", () => {
    const DECLARED = "/engines/0/connection/declaredFields";
    const select = { control: { kind: "select", offerNone: false }, save: "always" };
    const textarea = { control: { kind: "textarea", rows: 4 }, save: "nonEmpty" };

    const unlabelled = declaringFields(
      [
        {
          name: "brokerMode",
          class: "public",
          cacheKey: false,
          fingerprint: false,
          agentIdentity: false,
          dialog: TEXT_DIALOG,
        },
      ],
      false,
    );
    expect(refusalsFor(unlabelled)).toEqual([refusal("declared-field-label-missing", `${DECLARED}/0`)]);
    expect(refusalSentence(refusal("declared-field-label-missing", `${DECLARED}/0`))).toBe(
      `The declared field at ${DECLARED}/0 has no label in the engine's connection dialog, and the dialog has no word of its own for it.`,
    );

    const choiceless = declaringFields([
      {
        name: "brokerMode",
        class: "public",
        cacheKey: false,
        fingerprint: false,
        agentIdentity: false,
        dialog: select,
      },
    ]);
    expect(refusalsFor(choiceless)).toEqual([refusal("options-missing", "/engines/0/connection/fields/5")]);
    const textWithChoices = manifest((m) => {
      connectionOf(m).fields.push("brokerMode");
      connectionOf(m).declaredFields = [
        {
          name: "brokerMode",
          class: "public",
          cacheKey: false,
          fingerprint: false,
          agentIdentity: false,
          dialog: TEXT_DIALOG,
        },
      ];
      dialogOf(m).labels = [{ field: "brokerMode", text: "Broker mode" }];
      dialogOf(m).options = [{ field: "brokerMode", choices: [{ value: "a", label: "A" }] }];
    });
    expect(refusalsFor(textWithChoices)).toEqual([
      refusal("options-not-select", "/engines/0/connection/dialog/options/0/field"),
    ]);
    expect(refusalSentence(refusal("options-not-select", "/engines/0/connection/dialog/options/0/field"))).toBe(
      "The field named at /engines/0/connection/dialog/options/0/field is not drawn as a select, so it takes no choices.",
    );

    // A select a condition reads needs its absent value, as a core select does.
    const conditioned = manifest((m) => {
      const connection = connectionOf(m);
      connection.fields.push("brokerMode");
      connection.declaredFields = [
        {
          name: "brokerMode",
          class: "public",
          cacheKey: false,
          fingerprint: false,
          agentIdentity: false,
          dialog: select,
        },
      ];
      dialogIn(connection).labels = [{ field: "brokerMode", text: "Broker mode" }];
      dialogIn(connection).options = [{ field: "brokerMode", choices: [{ value: "a", label: "A" }] }];
      dialogIn(connection).shownWhen = [{ field: "database", when: { field: "brokerMode", equals: "a" } }];
    });
    expect(refusalsFor(conditioned)).toEqual([
      refusal("absent-value-missing", "/engines/0/connection/dialog/shownWhen/0/when/field"),
    ]);

    // A field declared secret is a text box the dialog can mask; a readable one may be any control.
    for (const dialog of [select, textarea]) {
      const secret = manifest((m) => {
        const connection = connectionOf(m);
        connection.fields.push("brokerMode");
        connection.declaredFields = [
          {
            name: "brokerMode",
            class: "secret",
            cacheKey: true,
            fingerprint: false,
            agentIdentity: false,
            dialog,
          },
        ];
        dialogIn(connection).labels = [{ field: "brokerMode", text: "Broker mode" }];
        dialogIn(connection).options = [{ field: "brokerMode", choices: [{ value: "a", label: "A" }] }];
      });
      const refusals = refusalsFor(secret).filter(
        (found) => "rule" in found && found.rule === "declared-secret-control",
      );
      expect({ dialog, refusals }).toEqual({
        dialog,
        refusals: [refusal("declared-secret-control", `${DECLARED}/0/dialog/control`)],
      });
    }
    expect(refusalSentence(refusal("declared-secret-control", `${DECLARED}/0/dialog/control`))).toBe(
      `The declared field at ${DECLARED}/0/dialog/control is declared secret and drawn by a control other than a text box, which the dialog cannot mask.`,
    );
    expect(
      refusalsFor(
        declaringFields([
          {
            name: "brokerMode",
            class: "identity",
            cacheKey: false,
            fingerprint: false,
            agentIdentity: false,
            dialog: textarea,
          },
        ]),
      ),
    ).toEqual([]);
  });

  test("a declared field states whether the provider cache key frames it, and a secret one states that it does", () => {
    const DECLARED = "/engines/0/connection/declaredFields";
    // Admitted: a readable field either way, a secret one framed.
    expect(
      refusalsFor(
        declaringFields([
          {
            name: "brokerMode",
            class: "identity",
            cacheKey: true,
            fingerprint: false,
            agentIdentity: false,
            dialog: TEXT_DIALOG,
          },
          {
            name: "shownNote",
            class: "public",
            cacheKey: false,
            fingerprint: false,
            agentIdentity: false,
            dialog: TEXT_DIALOG,
          },
          {
            name: "planNote",
            class: "identity",
            cacheKey: false,
            fingerprint: false,
            agentIdentity: false,
            dialog: TEXT_DIALOG,
          },
          {
            name: "tenantToken",
            class: "secret",
            cacheKey: true,
            fingerprint: false,
            agentIdentity: false,
            dialog: TEXT_DIALOG,
          },
        ]),
      ),
    ).toEqual([]);
    // The member is required, and a boolean.
    expect(
      refusalsFor(
        declaringFields([
          {
            name: "brokerMode",
            class: "public",
            fingerprint: false,
            agentIdentity: false,
            dialog: TEXT_DIALOG,
          },
        ]),
      ),
    ).toEqual([refusal("missing-key", `${DECLARED}/0`, "cacheKey")]);
    expect(
      refusalsFor(
        declaringFields([
          {
            name: "brokerMode",
            class: "public",
            cacheKey: "yes",
            fingerprint: false,
            agentIdentity: false,
            dialog: TEXT_DIALOG,
          },
        ]),
      ),
    ).toEqual([refusal("wrong-type", `${DECLARED}/0/cacheKey`)]);
    // Studio frames every field it stores as secret, so a secret field that says otherwise is refused.
    expect(
      refusalsFor(
        declaringFields([
          {
            name: "brokerMode",
            class: "public",
            cacheKey: false,
            fingerprint: false,
            agentIdentity: false,
            dialog: TEXT_DIALOG,
          },
          {
            name: "tenantToken",
            class: "secret",
            cacheKey: false,
            fingerprint: false,
            agentIdentity: false,
            dialog: TEXT_DIALOG,
          },
        ]),
      ),
    ).toEqual([refusal("declared-secret-cache-key", `${DECLARED}/1/cacheKey`)]);
    expect(refusalSentence(refusal("declared-secret-cache-key", `${DECLARED}/1/cacheKey`))).toBe(
      `The declared field at ${DECLARED}/1/cacheKey is declared secret and states that the provider cache key does not frame it, but Studio frames every field it stores as secret.`,
    );
  });

  test("a declared field names its class and roles, and an undeclared role is refused", () => {
    const DECLARED = "/engines/0/connection/declaredFields";
    const roles = { cacheKey: false, fingerprint: false, agentIdentity: false };
    // Admitted: each role either way on a readable field, and seed resolution on a secret one.
    expect(
      refusalsFor(
        declaringFields([
          {
            name: "brokerPort",
            class: "identity",
            ...roles,
            resolvable: true,
            fingerprint: true,
            agentIdentity: true,
            dialog: TEXT_DIALOG,
          },
          { name: "shownNote", class: "public", ...roles, fingerprint: true, dialog: TEXT_DIALOG },
          { name: "planNote", class: "identity", ...roles, agentIdentity: true, dialog: TEXT_DIALOG },
          { name: "tenantToken", class: "secret", ...roles, cacheKey: true, resolvable: true, dialog: TEXT_DIALOG },
        ]),
      ),
    ).toEqual([]);
    // A field whose references are not resolved leaves resolvable out (#3252), and a stated resolvable is true.
    expect(
      refusalsFor(declaringFields([{ name: "brokerMode", class: "public", ...roles, dialog: TEXT_DIALOG }])),
    ).toEqual([]);
    expect(
      refusalsFor(
        declaringFields([{ name: "brokerMode", class: "public", ...roles, resolvable: "yes", dialog: TEXT_DIALOG }]),
      ),
    ).toEqual([refusal("value-not-allowed", `${DECLARED}/0/resolvable`)]);
    // Each other role is required, so a declaration with no decision on one is refused by the schema, and each is a
    // boolean.
    for (const role of ["fingerprint", "agentIdentity"]) {
      const without = Object.fromEntries(Object.entries(roles).filter(([key]) => key !== role));
      expect({
        role,
        refusals: refusalsFor(
          declaringFields([{ name: "brokerMode", class: "public", ...without, dialog: TEXT_DIALOG }]),
        ),
      }).toEqual({ role, refusals: [refusal("missing-key", `${DECLARED}/0`, role)] });
      expect({
        role,
        refusals: refusalsFor(
          declaringFields([{ name: "brokerMode", class: "public", ...roles, [role]: "yes", dialog: TEXT_DIALOG }]),
        ),
      }).toEqual({ role, refusals: [refusal("wrong-type", `${DECLARED}/0/${role}`)] });
    }
    // A role the contract does not name is refused as an unknown member.
    expect(
      refusalsFor(
        declaringFields([{ name: "brokerMode", class: "public", ...roles, auditTrail: true, dialog: TEXT_DIALOG }]),
      ),
    ).toEqual([refusal("unknown-key", `${DECLARED}/0`, "auditTrail")]);
  });

  test("a field declared secret states that neither the fingerprint nor the agent identity frames it", () => {
    const DECLARED = "/engines/0/connection/declaredFields";
    const secret = { class: "secret", cacheKey: true, fingerprint: false, agentIdentity: false };

    expect(
      refusalsFor(
        declaringFields([
          { name: "tenantToken", ...secret, fingerprint: true, dialog: TEXT_DIALOG },
          { name: "tenantPhrase", ...secret, agentIdentity: true, dialog: TEXT_DIALOG },
          { name: "tenantSeal", ...secret, fingerprint: true, agentIdentity: true, dialog: TEXT_DIALOG },
        ]),
      ),
    ).toEqual([
      refusal("declared-secret-fingerprint", `${DECLARED}/0/fingerprint`),
      refusal("declared-secret-agent-identity", `${DECLARED}/1/agentIdentity`),
      refusal("declared-secret-agent-identity", `${DECLARED}/2/agentIdentity`),
      refusal("declared-secret-fingerprint", `${DECLARED}/2/fingerprint`),
    ]);
    expect(refusalSentence(refusal("declared-secret-fingerprint", `${DECLARED}/0/fingerprint`))).toBe(
      `The declared field at ${DECLARED}/0/fingerprint is declared secret and states that the server fingerprint frames it, but Studio frames no field it stores as secret in the fingerprint.`,
    );
    expect(refusalSentence(refusal("declared-secret-agent-identity", `${DECLARED}/1/agentIdentity`))).toBe(
      `The declared field at ${DECLARED}/1/agentIdentity is declared secret and states that the agent's connection identity frames it, but Studio frames no field it stores as secret in the agent identity.`,
    );
  });

  test("an engine's seed-only list may name a field it declares for itself", () => {
    const declaring = (seedOnlyFields: string[]) =>
      manifest((m) => {
        const connection = connectionOf(m);
        connection.fields.push("registerPlan");
        connection.declaredFields = [
          {
            name: "registerPlan",
            class: "public",
            cacheKey: false,
            fingerprint: false,
            agentIdentity: false,
            dialog: TEXT_DIALOG,
          },
        ];
        dialogIn(connection).labels = [{ field: "registerPlan", text: "Register plan" }];
        connection.seedOnly = { ...SEED_ONLY, fields: seedOnlyFields };
      });

    expect(refusalsFor(declaring(["registerPlan"]))).toEqual([]);
    // A declared name of the right form that the engine does not declare is no field of it.
    expect(refusalsFor(declaring(["registerPlan", "otherPlan"]))).toEqual([
      refusal("seed-only-field-undeclared", "/engines/0/connection/seedOnly/fields/1"),
    ]);
  });

  test("an engine may declare hostKeyFingerprint for itself, a name core's connection field vocabulary no longer holds", () => {
    const pinning = manifest((m) => {
      const connection = connectionOf(m);
      connection.fields.push("hostKeyFingerprint");
      connection.declaredFields = [
        {
          name: "hostKeyFingerprint",
          class: "identity",
          cacheKey: true,
          fingerprint: false,
          agentIdentity: false,
          dialog: TEXT_DIALOG,
        },
      ];
      dialogIn(connection).labels = [{ field: "hostKeyFingerprint", text: "Host key fingerprint" }];
    });

    expect(refusalsFor(pinning)).toEqual([]);
  });

  test("an engine may declare dataServers for itself, a name core's connection field vocabulary no longer holds", () => {
    const listing = manifest((m) => {
      const connection = connectionOf(m);
      connection.fields.push("dataServers");
      connection.declaredFields = [
        {
          name: "dataServers",
          class: "identity",
          cacheKey: true,
          resolvable: true,
          fingerprint: false,
          agentIdentity: true,
          dialog: TEXT_DIALOG,
        },
      ];
      dialogIn(connection).labels = [{ field: "dataServers", text: "Data servers" }];
    });

    expect(refusalsFor(listing)).toEqual([]);
  });

  test("an engine may declare authMethod as a select, and location and region, for itself, names core's connection field vocabulary no longer holds", () => {
    const declaring = manifest((m) => {
      const connection = connectionOf(m);
      connection.fields.push("authMethod", "location", "region");
      connection.declaredFields = [
        {
          name: "authMethod",
          class: "public",
          cacheKey: true,
          resolvable: true,
          fingerprint: false,
          agentIdentity: true,
          dialog: { control: { kind: "select", offerNone: false }, save: "always", icon: "key" },
        },
        ...["location", "region"].map((name) => ({
          name,
          class: "public",
          cacheKey: true,
          fingerprint: false,
          agentIdentity: name === "location",
          dialog: TEXT_DIALOG,
        })),
      ];
      dialogIn(connection).labels = [
        { field: "authMethod", text: "Sign-in" },
        { field: "location", text: "Location" },
        { field: "region", text: "Region" },
      ];
      dialogIn(connection).options = [
        {
          field: "authMethod",
          choices: [
            { value: "keypair", label: "Key pair" },
            { value: "pat", label: "Programmatic access token" },
          ],
        },
      ];
    });

    expect(refusalsFor(declaring)).toEqual([]);
    // Listed without its declaration, the name is a field of neither the contract nor the engine.
    const undeclared = manifest((m) => connectionOf(m).fields.push("region"));
    expect(refusalsFor(undeclared)).toEqual([refusal("field-not-declared", "/engines/0/connection/fields/5")]);
  });

  test("an engine may declare namespaces as a cosmetic field and tlsServerName for itself, names core's connection field vocabulary no longer holds", () => {
    const declaring = manifest((m) => {
      const connection = connectionOf(m);
      connection.fields.push("namespaces", "tlsServerName");
      connection.declaredFields = [
        {
          name: "namespaces",
          class: "public",
          cacheKey: true,
          cosmetic: true,
          fingerprint: false,
          agentIdentity: false,
          dialog: TEXT_DIALOG,
        },
        {
          name: "tlsServerName",
          class: "identity",
          cacheKey: false,
          resolvable: true,
          fingerprint: true,
          agentIdentity: true,
          dialog: TEXT_DIALOG,
        },
      ];
      dialogIn(connection).labels = [
        { field: "namespaces", text: "Namespaces" },
        { field: "tlsServerName", text: "TLS server name" },
      ];
    });

    expect(refusalsFor(declaring)).toEqual([]);
    // Listed without its declaration, the name is a field of neither the contract nor the engine.
    const undeclared = manifest((m) => connectionOf(m).fields.push("tlsServerName"));
    expect(refusalsFor(undeclared)).toEqual([refusal("field-not-declared", "/engines/0/connection/fields/5")]);
  });

  test("a cosmetic declared field is public and framed in neither the server fingerprint nor the agent identity", () => {
    const DECLARED = "/engines/0/connection/declaredFields";
    const cosmetic = { class: "public", cacheKey: true, cosmetic: true, fingerprint: false, agentIdentity: false };

    expect(
      refusalsFor(
        declaringFields([
          { name: "shownList", ...cosmetic, dialog: TEXT_DIALOG },
          { name: "shownNote", ...cosmetic, cacheKey: false, dialog: TEXT_DIALOG },
        ]),
      ),
    ).toEqual([]);
    // A field Studio stores as identity or as secret decides which server or as whom, so it is never only cosmetic.
    expect(
      refusalsFor(
        declaringFields([
          { name: "shownList", ...cosmetic, class: "identity", dialog: TEXT_DIALOG },
          { name: "shownSeal", ...cosmetic, class: "secret", dialog: TEXT_DIALOG },
        ]),
      ),
    ).toEqual([
      refusal("declared-cosmetic-class", `${DECLARED}/0/cosmetic`),
      refusal("declared-cosmetic-class", `${DECLARED}/1/cosmetic`),
    ]);
    // Another value of a field the fingerprint or the agent identity frames reaches another server or another catalog.
    expect(
      refusalsFor(
        declaringFields([
          { name: "shownList", ...cosmetic, fingerprint: true, dialog: TEXT_DIALOG },
          { name: "shownNote", ...cosmetic, agentIdentity: true, dialog: TEXT_DIALOG },
        ]),
      ),
    ).toEqual([
      refusal("declared-cosmetic-framed", `${DECLARED}/0/cosmetic`),
      refusal("declared-cosmetic-framed", `${DECLARED}/1/cosmetic`),
    ]);
    expect(refusalSentence(refusal("declared-cosmetic-class", `${DECLARED}/0/cosmetic`))).toBe(
      `The declared field at ${DECLARED}/0/cosmetic is cosmetic but not declared public: a field Studio stores as identity or as secret decides which server a connection reaches or as whom.`,
    );
    expect(refusalSentence(refusal("declared-cosmetic-framed", `${DECLARED}/0/cosmetic`))).toBe(
      `The declared field at ${DECLARED}/0/cosmetic is cosmetic and states that the server fingerprint or the agent's connection identity frames it, but another value of a framed field reaches another server or another catalog.`,
    );
    // A field that is not cosmetic leaves the member out, and a stated cosmetic is true.
    expect(
      refusalsFor(declaringFields([{ name: "shownList", ...cosmetic, cosmetic: "yes", dialog: TEXT_DIALOG }])),
    ).toEqual([refusal("value-not-allowed", `${DECLARED}/0/cosmetic`)]);
  });

  test("an engine may declare securityMode and serverCertificateThumbprint for itself, names core's connection field vocabulary no longer holds", () => {
    const declaring = manifest((m) => {
      const connection = connectionOf(m);
      connection.fields.push("securityMode", "serverCertificateThumbprint");
      connection.declaredFields = ["securityMode", "serverCertificateThumbprint"].map((name) => ({
        name,
        class: "identity",
        cacheKey: true,
        fingerprint: false,
        agentIdentity: false,
        dialog: TEXT_DIALOG,
      }));
      dialogIn(connection).labels = [
        { field: "securityMode", text: "Security mode" },
        { field: "serverCertificateThumbprint", text: "Server certificate" },
      ];
    });

    expect(refusalsFor(declaring)).toEqual([]);
  });

  test("an engine may declare securityPolicyUri, clientCertificatePath and clientPrivateKeyPath for itself, names core's field vocabularies no longer hold", () => {
    const names = ["securityPolicyUri", "clientCertificatePath", "clientPrivateKeyPath"];
    const declaring = manifest((m) => {
      const connection = connectionOf(m);
      connection.declaredFields = names.map((name) => ({
        name,
        class: "identity",
        cacheKey: true,
        fingerprint: false,
        agentIdentity: false,
        dialog: null,
      }));
      connection.seedOnly = { ...SEED_ONLY, fields: names };
      connection.hostPathFields = ["clientCertificatePath", "clientPrivateKeyPath"];
    });

    expect(refusalsFor(declaring)).toEqual([]);
  });

  test("a declared field may state no dialog, and is then one of the engine's seed-only fields and none of its fields", () => {
    const DECLARED = "/engines/0/connection/declaredFields";
    const operatorOnly = (overrides: Json = {}) => ({
      name: "acmePolicy",
      class: "identity",
      cacheKey: true,
      fingerprint: false,
      agentIdentity: false,
      dialog: null,
      ...overrides,
    });
    const declaring = (entries: Json[], seedOnlyFields: string[] | null, listed: string[] = []) =>
      manifest((m) => {
        const connection = connectionOf(m);
        connection.fields.push(...listed);
        connection.declaredFields = entries;
        if (seedOnlyFields === null) delete connection.seedOnly;
        else connection.seedOnly = { ...SEED_ONLY, fields: seedOnlyFields };
      });

    // Set only by the operator's seed file: no dialog, no label, a seed-only field and none of fields.
    expect(refusalsFor(declaring([operatorOnly()], ["acmePolicy"]))).toEqual([]);
    // A secret field with no dialog needs no rule of its own: it is sealed at rest and refused inline like any other.
    expect(refusalsFor(declaring([operatorOnly({ class: "secret" })], ["acmePolicy"]))).toEqual([]);

    // Listed in fields, it would be one the dialog draws and a save writes, which it has no control for.
    const listed = declaring([operatorOnly()], ["acmePolicy"], ["acmePolicy"]);
    expect(refusalsFor(listed)).toEqual([refusal("operator-only-field-listed", `${DECLARED}/0/name`)]);
    expect(refusalSentence(refusal("operator-only-field-listed", `${DECLARED}/0/name`))).toBe(
      `The declared field at ${DECLARED}/0/name states no dialog, so only the operator's seed file sets it, and it is also one of the engine's connection fields, which the dialog draws.`,
    );

    // Outside the seed-only list, nothing could set it: no dialog draws it and a seed file would be refused for it.
    for (const seedOnly of [null, ["database"]]) {
      expect({ seedOnly, refusals: refusalsFor(declaring([operatorOnly()], seedOnly)) }).toEqual({
        seedOnly,
        refusals: [refusal("operator-only-field-not-seed-only", `${DECLARED}/0/name`)],
      });
    }
    expect(refusalSentence(refusal("operator-only-field-not-seed-only", `${DECLARED}/0/name`))).toBe(
      `The declared field at ${DECLARED}/0/name states no dialog, so only the operator's seed file sets it, and it is not one of the engine's seed-only fields, so nothing could set it.`,
    );
  });

  test("a label is required only of a declared field with a dialog", () => {
    const DECLARED = "/engines/0/connection/declaredFields";
    const entry = (dialog: Json | null) => ({
      name: "acmePolicy",
      class: "public",
      cacheKey: false,
      fingerprint: false,
      agentIdentity: false,
      dialog,
    });
    const drawn = declaringFields([entry(TEXT_DIALOG)], false);
    const operatorOnly = manifest((m) => {
      connectionOf(m).declaredFields = [entry(null)];
      connectionOf(m).seedOnly = { ...SEED_ONLY, fields: ["acmePolicy"] };
    });

    expect(refusalsFor(drawn)).toEqual([refusal("declared-field-label-missing", `${DECLARED}/0`)]);
    expect(refusalsFor(operatorOnly)).toEqual([]);
    // A label may name only a field the dialog draws, so an operator-only field can carry none.
    const labelled = manifest((m) => {
      connectionOf(m).declaredFields = [entry(null)];
      connectionOf(m).seedOnly = { ...SEED_ONLY, fields: ["acmePolicy"] };
      dialogOf(m).labels = [{ field: "acmePolicy", text: "Policy" }];
    });
    expect(refusalsFor(labelled)).toEqual([refusal("field-undeclared", "/engines/0/connection/dialog/labels/0/field")]);
  });

  test("secretFields is no name an engine declares", () => {
    const reserved = declaringFields([
      {
        name: "secretFields",
        class: "public",
        cacheKey: false,
        fingerprint: false,
        agentIdentity: false,
        dialog: TEXT_DIALOG,
      },
    ]);

    expect(refusalsFor(reserved)).toEqual([
      refusal("declared-field-reserved", "/engines/0/connection/declaredFields/0/name"),
    ]);
  });

  test("the dialog's labels, hints, placeholders, choices, rules and conditions may name a declared field the engine takes and no other", () => {
    const select = { control: { kind: "select", offerNone: false }, save: "always" };
    const declaring = (change: (connection: Json) => void) =>
      manifest((m) => {
        const connection = connectionOf(m);
        connection.fields.push("brokerMode", "tenantNote");
        connection.declaredFields = [
          {
            name: "brokerMode",
            class: "public",
            cacheKey: false,
            fingerprint: false,
            agentIdentity: false,
            dialog: select,
          },
          {
            name: "tenantNote",
            class: "public",
            cacheKey: false,
            fingerprint: false,
            agentIdentity: false,
            dialog: TEXT_DIALOG,
          },
        ];
        dialogIn(connection).labels = [
          { field: "brokerMode", text: "Broker mode" },
          { field: "tenantNote", text: "Note" },
        ];
        dialogIn(connection).options = [{ field: "brokerMode", choices: [{ value: "a", label: "A" }] }];
        change(connection);
      });

    const admitted = declaring((connection) => {
      dialogIn(connection).order = ["tenantNote", "host", "brokerMode"];
      dialogIn(connection).hints = [{ field: "tenantNote", text: "A note." }];
      dialogIn(connection).placeholders = [{ field: "tenantNote", text: "note" }];
      dialogIn(connection).shownWhen = [{ field: "tenantNote", when: { field: "brokerMode", equals: "a" } }];
      dialogIn(connection).absentValues = [{ field: "brokerMode", value: "a" }];
      connection.fieldRules = [{ field: "tenantNote", required: "Note is required." }];
    });
    expect(refusalsFor(admitted)).toEqual([]);

    // Each list naming a declared-form name the engine does not take is refused as field-undeclared.
    const DIALOG = "/engines/0/connection/dialog";
    const cases: [string, (connection: Json) => void, string][] = [
      ["a label", (c) => dialogIn(c).labels.push({ field: "otherNote", text: "Other" }), `${DIALOG}/labels/2/field`],
      ["a hint", (c) => (dialogIn(c).hints = [{ field: "otherNote", text: "h" }]), `${DIALOG}/hints/0/field`],
      [
        "a placeholder",
        (c) => (dialogIn(c).placeholders = [{ field: "otherNote", text: "" }]),
        `${DIALOG}/placeholders/0/field`,
      ],
      [
        "an options entry",
        (c) => dialogIn(c).options.push({ field: "otherNote", choices: [{ value: "a", label: "A" }] }),
        `${DIALOG}/options/1/field`,
      ],
      ["an order item", (c) => (dialogIn(c).order = ["otherNote"]), `${DIALOG}/order/0`],
      [
        "a condition",
        (c) => (dialogIn(c).shownWhen = [{ field: "otherNote", when: { field: "brokerMode", equals: "a" } }]),
        `${DIALOG}/shownWhen/0/field`,
      ],
      [
        "a field rule",
        (c) => (c.fieldRules = [{ field: "otherNote", required: "r" }]),
        "/engines/0/connection/fieldRules/0/field",
      ],
    ];
    for (const [name, change, pointer] of cases) {
      const refusals = refusalsFor(declaring(change)).filter(
        (found) => "rule" in found && found.rule === "field-undeclared",
      );
      expect({ name, refusals }).toEqual({ name, refusals: [refusal("field-undeclared", pointer)] });
    }
    // A name of neither form is refused by the schema at the entry's field.
    expect(refusalsFor(declaring((c) => (dialogIn(c).hints = [{ field: "Other_note", text: "h" }])))).toEqual([
      refusal("no-variant", `${DIALOG}/hints/0/field`),
    ]);
  });

  test("a host path field is a field the engine declares with no dialog and a class other than secret", () => {
    const HOST_PATHS = "/engines/0/connection/hostPathFields";
    const field = (name: string, overrides: Json = {}) => ({
      name,
      class: "identity",
      cacheKey: true,
      fingerprint: false,
      agentIdentity: false,
      dialog: null,
      ...overrides,
    });
    /** The fixture declaring `declared`, its operator-only ones as seed-only fields, naming `hostPaths`. */
    const claiming = (declared: Json[], hostPaths: string[]) =>
      manifest((m) => {
        const connection = connectionOf(m);
        const drawn = declared.filter((entry) => entry.dialog !== null);
        connection.fields.push(...drawn.map((entry) => entry.name));
        if (drawn.length > 0) {
          dialogIn(connection).labels = drawn.map((entry) => ({ field: entry.name, text: `The ${entry.name}` }));
        }
        connection.declaredFields = declared;
        const operatorOnly = declared.filter((entry) => entry.dialog === null).map((entry) => entry.name);
        if (operatorOnly.length > 0) connection.seedOnly = { ...SEED_ONLY, fields: operatorOnly };
        connection.hostPathFields = hostPaths;
      });

    // Admitted: two operator-only fields of the engine's own names, identity and public.
    expect(
      refusalsFor(
        claiming(
          [field("acmeCertificatePath"), field("acmeKeyPath", { class: "public" })],
          ["acmeCertificatePath", "acmeKeyPath"],
        ),
      ),
    ).toEqual([]);
    // A name the engine does not declare, and a field the dialog draws, which a browser could set.
    expect(refusalsFor(claiming([field("acmeCertificatePath")], ["acmeCertificatePath", "acmeKeyPath"]))).toEqual([
      refusal("host-path-field-undeclared", `${HOST_PATHS}/1`),
    ]);
    expect(refusalsFor(claiming([field("acmeKeyPath", { dialog: TEXT_DIALOG })], ["acmeKeyPath"]))).toEqual([
      refusal("host-path-field-undeclared", `${HOST_PATHS}/0`),
    ]);
    expect(refusalSentence(refusal("host-path-field-undeclared", `${HOST_PATHS}/0`))).toBe(
      `The host path field at ${HOST_PATHS}/0 is not a field the engine declares with no dialog, which only the operator's seed file sets.`,
    );
    // A field declared secret: its path would be sealed at rest and quoted by no refusal.
    expect(refusalsFor(claiming([field("acmeKeyPath", { class: "secret" })], ["acmeKeyPath"]))).toEqual([
      refusal("host-path-field-secret", `${HOST_PATHS}/0`),
    ]);
    expect(refusalSentence(refusal("host-path-field-secret", `${HOST_PATHS}/0`))).toBe(
      `The host path field at ${HOST_PATHS}/0 is declared secret, but a host path is stored readable: the file it names holds the secret, never the path.`,
    );
  });

  test.each([
    ["a label", "labels", { field: "warehouse", text: "Warehouse" }],
    ["a hint", "hints", { field: "warehouse", text: "w" }],
    ["a placeholder", "placeholders", { field: "warehouse", text: "" }],
    ["an options entry", "options", { field: "authMethod", choices: [{ value: "PLAIN", label: "PLAIN" }] }],
  ])("%s for a field the engine does not take is refused as field-undeclared", (_name, list, entry) => {
    const changed = manifest((m) => (dialogOf(m)[list] = [entry]));

    expect(refusalsFor(changed)).toEqual([refusal("field-undeclared", `/engines/0/connection/dialog/${list}/0/field`)]);
  });

  test("an order item naming a field the engine does not take is refused as field-undeclared", () => {
    const changed = manifest((m) => (dialogOf(m).order = ["host", "warehouse"]));

    expect(refusalsFor(changed)).toEqual([refusal("field-undeclared", "/engines/0/connection/dialog/order/1")]);
  });

  test("a condition on, or reading, a field the engine does not take is refused as field-undeclared", () => {
    const shown = manifest((m) => {
      signInShaped(m);
      dialogOf(m).shownWhen.push({ field: "region", when: { field: "authMethod", equals: "pat" } });
    });
    const read = manifest((m) => {
      signInShaped(m);
      dialogOf(m).shownWhen[1].when.field = "region";
    });

    expect(refusalsFor(shown)).toEqual([refusal("field-undeclared", "/engines/0/connection/dialog/shownWhen/2/field")]);
    expect(refusalsFor(read)).toEqual([
      refusal("field-undeclared", "/engines/0/connection/dialog/shownWhen/1/when/field"),
    ]);
  });

  test("two entries of one list naming one field are refused as dialog-entry-duplicate at the second", () => {
    const changed = manifest(
      (m) =>
        (dialogOf(m).labels = [
          { field: "password", text: "Token" },
          { field: "user", text: "Login" },
          { field: "password", text: "Secret" },
        ]),
    );
    const across = manifest((m) => {
      dialogOf(m).labels = [{ field: "password", text: "Token" }];
      dialogOf(m).hints = [{ field: "password", text: "A token." }];
    });

    expect(refusalsFor(changed)).toEqual([
      refusal("dialog-entry-duplicate", "/engines/0/connection/dialog/labels/2/field"),
    ]);
    expect(refusalsFor(across)).toEqual([]);
  });

  test("an engine may declare authSource, localDataCenter, serviceName and instanceName for itself, two behind Advanced, names core's connection field vocabulary no longer holds", () => {
    const open = { control: { kind: "text", typing: "free", monospace: true }, save: "nonEmpty" };
    const advanced = { control: { kind: "text", typing: "free" }, save: "nonEmpty", advanced: true };
    const declaring = manifest((m) => {
      const connection = connectionOf(m);
      connection.fields.push("authSource", "localDataCenter", "serviceName", "instanceName");
      connection.declaredFields = [
        { name: "authSource", class: "identity", cacheKey: true, fingerprint: false, agentIdentity: true },
        { name: "localDataCenter", class: "public", cacheKey: false, fingerprint: false, agentIdentity: false },
        { name: "serviceName", class: "identity", cacheKey: false, fingerprint: true, agentIdentity: true },
        { name: "instanceName", class: "identity", cacheKey: false, fingerprint: true, agentIdentity: true },
      ].map((entry, index) => ({ ...entry, dialog: index < 2 ? { ...open, icon: "key" } : advanced }));
      dialogIn(connection).labels = [
        { field: "authSource", text: "Authentication Database" },
        { field: "localDataCenter", text: "Local Data Center" },
        { field: "serviceName", text: "Service Name" },
        { field: "instanceName", text: "Instance Name" },
      ];
    });

    expect(refusalsFor(declaring)).toEqual([]);
    // Listed without its declaration, each name is a field of neither the contract nor the engine.
    for (const name of ["authSource", "localDataCenter", "serviceName", "instanceName"]) {
      const undeclared = manifest((m) => connectionOf(m).fields.push(name));
      expect({ name, refusals: refusalsFor(undeclared) }).toEqual({
        name,
        refusals: [refusal("field-not-declared", "/engines/0/connection/fields/5")],
      });
    }
  });

  test("an engine may declare apiKeyId and apiKeySecret as secret fields for itself, names core's connection field vocabulary no longer holds", () => {
    const declaring = manifest((m) => {
      const connection = connectionOf(m);
      connection.fields.push("apiKeyId", "apiKeySecret");
      connection.declaredFields = [
        ["apiKeyId", "unfilled", "key"],
        ["apiKeySecret", "verbatim", "shield"],
      ].map(([name, typing, icon]) => ({
        name,
        class: "secret",
        cacheKey: true,
        resolvable: true,
        fingerprint: false,
        agentIdentity: false,
        dialog: { control: { kind: "text", typing, monospace: true }, save: "nonEmpty", icon },
      }));
      dialogIn(connection).labels = [
        { field: "apiKeyId", text: "API Key ID" },
        { field: "apiKeySecret", text: "API Key Secret" },
      ];
    });

    expect(refusalsFor(declaring)).toEqual([]);
    // Listed without its declaration, each name is a field of neither the contract nor the engine.
    for (const name of ["apiKeyId", "apiKeySecret"]) {
      const undeclared = manifest((m) => connectionOf(m).fields.push(name));
      expect({ name, refusals: refusalsFor(undeclared) }).toEqual({
        name,
        refusals: [refusal("field-not-declared", "/engines/0/connection/fields/5")],
      });
    }
  });

  test("a field superseding the agent credential is a contract field or one the engine declares for itself (#3309)", () => {
    const superseding = (fields: string[]) => {
      const changed = kafkaManifest();
      connectionOf(changed).agentCredential = { supersededBy: fields };
      return changed;
    };

    // Kafka declares its SASL mechanism for itself, so the name may supersede the agent credential, as a contract
    // field may.
    expect(refusalsFor(superseding(["password", "saslMechanism"]))).toEqual([]);
    // A name of the declared field form the engine does not declare is no field its provider signs in with.
    expect(refusalsFor(superseding(["saslMechanism", "apiKeyId"]))).toEqual([
      refusal("superseding-field-undeclared", "/engines/0/connection/agentCredential/supersededBy/1"),
    ]);
    expect(
      refusalSentence(refusal("superseding-field-undeclared", "/engines/0/connection/agentCredential/supersededBy/1")),
    ).toBe(
      "The superseding field at /engines/0/connection/agentCredential/supersededBy/1 is neither a field of the contract's closed vocabulary nor a field the engine declares for itself.",
    );
    // A name of neither form is refused by the schema.
    expect(refusalsFor(superseding(["Not-A-Field"]))).toEqual([
      refusal("no-variant", "/engines/0/connection/agentCredential/supersededBy/0"),
    ]);
  });

  test("a declared field drawn behind Advanced is a text box with no icon", () => {
    const DECLARED = "/engines/0/connection/declaredFields";
    const field = (name: string, dialog: Json) => ({
      name,
      class: "public",
      cacheKey: false,
      fingerprint: false,
      agentIdentity: false,
      dialog: { save: "nonEmpty", ...dialog, advanced: true },
    });
    const text = { kind: "text", typing: "free" };

    expect(refusalsFor(declaringFields([field("tenantNote", { control: text })]))).toEqual([]);
    // The accordion draws the smaller box with no icon: a select, a text area or an icon has no place there.
    expect(
      refusalsFor(
        declaringFields([
          field("tenantNote", { control: { kind: "textarea", rows: 4 } }),
          field("tenantMark", { control: text, icon: "key" }),
        ]),
      ),
    ).toEqual([
      refusal("declared-advanced-control", `${DECLARED}/0/dialog/advanced`),
      refusal("declared-advanced-icon", `${DECLARED}/1/dialog/advanced`),
    ]);
    const select = manifest((m) => {
      connectionOf(m).fields.push("tenantMode");
      connectionOf(m).declaredFields = [field("tenantMode", { control: { kind: "select", offerNone: true } })];
      dialogOf(m).labels = [{ field: "tenantMode", text: "Mode" }];
      dialogOf(m).options = [{ field: "tenantMode", choices: [{ value: "a", label: "A" }] }];
    });
    expect(refusalsFor(select)).toEqual([refusal("declared-advanced-control", `${DECLARED}/0/dialog/advanced`)]);
    expect(refusalSentence(refusal("declared-advanced-control", `${DECLARED}/0/dialog/advanced`))).toBe(
      `The declared field at ${DECLARED}/0/dialog/advanced is drawn behind Advanced but is not a text box: the Advanced accordion draws only the smaller text box.`,
    );
    expect(refusalSentence(refusal("declared-advanced-icon", `${DECLARED}/1/dialog/advanced`))).toBe(
      `The declared field at ${DECLARED}/1/dialog/advanced is drawn behind Advanced and names an icon, but the Advanced accordion draws its boxes with no icon.`,
    );
  });

  test("a select field the engine takes with no options is refused as options-missing", () => {
    const changed = declaringFields([SIGN_IN_SELECT]);

    expect(refusalsFor(changed)).toEqual([refusal("options-missing", "/engines/0/connection/fields/5")]);
  });

  test("two choices of one field with one value are refused as option-value-duplicate at the second", () => {
    const changed = manifest((m) => {
      connectionOf(m).fields.push("authMethod");
      connectionOf(m).declaredFields = [SIGN_IN_SELECT];
      dialogOf(m).labels = [{ field: "authMethod", text: "Sign-in" }];
      dialogOf(m).options = [
        {
          field: "authMethod",
          choices: [
            { value: "PLAIN", label: "PLAIN" },
            { value: "SCRAM-SHA-256", label: "SCRAM" },
            { value: "PLAIN", label: "Plain text" },
          ],
        },
      ];
    });

    expect(refusalsFor(changed)).toEqual([
      refusal("option-value-duplicate", "/engines/0/connection/dialog/options/0/choices/2/value"),
    ]);
  });

  test("a condition reading a field that has a condition of its own is refused as shown-when-chained", () => {
    const chained = manifest((m) => {
      signInShaped(m);
      dialogOf(m).shownWhen.push({ field: "warehouse", when: { field: "privateKey", equals: "x" } });
    });
    const itself = manifest((m) => {
      signInShaped(m);
      dialogOf(m).shownWhen.push({ field: "warehouse", when: { field: "warehouse", equals: "x" } });
    });

    expect(refusalsFor(chained)).toEqual([
      refusal("shown-when-chained", "/engines/0/connection/dialog/shownWhen/2/when/field"),
    ]);
    expect(refusalsFor(itself)).toEqual([
      refusal("shown-when-chained", "/engines/0/connection/dialog/shownWhen/2/when/field"),
    ]);
  });

  test("a condition on a select naming a value none of its choices is refused as shown-when-value-not-an-option", () => {
    const changed = manifest((m) => {
      signInShaped(m);
      dialogOf(m).shownWhen[1].when.equals = "oauth";
    });

    expect(refusalsFor(changed)).toEqual([
      refusal("shown-when-value-not-an-option", "/engines/0/connection/dialog/shownWhen/1/when/equals"),
    ]);
  });

  test("an absent value that is none of its field's choices is refused as absent-value-not-an-option", () => {
    const changed = manifest((m) => {
      signInShaped(m);
      dialogOf(m).absentValues[0].value = "oauth";
    });

    expect(refusalsFor(changed)).toEqual([
      refusal("absent-value-not-an-option", "/engines/0/connection/dialog/absentValues/0/value"),
    ]);
  });

  test("an absent value for a field no condition reads is refused as absent-value-unread", () => {
    const changed = manifest((m) => {
      signInShaped(m);
      dialogOf(m).absentValues.push({ field: "warehouse", value: "compute" });
    });

    expect(refusalsFor(changed)).toEqual([
      refusal("absent-value-unread", "/engines/0/connection/dialog/absentValues/1/field"),
    ]);
  });

  test("a select field a condition reads with no absent value is refused as absent-value-missing", () => {
    const changed = manifest((m) => {
      signInShaped(m);
      delete dialogOf(m).absentValues;
    });
    const textField = manifest((m) => {
      signInShaped(m);
      dialogOf(m).shownWhen.push({ field: "warehouse", when: { field: "user", equals: "admin" } });
    });

    expect(refusalsFor(changed)).toEqual([
      refusal("absent-value-missing", "/engines/0/connection/dialog/shownWhen/0/when/field"),
      refusal("absent-value-missing", "/engines/0/connection/dialog/shownWhen/1/when/field"),
    ]);
    expect(refusalsFor(textField)).toEqual([]);
  });

  test("URI schemes on an engine without a host field are refused as host-uri-schemes-without-host", () => {
    const changed = manifest((m) => {
      connectionOf(m).fields = ["user", "password", "database"];
      connectionOf(m).hostUriSchemes = ["https"];
    });
    const withHost = manifest((m) => (connectionOf(m).hostUriSchemes = ["https", "http"]));

    expect(refusalsFor(changed)).toEqual([
      refusal("host-uri-schemes-without-host", "/engines/0/connection/hostUriSchemes"),
    ]);
    expect(refusalsFor(withHost)).toEqual([]);
  });

  test("an engine states that its host is an endpoint URL as one to eight schemes, each a lower-case scheme and a default port where it has one", () => {
    const AT = "/engines/0/connection/hostEndpoint";
    const stated = (hostEndpoint: unknown) =>
      refusalsFor(
        manifest((m) => {
          urlHosted(m);
          connectionOf(m).hostEndpoint = hostEndpoint;
        }),
      );
    const scheme = (name: string, defaultPort: unknown = 4840) => ({ scheme: name, defaultPort });
    const portless = (name: string) => ({ scheme: name });
    const eight = Array.from({ length: 8 }, (_, index) => scheme(`acme${index}.tcp`));

    expect(refusalsFor(manifest())).toEqual([]);
    expect(stated({ schemes: [scheme("acme.tcp")] })).toEqual([]);
    expect(stated({ schemes: [portless("acme.tcp")] })).toEqual([]);
    expect(stated({ schemes: [scheme("acme.tcp", null)] })).toEqual([
      refusal("default-stated", `${AT}/schemes/0/defaultPort`),
    ]);
    expect(stated({ schemes: eight })).toEqual([]);

    expect(stated(null)).toEqual([refusal("wrong-type", AT)]);
    expect(stated("acme.tcp")).toEqual([refusal("wrong-type", AT)]);
    expect(stated({})).toEqual([refusal("missing-key", AT, "schemes")]);
    expect(stated({ schemes: [] })).toEqual([refusal("too-few", `${AT}/schemes`)]);
    expect(stated({ schemes: [...eight, scheme("acme8.tcp")] })).toEqual([refusal("too-many", `${AT}/schemes`)]);
    expect(stated({ schemes: [scheme("acme.tcp")], extra: true })).toEqual([refusal("unknown-key", AT, "extra")]);
    expect(stated({ schemes: [{ ...scheme("acme.tcp"), extra: true }] })).toEqual([
      refusal("unknown-key", `${AT}/schemes/0`, "extra"),
    ]);
    expect(stated({ schemes: [scheme("ACME.tcp")] })).toEqual([refusal("pattern-mismatch", `${AT}/schemes/0/scheme`)]);
    expect(stated({ schemes: [scheme(`a${"b".repeat(32)}`)] })).toEqual([
      refusal("pattern-mismatch", `${AT}/schemes/0/scheme`),
    ]);
    for (const [defaultPort, rule] of [
      [0, "out-of-range"],
      [65536, "out-of-range"],
      ["4840", "wrong-type"],
    ] as const) {
      expect(stated({ schemes: [scheme("acme.tcp", defaultPort)] })).toEqual([
        refusal(rule, `${AT}/schemes/0/defaultPort`),
      ]);
    }
    expect(stated({ schemes: [{ defaultPort: 4840 }] })).toEqual([refusal("missing-key", `${AT}/schemes/0`, "scheme")]);
  });

  test("a host endpoint is refused without a host field, beside a port field, a host URI scheme or a URL form, with a scheme listed twice, and with a scheme whose URL reader rewrites hosts", () => {
    const AT = "/engines/0/connection/hostEndpoint";
    const schemes = (...names: string[]) => ({ schemes: names.map((scheme) => ({ scheme, defaultPort: 4840 })) });
    const stated = (change: (connection: Json) => void) =>
      refusalsFor(
        manifest((m) => {
          urlHosted(m);
          connectionOf(m).hostEndpoint = schemes("acme.tcp");
          change(connectionOf(m));
        }),
      );

    expect(stated((connection) => (connection.fields = ["user", "password", "database"]))).toEqual([
      refusal("host-endpoint-without-host", AT),
    ]);
    expect(stated((connection) => (connection.fields = ["host", "port", "user"]))).toEqual([
      refusal("host-endpoint-with-port", AT),
    ]);
    expect(stated((connection) => (connection.hostUriSchemes = ["https"]))).toEqual([
      refusal("host-endpoint-with-host-uri-schemes", AT),
    ]);
    // A URL form fills a port, which the engine does not take, so its own rule refuses it as well.
    expect(
      stated((connection) => (connection.connectionString = { paste: urlFormPaste([["exampledb", 7443, null]]) })),
    ).toEqual([
      refusal("url-form-field-undeclared", "/engines/0/connection/connectionString/paste/urlForm"),
      refusal("host-endpoint-with-url-form", AT),
    ]);
    expect(stated((connection) => (connection.hostEndpoint = schemes("acme.tcp", "acme.ssl", "acme.tcp")))).toEqual([
      refusal("host-endpoint-scheme-duplicate", `${AT}/schemes/2/scheme`),
    ]);
    for (const special of ["http", "https", "ws", "wss", "ftp", "file"]) {
      expect(stated((connection) => (connection.hostEndpoint = schemes("acme.tcp", special)))).toEqual([
        refusal("host-endpoint-special-scheme", `${AT}/schemes/1/scheme`),
      ]);
    }
    const declaration = manifest((m) => {
      urlHosted(m);
      connectionOf(m).fields = ["host", "port"];
      connectionOf(m).hostEndpoint = schemes("https");
    }).engines[0];
    expect(validator.validateEngine(declaration)).toEqual({
      admitted: false,
      refusals: [
        refusal("host-endpoint-with-port", "/connection/hostEndpoint"),
        refusal("host-endpoint-special-scheme", "/connection/hostEndpoint/schemes/0/scheme"),
      ],
    });
  });

  test("an engine states that its host is a name of its own as one to eight forms, each a pattern and the host it names, and the sentence a text no form reads is refused with", () => {
    const AT = "/engines/0/connection/hostReading";
    const form = (source = "^([a-z0-9-]+)$", host = "$1.acme-cloud.example") => ({
      pattern: { source, flags: "" },
      host,
    });
    const reading = (forms: unknown[] = [form()], refusal = "Enter an account such as acme-1. Nothing was sent.") => ({
      forms,
      refusal,
    });
    const stated = (hostReading: unknown, change: (connection: Json) => void = () => {}) =>
      refusalsFor(
        manifest((m) => {
          connectionOf(m).sshTunnel = {
            offered: false,
            refusal: "Acme Cloud is reached over HTTPS. Turn the tunnel off.",
          };
          connectionOf(m).hostReading = hostReading;
          change(connectionOf(m));
        }),
      );

    expect(stated(reading())).toEqual([]);
    expect(stated(reading(Array.from({ length: 8 }, () => form())))).toEqual([]);
    expect(stated(reading(Array.from({ length: 9 }, () => form())))).toEqual([refusal("too-many", `${AT}/forms`)]);
    expect(stated(reading([]))).toEqual([refusal("too-few", `${AT}/forms`)]);
    expect(stated(reading([form()], ""))).toEqual([refusal("out-of-range", `${AT}/refusal`)]);
    expect(stated({ forms: [form()] })).toEqual([refusal("missing-key", AT, "refusal")]);
    expect(stated({ ...reading(), extra: true })).toEqual([refusal("unknown-key", AT, "extra")]);
    expect(stated(reading([{ ...form(), extra: true }]))).toEqual([refusal("unknown-key", `${AT}/forms/0`, "extra")]);
    expect(stated(reading([form("^(a$")]))).toEqual([refusal("pattern-invalid", `${AT}/forms/0/pattern/source`)]);
    expect(stated(reading([form("^(?<name>a)$")]))).toEqual([
      refusal("pattern-not-portable", `${AT}/forms/0/pattern/source`),
    ]);

    expect(stated(reading(), (connection) => (connection.fields = ["user", "password", "database"]))).toEqual([
      refusal("host-reading-without-host", AT),
    ]);
    expect(stated(reading(), (connection) => (connection.sshTunnel = { offered: true }))).toEqual([
      refusal("host-reading-with-ssh-tunnel", AT),
    ]);
    expect(stated(reading(), (connection) => (connection.hostUriSchemes = ["https"]))).toEqual([
      refusal("host-reading-with-host-uri-schemes", AT),
    ]);
    expect(
      stated(reading(), (connection) => {
        urlHosted({ engines: [{ connection }] });
        connection.hostEndpoint = { schemes: [{ scheme: "acme.tcp" }] };
      }),
    ).toEqual([refusal("host-reading-with-host-endpoint", AT)]);
  });

  test("a billed compute field the engine does not take is refused", () => {
    const AT = "/engines/0/connection/billedCompute";
    const billed = (fields: string[], hostDomains: string[] = []) =>
      refusalsFor(
        manifest((m) => {
          connectionOf(m).fields = ["host", "port", "user", "password", "database", "warehouse"];
          connectionOf(m).billedCompute = { resumedWhen: "named", fields, hostDomains };
        }),
      );

    expect(billed(["warehouse"], [".cloud.example.com"])).toEqual([]);
    expect(billed(["schema"])).toEqual([refusal("billed-compute-field-not-taken", `${AT}/fields/0`)]);
    // A port or a cleartext consent holds no text a request could name billed compute by.
    expect(billed(["warehouse", "port", "allowInsecureAuth"])).toEqual([
      refusal("billed-compute-field-not-taken", `${AT}/fields/1`),
      refusal("billed-compute-field-not-taken", `${AT}/fields/2`),
    ]);
    expect(billed([], [])).toEqual([refusal("billed-compute-names-nothing", AT)]);
    expect(refusalsFor(manifest((m) => (connectionOf(m).billedCompute = { resumedWhen: "always" })))).toEqual([]);
  });

  test("a billed compute host domain without a leading dot is refused", () => {
    const AT = "/engines/0/connection/billedCompute";
    const domains = (hostDomains: string[]) =>
      refusalsFor(manifest((m) => (connectionOf(m).billedCompute = { resumedWhen: "named", fields: [], hostDomains })));

    expect(domains([".cloud.example.com", ".example.cn"])).toEqual([]);
    for (const domain of ["cloud.example.com", ".com", ".Cloud.example.com", "..example.com", ".example.com."]) {
      expect([domain, domains([domain])]).toEqual([domain, [refusal("no-variant", AT)]]);
    }
  });

  test("a credential warning on a field the engine does not take is refused as credential-warning-field-undeclared", () => {
    const changed = manifest((m) => {
      connectionOf(m).fields = ["host", "port", "password"];
      connectionOf(m).credentialWarnings = [
        { kind: "no-secret", message: randomUUID() },
        { kind: "pair", user: "admin", password: randomUUID(), message: randomUUID() },
      ];
    });
    const noPassword = manifest((m) => {
      connectionOf(m).fields = ["host", "port", "user"];
      connectionOf(m).credentialWarnings = [
        { kind: "jwt", noExp: true, access: [], message: randomUUID() },
        { kind: "no-secret", message: randomUUID() },
        { kind: "pair", user: "admin", password: randomUUID(), message: randomUUID() },
      ];
    });

    expect(refusalsFor(changed)).toEqual([
      refusal("credential-warning-field-undeclared", "/engines/0/connection/credentialWarnings/1"),
    ]);
    expect(refusalsFor(noPassword)).toEqual([
      refusal("credential-warning-field-undeclared", "/engines/0/connection/credentialWarnings/0"),
      refusal("credential-warning-field-undeclared", "/engines/0/connection/credentialWarnings/1"),
      refusal("credential-warning-field-undeclared", "/engines/0/connection/credentialWarnings/2"),
    ]);
  });

  test("a second no-secret warning is refused as no-secret-warning-duplicate", () => {
    const changed = manifest(
      (m) =>
        (connectionOf(m).credentialWarnings = [
          { kind: "no-secret", message: randomUUID() },
          { kind: "jwt", noExp: true, access: ["m"], message: randomUUID() },
          { kind: "no-secret", message: randomUUID() },
        ]),
    );

    expect(refusalsFor(changed)).toEqual([
      refusal("no-secret-warning-duplicate", "/engines/0/connection/credentialWarnings/2"),
    ]);
  });

  test("a field rule for a field the engine does not take is refused as field-undeclared", () => {
    const changed = manifest(
      (m) =>
        (connectionOf(m).fieldRules = [
          fieldRule("host", { required: randomUUID() }),
          fieldRule("warehouse", { format: format("^[a-z]+$") }),
        ]),
    );

    expect(refusalsFor(changed)).toEqual([refusal("field-undeclared", "/engines/0/connection/fieldRules/1/field")]);
  });

  test("two field rules naming one field are refused as field-rule-duplicate at the second", () => {
    const changed = manifest(
      (m) =>
        (connectionOf(m).fieldRules = [
          fieldRule("host", { required: randomUUID() }),
          fieldRule("user", { required: randomUUID() }),
          fieldRule("host", { format: format("^[a-z]+$") }),
        ]),
    );

    expect(refusalsFor(changed)).toEqual([refusal("field-rule-duplicate", "/engines/0/connection/fieldRules/2/field")]);
  });

  test("a rule that states only its field is refused as field-rule-empty", () => {
    const changed = manifest(
      (m) => (connectionOf(m).fieldRules = [fieldRule("user", { required: randomUUID() }), fieldRule("host")]),
    );

    expect(refusalsFor(changed)).toEqual([refusal("field-rule-empty", "/engines/0/connection/fieldRules/1")]);
  });

  test("a pattern that does not compile is refused as pattern-invalid", () => {
    const source = `^(${randomUUID()}`;
    const changed = manifest((m) => (connectionOf(m).fieldRules = [fieldRule("host", { format: format(source) })]));
    const notUnicode = manifest(
      (m) => (connectionOf(m).fieldRules = [fieldRule("host", { format: format("^\\p{L$", "u") })]),
    );
    const plain = manifest((m) => (connectionOf(m).fieldRules = [fieldRule("host", { format: format("^\\p{L$") })]));

    const refusals = refusalsFor(changed);
    expect(refusals).toEqual([refusal("pattern-invalid", "/engines/0/connection/fieldRules/0/format/pattern/source")]);
    expect(refusalsFor(notUnicode)).toEqual([
      refusal("pattern-invalid", "/engines/0/connection/fieldRules/0/format/pattern/source"),
    ]);
    expect(refusalsFor(plain)).toEqual([]);
    const sentence = refusalSentence(refusals[0] as ManifestRefusal);
    expect(sentence).not.toContain(source);
    expect(sentence).not.toContain("Unterminated");
    expect(sentence).not.toContain("Invalid regular expression");
  });

  test("a trailing limit clause that does not compile is refused as pattern-invalid", () => {
    const source = `\\s+(${randomUUID()}\\s*$`;
    const changed = manifest((m) => (grammarOf(m).trailingLimitClauses = [clause("LIMIT"), { source, flags: "i" }]));
    const notUnicode = manifest((m) => (grammarOf(m).trailingLimitClauses = [clause("\\p{L", "iu")]));
    const plain = manifest((m) => (grammarOf(m).trailingLimitClauses = [clause("\\p{L")]));

    const refusals = refusalsFor(changed);
    expect(refusals).toEqual([refusal("pattern-invalid", `${SQL_TEXT}/grammar/trailingLimitClauses/1/source`)]);
    expect(refusalsFor(notUnicode)).toEqual([
      refusal("pattern-invalid", `${SQL_TEXT}/grammar/trailingLimitClauses/0/source`),
    ]);
    expect(refusalsFor(plain)).toEqual([]);
    const sentence = refusalSentence(refusals[0] as ManifestRefusal);
    expect(sentence).not.toContain(source);
    expect(sentence).not.toContain("Invalid regular expression");
  });

  test("an unpaged ending is held to the rules the schema cannot state, at its pointer", () => {
    const source = `\\b(${randomUUID()}$`;
    const changed = manifest(
      (m) =>
        (sqlTextOf(m).paging = {
          clause: "limit-offset",
          unpagedEndings: [
            { source: "\\bKEEP$", flags: "i" },
            { source, flags: "i" },
          ],
        }),
    );
    const notUnicode = manifest(
      (m) => (sqlTextOf(m).paging = { clause: "limit-offset", unpagedEndings: [{ source: "\\p{L$", flags: "iu" }] }),
    );

    const refusals = refusalsFor(changed);
    expect(refusals).toEqual([refusal("pattern-invalid", `${SQL_TEXT}/paging/unpagedEndings/1/source`)]);
    expect(refusalsFor(notUnicode)).toEqual([refusal("pattern-invalid", `${SQL_TEXT}/paging/unpagedEndings/0/source`)]);
    expect(refusalSentence(refusals[0] as ManifestRefusal)).not.toContain(source);
  });

  // Two forms every runtime this pattern reaches does not read alike: an inline modifier group and a named group, both
  // compiled by the Bun and Node.js that validate, and neither by every browser Studio supports. The refusal is the
  // validator's own scanner, never a runtime's refusal, so this case reaches the same step on every platform.
  test("a clause pattern holding an inline modifier group or a named group is refused as pattern-not-portable, though it compiles here", () => {
    const refused = ["(?i:FORMAT)", "(?-i:FORMAT)", "(?<word>FORMAT)", "(?:A|(?i:B))"];
    const admitted = [
      "(?:FORMAT)",
      "(?=FORMAT)",
      "(?!FORMAT)",
      "(?<=A)FORMAT",
      "(?<!A)FORMAT",
      "\\(?<A",
      "[(?<]FORMAT",
    ];
    for (const words of refused) {
      const asClause = manifest((m) => (grammarOf(m).trailingLimitClauses = [clause("LIMIT"), clause(words)]));
      const asEnding = manifest(
        (m) =>
          (sqlTextOf(m).paging = { clause: "limit-offset", unpagedEndings: [{ source: `\\b${words}$`, flags: "i" }] }),
      );

      expect(refusalsFor(asClause)).toEqual([
        refusal("pattern-not-portable", `${SQL_TEXT}/grammar/trailingLimitClauses/1/source`),
      ]);
      expect(refusalsFor(asEnding)).toEqual([
        refusal("pattern-not-portable", `${SQL_TEXT}/paging/unpagedEndings/0/source`),
      ]);
    }
    for (const words of admitted) {
      const asClause = manifest((m) => (grammarOf(m).trailingLimitClauses = [clause(words)]));
      const asEnding = manifest(
        (m) =>
          (sqlTextOf(m).paging = { clause: "limit-offset", unpagedEndings: [{ source: `\\b${words}$`, flags: "i" }] }),
      );

      expect(refusalsFor(asClause)).toEqual([]);
      expect(refusalsFor(asEnding)).toEqual([]);
    }
    const unicode = manifest((m) => (grammarOf(m).trailingLimitClauses = [clause("\\p{L}+", "iu")]));
    expect(refusalsFor(unicode)).toEqual([]);
    const name = `g${randomUUID().replaceAll("-", "")}`;
    const refusals = refusalsFor(manifest((m) => (grammarOf(m).trailingLimitClauses = [clause(`(?<${name}>FORMAT)`)])));
    const sentence = refusalSentence(refusals[0] as ManifestRefusal);
    expect(sentence).not.toContain(name);
    expect(sentence).toContain(`${SQL_TEXT}/grammar/trailingLimitClauses/0/source`);
  });

  // The schema holds that an ending's source closes with `$`, which an escaped `\$` also does: that `$` matches a dollar
  // sign, so the ending never matches a statement's end and its author's SELECT would be paged after all.
  test("an unpaged ending whose closing $ is escaped is refused as pattern-end-escaped, and one closing on an escaped backslash is admitted", () => {
    const endingOf = (source: string) =>
      manifest((m) => (sqlTextOf(m).paging = { clause: "limit-offset", unpagedEndings: [{ source, flags: "i" }] }));
    const word = `W${randomUUID().replaceAll("-", "")}`;

    for (const source of [`\\b${word}\\$`, `\\b${word}\\\\\\$`]) {
      const refusals = refusalsFor(endingOf(source));
      expect(refusals).toEqual([refusal("pattern-end-escaped", `${SQL_TEXT}/paging/unpagedEndings/0/source`)]);
      const sentence = refusalSentence(refusals[0] as ManifestRefusal);
      expect(sentence).not.toContain(word);
      expect(sentence).toContain(`${SQL_TEXT}/paging/unpagedEndings/0/source`);
    }
    for (const source of [`\\b${word}$`, `\\b${word}\\\\$`, `\\b${word}\\s*$`]) {
      expect(refusalsFor(endingOf(source))).toEqual([]);
    }
  });

  test("a type pattern that does not compile is refused as pattern-invalid", () => {
    const source = `^(${randomUUID()}$`;
    const changed = manifest((m) => (vocabularyOf(m).floatType = typePattern(source, "i")));
    const notUnicode = manifest((m) => (vocabularyOf(m).exactNumericType = typePattern("^\\p{L$", "u")));
    const plain = manifest((m) => (vocabularyOf(m).exactNumericType = typePattern("^\\p{L$")));
    const all = manifest((m) => {
      vocabularyOf(m).floatType = typePattern("^[$");
      vocabularyOf(m).exactNumericType = typePattern("^)$");
      vocabularyOf(m).numericWrapper = typePattern("^(?<a>x)(?<a>y)$");
    });

    const refusals = refusalsFor(changed);
    expect(refusals).toEqual([refusal("pattern-invalid", `${VOCABULARY}/floatType/source`)]);
    expect(refusalsFor(notUnicode)).toEqual([refusal("pattern-invalid", `${VOCABULARY}/exactNumericType/source`)]);
    expect(refusalsFor(plain)).toEqual([]);
    expect(refusalsFor(all)).toEqual([
      refusal("pattern-invalid", `${VOCABULARY}/exactNumericType/source`),
      refusal("pattern-invalid", `${VOCABULARY}/floatType/source`),
      refusal("pattern-invalid", `${VOCABULARY}/numericWrapper/source`),
    ]);
    const sentence = refusalSentence(refusals[0] as ManifestRefusal);
    expect(sentence).not.toContain(source);
    expect(sentence).not.toContain("Invalid regular expression");
  });

  test("a wrapper pattern that does not capture exactly one group is refused as wrapper-group-count", () => {
    const wrapped = (source: string, flags = "") =>
      manifest((m) => (vocabularyOf(m).numericWrapper = typePattern(source, flags)));
    const pointer = `${VOCABULARY}/numericWrapper/source`;

    for (const source of ["^Nullable\\(.*\\)$", "^(a)(b)$", "^(?:Nullable)\\(.*\\)$", "^((a))$", "^\\(.*\\)$"]) {
      expect(refusalsFor(wrapped(source))).toEqual([refusal("wrapper-group-count", pointer)]);
    }
    for (const source of [
      "^Nullable\\((.*)\\)$",
      "^(?:Nullable|LowCardinality)\\((.*)\\)$",
      "^(?<inner>.*)$",
      "^(a)|(?:b)$",
    ]) {
      expect(refusalsFor(wrapped(source))).toEqual([]);
    }
    expect(refusalsFor(wrapped("^Nullable\\((\\p{L}+)\\)$", "u"))).toEqual([]);
    expect(refusalsFor(wrapped("^(x$"))).toEqual([refusal("pattern-invalid", pointer)]);
    expect(refusalsFor(wrapped("^(x)$", "i"))).toEqual([]);
  });

  test("a type vocabulary that leaves its wrapper out is still held to its float and exact numeric patterns", () => {
    const unwrapped = (change: (vocabulary: Json) => void) =>
      manifest((m) => {
        delete vocabularyOf(m).numericWrapper;
        change(vocabularyOf(m));
      });

    expect(refusalsFor(unwrapped(() => {}))).toEqual([]);
    expect(
      refusalsFor(
        unwrapped((vocabulary) => {
          vocabulary.floatType = typePattern("^[$");
          vocabulary.exactNumericType = typePattern("^)$");
        }),
      ),
    ).toEqual([
      refusal("pattern-invalid", `${VOCABULARY}/exactNumericType/source`),
      refusal("pattern-invalid", `${VOCABULARY}/floatType/source`),
    ]);
  });

  test("a wrapper pattern that backtracks without end on the empty string is still counted at once", async () => {
    const report = await wrapperCountChild.run<WrapperCountReport>(SCHEMA_PATH);
    expect(report).toEqual({ sourceLength: 458, admitted: true });
  }, 20_000);

  test("a type name under two families, or a bare spelling named twice, is refused as type-name-duplicate at the later", () => {
    const families = manifest((m) => {
      const family = vocabularyOf(m).bareTypeFamily;
      family.binary.push("varchar");
      family.boolean = ["decimal"];
      family.timestamp.push("decimal");
    });
    const spellings = manifest(
      (m) =>
        (sqlWritingOf(m).export.bareSpelling = [
          { name: "bit", spelling: "bit(64)" },
          { name: "time", spelling: "time(6)" },
          { name: "bit", spelling: "bit(1)" },
        ]),
    );
    const apart = manifest((m) => {
      sqlWritingOf(m).export.bareSpelling = [{ name: "decimal", spelling: "decimal(38, 10)" }];
      sqlWritingOf(m).export.standsAlone = ["decimal"];
    });
    const reordered = manifest((m) => {
      const { text, integer, numeric, timestamp, binary } = vocabularyOf(m).bareTypeFamily;
      vocabularyOf(m).bareTypeFamily = { binary: [...binary, "varchar"], timestamp, numeric, integer, text };
    });
    const timestamp = vocabularyOf(manifest()).bareTypeFamily.timestamp.length;
    const binary = vocabularyOf(manifest()).bareTypeFamily.binary.length;

    expect(refusalsFor(families)).toEqual([
      refusal("type-name-duplicate", `${VOCABULARY}/bareTypeFamily/binary/${binary}`),
      refusal("type-name-duplicate", `${VOCABULARY}/bareTypeFamily/boolean/0`),
      refusal("type-name-duplicate", `${VOCABULARY}/bareTypeFamily/timestamp/${timestamp}`),
    ]);
    expect(refusalsFor(spellings)).toEqual([
      refusal("type-name-duplicate", `${SQL_WRITING}/export/bareSpelling/2/name`),
    ]);
    expect(refusalsFor(apart)).toEqual([]);
    // The kinds are read in the schema's order, so the name under binary is the later even where binary is written first.
    expect(refusalsFor(reordered)).toEqual([
      refusal("type-name-duplicate", `${VOCABULARY}/bareTypeFamily/binary/${binary}`),
    ]);
  });

  test("a character range whose minimum exceeds its maximum is refused as char-range-inverted", () => {
    const inverted = manifest(
      (m) => (connectionOf(m).fieldRules = [fieldRule("user", { charRange: { min: 9, max: 3, sentence: "s" } })]),
    );
    const single = manifest(
      (m) => (connectionOf(m).fieldRules = [fieldRule("user", { charRange: { min: 3, max: 3, sentence: "s" } })]),
    );

    expect(refusalsFor(inverted)).toEqual([
      refusal("char-range-inverted", "/engines/0/connection/fieldRules/0/charRange"),
    ]);
    expect(refusalsFor(single)).toEqual([]);
  });

  test("a scheme on an engine whose connection string reads no paste is refused as scheme-without-paste", () => {
    const changed = manifest((m) => (connectionStringOf(m).scheme = "kafka"));
    const withPaste = manifest((m) => Object.assign(connectionStringOf(m), { scheme: "kafka", paste: paste() }));

    expect(refusalsFor(changed)).toEqual([
      refusal("scheme-without-paste", "/engines/0/connection/connectionString/scheme"),
    ]);
    expect(refusalsFor(withPaste)).toEqual([]);
  });

  test("a paste states a reader or a URL form, and a URL form's scheme is one of its formats", () => {
    const PASTE = "/engines/0/connection/connectionString/paste";
    const pasted = (value: Json) => manifest((m) => (connectionStringOf(m).paste = value));
    const oneScheme = urlFormPaste([["exampledb", 7443, "require"]], { queryParameter: "ticket" });
    const threeSchemes = urlFormPaste(
      [
        ["exampledb", 8123, null],
        ["exampledb+http", 8123, "disable"],
        ["exampledb+https", 8443, "require"],
      ],
      { user: true, database: true },
      true,
    );

    expect(refusalsFor(pasted(oneScheme))).toEqual([]);
    expect(refusalsFor(pasted(threeSchemes))).toEqual([]);
    const readerless = paste();
    delete readerless.reader;
    expect(refusalsFor(pasted(readerless))).toEqual([refusal("paste-reading-not-one", `${PASTE}/reader`)]);
    expect(refusalsFor(pasted({ ...oneScheme, reader: "pasteReader" }))).toEqual([
      refusal("paste-reading-not-one", `${PASTE}/urlForm`),
    ]);
    for (const formats of [
      ["exampledb+http://", "exampledb://", "exampledb+https://"],
      ["exampledb://", "exampledb+http://"],
      ["exampledb://", "exampledb+http://", "exampledb+https://", "exampledb+tcp://"],
      ["exampledb://", "exampledb+http://", "exampledb+https://localhost"],
    ]) {
      expect(refusalsFor(pasted({ ...threeSchemes, formats }))).toEqual([
        refusal("url-form-formats-differ", `${PASTE}/formats`),
      ]);
    }
  });

  test("a paste that names a reader states the prefixes it claims, refused as paste-claims-missing, and a URL form states none, refused as paste-claims-with-url-form", () => {
    const PASTE = "/engines/0/connection/connectionString/paste";
    const pasted = (value: Json) => manifest((m) => (connectionStringOf(m).paste = value));
    const unclaimed = Object.fromEntries(
      Object.entries(paste() as Record<string, Json>).filter(([key]) => key !== "claims"),
    );
    const form = urlFormPaste([["exampledb", 7443, null]]);

    expect(refusalsFor(pasted(paste()))).toEqual([]);
    expect(refusalsFor(pasted({ ...paste(), claims: ["exampledb://", "server=", "jdbc:exampledb://"] }))).toEqual([]);
    expect(refusalsFor(pasted(unclaimed))).toEqual([refusal("paste-claims-missing", `${PASTE}/reader`)]);
    expect(refusalsFor(pasted({ ...(form as Record<string, Json>), claims: ["exampledb://"] }))).toEqual([
      refusal("paste-claims-with-url-form", `${PASTE}/claims`),
    ]);
    // A claim is 1 to 64 printable ASCII characters with no upper-case letter, at most 16 of them, each once.
    for (const claims of [
      [],
      [""],
      ["Exampledb://"],
      ["exampledb://\u00e9"],
      ["exampledb://\t"],
      ["x".repeat(65)],
      Array.from({ length: 17 }, (_, index) => `exampledb${index}://`),
      ["exampledb://", "exampledb://"],
    ]) {
      expect({ claims, refused: refusalsFor(pasted({ ...paste(), claims })).length > 0 }).toEqual({
        claims,
        refused: true,
      });
    }
  });

  test("a URL form listing a scheme twice, in one form or in two engines of one manifest, is refused as url-form-scheme-duplicate at the later scheme", () => {
    const once = urlFormPaste([["exampledb", 7443, null]]);
    const twice = urlFormPaste([
      ["exampledb", 7443, null],
      ["exampledb+http", 80, null],
      ["exampledb", 7443, "require"],
    ]);
    // The formats cannot list the repeat, since the schema refuses a format named twice, so they differ as well.
    const inOneForm = manifest(
      (m) => (connectionStringOf(m).paste = { ...twice, formats: ["exampledb://", "exampledb+http://"] }),
    );
    const inTwoEngines = manifest((m) => {
      withSecond(m);
      m.engines[0].connection.connectionString = { paste: structuredClone(once) };
      m.engines[1].connection.connectionString = { paste: structuredClone(once) };
    });
    const twiceAfterAnEarlierEngine = manifest((m) => {
      withSecond(m);
      m.engines[0].connection.connectionString = { paste: structuredClone(once) };
      m.engines[1].connection.connectionString = {
        paste: { ...twice, formats: ["exampledb://", "exampledb+http://"] },
      };
    });
    const apart = manifest((m) => {
      withSecond(m);
      m.engines[0].connection.connectionString = { paste: structuredClone(once) };
      m.engines[1].connection.connectionString = { paste: urlFormPaste([["otherdb", 7443, null]]) };
    });

    expect(refusalsFor(inOneForm)).toEqual([
      refusal("url-form-formats-differ", "/engines/0/connection/connectionString/paste/formats"),
      refusal("url-form-scheme-duplicate", "/engines/0/connection/connectionString/paste/urlForm/schemes/2/scheme"),
    ]);
    expect(refusalsFor(inTwoEngines)).toEqual([
      refusal("url-form-scheme-duplicate", "/engines/1/connection/connectionString/paste/urlForm/schemes/0/scheme"),
    ]);
    expect(validator.validateEngine(inTwoEngines.engines[1]).admitted).toBe(true);
    // The repeat in the later engine's own form is also a scheme the earlier engine lists: one refusal at its pointer.
    expect(refusalsFor(twiceAfterAnEarlierEngine)).toEqual([
      refusal("url-form-formats-differ", "/engines/1/connection/connectionString/paste/formats"),
      refusal("url-form-scheme-duplicate", "/engines/1/connection/connectionString/paste/urlForm/schemes/0/scheme"),
      refusal("url-form-scheme-duplicate", "/engines/1/connection/connectionString/paste/urlForm/schemes/2/scheme"),
    ]);
    expect(refusalsFor(apart)).toEqual([]);
  });

  test("an engine's shown scheme that its URL form does not list is refused as scheme-outside-url-form", () => {
    const form = urlFormPaste([
      ["exampledb", 7443, null],
      ["exampledb+http", 80, null],
    ]);
    const outside = manifest((m) => Object.assign(connectionStringOf(m), { scheme: "otherdb", paste: form }));
    const listed = manifest((m) => Object.assign(connectionStringOf(m), { scheme: "exampledb+http", paste: form }));

    expect(refusalsFor(outside)).toEqual([
      refusal("scheme-outside-url-form", "/engines/0/connection/connectionString/scheme"),
    ]);
    expect(refusalsFor(listed)).toEqual([]);
  });

  test("a URL form on an engine that lacks a field it fills is refused as url-form-field-undeclared", () => {
    const FORM = "/engines/0/connection/connectionString/paste/urlForm";
    const lacking = (field: string, members: Json = {}) =>
      manifest((m) => {
        connectionOf(m).fields = connectionOf(m).fields.filter((name: string) => name !== field);
        connectionStringOf(m).paste = urlFormPaste([["exampledb", 7443, null]], members);
      });

    for (const field of ["host", "port", "password"]) {
      expect(refusalsFor(lacking(field))).toEqual([refusal("url-form-field-undeclared", FORM)]);
    }
    expect(refusalsFor(lacking("user"))).toEqual([]);
    expect(refusalsFor(lacking("user", { user: true }))).toEqual([
      refusal("url-form-field-undeclared", `${FORM}/user`),
    ]);
    expect(refusalsFor(lacking("database"))).toEqual([]);
    expect(refusalsFor(lacking("database", { database: true }))).toEqual([
      refusal("url-form-field-undeclared", `${FORM}/database`),
    ]);
  });

  test("a URL form's TLS mode the engine does not list is refused as url-form-tls-mode-unlisted", () => {
    const form = urlFormPaste([
      ["exampledb", 7443, null],
      ["exampledb+http", 80, "disable"],
      ["exampledb+https", 443, "require"],
    ]);
    const modes = (...listed: string[]) =>
      manifest((m) => {
        connectionOf(m).tls = { modes: listed };
        connectionStringOf(m).paste = structuredClone(form);
      });

    expect(refusalsFor(modes("disable", "require"))).toEqual([]);
    expect(refusalsFor(modes("require"))).toEqual([
      refusal("url-form-tls-mode-unlisted", "/engines/0/connection/connectionString/paste/urlForm/schemes/1/tls"),
    ]);
    expect(refusalsFor(modes())).toEqual([
      refusal("url-form-tls-mode-unlisted", "/engines/0/connection/connectionString/paste/urlForm/schemes/1/tls"),
      refusal("url-form-tls-mode-unlisted", "/engines/0/connection/connectionString/paste/urlForm/schemes/2/tls"),
    ]);
  });

  test("a TLS mode listed after one the provider contract orders after it is refused as tls-mode-order, at each such mode", () => {
    const TLS = "/engines/0/connection/tls/modes";
    const modes = (...listed: string[]) => manifest((m) => (connectionOf(m).tls = { modes: listed }));

    expect(refusalsFor(modes("verify-full", "disable", "require"))).toEqual([
      refusal("tls-mode-order", `${TLS}/1`),
      refusal("tls-mode-order", `${TLS}/2`),
    ]);
    expect(refusalsFor(modes("require", "disable"))).toEqual([refusal("tls-mode-order", `${TLS}/1`)]);
    expect(refusalsFor(modes("disable", "verify-ca", "verify-system", "verify-full"))).toEqual([
      refusal("tls-mode-order", `${TLS}/2`),
    ]);
    expect(refusalsFor(modes("disable", "verify-system", "verify-full"))).toEqual([]);
    expect(validator.validateEngine(modes("verify-full", "verify-ca").engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("tls-mode-order", "/connection/tls/modes/1")],
    });
  });

  test("a TLS mode out of order is refused in one sentence naming its pointer and no mode", () => {
    const [refused] = refusalsFor(
      manifest((m) => (connectionOf(m).tls = { modes: ["verify-full", "verify-system"] })),
    ) as ManifestRefusal[];
    const sentence = refusalSentence(refused);

    expect(sentence).toBe(
      "The TLS mode at /engines/0/connection/tls/modes/1 is listed after a mode the provider contract orders after it.",
    );
    for (const mode of ["verify-full", "verify-system"]) expect(sentence).not.toContain(mode);
  });

  /** The fixture with a second engine, `otherdb`, and its compatibility entry. */
  const withSecond = (m: Json) => {
    m.engines.push(second(m));
    m.compatibility.push({ ...structuredClone(m.compatibility[0]), engine: "otherdb" });
  };

  test("a fence alias equal to an engine id of the manifest is refused as fence-alias-engine-id", () => {
    const own = kafkaManifest();
    own.engines[0].editor.fenceAliases = ["kafkaread", "kafka"];
    const earlier = manifest((m) => {
      withSecond(m);
      m.engines[1].editor.fenceAliases = ["exampledb"];
    });
    const later = manifest((m) => {
      withSecond(m);
      m.engines[0].editor.fenceAliases = ["otherdb"];
    });

    expect(refusalsFor(own)).toEqual([refusal("fence-alias-engine-id", "/engines/0/editor/fenceAliases/1")]);
    expect(validator.validateEngine(own.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("fence-alias-engine-id", "/editor/fenceAliases/1")],
    });
    expect(refusalsFor(earlier)).toEqual([refusal("fence-alias-engine-id", "/engines/1/editor/fenceAliases/0")]);
    expect(refusalsFor(later)).toEqual([refusal("fence-alias-engine-id", "/engines/0/editor/fenceAliases/0")]);
    expect(validator.validateEngine(later.engines[0]).admitted).toBe(true);
  });

  test("a fence alias an earlier engine declares is refused as fence-alias-duplicate at the later", () => {
    const changed = manifest((m) => {
      withSecond(m);
      m.engines[0].editor.fenceAliases = ["exampleql"];
      m.engines[1].editor.fenceAliases = ["otherql", "exampleql"];
    });
    const distinct = manifest((m) => {
      withSecond(m);
      m.engines[0].editor.fenceAliases = ["exampleql"];
      m.engines[1].editor.fenceAliases = ["otherql"];
    });

    expect(refusalsFor(changed)).toEqual([refusal("fence-alias-duplicate", "/engines/1/editor/fenceAliases/1")]);
    expect(validator.validateEngine(changed.engines[1]).admitted).toBe(true);
    expect(refusalsFor(distinct)).toEqual([]);
  });

  test("a generic fence tag declared as an alias is refused as fence-alias-generic", () => {
    for (const tag of ["sql", "cql"]) {
      const changed = manifest((m) => (editorOf(m).fenceAliases = ["exampleql", tag]));

      expect(refusalsFor(changed)).toEqual([refusal("fence-alias-generic", "/engines/0/editor/fenceAliases/1")]);
      expect(validator.validateEngine(changed.engines[0])).toEqual({
        admitted: false,
        refusals: [refusal("fence-alias-generic", "/editor/fenceAliases/1")],
      });
    }
  });

  test("an engine's other explain formats stand beside a declared format, never repeating it", () => {
    const admitted = manifest((m) => {
      editorOf(m).explainFormat = "acme-json";
      editorOf(m).explainFormatAlternatives = ["acme-text", "acme-tree"];
    });
    const withoutFormat = manifest((m) => (editorOf(m).explainFormatAlternatives = ["acme-text"]));
    const repeated = manifest((m) => {
      editorOf(m).explainFormat = "acme-json";
      editorOf(m).explainFormatAlternatives = ["acme-text", "acme-json"];
    });
    const twice = manifest((m) => {
      editorOf(m).explainFormat = "acme-json";
      editorOf(m).explainFormatAlternatives = ["acme-text", "acme-text"];
    });

    expect(refusalsFor(admitted)).toEqual([]);
    expect(refusalsFor(withoutFormat)).toEqual([
      refusal("explain-alternatives-without-format", "/engines/0/editor/explainFormatAlternatives"),
    ]);
    expect(validator.validateEngine(withoutFormat.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("explain-alternatives-without-format", "/editor/explainFormatAlternatives")],
    });
    expect(refusalsFor(repeated)).toEqual([
      refusal("explain-alternative-declared", "/engines/0/editor/explainFormatAlternatives/1"),
    ]);
    expect(refusalsFor(twice).map((item) => ("rule" in item ? item.rule : item.code))).toEqual(["duplicate"]);
  });

  test("an engine id that is a generic fence tag is refused as engine-id-generic", () => {
    for (const tag of ["sql", "cql"]) {
      const changed = manifest((m) => {
        m.engines[0].id = tag;
        m.compatibility[0].engine = tag;
      });

      expect(refusalsFor(changed)).toEqual([refusal("engine-id-generic", "/engines/0/id")]);
      expect(validator.validateEngine(changed.engines[0])).toEqual({
        admitted: false,
        refusals: [refusal("engine-id-generic", "/id")],
      });
    }
  });

  test("a request template naming a member twice, or its object member again, is refused as request-member-duplicate at the later name", () => {
    const template = (...names: string[]) => ({
      objectMember: "topic",
      members: names.map((name, index) => ({ name, value: index })),
    });
    const stating = (table: Json, select: Json) =>
      manifest((m) => (editorOf(m).dialect = { ...dialect(), generators: { table, select } }));
    const GENERATORS = "/engines/0/editor/dialect/generators";
    const twice = stating(template("from", "limit", "from"), template("partition"));
    const objectAgain = stating(template("from"), template("partition", "topic"));
    const distinct = stating(template("from", "limit"), template("partition", "from", "limit"));

    expect(refusalsFor(twice)).toEqual([refusal("request-member-duplicate", `${GENERATORS}/table/members/2/name`)]);
    expect(refusalsFor(objectAgain)).toEqual([
      refusal("request-member-duplicate", `${GENERATORS}/select/members/1/name`),
    ]);
    expect(validator.validateEngine(twice.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("request-member-duplicate", "/editor/dialect/generators/table/members/2/name")],
    });
    expect(validator.validateEngine(objectAgain.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("request-member-duplicate", "/editor/dialect/generators/select/members/1/name")],
    });
    expect(refusalsFor(distinct)).toEqual([]);
    expect(refusalSentence(refusal("request-member-duplicate", `${GENERATORS}/table/members/2/name`))).toBe(
      `The member name at ${GENERATORS}/table/members/2/name is already the object member or an earlier member of its request template.`,
    );
  });

  test("a request template may fill named members from path segments, and states an object member or segments", () => {
    const GENERATORS = "/engines/0/editor/dialect/generators";
    /** A template under `objectMember`, stating `segments` where any are listed (an empty list is too-few). */
    const template = (objectMember: string | null, segments: [string, number][], members: string[] = []) => ({
      objectMember,
      ...(segments.length === 0 ? {} : { segments: segments.map(([name, segment]) => ({ name, segment })) }),
      members: members.map((name, index) => ({ name, value: index })),
    });
    const stating = (table: Json, select: Json = template("topic", [])) =>
      manifest((m) => (editorOf(m).dialect = { ...dialect(), generators: { table, select } }));
    const tree = template(null, [
      ["group", 0],
      ["edgeNode", 1],
      ["device", 2],
    ]);
    const unaddressed = { objectMember: null, members: [{ name: "limit", value: 50 }] };

    expect(refusalsFor(stating(tree, tree))).toEqual([]);
    expect(refusalsFor(stating(template("topic", [["vhost", 0]], ["limit"])))).toEqual([]);
    expect(
      refusalsFor(
        stating(
          template(
            null,
            Array.from({ length: 8 }, (_, index): [string, number] => [`s${index}`, index]),
          ),
        ),
      ),
    ).toEqual([]);
    expect(refusalsFor(kafkaManifest())).toEqual([]);
    expect(refusalsFor(stating(template("topic", [["topic", 0]])))).toEqual([
      refusal("request-member-duplicate", `${GENERATORS}/table/segments/0/name`),
    ]);
    expect(
      refusalsFor(
        stating(
          template(null, [
            ["group", 0],
            ["group", 1],
          ]),
        ),
      ),
    ).toEqual([refusal("request-member-duplicate", `${GENERATORS}/table/segments/1/name`)]);
    expect(refusalsFor(stating(template(null, [["group", 0]], ["limit", "group"])))).toEqual([
      refusal("request-member-duplicate", `${GENERATORS}/table/members/1/name`),
    ]);
    expect(refusalsFor(stating(unaddressed, unaddressed))).toEqual([
      refusal("request-template-unaddressed", `${GENERATORS}/select/objectMember`),
      refusal("request-template-unaddressed", `${GENERATORS}/table/objectMember`),
    ]);
    expect(validator.validateEngine(stating(unaddressed).engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("request-template-unaddressed", "/editor/dialect/generators/table/objectMember")],
    });
    expect(refusalSentence(refusal("request-template-unaddressed", `${GENERATORS}/table/objectMember`))).toBe(
      `The object member at ${GENERATORS}/table/objectMember is null and its request template states no segments, so the request it writes names no object.`,
    );
  });

  test("a dialect row names its request functions only where it states no request templates", () => {
    const DIALECT = "/engines/0/editor/dialect";
    const requestFunctions = { table: "treeClickRequest", select: "generateQueryRequest" };
    const template = { objectMember: "topic", members: [{ name: "limit", value: 50 }] };
    const stating = (row: Json) => manifest((m) => (editorOf(m).dialect = { ...dialect(), ...row }));

    const named = stating({ requestFunctions });
    expect(refusalsFor(named)).toEqual([]);
    expect(validator.validateEngine(named.engines[0]).admitted).toBe(true);
    expect(refusalsFor(stating({ requestFunctions, generators: { table: template, select: template } }))).toEqual([
      refusal("dialect-requests-twice", `${DIALECT}/requestFunctions`),
    ]);
    // The schema holds the member's form: both names, of a function name's form, and nothing else.
    expect(refusalsFor(stating({ requestFunctions: { ...requestFunctions, total: "countRequest" } }))).toEqual([
      refusal("unknown-key", `${DIALECT}/requestFunctions`, "total"),
    ]);
    expect(refusalsFor(stating({ requestFunctions: { table: "treeClickRequest" } }))).toEqual([
      refusal("missing-key", `${DIALECT}/requestFunctions`, "select"),
    ]);
    expect(refusalsFor(stating({ requestFunctions: { ...requestFunctions, table: "Tree-click" } }))).toEqual([
      refusal("pattern-mismatch", `${DIALECT}/requestFunctions/table`),
    ]);
    expect(refusalsFor(stating({ requestFunctions: { ...requestFunctions, count: "Count-request" } }))).toEqual([
      refusal("pattern-mismatch", `${DIALECT}/requestFunctions/count`),
    ]);
    expect(refusalSentence(refusal("dialect-requests-twice", `${DIALECT}/requestFunctions`))).toBe(
      `The request functions at ${DIALECT}/requestFunctions are named beside request templates, and a dialect's requests have one writer.`,
    );
  });

  test("a dialect whose package writes its requests offers Generate Count Query exactly where it names a count function", () => {
    const DIALECT = "/engines/0/editor/dialect";
    const requestFunctions = { table: "treeClickRequest", select: "generateQueryRequest" };
    const counting = { ...requestFunctions, count: "countRequest" };
    const stating = (row: Json) => manifest((m) => (editorOf(m).dialect = { ...dialect(), ...row }));

    expect(refusalsFor(stating({ requestFunctions: counting, offersCountQuery: true }))).toEqual([]);
    expect(refusalsFor(stating({ requestFunctions }))).toEqual([]);
    // An offer no function writes, and a function no offer calls, are each refused at the row's functions.
    expect(refusalsFor(stating({ requestFunctions, offersCountQuery: true }))).toEqual([
      refusal("dialect-request-count", `${DIALECT}/requestFunctions`),
    ]);
    expect(refusalsFor(stating({ requestFunctions: counting }))).toEqual([
      refusal("dialect-request-count", `${DIALECT}/requestFunctions`),
    ]);
    expect(validator.validateEngine(stating({ requestFunctions, offersCountQuery: true }).engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("dialect-request-count", "/editor/dialect/requestFunctions")],
    });
    expect(refusalSentence(refusal("dialect-request-count", `${DIALECT}/requestFunctions`))).toBe(
      `The request functions at ${DIALECT}/requestFunctions name a count function where the row does not offer Generate Count Query, or offer it where they name none: a dialect whose package writes its requests offers the count exactly where it names the function that writes it.`,
    );
  });

  test("a dialect row may name a Generate Test Data function beside any query language, since Studio runs the request as written", () => {
    const INSERT = "/engines/0/editor/dialect/requestFunctions/insert";
    const requestFunctions = { table: "treeClickRequest", select: "generateQueryRequest", insert: "insertRequest" };
    const stating = (queryLanguage: string) =>
      manifest((m) => {
        const editor = editorOf(m);
        editor.dialect = { ...dialect(), requestFunctions };
        (editor.language as Record<string, unknown>).queryLanguage = queryLanguage;
      });

    expect(refusalsFor(stating("json"))).toEqual([]);
    expect(refusalsFor(stating("sql"))).toEqual([]);
    expect(SCHEMA_REFUSAL_RULES).not.toContain("dialect-request-insert-language");
    expect(
      refusalsFor(
        manifest(
          (m) => (editorOf(m).dialect = { ...dialect(), requestFunctions: { ...requestFunctions, insert: "X-y" } }),
        ),
      ),
    ).toContainEqual(refusal("pattern-mismatch", INSERT));
  });

  test("a dialect row names a row action function exactly where the engine's object model declares row actions", () => {
    const ROW_ACTIONS = "/engines/0/objects/rowActions";
    const ROW_ACTION_FUNCTION = "/engines/0/editor/dialect/requestFunctions/rowAction";
    const { table, select } = ROW_ACTION_REQUEST_FUNCTIONS;
    const declaring = (change: (m: Json) => void = () => {}) =>
      modelled((m) => {
        withRowAction(m);
        change(m);
      });

    // Row actions beside the function that writes their request are admitted.
    const written = declaring();
    expect(refusalsFor(written)).toEqual([]);
    // Row actions whose request nothing writes: a dialect of null, a row of request templates, a row naming only the
    // tree click's and Generate Query's functions.
    const unwritten = [
      declaring((m) => (editorOf(m).dialect = null)),
      declaring((m) => {
        const template = { objectMember: "item", members: [{ name: "limit", value: 50 }] };
        editorOf(m).dialect = { ...dialect(), name: "acmecli", generators: { table: template, select: template } };
      }),
      declaring((m) => (editorOf(m).dialect.requestFunctions = { table, select })),
    ];
    for (const value of unwritten) {
      expect(refusalsFor(value)).toEqual([refusal("row-actions-unwritten", ROW_ACTIONS)]);
    }
    // A row action function named for an engine that declares no row action, or no object model, is never called.
    const empty = declaring((m) => delete objectsOf(m).rowActions);
    expect(refusalsFor(empty)).toEqual([refusal("row-action-function-unused", ROW_ACTION_FUNCTION)]);
    const modelless = manifest(
      (m) =>
        (editorOf(m).dialect = {
          ...dialect(),
          name: "acmecli",
          requestFunctions: { ...ROW_ACTION_REQUEST_FUNCTIONS },
        }),
    );
    expect(refusalsFor(modelless)).toEqual([refusal("row-action-function-unused", ROW_ACTION_FUNCTION)]);
    // Both rules are the manifest's: an engine read alone, as a bundled engine's declaration is, is admitted by them.
    for (const value of [...unwritten, empty, modelless]) {
      expect(validator.validateEngine(value.engines[0]).admitted).toBe(true);
    }
    // The schema holds the name's form.
    expect(refusalsFor(declaring((m) => (editorOf(m).dialect.requestFunctions.rowAction = "Row-action")))).toEqual([
      refusal("pattern-mismatch", `${ROW_ACTION_FUNCTION}`),
    ]);
    expect(refusalSentence(refusal("row-actions-unwritten", ROW_ACTIONS))).toBe(
      `The row actions at ${ROW_ACTIONS} are declared for an engine whose dialect row names no row action function, and a package engine's row action request is written only by that function.`,
    );
    expect(refusalSentence(refusal("row-action-function-unused", ROW_ACTION_FUNCTION))).toBe(
      `The row action function at ${ROW_ACTION_FUNCTION} is named for an engine whose object model declares no row action, so Studio would never call it.`,
    );
  });

  test("a statement read beside an exposure claim left out is refused as statement-read-unexposed", () => {
    // An exposure claim left out reads false, its restrictive value, so the engine is not exposed to MCP.
    const changed = kafkaManifest();
    delete mcpOf(changed).exposable;

    expect(mcpOf(changed).statementRead).toBe(true);
    expect(refusalsFor(changed)).toEqual([refusal("statement-read-unexposed", `${MCP}/statementRead`)]);
  });

  test("an agent credential required of an engine whose seeds take none is refused as agent-credential-form-missing", () => {
    const changed = manifest((m) => (mcpOf(m).agentCredentialRequired = true));

    expect(connectionOf(changed).agentCredential).toBeUndefined();
    expect(refusalsFor(changed)).toEqual([refusal("agent-credential-form-missing", `${MCP}/agentCredentialRequired`)]);
  });

  test("an agent credential beside a form request of none is refused as agent-credential-without-form", () => {
    // The seed credential's form is the one its form request names (seedAgentCredentialForm), so the manifest states
    // no form of its own; a request of none takes no agent credential, so a credential stated beside it is refused.
    const pairing = (seeded: boolean, request: string): Json => {
      const changed = kafkaManifest();
      if (seeded) connectionOf(changed).agentCredential = { supersededBy: [] };
      else delete connectionOf(changed).agentCredential;
      policyOf(changed).agentCredentialForm = request;
      return changed;
    };

    expect(refusalsFor(pairing(true, "none"))).toEqual([
      refusal("agent-credential-without-form", "/engines/0/connection/agentCredential"),
    ]);
    expect(validator.validateEngine(pairing(true, "none").engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("agent-credential-without-form", "/connection/agentCredential")],
    });
    for (const request of ["pair", "token", "service-account-key", "dedicated-user", "none"]) {
      for (const seeded of request === "none" ? [false] : [true, false]) {
        expect({ seeded, request, refusals: refusalsFor(pairing(seeded, request)) }).toEqual({
          seeded,
          request,
          refusals: [],
        });
      }
    }
    expect(refusalSentence(refusalsFor(pairing(true, "none"))[0] as ManifestRefusal)).toBe(
      "The seed agent credential at /engines/0/connection/agentCredential is stated for an engine whose agent credential form request is none, which takes no agent credential.",
    );
  });

  test("read roots may be required of any engine", () => {
    // The roots are a member of every seed's connection record, and Studio's grant is what holds an engine to them, so
    // the claim needs no seed-only row.
    // Read roots are required where the claim is left out, its restrictive value.
    const unseeded = manifest((m) => delete policyOf(m).readRootsRequired);
    const otherField = kafkaManifest();
    delete policyOf(otherField).readRootsRequired;
    connectionOf(otherField).seedOnly = {
      fields: ["host"],
      scope: "each",
      refusal: "{field} is Kafka only.",
    };

    expect(connectionOf(unseeded).seedOnly).toBeUndefined();
    expect(refusalsFor(unseeded)).toEqual([]);
    expect(refusalsFor(otherField)).toEqual([]);
  });

  test("a denied file access refusal beside a posture claim left out is admitted, and beside a stated false is refused as denied-file-access-unread", () => {
    // A posture claim left out reads true, its restrictive value; a stated false asks that no posture be read.
    const unread = manifest((m) =>
      Object.assign(policyOf(m), {
        readsFileAccessPosture: false,
        deniedFileAccessRefusal: DENIED_FILE_ACCESS_REFUSAL,
      }),
    );
    const read = manifest((m) => {
      delete policyOf(m).readsFileAccessPosture;
      policyOf(m).deniedFileAccessRefusal = DENIED_FILE_ACCESS_REFUSAL;
    });

    expect(refusalsFor(unread)).toEqual([refusal("denied-file-access-unread", `${POLICY}/deniedFileAccessRefusal`)]);
    expect(refusalsFor(read)).toEqual([]);
  });

  test("a write reach claim that is not the summary of the engine's write paths is refused as write-reach-summary-differs", () => {
    const kafka = (change: (m: Json) => void) => {
      const changed = kafkaManifest();
      change(changed);
      return changed;
    };
    const differs = [refusal("write-reach-summary-differs", `${POLICY}/writeReach`)];

    expect(writePathsOf(kafkaManifest()).editor.reach).toBe("absent");
    for (const reach of ["guarded", "open"]) {
      expect(refusalsFor(kafka((m) => (policyOf(m).writeReach = reach)))).toEqual(differs);
    }
    const gatedMaintenance = (m: Json) => (writePathsOf(m).maintenance = { reach: "gated", gate: { ...WRITE_PROOF } });
    const openTransaction = (m: Json) => (writePathsOf(m).transaction = { reach: "open" });
    for (const reach of ["none", "open"]) {
      expect(refusalsFor(kafka((m) => (gatedMaintenance(m), (policyOf(m).writeReach = reach))))).toEqual(differs);
    }
    for (const reach of ["none", "guarded"]) {
      expect(refusalsFor(kafka((m) => (openTransaction(m), (policyOf(m).writeReach = reach))))).toEqual(differs);
    }
    expect(refusalsFor(kafka((m) => (gatedMaintenance(m), (policyOf(m).writeReach = "guarded"))))).toEqual([]);
    expect(refusalsFor(kafka((m) => (openTransaction(m), (policyOf(m).writeReach = "open"))))).toEqual([]);
    expect(
      refusalsFor(kafka((m) => (gatedMaintenance(m), openTransaction(m), (policyOf(m).writeReach = "open")))),
    ).toEqual([]);
    expect(refusalsFor(manifest((m) => (policyOf(m).writeReach = "none")))).toEqual(differs);
    expect(refusalsFor(manifest((m) => (policyOf(m).writeReach = "guarded")))).toEqual(differs);
  });

  test("an absent editor write path that names no proof is refused as editor-write-path-unproven", () => {
    // A proof left out names none: the editor path that is absent must name one, the other paths need not.
    const unproven = kafkaManifest();
    delete writePathsOf(unproven).editor.proof;
    const objectEditProven = kafkaManifest();
    writePathsOf(objectEditProven).objectEdit.proof = { ...WRITE_PROOF };

    expect(writePathsOf(kafkaManifest()).objectEdit).toEqual({ reach: "absent" });
    expect(refusalsFor(unproven)).toEqual([refusal("editor-write-path-unproven", `${WRITE_PATHS}/editor/proof`)]);
    expect(refusalsFor(objectEditProven)).toEqual([]);
  });

  test("a masking exemption whose column pattern does not match whole names only is refused as masking-exemption-unanchored", () => {
    const exempting = (column: string) =>
      manifest((m) => (policyOf(m).maskingExemptColumns = maskingExemption(column)));

    for (const column of [
      "address",
      "^address",
      "address$",
      "^address\\$",
      "^address$|ip",
      "^a$|^b$",
      "^address$(?=x)",
      "^[$]",
      "^a(b|c$)",
    ]) {
      expect([column, refusalsFor(exempting(column))]).toEqual([
        column,
        [refusal("masking-exemption-unanchored", `${POLICY}/maskingExemptColumns/column`)],
      ]);
    }
    for (const column of ["^address$", "^(?:address|value)$", "^[|]address$", "^address\\\\$", "^[\\]$]x$", "^.*$"]) {
      expect([column, refusalsFor(exempting(column))]).toEqual([column, []]);
    }
  });

  test("a masking exemption or inline edit refusal pattern that does not compile is refused as pattern-invalid", () => {
    const masking = manifest((m) => (policyOf(m).maskingExemptColumns = maskingExemption("^(address$")));
    const inline = manifest((m) => (safeguardsOf(m).inlineEditRefusedColumns = inlineEditRefusal("(")));

    expect(refusalsFor(masking)).toEqual([refusal("pattern-invalid", `${POLICY}/maskingExemptColumns/column`)]);
    expect(refusalsFor(inline)).toEqual([refusal("pattern-invalid", `${SAFEGUARDS}/inlineEditRefusedColumns/type`)]);
  });

  test("a metadata operation named twice is refused as metadata-operation-duplicate, at the later one", () => {
    const changed = manifest(
      (m) =>
        (safeguardsOf(m).metadataOnly = [
          metadataOperation("window"),
          metadataOperation("other"),
          metadataOperation("window"),
        ]),
    );

    expect(refusalsFor(changed)).toEqual([refusal("metadata-operation-duplicate", `${METADATA_ONLY}/2/operation`)]);
  });

  test("a column named twice in one metadata operation is refused as metadata-column-duplicate, and the same column in two operations is admitted", () => {
    const repeated = manifest(
      (m) => (safeguardsOf(m).metadataOnly = [metadataOperation("window", ["count", "name", "count"])]),
    );
    const shared = manifest(
      (m) =>
        (safeguardsOf(m).metadataOnly = [
          metadataOperation("window", ["count"]),
          metadataOperation("other", ["count"]),
        ]),
    );

    expect(refusalsFor(repeated)).toEqual([
      refusal("metadata-column-duplicate", `${METADATA_ONLY}/0/columns/2/column`),
    ]);
    expect(refusalsFor(shared)).toEqual([]);
  });

  /** The fixture's one engine offering maintenance in every shipped shape, then changed by `change`. */
  const maintained = (change: (m: Json) => void) =>
    manifest((m) => {
      withMaintenance(m);
      change(m);
    });

  /** The spec at `index` of the fixture's one engine, with `members` assigned over it. */
  const respec = (index: number, members: Json) => (m: Json) => respecified(maintenanceSpecsOf(m)[index], members);

  test("a maintenance spec for an operation the maintenance facet does not list is refused as maintenance-spec-unlisted", () => {
    const changed = maintained((m) => (facetsOf(m).maintenance = ["vacuum", "check", "compact", "kill"]));

    expect(refusalsFor(changed)).toEqual([refusal("maintenance-spec-unlisted", `${MAINTENANCE_SPECS}/2/operation`)]);
  });

  test("a maintenance operation given two specs is refused as maintenance-spec-duplicate, at the later one", () => {
    const changed = maintained((m) =>
      maintenanceSpecsOf(m).push(maintenanceSpec("vacuum", "Vacuum Again", true, true)),
    );

    expect(refusalsFor(changed)).toEqual([refusal("maintenance-spec-duplicate", `${MAINTENANCE_SPECS}/5/operation`)]);
  });

  test("a listed maintenance operation with no spec is refused as maintenance-spec-missing, at the operation", () => {
    const changed = maintained((m) => maintenanceSpecsOf(m).splice(1, 1));

    expect(refusalsFor(changed)).toEqual([refusal("maintenance-spec-missing", "/engines/0/facets/maintenance/1")]);
  });

  test("a maintenance spec that places its operation nowhere is refused as maintenance-spec-unplaced, and kill's is admitted", () => {
    const changed = maintained(respec(0, { perEntity: false, global: false }));

    const kill = maintained(() => {});

    expect(refusalsFor(changed)).toEqual([refusal("maintenance-spec-unplaced", `${MAINTENANCE_SPECS}/0`)]);
    // Kill's spec leaves both placements out (#3252).
    expect(maintenanceSpecsOf(kill)[4]).toEqual(maintenanceSpec("kill", "Kill", false, false));
    expect(maintenanceSpecsOf(kill)[4]).not.toHaveProperty("perEntity");
    expect(maintenanceSpecsOf(kill)[4]).not.toHaveProperty("global");
    expect(refusalsFor(kill)).toEqual([]);
  });

  test("a typed confirmation is admitted only on a spec placed over the whole database alone, with a title and a description, and refused elsewhere as maintenance-typed-confirmation-unasked", () => {
    const at = `${MAINTENANCE_SPECS}/3/confirmation`;

    for (const members of [{ perEntity: true }, { description: null }]) {
      expect(refusalsFor(maintained(respec(3, members)))).toEqual([
        refusal("maintenance-typed-confirmation-unasked", at),
      ]);
    }
    // With no title its description is drawn nowhere either.
    expect(refusalsFor(maintained(respec(3, { title: null })))).toEqual([
      refusal("maintenance-typed-confirmation-unasked", at),
      refusal("maintenance-description-undrawn", `${MAINTENANCE_SPECS}/3/description`),
    ]);
    expect(refusalsFor(maintained(respec(3, { global: false })))).toEqual([
      refusal("maintenance-spec-unplaced", `${MAINTENANCE_SPECS}/3`),
      refusal("maintenance-typed-confirmation-unasked", at),
    ]);
    expect(refusalsFor(maintained(respec(4, { confirmation: "typed" })))).toEqual([
      refusal("maintenance-typed-confirmation-unasked", `${MAINTENANCE_SPECS}/4/confirmation`),
    ]);
  });

  test("a typed target is admitted only on a spec placed on a row alone, and refused elsewhere as maintenance-typed-target-unasked", () => {
    const at = `${MAINTENANCE_SPECS}/2`;

    expect(refusalsFor(maintained(respec(2, { global: true })))).toEqual([
      refusal("maintenance-typed-target-unasked", `${at}/confirmation`),
    ]);
    // Placed over the whole database alone with no title, its description is drawn nowhere either.
    expect(refusalsFor(maintained(respec(2, { perEntity: false, global: true })))).toEqual([
      refusal("maintenance-typed-target-unasked", `${at}/confirmation`),
      refusal("maintenance-description-undrawn", `${at}/description`),
      refusal("maintenance-preview-unplaced", `${at}/preview`),
    ]);
    expect(refusalsFor(maintained(respec(2, { perEntity: false, global: false })))).toEqual([
      refusal("maintenance-spec-unplaced", at),
      refusal("maintenance-typed-target-unasked", `${at}/confirmation`),
      refusal("maintenance-preview-unplaced", `${at}/preview`),
    ]);
  });

  test("a maintenance preview no per-row control shows is refused as maintenance-preview-unplaced", () => {
    expect(refusalsFor(maintained(respec(1, { preview: true })))).toEqual([
      refusal("maintenance-preview-unplaced", `${MAINTENANCE_SPECS}/1/preview`),
    ]);
    expect(refusalsFor(maintained(respec(0, { preview: true })))).toEqual([]);
  });

  test("an agent reading whose monitoring panel the engine does not offer is refused as agent-reading-panel-not-offered", () => {
    const changed = manifest((m) => (facetsOf(m).agentReadings = ["sessions", "health", "storage"]));
    const [first] = refusalsFor(changed);

    expect(refusalsFor(changed)).toEqual([
      refusal("agent-reading-panel-not-offered", "/engines/0/facets/agentReadings/0"),
      refusal("agent-reading-panel-not-offered", "/engines/0/facets/agentReadings/2"),
    ]);
    expect(refusalSentence(first as ManifestRefusal)).toBe(
      "The agent reading at /engines/0/facets/agentReadings/0 is read through a monitoring panel the engine does not offer.",
    );
  });

  test("the health reading and a reading whose panel the engine offers are admitted", () => {
    const panelsOff = manifest((m) => {
      for (const panel of Object.keys(facetsOf(m).monitoring)) facetsOf(m).monitoring[panel] = "not-offered";
      facetsOf(m).agentReadings = ["health"];
    });
    const offered = manifest((m) => {
      Object.assign(facetsOf(m).monitoring, { activeSessions: "offered", slowQueries: "offered", tables: "offered" });
      Object.assign(facetsOf(m).monitoring, { indexes: "offered", storage: "offered" });
      facetsOf(m).agentReadings = ["sessions", "slow-queries", "table-stats", "index-stats", "storage", "health"];
    });

    expect(refusalsFor(panelsOff)).toEqual([]);
    expect(refusalsFor(offered)).toEqual([]);
  });

  test("an agent overlay on an engine that speaks no statement language is refused as agent-overlay-unspoken", () => {
    const planning = { relations: false, rules: ["Read one table per statement."] };
    const changed = manifest((m) => (m.engines[0].agent = { overlay: { planning } }));

    expect(refusalsFor(changed)).toEqual([refusal("agent-overlay-unspoken", OVERLAY)]);
  });

  test("a dialect on an engine of another family is refused as agent-dialect-unspoken", () => {
    const changed = kafkaManifest();
    agentOf(changed).overlay = { dialect: sqlDialect() };
    statingKinds(changed, ["table", "view", "sequence"]);

    expect(refusalsFor(changed)).toEqual([refusal("agent-dialect-unspoken", DIALECT)]);
  });

  test("an overlay's planning rules and its relations block are data under the agentText character rule", () => {
    const PLANNING = `${OVERLAY}/planning`;
    const planning = { relations: false, rules: ["Name each table as space.table.", "Read one table per statement."] };
    const stated = dialected((m) => (agentOf(m).overlay.planning = planning));
    expect(refusalsFor(stated)).toEqual([]);
    expect(stated.engines[0]?.agent.overlay?.planning).toEqual(planning);

    const rules = (list: unknown) =>
      refusalsFor(dialected((m) => (agentOf(m).overlay.planning = { relations: true, rules: list })));
    expect(rules([])).toEqual([refusal("too-few", `${PLANNING}/rules`)]);
    expect(rules(Array.from({ length: 9 }, (_, index) => `Rule ${index}.`))).toEqual([
      refusal("too-many", `${PLANNING}/rules`),
    ]);
    expect(rules([""])).toEqual([refusal("out-of-range", `${PLANNING}/rules/0`)]);
    expect(rules(["r".repeat(513)])).toEqual([refusal("out-of-range", `${PLANNING}/rules/0`)]);
    for (const character of ["\n", "\u2028", "\u202e", "\u2066", "\u200e"]) {
      expect(rules([`Rule${character}one.`])).toEqual([refusal("pattern-mismatch", `${PLANNING}/rules/0`)]);
    }
    expect(rules([["Rule ", { fill: "table" }]])).toEqual([refusal("wrong-type", `${PLANNING}/rules/0`)]);
  });

  test("a dialect beside no SQL writing is refused as agent-dialect-without-sql-writing", () => {
    // Migration DDL is stated only beside SQL writing too, so the case states none.
    const changed = dialected((m) => {
      delete m.engines[0].sqlWriting;
      delete m.engines[0].migrationDdl;
    });

    expect(refusalsFor(changed)).toEqual([refusal("agent-dialect-without-sql-writing", DIALECT)]);
    expect(refusalsFor(dialected(() => undefined))).toEqual([]);
  });

  test("a statistics reading without a catalog read is refused as statistics-without-catalog-read", () => {
    const changed = dialected((m) => (sqlDialectOf(m).catalogRead = null));
    const composesNone = dialected((m) => {
      Object.assign(sqlDialectOf(m), { catalogRead: null, catalogCapture: null });
      delete sqlDialectOf(m).statistics;
    });

    expect(refusalsFor(changed)).toEqual([
      refusal("catalog-capture-without-catalog-read", `${DIALECT}/catalogCapture`),
      refusal("statistics-without-catalog-read", `${DIALECT}/statistics`),
    ]);
    expect(refusalsFor(composesNone)).toEqual([]);
  });

  test("a catalog capture without a catalog read is refused as catalog-capture-without-catalog-read", () => {
    const changed = dialected((m) => {
      sqlDialectOf(m).catalogRead = null;
      delete sqlDialectOf(m).statistics;
    });

    expect(refusalsFor(changed)).toEqual([
      refusal("catalog-capture-without-catalog-read", `${DIALECT}/catalogCapture`),
    ]);
  });

  test("a kind word given twice is refused as capture-kind-word-duplicate, at the later one", () => {
    const KIND_WORDS = `${DIALECT}/catalogCapture/kindWords`;
    const repeated = dialected((m) => sqlDialectOf(m).catalogCapture.kindWords.push({ word: "r", kind: "view" }));
    const sharedKind = dialected((m) => sqlDialectOf(m).catalogCapture.kindWords.push({ word: "p", kind: "table" }));

    expect(refusalsFor(repeated)).toEqual([refusal("capture-kind-word-duplicate", `${KIND_WORDS}/3/word`)]);
    expect(refusalsFor(sharedKind)).toEqual([]);
  });

  test("an estimating prefix that executes the plan is refused as plan-estimate-prefix-executes", () => {
    const prefixed = (prefix: string) => dialected((m) => (sqlDialectOf(m).planEstimate = { kind: "prefix", prefix }));

    for (const prefix of ["EXPLAIN ANALYZE", "EXPLAIN analyse", "EXPLAIN (ANALYZE, FORMAT JSON)"]) {
      expect(refusalsFor(prefixed(prefix))).toEqual([
        refusal("plan-estimate-prefix-executes", `${DIALECT}/planEstimate/prefix`),
      ]);
    }
    expect(refusalsFor(prefixed("EXPLAIN ANALYZED"))).toEqual([]);
  });

  test("a profile type pattern that does not compile is refused as pattern-invalid", () => {
    const PROFILE = `${DIALECT}/profileComposition`;
    const changed = dialected((m) => {
      sqlDialectOf(m).profileComposition.incomparableType.source = "(";
      sqlDialectOf(m).profileComposition.uncountableType.source = "[";
    });

    expect(refusalsFor(changed)).toEqual([
      refusal("pattern-invalid", `${PROFILE}/incomparableType/source`),
      refusal("pattern-invalid", `${PROFILE}/uncountableType/source`),
    ]);
  });

  test("a sign-in shaped like Snowflake's is admitted", () => {
    expect(refusalsFor(manifest(signInShaped))).toEqual([]);
  });

  test("an engine declaration states its statement language data or leaves it out, and the data's name equals its agent statement language", () => {
    const named = (agentLanguage: string, dataName: string) => {
      const changed = kafkaManifest();
      agentOf(changed).statementLanguage = agentLanguage;
      changed.engines[0].statementLanguageData = languageData(dataName);
      return changed;
    };
    const unspoken = manifest((m) => (m.engines[0].statementLanguageData = languageData("acmeql")));

    for (const admitted of [
      manifest(),
      kafkaManifest(),
      named("kafkaread", "kafkaread"),
      named("acmeql", "acmeql"),
      unspoken,
    ]) {
      expect(refusalsFor(admitted)).toEqual([]);
      expect(validator.validateEngine(admitted.engines[0]).admitted).toBe(true);
    }
    // The minimal fixture leaves the data out; stating none is refused, absence being its one spelling (#3253).
    expect(Object.hasOwn(manifest().engines[0], "statementLanguageData")).toBe(false);
    expect(refusalsFor(manifest((m) => (m.engines[0].statementLanguageData = null)))).toEqual([
      refusal("default-stated", LANGUAGE_DATA),
    ]);
    expect(refusalsFor(manifest((m) => (m.engines[0].statementLanguageData = "acmeql")))).toEqual([
      refusal("wrong-type", LANGUAGE_DATA),
    ]);
    expect(refusalsFor(named("acmeql", "otherql"))).toEqual([
      refusal("statement-language-name-differs", `${LANGUAGE_DATA}/name`),
    ]);
    expect(refusalsFor(named("kafkaread", "acmeql"))).toEqual([
      refusal("statement-language-name-differs", `${LANGUAGE_DATA}/name`),
    ]);
  });

  test("the statement language name is a form, not Studio's list", () => {
    const schema = JSON.parse(SCHEMA_BYTES.toString("utf8"));
    const spoken = (name: string) => {
      const changed = kafkaManifest();
      agentOf(changed).statementLanguage = name;
      return changed;
    };
    const data = (name: string) => manifest((m) => (m.engines[0].statementLanguageData = languageData(name)));

    expect(schema.$defs.statementLanguage.enum).toBeUndefined();
    expect(schema.$defs.statementLanguage.pattern).toBe(schema.$defs.fenceTag.pattern);
    expect(schema.$defs.statementLanguageName.pattern).toBe(schema.$defs.fenceTag.pattern);
    for (const name of ["acmeql", "q", `a${"b".repeat(31)}`, "kafkaread"]) {
      expect(refusalsFor(spoken(name))).toEqual([]);
    }
    for (const name of ["acmeql", "q", `a${"b".repeat(31)}`]) expect(refusalsFor(data(name))).toEqual([]);
    for (const name of ["AcmeQL", "1ql", `a${"b".repeat(32)}`, "", "acme-ql", "acme ql"]) {
      expect(refusalsFor(spoken(name))).toEqual([refusal("pattern-mismatch", "/engines/0/agent/statementLanguage")]);
      expect(refusalsFor(data(name))).toEqual([refusal("pattern-mismatch", `${LANGUAGE_DATA}/name`)]);
    }
  });

  test("statement language data named after the SQL family is refused at its name, since an engine that speaks SQL states null", () => {
    const sqlSpoken = dialected((m) => (m.engines[0].statementLanguageData = languageData("sql")));
    const sqlUnspoken = manifest((m) => (m.engines[0].statementLanguageData = languageData("sql")));

    expect(refusalsFor(dialected(() => {}))).toEqual([]);
    expect(refusalsFor(sqlSpoken)).toEqual([refusal("statement-language-data-sql", `${LANGUAGE_DATA}/name`)]);
    expect(refusalsFor(sqlUnspoken)).toEqual([refusal("statement-language-data-sql", `${LANGUAGE_DATA}/name`)]);
  });

  test("a reader kind that names no operation lists no operation", () => {
    const listing = manifest((m) => {
      m.engines[0].statementLanguageData = languageData("acmeql");
      confirmationOf(m).operations = ["drop", "lease revoke"];
    });

    expect(refusalsFor(listing)).toEqual([refusal("confirmation-operations-unread", `${CONFIRMATION}/operations`)]);
    expect(refusalsFor(manifest((m) => (m.engines[0].statementLanguageData = languageData("acmeql"))))).toEqual([]);
  });

  test("a confirmation function is paired with the package-function reader, both ways", () => {
    const confirming = (reader: string, name?: string) =>
      manifest((m) => {
        m.engines[0].statementLanguageData = languageData("acmeql");
        const confirmation = confirmationOf(m);
        confirmation.reader = reader;
        confirmation.operations = reader === "names-no-operation" ? [] : ["drop", "lease revoke"];
        if (name !== undefined) confirmation.function = name;
      });

    expect(refusalsFor(confirming("package-function", "readConfirmation"))).toEqual([]);
    expect(refusalsFor(confirming("package-function"))).toEqual([
      refusal("confirmation-function-unpaired", `${CONFIRMATION}/reader`),
    ]);
    expect(refusalsFor(confirming("names-no-operation", "readConfirmation"))).toEqual([
      refusal("confirmation-function-unpaired", `${CONFIRMATION}/function`),
    ]);
    // The name is a function name of the schema's form.
    expect(refusalsFor(confirming("package-function", "Read-Confirmation"))).toEqual([
      refusal("pattern-mismatch", `${CONFIRMATION}/function`),
    ]);
  });

  test("a statement language's agent part states its request form as data: a bound in characters, the closed key set, each key's value rule, the keys each read requires or refuses, and each refusal's code and sentence, and names no function but its reader", () => {
    const AGENT = `${LANGUAGE_DATA}/agent`;
    // A form is one of two kinds, an object form or a text form, so a form the schema refuses anywhere under it fits
    // neither kind and is one no-variant refusal at the form's pointer.

    for (const admitted of [
      requestManifest(),
      requestManifest((r) =>
        Object.assign(r.reads[1].checks[0].rule, {
          characters: [{ from: "\u{1F600}", to: "\u{1F64F}" }],
          refused: [{ names: ["\u{1F600}"], prefixes: ["\u{1F64F}\u{1F600}"], refusal: requestRefusal("withheld") }],
        }),
      ),
      requestManifest((r) => Object.assign(r, { maxCharacters: 65536, selector: null, reads: [], keys: ["limit"] })),
      requestManifest((r) => (r.common[0].rule.minimum = -9007199254740991)),
      requestManifest((r) => (r.common[0].rule = { ...r.common[0].rule, minimum: 7, maximum: 7, default: 7 })),
    ]) {
      expect(refusalsFor(admitted)).toEqual([]);
      expect(validator.validateEngine(admitted.engines[0]).admitted).toBe(true);
    }

    for (const key of ["kind", "maxCharacters", "refusals", "keys", "selector", "common", "reads"]) {
      expect(refusalsFor(requestManifest((r) => delete r[key]))).toEqual([refusal("no-variant", REQUEST)]);
    }
    for (const key of ["tooLong", "empty", "notAnObject", "repeatedKey", "unknownKey"]) {
      expect(refusalsFor(requestManifest((r) => delete r.refusals[key]))).toEqual([refusal("no-variant", REQUEST)]);
    }
    for (const key of ["code", "sentence"]) {
      expect(refusalsFor(requestManifest((r) => delete r.refusals.empty[key]))).toEqual([
        refusal("no-variant", REQUEST),
      ]);
    }
    for (const key of ["key", "refusal"]) {
      expect(refusalsFor(requestManifest((r) => delete r.selector[key]))).toEqual([refusal("no-variant", REQUEST)]);
      expect(refusalsFor(requestManifest((r) => delete r.reads[0].refuses[0][key]))).toEqual([
        refusal("no-variant", REQUEST),
      ]);
    }
    for (const key of ["value", "refuses", "checks"]) {
      expect(refusalsFor(requestManifest((r) => delete r.reads[0][key]))).toEqual([refusal("no-variant", REQUEST)]);
    }
    for (const key of ["key", "absent", "rule"]) {
      expect(refusalsFor(requestManifest((r) => delete r.common[0][key]))).toEqual([refusal("no-variant", REQUEST)]);
    }
    const lackingRequest = requestManifest();
    delete lackingRequest.engines[0].statementLanguageData.agent.request;
    expect(refusalsFor(lackingRequest)).toEqual([refusal("missing-key", AGENT, "request")]);

    // A value rule is one of three shapes, so a rule lacking a member, or holding a stray one, has none of them, and
    // its form fits neither kind.
    for (const key of ["kind", "minimum", "maximum", "refusal"]) {
      expect(refusalsFor(requestManifest((r) => delete r.common[0].rule[key]))).toEqual([
        refusal("no-variant", REQUEST),
      ]);
    }
    for (const key of ["characters", "minLength", "maxLength", "refused", "refusal"]) {
      expect(refusalsFor(requestManifest((r) => delete r.reads[0].checks[0].rule[key]))).toEqual([
        refusal("no-variant", REQUEST),
      ]);
    }
    for (const key of ["values", "refusal"]) {
      expect(refusalsFor(requestManifest((r) => delete r.reads[0].checks[1].rule[key]))).toEqual([
        refusal("no-variant", REQUEST),
      ]);
    }
    expect(refusalsFor(requestManifest((r) => delete r.reads[0].checks[0].rule.characters[0].to))).toEqual([
      refusal("no-variant", REQUEST),
    ]);
    for (const key of ["names", "prefixes", "refusal"]) {
      expect(refusalsFor(requestManifest((r) => delete r.reads[0].checks[0].rule.refused[0][key]))).toEqual([
        refusal("no-variant", REQUEST),
      ]);
    }
    for (const stray of ["pattern", "reader", "regex"]) {
      expect(refusalsFor(requestManifest((r) => (r.reads[0].checks[0].rule[stray] = "^[a-z]+$")))).toEqual([
        refusal("no-variant", REQUEST),
      ]);
    }
    expect(refusalsFor(requestManifest((r) => (r.common[0].rule.kind = "pattern")))).toEqual([
      refusal("no-variant", REQUEST),
    ]);
    for (const key of ["pattern", "read"]) {
      expect(refusalsFor(requestManifest((r) => (r[key] = "readRequest")))).toEqual([refusal("no-variant", REQUEST)]);
    }
    // A form's reader is named at the function table with the reader's refusals, never alone.
    expect(refusalsFor(requestManifest((r) => (r.reader = "readRequest")))).toEqual([
      refusal("request-reader-unpaired", `${REQUEST}/reader`),
    ]);
    const strayAgent = requestManifest();
    strayAgent.engines[0].statementLanguageData.agent.reader = "readRequest";
    expect(refusalsFor(strayAgent)).toEqual([refusal("unknown-key", AGENT, "reader")]);

    expect(refusalsFor(requestManifest((r) => (r.kind = "command-line")))).toEqual([refusal("no-variant", REQUEST)]);
    for (const bound of [0, 65537]) {
      expect(refusalsFor(requestManifest((r) => (r.maxCharacters = bound)))).toEqual([refusal("no-variant", REQUEST)]);
    }
    expect(refusalsFor(requestManifest((r) => (r.maxCharacters = 1.5)))).toEqual([refusal("no-variant", REQUEST)]);
    for (const code of ["Empty", "1empty", "empty-", "empty--key", "empty key"]) {
      expect(refusalsFor(requestManifest((r) => (r.refusals.empty.code = code)))).toEqual([
        refusal("no-variant", REQUEST),
      ]);
    }
    expect(refusalsFor(requestManifest((r) => (r.refusals.empty.code = "e".repeat(33))))).toEqual([
      refusal("no-variant", REQUEST),
    ]);
    for (const sentence of ["Two\nlines.", "A\ttab.", "A\u0000nul."]) {
      expect(refusalsFor(requestManifest((r) => (r.refusals.empty.sentence = sentence)))).toEqual([
        refusal("no-variant", REQUEST),
      ]);
    }
    for (const sentence of ["", "s".repeat(4097)]) {
      expect(refusalsFor(requestManifest((r) => (r.refusals.empty.sentence = sentence)))).toEqual([
        refusal("no-variant", REQUEST),
      ]);
    }
    for (const key of ["__proto__", "constructor-", "Read", "1read", "re ad", `r${"e".repeat(64)}`]) {
      expect(refusalsFor(requestManifest((r) => r.keys.push(key)))).toEqual([refusal("no-variant", REQUEST)]);
    }
    expect(refusalsFor(requestManifest((r) => r.keys.push("read")))).toEqual([refusal("no-variant", REQUEST)]);
    expect(refusalsFor(requestManifest((r) => (r.keys = [])))).toEqual([refusal("no-variant", REQUEST)]);
    for (const value of ["", "v".repeat(65)]) {
      expect(refusalsFor(requestManifest((r) => (r.reads[0].value = value)))).toEqual([refusal("no-variant", REQUEST)]);
    }
    expect(refusalsFor(requestManifest((r) => (r.common[0].absent = "required")))).toEqual([
      refusal("no-variant", REQUEST),
    ]);
  });

  test("a refusal's sentence holds no control character and no character that makes text read other than it is written", () => {
    // A sentence the schema refuses leaves its form fitting neither of its two kinds, refused at the form's pointer.
    const sentenceManifest = (sentence: string) => requestManifest((r) => (r.refusals.empty.sentence = sentence));

    for (const [name, character] of [
      ["DEL", "\u007f"],
      ["the first C1 control", "\u0080"],
      ["the last C1 control", "\u009f"],
      ["the line separator", "\u2028"],
      ["the paragraph separator", "\u2029"],
      ["the first bidi embedding", "\u202a"],
      ["the last bidi override", "\u202e"],
      ["the first bidi isolate", "\u2066"],
      ["the last bidi isolate", "\u2069"],
      ["the left-to-right mark", "\u200e"],
      ["the right-to-left mark", "\u200f"],
      ["the Arabic letter mark", "\u061c"],
    ]) {
      expect(refusalsFor(sentenceManifest(`The request holds ${name}: ${character}.`))).toEqual([
        refusal("no-variant", REQUEST),
      ]);
    }

    for (const ordinary of [
      "Die Anfrage f\u00fcr \u201eStra\u00dfe\u201c ist abgelehnt: bitte sp\u00e4ter erneut, danke!",
      "La requ\u00eate \u00ab caf\u00e9 \u00bb est refus\u00e9e (essayez encore ; merci).",
      "No-break\u00a0space, \u2027 and \u202f and \u2065 and \u206a sit beside the refused ranges.",
    ]) {
      expect(refusalsFor(sentenceManifest(ordinary))).toEqual([]);
    }
  });

  test("a request form that does not rule every key of every read exactly once is refused at the key or read that breaks it", () => {
    const limitCheck = (key: string): Json => ({
      key,
      absent: null,
      rule: { kind: "integer", minimum: 1, maximum: 9, refusal: requestRefusal("limit") },
    });

    expect(refusalsFor(requestManifest((r) => r.common.push(limitCheck("nope"))))).toEqual([
      refusal("request-key-undeclared", `${REQUEST}/common/1/key`),
    ]);
    expect(refusalsFor(requestManifest((r) => (r.reads[0].refuses[0].key = "nope")))).toEqual([
      refusal("request-key-unruled", `${REQUEST}/reads/0`),
      refusal("request-key-undeclared", `${REQUEST}/reads/0/refuses/0/key`),
    ]);
    expect(refusalsFor(requestManifest((r) => r.reads[1].checks.push(limitCheck("nope"))))).toEqual([
      refusal("request-key-undeclared", `${REQUEST}/reads/1/checks/2/key`),
    ]);
    expect(
      refusalsFor(
        requestManifest((r) =>
          Object.assign(r, { keys: ["topic", "after", "limit", "mode"], selector: { ...r.selector, key: "nope" } }),
        ),
      ),
    ).toEqual([refusal("request-key-undeclared", `${REQUEST}/selector/key`)]);

    expect(refusalsFor(requestManifest((r) => r.reads[1].checks.pop()))).toEqual([
      refusal("request-key-unruled", `${REQUEST}/reads/1`),
    ]);
    expect(
      refusalsFor(requestManifest((r) => Object.assign(r, { keys: ["limit", "mode"], selector: null, reads: [] }))),
    ).toEqual([refusal("request-key-unruled", `${REQUEST}/keys/1`)]);

    expect(refusalsFor(requestManifest((r) => r.common.push(limitCheck("read"))))).toEqual([
      refusal("request-key-ruled-twice", `${REQUEST}/common/1/key`),
    ]);
    expect(refusalsFor(requestManifest((r) => r.common.push(limitCheck("limit"))))).toEqual([
      refusal("request-key-ruled-twice", `${REQUEST}/common/1/key`),
    ]);
    expect(
      refusalsFor(requestManifest((r) => r.reads[0].refuses.push({ key: "after", refusal: requestRefusal("a") }))),
    ).toEqual([refusal("request-key-ruled-twice", `${REQUEST}/reads/0/checks/0/key`)]);
    expect(refusalsFor(requestManifest((r) => r.reads[1].checks.push(limitCheck("after"))))).toEqual([
      refusal("request-key-ruled-twice", `${REQUEST}/reads/1/checks/2/key`),
    ]);
    expect(
      refusalsFor(requestManifest((r) => r.reads[1].refuses.push({ key: "read", refusal: requestRefusal("a") }))),
    ).toEqual([refusal("request-key-ruled-twice", `${REQUEST}/reads/1/refuses/1/key`)]);

    expect(refusalsFor(requestManifest((r) => (r.reads[1].value = "topics")))).toEqual([
      refusal("request-read-duplicate", `${REQUEST}/reads/1/value`),
    ]);
    expect(refusalsFor(requestManifest((r) => (r.reads = [])))).toEqual([
      refusal("request-reads-without-selector", `${REQUEST}/reads`),
    ]);
    expect(refusalsFor(requestManifest((r) => (r.selector = null)))).toEqual([
      refusal("request-key-unruled", `${REQUEST}/keys/0`),
      refusal("request-key-unruled", `${REQUEST}/keys/1`),
      refusal("request-key-unruled", `${REQUEST}/keys/2`),
      refusal("request-key-unruled", `${REQUEST}/keys/4`),
      refusal("request-reads-without-selector", `${REQUEST}/reads`),
    ]);
    expect(validator.validateEngine(requestManifest((r) => (r.reads[1].value = "topics")).engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("request-read-duplicate", "/statementLanguageData/agent/request/reads/1/value")],
    });
  });

  test("a request form may name a reader at the function table, and a text form states no keys", () => {
    const reading = (form: Json): Json =>
      Object.assign(form, {
        reader: "readAcmeRequest",
        readerRefusals: { failed: requestRefusal("unreadable"), answered: [requestRefusal("withheld-topic")] },
      });

    for (const admitted of [
      requestManifest(reading),
      agentManifest((agent) => (agent.request = textForm())),
      agentManifest((agent) => (agent.request = { ...textForm(), maxCharacters: 65536 })),
      agentManifest((agent) => {
        agent.request = textForm();
        agent.request.readerRefusals.answered = [];
      }),
    ]) {
      expect(refusalsFor(admitted)).toEqual([]);
      expect(validator.validateEngine(admitted.engines[0]).admitted).toBe(true);
    }

    // A form is one of its two kinds, so a text form holding a member of neither, or lacking one, has neither shape.
    for (const change of [
      (form: Json) => (form.keys = ["read"]),
      (form: Json) => delete form.reader,
      (form: Json) => delete form.readerRefusals,
      (form: Json) => delete form.readerRefusals.failed,
      (form: Json) => delete form.readerRefusals.answered,
      (form: Json) => delete form.refusals.empty,
      (form: Json) => (form.refusals.notAnObject = requestRefusal("not-an-object")),
      (form: Json) => (form.maxCharacters = 65537),
      (form: Json) => (form.reader = "ReadAcme"),
      (form: Json) => (form.readerRefusals.failed.sentence = "The request holds \u202e."),
      (form: Json) => (form.readerRefusals.answered = Array.from({ length: 129 }, () => requestRefusal("x"))),
    ]) {
      const changed = agentManifest((agent) => {
        agent.request = textForm();
        change(agent.request);
      });
      expect(refusalsFor(changed)).toEqual([refusal("no-variant", REQUEST)]);
    }
    for (const change of [
      (form: Json) => (form.reader = "ReadAcme"),
      (form: Json) => (form.readerRefusals.answered[0].sentence = "The request holds \u2066."),
    ]) {
      expect(refusalsFor(requestManifest((r) => change(reading(r))))).toEqual([refusal("no-variant", REQUEST)]);
    }
  });

  test("a text form may name an inventory check at the function table, and an object form states none", () => {
    const checking = agentManifest(
      (agent) => (agent.request = { ...textForm(), inventoryCheck: "checkAcmeInventory" }),
    );
    expect(refusalsFor(checking)).toEqual([]);
    expect(validator.validateEngine(checking.engines[0]).admitted).toBe(true);

    // The name is a function name, so a name of another form leaves the text form with neither shape.
    for (const inventoryCheck of ["CheckAcme", "", 5, null]) {
      const misnamed = agentManifest((agent) => (agent.request = { ...textForm(), inventoryCheck }));
      expect({ inventoryCheck, refusals: refusalsFor(misnamed) }).toEqual({
        inventoryCheck,
        refusals: [refusal("no-variant", REQUEST)],
      });
    }
    // An object form's request is checked by its rules and its reader alone: the member is none of its own.
    expect(refusalsFor(requestManifest((r) => (r.inventoryCheck = "checkAcmeInventory")))).toEqual([
      refusal("no-variant", REQUEST),
    ]);
  });

  test("a request form with a reader pairs it with its refusals, repeats no reader code, and may leave a key to its reader", () => {
    const readerRefusals = (): Json => ({
      failed: requestRefusal("unreadable"),
      answered: [requestRefusal("withheld-topic"), requestRefusal("no-such-read")],
    });

    expect(refusalsFor(requestManifest((r) => (r.reader = "readAcmeRequest")))).toEqual([
      refusal("request-reader-unpaired", `${REQUEST}/reader`),
    ]);
    expect(refusalsFor(requestManifest((r) => (r.readerRefusals = readerRefusals())))).toEqual([
      refusal("request-reader-unpaired", `${REQUEST}/readerRefusals`),
    ]);

    const repeating = (form: Json, codes: readonly string[]): void => {
      form.readerRefusals = {
        failed: requestRefusal(codes[0] as string),
        answered: codes.slice(1).map(requestRefusal),
      };
    };
    expect(
      refusalsFor(
        requestManifest((r) => {
          r.reader = "readAcmeRequest";
          repeating(r, ["unreadable", "withheld", "unreadable", "withheld"]);
        }),
      ),
    ).toEqual([
      refusal("request-reader-refusal-repeated", `${REQUEST}/readerRefusals/answered/1`),
      refusal("request-reader-refusal-repeated", `${REQUEST}/readerRefusals/answered/2`),
    ]);
    expect(
      refusalsFor(
        agentManifest((agent) => {
          agent.request = textForm();
          repeating(agent.request, ["unreadable", "withheld", "withheld"]);
        }),
      ),
    ).toEqual([refusal("request-reader-refusal-repeated", `${REQUEST}/readerRefusals/answered/1`)]);

    // The reader rules the keys the vocabulary cannot, so a form naming one may leave a key unruled, and only that.
    const unruled = (form: Json): void => {
      form.reads[1].checks.pop();
    };
    expect(refusalsFor(requestManifest(unruled))).toEqual([refusal("request-key-unruled", `${REQUEST}/reads/1`)]);
    expect(
      refusalsFor(
        requestManifest((r) => {
          unruled(r);
          Object.assign(r, { reader: "readAcmeRequest", readerRefusals: readerRefusals() });
        }),
      ),
    ).toEqual([]);
    expect(
      refusalsFor(
        requestManifest((r) => {
          Object.assign(r, { reader: "readAcmeRequest", readerRefusals: readerRefusals() });
          r.reads[1].value = "topics";
        }),
      ),
    ).toEqual([refusal("request-read-duplicate", `${REQUEST}/reads/1/value`)]);
  });

  test("an integer rule whose range is empty or whose default is outside it, and a name rule whose character range is reversed or not one character or whose length range is empty, is refused at its pointer", () => {
    const INTEGER = `${REQUEST}/common/0/rule`;
    const NAME = `${REQUEST}/reads/1/checks/0/rule`;

    expect(refusalsFor(requestManifest((r) => (r.common[0].rule.minimum = 501)))).toEqual([
      refusal("request-integer-default-outside", `${INTEGER}/default`),
      refusal("request-integer-range-empty", `${INTEGER}/minimum`),
    ]);
    for (const outside of [0, 501]) {
      expect(refusalsFor(requestManifest((r) => (r.common[0].rule.default = outside)))).toEqual([
        refusal("request-integer-default-outside", `${INTEGER}/default`),
      ]);
    }
    expect(refusalsFor(requestManifest((r) => (r.common[0].rule.minimum = 10000000000000000)))).toEqual([
      refusal("no-variant", REQUEST),
    ]);

    expect(
      refusalsFor(requestManifest((r) => (r.reads[1].checks[0].rule.characters[0] = { from: "z", to: "a" }))),
    ).toEqual([refusal("request-name-range-reversed", `${NAME}/characters/0`)]);
    for (const [from, to, pointer] of [
      ["\ud800", "z", "from"],
      ["a", "\udfff", "to"],
    ] as const) {
      expect(refusalsFor(requestManifest((r) => (r.reads[1].checks[0].rule.characters[0] = { from, to })))).toEqual([
        refusal("request-name-range-not-one-character", `${NAME}/characters/0/${pointer}`),
      ]);
    }
    for (const two of ["ab", ""]) {
      expect(refusalsFor(requestManifest((r) => (r.reads[1].checks[0].rule.characters[0].from = two)))).toEqual([
        refusal("no-variant", REQUEST),
      ]);
    }
    expect(refusalsFor(requestManifest((r) => (r.reads[1].checks[0].rule.minLength = 250)))).toEqual([
      refusal("request-name-length-empty", `${NAME}/minLength`),
    ]);
  });

  test("an agent part on an engine whose agent mode sends no statement is refused at the agent part", () => {
    const unspoken = manifest((m) => {
      m.engines[0].statementLanguageData = {
        ...languageData("acmeread"),
        agent: { request: requestForm(), text: agentText(), mcp: agentMcp() },
      };
    });

    expect(refusalsFor(unspoken)).toEqual([refusal("statement-language-agent-unspoken", `${LANGUAGE_DATA}/agent`)]);
    expect(validator.validateEngine(unspoken.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("statement-language-agent-unspoken", "/statementLanguageData/agent")],
    });
    expect(refusalsFor(manifest((m) => (m.engines[0].statementLanguageData = languageData("acmeread"))))).toEqual([]);
  });

  test("a statement language's agent part states its text as data: the copy, the investigation's words, the posture, the grounding and the advice, each a text or its parts with the values Studio fills, and names no function", () => {
    const AGENT = `${LANGUAGE_DATA}/agent`;
    const members: readonly (readonly [string, readonly string[]])[] = [
      ["copy", ["subject", "noun", "writes", "reached", "defect"]],
      ["investigation", ["classifierDescription", "objective", "toolDescription", "toolRule"]],
      ["posture", ["qualifier", "title", "body", "handover"]],
      ["grounding", ["omissionAdvice", "ungrounded"]],
      ["advice", ["rowCap", "shape"]],
    ];
    const plain = (text: Json) => {
      for (const [group, names] of members) for (const name of names) text[group][name] = `The ${group} ${name}.`;
    };

    for (const admitted of [
      agentManifest(),
      textManifest(plain),
      textManifest((t) => (t.copy.subject = "s".repeat(8192))),
      textManifest((t) => (t.copy.subject = Array.from({ length: 64 }, (_, index) => `part ${index} `))),
      textManifest((t) => (t.posture.title = [{ fill: "rows" }])),
    ]) {
      expect(refusalsFor(admitted)).toEqual([]);
      expect(validator.validateEngine(admitted.engines[0]).admitted).toBe(true);
    }

    const lackingText = agentManifest((a) => delete a.text);
    expect(refusalsFor(lackingText)).toEqual([refusal("missing-key", AGENT, "text")]);
    expect(validator.validateEngine(lackingText.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("missing-key", "/statementLanguageData/agent", "text")],
    });
    for (const [group, names] of members) {
      expect(refusalsFor(textManifest((t) => delete t[group]))).toEqual([refusal("missing-key", TEXT, group)]);
      for (const name of names) {
        expect(refusalsFor(textManifest((t) => delete t[group][name]))).toEqual([
          refusal("missing-key", `${TEXT}/${group}`, name),
        ]);
      }
    }

    // No member names a function or a value Studio composes: a stray one is refused, never read.
    for (const [group, stray] of [
      ["copy", "readPast"],
      ["copy", "argument"],
      ["advice", "fingerprint"],
      ["investigation", "verifier"],
    ] as const) {
      expect(refusalsFor(textManifest((t) => (t[group][stray] = "readPastRows")))).toEqual([
        refusal("unknown-key", `${TEXT}/${group}`, stray),
      ]);
    }
    expect(refusalsFor(textManifest((t) => (t.describe = "describeTool")))).toEqual([
      refusal("unknown-key", TEXT, "describe"),
    ]);

    // A text is a string or a list of parts, so anything else in either shape has neither shape.
    const SUBJECT = `${TEXT}/copy/subject`;
    for (const unlike of [
      "",
      "s".repeat(8193),
      [],
      Array.from({ length: 65 }, () => "part"),
      [""],
      ["s".repeat(8193)],
      [5],
      [{ read: "topics" }],
      [{ fill: "rows", read: "topics" }],
      [{}],
      [{ fill: "Rows" }],
      [{ fill: "1rows" }],
      [{ fill: "row_count" }],
      [{ fill: `r${"o".repeat(32)}` }],
      [{ fill: 5 }],
      5,
      null,
      { fill: "rows" },
    ]) {
      expect(refusalsFor(textManifest((t) => (t.copy.subject = unlike)))).toEqual([refusal("no-variant", SUBJECT)]);
    }
  });

  test("a statement language's agent part states its MCP statement tool as data or leaves it out: the tool's name, whether its engines hold a table and its words, each a text or its parts with the values Studio fills, and names no function", () => {
    const AGENT = `${LANGUAGE_DATA}/agent`;
    const MCP_TEXT = `${MCP_PART}/text`;
    const texts = ["title", "description", "fewerFields", "readPast", "rowOverCap"] as const;

    for (const admitted of [
      agentManifest(),
      agentManifest((a) => delete a.mcp),
      mcpManifest((m) => (m.holdsNoTables = false)),
      mcpManifest((m) => (m.tool = "run_acme_query")),
      mcpManifest((m) => (m.tool = "run_acme2_command")),
      mcpManifest((m) => (m.tool = `run_${"a".repeat(55)}_read`)),
      mcpManifest((m) => {
        for (const name of texts) m.text[name] = `The ${name}.`;
        // The description names the engines it runs on, which the SDK requires of every MCP description.
        m.text.description = ["The description, on ", { fill: "engines" }, "."];
      }),
      mcpManifest((m) => (m.text.title = Array.from({ length: 64 }, (_, index) => `part ${index} `))),
    ]) {
      expect(refusalsFor(admitted)).toEqual([]);
      expect(validator.validateEngine(admitted.engines[0]).admitted).toBe(true);
    }

    const noneMcp = agentManifest((a) => (a.mcp = null));
    expect(refusalsFor(noneMcp)).toEqual([refusal("default-stated", `${AGENT}/mcp`)]);
    expect(validator.validateEngine(noneMcp.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("default-stated", "/statementLanguageData/agent/mcp")],
    });
    for (const member of ["tool", "holdsNoTables", "text"]) {
      expect(refusalsFor(mcpManifest((m) => delete m[member]))).toEqual([refusal("missing-key", MCP_PART, member)]);
    }
    for (const name of texts.filter((text) => text !== "readPast")) {
      expect(refusalsFor(mcpManifest((m) => delete m.text[name]))).toEqual([refusal("missing-key", MCP_TEXT, name)]);
    }
    // The way past a cut result is one of two members, each optional to the schema: neither is its own rule's refusal.
    expect(refusalsFor(mcpManifest((m) => delete m.text.readPast))).toEqual([
      refusal("mcp-read-past-not-one", MCP_TEXT),
    ]);

    // No member names a function or a member Studio fixes: a stray one is refused, never read.
    for (const stray of ["describe", "paging", "takesDatabase", "strictInput"]) {
      expect(refusalsFor(mcpManifest((m) => (m[stray] = "describeTool")))).toEqual([
        refusal("unknown-key", MCP_PART, stray),
      ]);
    }
    expect(refusalsFor(mcpManifest((m) => (m.text.reached = "the broker")))).toEqual([
      refusal("unknown-key", MCP_TEXT, "reached"),
    ]);
    expect(refusalsFor(mcpManifest((m) => (m.holdsNoTables = "yes")))).toEqual([
      refusal("wrong-type", `${MCP_PART}/holdsNoTables`),
    ]);

    // The tool's name is the shape of every shipped statement tool's: run_, a lower-case word, then _read, _query or
    // _command, never a metadata tool's name.
    const TOOL = `${MCP_PART}/tool`;
    for (const unlike of [
      "Run_acme_read",
      "acme_read",
      "run_acme_write",
      "run__read",
      "run_1acme_read",
      "run_acme-x_read",
      "list_connections",
      "inspect_schema",
      "",
    ]) {
      expect(refusalsFor(mcpManifest((m) => (m.tool = unlike)))).toEqual([refusal("pattern-mismatch", TOOL)]);
    }
    expect(refusalsFor(mcpManifest((m) => (m.tool = `run_${"a".repeat(56)}_read`)))).toEqual([
      refusal("out-of-range", TOOL),
    ]);
    expect(refusalsFor(mcpManifest((m) => (m.tool = 5)))).toEqual([refusal("wrong-type", TOOL)]);

    // The part is null or an object: anything else is neither.
    for (const unlike of ["run_acme_read", 5, [], true]) {
      expect(refusalsFor(agentManifest((a) => (a.mcp = unlike)))).toEqual([refusal("wrong-type", MCP_PART)]);
    }

    // A text is a string or a list of parts, so anything else in either shape has neither shape.
    for (const unlike of ["", [], [5], [{ read: "topics" }], [{}], 5, null, { fill: "shown" }]) {
      expect(refusalsFor(mcpManifest((m) => (m.text.readPast = unlike)))).toEqual([
        refusal("no-variant", `${MCP_TEXT}/readPast`),
      ]);
    }
  });

  test("a declared text naming a value Studio does not fill into it is refused by name at the fill's pointer", () => {
    expect(AGENT_TEXT_FILLS).toEqual({
      copy: { subject: [], noun: [], writes: [], reached: [], defect: [] },
      investigation: { classifierDescription: [], objective: [], toolDescription: [], toolRule: [] },
      dataAnalysis: { classifierDescription: [], objective: [], toolRule: [] },
      posture: {
        qualifier: ["rows", "seconds"],
        title: ["rows", "seconds"],
        body: ["rows", "seconds"],
        handover: ["rows", "seconds"],
      },
      grounding: { omissionAdvice: [], ungrounded: ["noun"] },
      advice: { rowCap: ["allowed"], shape: [] },
    });
    // The exported table is frozen whole: the table, each group and each text's list of fills.
    expect(Object.isFrozen(AGENT_TEXT_FILLS)).toBe(true);
    for (const texts of Object.values(AGENT_TEXT_FILLS)) {
      expect(Object.isFrozen(texts)).toBe(true);
      for (const fills of Object.values(texts as Record<string, readonly string[]>)) {
        expect(Object.isFrozen(fills)).toBe(true);
      }
    }
    // The table names every text of the schema, and no other: a group's members that are texts, never a member that
    // is no text (a plan deliverable, the written-in words, the ungrounded planning sentences) or a group of texts of
    // its own (the plan posture, filled with no value).
    const definitions = JSON.parse(SCHEMA_BYTES.toString("utf8")).$defs;
    const members = definitions.agentLanguageText.properties as Record<string, { $ref: string }>;
    const groups = Object.fromEntries(
      Object.entries(members).filter(([, { $ref }]) => definitions[$ref.slice("#/$defs/".length)].type === "object"),
    );
    expect(Object.keys(members).filter((member) => !(member in groups))).toEqual(["writtenIn"]);
    expect(Object.keys(groups)).toEqual(Object.keys(AGENT_TEXT_FILLS));
    for (const [group, { $ref }] of Object.entries(groups)) {
      const definition = definitions[$ref.slice("#/$defs/".length)];
      const texts = Object.entries(definition.properties as Record<string, { $ref?: string }>)
        .filter(([, member]) => member.$ref === "#/$defs/agentText")
        .map(([name]) => name);
      expect(texts).toEqual(Object.keys(AGENT_TEXT_FILLS[group as keyof typeof AGENT_TEXT_FILLS]));
    }

    // Every fill a text takes is admitted in it, an optional group's texts in a text stating the group; a data
    // analysis rule names present_answer, as its own rule requires.
    for (const [group, texts] of Object.entries(AGENT_TEXT_FILLS)) {
      for (const [name, fills] of Object.entries(texts as Record<string, readonly string[]>)) {
        const head = group === "dataAnalysis" ? "Present with present_answer " : "Read ";
        const filled = textManifest((t) => {
          t.dataAnalysis = dataAnalysis();
          t[group][name] = [head, ...fills.map((fill) => ({ fill })), "."];
        });
        expect(refusalsFor(filled)).toEqual([]);
      }
    }

    expect(refusalsFor(textManifest((t) => (t.copy.subject = [{ fill: "rows" }])))).toEqual([
      refusal("agent-text-fill-unknown", `${TEXT}/copy/subject/0/fill`),
    ]);
    expect(
      refusalsFor(
        textManifest((t) => (t.posture.body = ["Bounded to ", { fill: "rows" }, " by ", { fill: "allowed" }])),
      ),
    ).toEqual([refusal("agent-text-fill-unknown", `${TEXT}/posture/body/3/fill`)]);
    expect(
      refusalsFor(
        textManifest((t) => {
          t.grounding.ungrounded = [{ fill: "engines" }, " and ", { fill: "noun" }];
          t.advice.rowCap = [{ fill: "seconds" }];
          t.investigation.toolDescription = ["Limits: ", { fill: "limits" }];
        }),
      ),
    ).toEqual([
      refusal("agent-text-fill-unknown", `${TEXT}/advice/rowCap/0/fill`),
      refusal("agent-text-fill-unknown", `${TEXT}/grounding/ungrounded/0/fill`),
      refusal("agent-text-fill-unknown", `${TEXT}/investigation/toolDescription/1/fill`),
    ]);
    const unknown = textManifest((t) => (t.copy.noun = [{ fill: "shown" }]));
    expect(validator.validateEngine(unknown.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("agent-text-fill-unknown", "/statementLanguageData/agent/text/copy/noun/0/fill")],
    });
    expect(refusalSentence(refusalsFor(unknown)[0] as ManifestRefusal)).toBe(
      `The fill at ${TEXT}/copy/noun/0/fill names a value Studio does not fill into that text.`,
    );

    // The MCP statement tool's texts are held to their own table by the same rule.
    const MCP_TEXT = `${MCP_PART}/text`;
    expect(AGENT_MCP_TEXT_FILLS).toEqual({
      title: [],
      description: ["engines", "limits"],
      fewerFields: [],
      readPast: ["shown"],
      rowOverCap: [],
    });
    expect(Object.isFrozen(AGENT_MCP_TEXT_FILLS)).toBe(true);
    for (const fills of Object.values(AGENT_MCP_TEXT_FILLS)) expect(Object.isFrozen(fills)).toBe(true);
    // Every text but readPastByCount and readPastByCut, whose texts are held by their own table and rules.
    expect(Object.keys(definitions.agentMcpText.properties)).toEqual([
      ...Object.keys(AGENT_MCP_TEXT_FILLS).slice(0, 4),
      "readPastByCount",
      "readPastByCut",
      ...Object.keys(AGENT_MCP_TEXT_FILLS).slice(4),
    ]);
    for (const [name, fills] of Object.entries(AGENT_MCP_TEXT_FILLS)) {
      const filled = mcpManifest((m) => (m.text[name] = ["Read ", ...fills.map((fill) => ({ fill })), "."]));
      expect(refusalsFor(filled)).toEqual([]);
    }
    expect(
      refusalsFor(
        mcpManifest((m) => {
          m.text.title = ["Run ", { fill: "shown" }];
          m.text.description = [{ fill: "engines" }, { fill: "rows" }];
          m.text.readPast = [{ fill: "engines" }];
          m.text.rowOverCap = ["Over ", { fill: "limits" }];
          m.text.fewerFields = [{ fill: "noun" }];
        }),
      ),
    ).toEqual([
      refusal("agent-text-fill-unknown", `${MCP_TEXT}/description/1/fill`),
      refusal("agent-text-fill-unknown", `${MCP_TEXT}/fewerFields/0/fill`),
      refusal("agent-text-fill-unknown", `${MCP_TEXT}/readPast/0/fill`),
      refusal("agent-text-fill-unknown", `${MCP_TEXT}/rowOverCap/1/fill`),
      refusal("agent-text-fill-unknown", `${MCP_TEXT}/title/1/fill`),
    ]);
    const unknownMcp = mcpManifest((m) => (m.text.readPast = [{ fill: "rows" }]));
    expect(validator.validateEngine(unknownMcp.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("agent-text-fill-unknown", "/statementLanguageData/agent/mcp/text/readPast/0/fill")],
    });
    expect(refusalsFor(agentManifest((a) => delete a.mcp))).toEqual([]);
  });

  test("an MCP tool's way past a cut result may follow the cut, each cut's text for one row and for more", () => {
    const BY_CUT = `${MCP_PART}/text/readPastByCut`;
    const many = (words: string) => ["read past the ", { fill: "shown" }, ` rows returned, ${words}`];
    const byCut = () => ({
      maxRows: { one: "read past the 1 row returned, raise max_rows.", many: many("raise max_rows.") },
      resultBytes: { one: "read past the 1 row returned, read less.", many: many("read less.") },
    });
    const cutting = (change: (texts: Json) => void) =>
      mcpManifest((m) => {
        delete m.text.readPast;
        m.text.readPastByCut = byCut();
        change(m.text.readPastByCut);
      });

    expect(AGENT_MCP_READ_PAST_FILLS).toEqual({ one: [], many: ["shown"] });
    expect(Object.isFrozen(AGENT_MCP_READ_PAST_FILLS)).toBe(true);
    for (const fills of Object.values(AGENT_MCP_READ_PAST_FILLS)) expect(Object.isFrozen(fills)).toBe(true);
    expect(refusalsFor(cutting(() => {}))).toEqual([]);
    expect(validator.validateEngine(cutting(() => {}).engines[0]).admitted).toBe(true);
    // A manifest that states one text for both cuts keeps working.
    expect(refusalsFor(mcpManifest(() => {}))).toEqual([]);
    // Each cut and each count is required, and nothing else is named.
    expect(refusalsFor(cutting((t) => delete t.resultBytes))).toEqual([refusal("missing-key", BY_CUT, "resultBytes")]);
    expect(refusalsFor(cutting((t) => delete t.maxRows.one))).toEqual([
      refusal("missing-key", `${BY_CUT}/maxRows`, "one"),
    ]);
    expect(refusalsFor(cutting((t) => (t.rows = t.maxRows)))).toEqual([refusal("unknown-key", BY_CUT, "rows")]);
  });

  test("an MCP tool's way past a cut result may follow the count alone, a text for one row and a text for more", () => {
    const BY_COUNT = `${MCP_PART}/text/readPastByCount`;
    const counting = (change: (texts: Json) => void) =>
      mcpManifest((m) => {
        delete m.text.readPast;
        m.text.readPastByCount = {
          one: "read past the 1 row returned, read less.",
          many: ["read past the ", { fill: "shown" }, " rows returned, read less."],
        };
        change(m.text.readPastByCount);
      });

    expect(refusalsFor(counting(() => {}))).toEqual([]);
    expect(validator.validateEngine(counting(() => {}).engines[0]).admitted).toBe(true);
    // Each count is required, and nothing else is named.
    expect(refusalsFor(counting((t) => delete t.one))).toEqual([refusal("missing-key", BY_COUNT, "one")]);
    expect(refusalsFor(counting((t) => delete t.many))).toEqual([refusal("missing-key", BY_COUNT, "many")]);
    expect(refusalsFor(counting((t) => (t.maxRows = t.one)))).toEqual([refusal("unknown-key", BY_COUNT, "maxRows")]);
  });

  test("a way past a cut result stated more than once or not at all is refused as mcp-read-past-not-one", () => {
    const MCP_TEXT = `${MCP_PART}/text`;
    const count = () => ({ one: "read one.", many: ["read ", { fill: "shown" }, "."] });
    const byCut = () => ({ maxRows: count(), resultBytes: count() });
    const stating = (members: { text?: boolean; byCount?: boolean; byCut?: boolean }) =>
      mcpManifest((m) => {
        if (members.text !== true) delete m.text.readPast;
        if (members.byCount === true) m.text.readPastByCount = count();
        if (members.byCut === true) m.text.readPastByCut = byCut();
      });
    const neither = stating({});

    for (const twice of [
      { text: true, byCut: true },
      { text: true, byCount: true },
      { byCount: true, byCut: true },
      { text: true, byCount: true, byCut: true },
    ]) {
      expect(refusalsFor(stating(twice))).toEqual([refusal("mcp-read-past-not-one", MCP_TEXT)]);
    }
    expect(refusalsFor(neither)).toEqual([refusal("mcp-read-past-not-one", MCP_TEXT)]);
    expect(validator.validateEngine(neither.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("mcp-read-past-not-one", "/statementLanguageData/agent/mcp/text")],
    });
    expect(refusalSentence(refusal("mcp-read-past-not-one", MCP_TEXT))).toBe(
      `The MCP texts at ${MCP_TEXT} state the way past a cut result as none or more than one of readPast, readPastByCount and readPastByCut: state exactly one.`,
    );
  });

  test("a read-past text for more rows that does not fill the rows shown is refused as mcp-read-past-fill-missing", () => {
    const BY_CUT = `${MCP_PART}/text/readPastByCut`;
    const unfilled = mcpManifest((m) => {
      delete m.text.readPast;
      m.text.readPastByCut = {
        maxRows: { one: "read past the 1 row returned.", many: "read past the rows returned." },
        resultBytes: { one: "read past the 1 row returned.", many: ["read past the ", { fill: "shown" }, " rows."] },
      };
    });

    expect(refusalsFor(unfilled)).toEqual([refusal("mcp-read-past-fill-missing", `${BY_CUT}/maxRows/many`)]);
    expect(validator.validateEngine(unfilled.engines[0])).toEqual({
      admitted: false,
      refusals: [
        refusal("mcp-read-past-fill-missing", "/statementLanguageData/agent/mcp/text/readPastByCut/maxRows/many"),
      ],
    });
    expect(refusalSentence(refusal("mcp-read-past-fill-missing", `${BY_CUT}/maxRows/many`))).toBe(
      `The read-past text at ${BY_CUT}/maxRows/many does not fill shown, the number of rows a cut result returned.`,
    );

    // The text for more rows stated by count alone is held to the same rule.
    const BY_COUNT = `${MCP_PART}/text/readPastByCount`;
    const uncounted = mcpManifest((m) => {
      delete m.text.readPast;
      m.text.readPastByCount = { one: "read past the 1 row returned.", many: "read past the rows returned." };
    });
    expect(refusalsFor(uncounted)).toEqual([refusal("mcp-read-past-fill-missing", `${BY_COUNT}/many`)]);
  });

  test("a read-past text that names a value Studio does not fill into it is refused as mcp-read-past-fill-unknown", () => {
    const BY_CUT = `${MCP_PART}/text/readPastByCut`;
    const unknown = mcpManifest((m) => {
      delete m.text.readPast;
      m.text.readPastByCut = {
        maxRows: { one: ["read past the ", { fill: "shown" }, " row returned."], many: ["read ", { fill: "shown" }] },
        resultBytes: {
          one: "read past the 1 row returned.",
          many: ["read ", { fill: "shown" }, " of ", { fill: "engines" }],
        },
      };
    });

    expect(refusalsFor(unknown)).toEqual([
      refusal("mcp-read-past-fill-unknown", `${BY_CUT}/maxRows/one/1/fill`),
      refusal("mcp-read-past-fill-unknown", `${BY_CUT}/resultBytes/many/3/fill`),
    ]);
    expect(refusalSentence(refusal("mcp-read-past-fill-unknown", `${BY_CUT}/maxRows/one/1/fill`))).toBe(
      `The fill at ${BY_CUT}/maxRows/one/1/fill names a value Studio does not fill into that read-past text: the text for one row takes none, and the text for more rows takes shown alone.`,
    );

    // The texts stated by count alone are held to the same rule.
    const BY_COUNT = `${MCP_PART}/text/readPastByCount`;
    const unknownByCount = mcpManifest((m) => {
      delete m.text.readPast;
      m.text.readPastByCount = {
        one: ["read past the ", { fill: "shown" }, " row returned."],
        many: ["read ", { fill: "shown" }, " of ", { fill: "engines" }],
      };
    });
    expect(refusalsFor(unknownByCount)).toEqual([
      refusal("mcp-read-past-fill-unknown", `${BY_COUNT}/many/3/fill`),
      refusal("mcp-read-past-fill-unknown", `${BY_COUNT}/one/1/fill`),
    ]);
  });

  test("an MCP description over the bound or without its engines part is refused at its pointer", () => {
    const DESCRIPTION = `${MCP_PART}/text/description`;
    const { maxLength, fillLengths } = AGENT_MCP_DESCRIPTION_BOUND;
    const described = (description: unknown) => mcpManifest((m) => (m.text.description = description));
    // String parts sized at run time so the description, its two fills counted at their longest, is exactly the bound.
    const words = (length: number) => "a".repeat(length);
    const atBound = (extra: number) => [
      words(maxLength - fillLengths.engines - fillLengths.limits + extra),
      { fill: "engines" },
      { fill: "limits" },
    ];

    expect(refusalsFor(described(atBound(0)))).toEqual([]);
    expect(refusalsFor(described(atBound(1)))).toEqual([refusal("agent-mcp-description-over-bound", DESCRIPTION)]);
    // Each fill is counted at its longest value, so a short text of many fills is over the bound.
    const manyFills = ["Runs on ", { fill: "engines" }, ...Array.from({ length: 16 }, () => ({ fill: "limits" }))];
    expect(manyFills.filter((part) => typeof part === "string").join("").length).toBeLessThan(maxLength);
    expect(refusalsFor(described(manyFills))).toEqual([refusal("agent-mcp-description-over-bound", DESCRIPTION)]);
    // A fill named after an inherited member of a plain object counts at no length, as every unknown fill does, so the
    // count stays a number and the bound is still read: one code unit over the bound is refused as over it, besides the
    // unknown fill's own refusal. "constructor" is the inherited member the schema's fill name pattern admits.
    const overByOne = [words(maxLength - fillLengths.engines + 1), { fill: "constructor" }, { fill: "engines" }];
    expect(refusalsFor(described(overByOne))).toEqual([
      refusal("agent-mcp-description-over-bound", DESCRIPTION),
      refusal("agent-text-fill-unknown", `${DESCRIPTION}/1/fill`),
    ]);
    const atBoundInherited = [words(maxLength - fillLengths.engines), { fill: "constructor" }, { fill: "engines" }];
    expect(refusalsFor(described(atBoundInherited))).toEqual([
      refusal("agent-text-fill-unknown", `${DESCRIPTION}/1/fill`),
    ]);
    // A description that names no engines part: a plain string, or parts filling only the limits.
    expect(refusalsFor(described("Run one read-only Acme read."))).toEqual([
      refusal("agent-mcp-description-engines-unfilled", DESCRIPTION),
    ]);
    expect(refusalsFor(described(["Run one read. ", { fill: "limits" }, "."]))).toEqual([
      refusal("agent-mcp-description-engines-unfilled", DESCRIPTION),
    ]);
    // Both at once: both refusals at the one pointer, ordered by rule as every refusal list is.
    expect(refusalsFor(described([words(maxLength + 1)]))).toEqual([
      refusal("agent-mcp-description-engines-unfilled", DESCRIPTION),
      refusal("agent-mcp-description-over-bound", DESCRIPTION),
    ]);
    // Under validateEngine, the pointer is the engine's own.
    expect(validator.validateEngine(described(atBound(1)).engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("agent-mcp-description-over-bound", "/statementLanguageData/agent/mcp/text/description")],
    });
    expect(validator.validateEngine(described("Run one read.").engines[0])).toEqual({
      admitted: false,
      refusals: [
        refusal("agent-mcp-description-engines-unfilled", "/statementLanguageData/agent/mcp/text/description"),
      ],
    });
    // No MCP tool, no description rule.
    expect(refusalsFor(agentManifest((a) => delete a.mcp))).toEqual([]);

    // The sentences name the pointer and the bound, never a value of the manifest.
    const marker = `m${randomUUID().replaceAll("-", "")}`;
    const [unfilled, over] = refusalsFor(described([`${marker} ${words(maxLength)}`])) as ManifestRefusal[];
    expect(refusalSentence(over as ManifestRefusal)).toBe(
      `The MCP description at ${DESCRIPTION} is longer than the SDK's bound, AGENT_MCP_DESCRIPTION_BOUND, with each fill counted at its longest value.`,
    );
    expect(refusalSentence(unfilled as ManifestRefusal)).toBe(
      `The MCP description at ${DESCRIPTION} names no engines part, the served engines' names Studio fills, so a client cannot tell which engines the tool runs on.`,
    );
    for (const refused of [over, unfilled]) {
      expect(`${JSON.stringify(refused)} ${refusalSentence(refused as ManifestRefusal)}`).not.toContain(marker);
    }

    // The bound: the engines fill at the schema's display name bound, since a declared language serves the one engine
    // its row grants it; frozen whole.
    const definitions = JSON.parse(SCHEMA_BYTES.toString("utf8")).$defs;
    expect(fillLengths.engines).toBe(definitions.engineDeclaration.properties.displayName.maxLength);
    expect(Object.keys(fillLengths)).toEqual([...AGENT_MCP_TEXT_FILLS.description]);
    expect(Object.isFrozen(AGENT_MCP_DESCRIPTION_BOUND)).toBe(true);
    expect(Object.isFrozen(fillLengths)).toBe(true);
  });

  test("a tool rule naming a tool its workflow does not offer is refused at its pointer", () => {
    const RULE = `${TEXT}/investigation/toolRule`;
    const ruled = (rule: unknown) => textManifest((t) => (t.investigation.toolRule = rule));

    // The vocabulary: every tool of Studio's agent, and the tools each workflow of a declared language is offered.
    expect(AGENT_TOOL_NAMES).toEqual([
      "inspect_schema",
      "run_read_query",
      "inspect_plan",
      "profile_table",
      "compare_plans",
      "recommend_change",
      "inspect_operations",
      "present_answer",
      "compose_report",
    ]);
    expect(AGENT_WORKFLOW_TOOLS).toEqual({
      investigation: ["run_read_query", "compose_report"],
      operations: ["inspect_operations", "recommend_change", "compose_report"],
      "data-analysis": ["run_read_query", "present_answer", "compose_report"],
    });
    expect(Object.isFrozen(AGENT_TOOL_NAMES)).toBe(true);
    expect(Object.isFrozen(AGENT_WORKFLOW_TOOLS)).toBe(true);
    for (const tools of Object.values(AGENT_WORKFLOW_TOOLS)) expect(Object.isFrozen(tools)).toBe(true);

    // A tool is named as a whole word, in the vocabulary's order, except one written as an absence.
    expect(agentToolsNamedIn("compose_report after run_read_query; there is no inspect_schema")).toEqual([
      "run_read_query",
      "compose_report",
    ]);
    expect(agentToolsNamedIn("inspect_schemas, xrun_read_query and compose_reports")).toEqual([]);

    expect(refusalsFor(ruled("Call inspect_schema before you read."))).toEqual([
      refusal("agent-tool-not-offered", RULE),
    ]);
    // Two tools the workflow does not offer are one refusal, at the rule's pointer.
    expect(refusalsFor(ruled("Compare with compare_plans, then answer with present_answer."))).toEqual([
      refusal("agent-tool-not-offered", RULE),
    ]);
    // A rule written as parts is read as its parts joined, and refused at the rule's pointer, not a part's.
    expect(refusalsFor(ruled(["Read with run_read_query. ", "Then profile with profile_table."]))).toEqual([
      refusal("agent-tool-not-offered", RULE),
    ]);
    // Every tool of the vocabulary the investigation is not offered is refused, a tool added later included.
    const unoffered = AGENT_TOOL_NAMES.filter(
      (tool) => !(AGENT_WORKFLOW_TOOLS.investigation as readonly string[]).includes(tool),
    );
    expect(unoffered).toHaveLength(AGENT_TOOL_NAMES.length - AGENT_WORKFLOW_TOOLS.investigation.length);
    for (const tool of unoffered) {
      expect(refusalsFor(ruled(`Use ${tool}.`)), tool).toEqual([refusal("agent-tool-not-offered", RULE)]);
    }
    // Under validateEngine, the pointer is the engine's own.
    expect(validator.validateEngine(ruled("Use inspect_plan.").engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("agent-tool-not-offered", "/statementLanguageData/agent/text/investigation/toolRule")],
    });
    // The refusal and its sentence carry no value of the manifest and no tool name.
    const marker = `m${randomUUID().replaceAll("-", "")}`;
    const [refused] = refusalsFor(ruled(`${marker} with inspect_operations.`));
    expect(refusalSentence(refused as ManifestRefusal)).toBe(
      `The text at ${RULE} names a tool of Studio's agent that the workflow it is read in does not offer.`,
    );
    for (const value of [marker, "inspect_operations"]) {
      expect(JSON.stringify(refused)).not.toContain(value);
      expect(refusalSentence(refused as ManifestRefusal)).not.toContain(value);
    }

    // Vacuity: a rule naming only the tools its workflow offers is admitted, and so is one naming a tool as absent or
    // a word that holds a tool's name inside it.
    expect(refusalsFor(ruled("Read with run_read_query, then file the answer with compose_report."))).toEqual([]);
    expect(refusalsFor(ruled("There is no inspect_schema: read with run_read_query."))).toEqual([]);
    expect(refusalsFor(ruled("Neither inspect_schemas nor xrun_read_query is a tool."))).toEqual([]);
    expect(refusalsFor(ruled(["Read with ", "run_read_query", "."]))).toEqual([]);
  });

  test("a data analysis group within its bounds is admitted, and a text stating none is admitted as before", () => {
    const analysed = (change: (group: Json) => void = () => {}) =>
      textManifest((t) => {
        t.dataAnalysis = dataAnalysis();
        change(t.dataAnalysis);
      });
    for (const admitted of [
      textManifest(() => {}),
      analysed(),
      analysed((g) => {
        g.classifierDescription = ["a question ", "about the data"];
        g.objective = ["Answer ", "it."];
        g.toolRule = ["Read with run_read_query; ", "present it with present_answer."];
      }),
      analysed((g) => (g.planStatement = "the command that produces the answer")),
      analysed((g) => (g.planStatement = "p".repeat(256))),
      analysed((g) => (g.toolRule = "s".repeat(8192 - " present_answer".length) + " present_answer")),
    ]) {
      expect(refusalsFor(admitted)).toEqual([]);
      expect(validator.validateEngine(admitted.engines[0]).admitted).toBe(true);
    }
    // A text stating none states no member for it: the schema's group is optional.
    expect(textManifest(() => {}).engines[0].statementLanguageData.agent.text.dataAnalysis).toBeUndefined();
  });

  test("a malformed data analysis group is refused by name at its pointer", () => {
    const GROUP = `${TEXT}/dataAnalysis`;
    const analysed = (change: (group: Json) => void) =>
      textManifest((t) => {
        t.dataAnalysis = dataAnalysis();
        change(t.dataAnalysis);
      });

    // Each of the three texts is required, and no other member is admitted: the read's description is the
    // investigation's, never the group's own.
    for (const name of ["classifierDescription", "objective", "toolRule"]) {
      expect(refusalsFor(analysed((g) => delete g[name])), name).toEqual([refusal("missing-key", GROUP, name)]);
    }
    for (const stray of ["toolDescription", "planDeliverable", "verifier", "tools"]) {
      expect(refusalsFor(analysed((g) => (g[stray] = "run_read_query"))), stray).toEqual([
        refusal("unknown-key", GROUP, stray),
      ]);
    }
    // The group is an object; absence, never null, is the one way to state none.
    for (const unlike of [null, "data", [], 5]) {
      expect(refusalsFor(textManifest((t) => (t.dataAnalysis = unlike)))).toEqual([refusal("wrong-type", GROUP)]);
    }
    // A text is a string or a list of parts, so anything else has neither shape.
    for (const name of ["classifierDescription", "objective", "toolRule"]) {
      for (const unlike of ["", "s".repeat(8193), [], 5, null, { fill: "rows" }, [{}]]) {
        expect(refusalsFor(analysed((g) => (g[name] = unlike))), `${name} ${JSON.stringify(unlike)}`).toEqual([
          refusal("no-variant", `${GROUP}/${name}`),
        ]);
      }
    }
    // The plan statement is one line of up to 256 code units, never a list of parts or a fill.
    const STATEMENT = `${GROUP}/planStatement`;
    for (const [statement, kind] of [
      ["p".repeat(257), "out-of-range"],
      ["", "out-of-range"],
      ["one line\u2028and another", "pattern-mismatch"],
      ["a mark \u202e", "pattern-mismatch"],
      [["the command"], "wrong-type"],
      [{ fill: "rows" }, "wrong-type"],
      [null, "wrong-type"],
    ] as const) {
      expect(refusalsFor(analysed((g) => (g.planStatement = statement))), JSON.stringify(statement)).toEqual([
        refusal(kind, STATEMENT),
      ]);
    }

    // Each text is filled with no value: every fill Studio knows is refused at the fill's pointer.
    for (const name of ["classifierDescription", "objective", "toolRule"]) {
      for (const fill of ["rows", "seconds", "noun", "allowed", "engines", "limits", "shown"]) {
        const filled = analysed((g) => (g[name] = ["Present with present_answer ", { fill }]));
        expect(refusalsFor(filled), `${name} ${fill}`).toEqual([
          refusal("agent-text-fill-unknown", `${GROUP}/${name}/1/fill`),
        ]);
      }
    }
    // Under validateEngine, the pointer is the engine's own.
    expect(validator.validateEngine(analysed((g) => delete g.objective).engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("missing-key", "/statementLanguageData/agent/text/dataAnalysis", "objective")],
    });
  });

  test("a data analysis rule names only the workflow's tools, and names present_answer", () => {
    const RULE = `${TEXT}/dataAnalysis/toolRule`;
    const ruled = (rule: unknown) =>
      textManifest((t) => {
        t.dataAnalysis = dataAnalysis();
        t.dataAnalysis.toolRule = rule;
      });

    // Every tool of the vocabulary the workflow is not offered is refused, one refusal at the rule's pointer.
    const offered: readonly string[] = AGENT_WORKFLOW_TOOLS["data-analysis"];
    const unoffered = AGENT_TOOL_NAMES.filter((tool) => !offered.includes(tool));
    expect(unoffered).toHaveLength(AGENT_TOOL_NAMES.length - offered.length);
    for (const tool of unoffered) {
      expect(refusalsFor(ruled(`Use ${tool}, then present_answer.`)), tool).toEqual([
        refusal("agent-tool-not-offered", RULE),
      ]);
    }
    expect(refusalsFor(ruled("Use inspect_schema and profile_table, then present_answer."))).toEqual([
      refusal("agent-tool-not-offered", RULE),
    ]);
    // A rule naming no present_answer, or naming it only as an absence, is refused by its own rule.
    for (const unnamed of [
      "Read with run_read_query, then file the report with compose_report.",
      "There is no present_answer: read with run_read_query.",
      "No present_answer here.",
      ["Read with run_read_query. ", "Report with compose_report."],
    ]) {
      expect(refusalsFor(ruled(unnamed)), JSON.stringify(unnamed)).toEqual([
        refusal("agent-analysis-rule-answer-unnamed", RULE),
      ]);
    }
    // A rule breaking both rules answers both refusals at its pointer, ordered by rule.
    expect(refusalsFor(ruled("Call inspect_plan first."))).toEqual([
      refusal("agent-analysis-rule-answer-unnamed", RULE),
      refusal("agent-tool-not-offered", RULE),
    ]);
    // A rule written as parts is read as its string parts joined.
    expect(refusalsFor(ruled(["Present with ", "present_answer", "."]))).toEqual([]);
    expect(refusalsFor(ruled(["Present with present_", "answer."]))).toEqual([]);
    // Under validateEngine, the pointer is the engine's own.
    expect(validator.validateEngine(ruled("Read with run_read_query.").engines[0])).toEqual({
      admitted: false,
      refusals: [
        refusal("agent-analysis-rule-answer-unnamed", "/statementLanguageData/agent/text/dataAnalysis/toolRule"),
      ],
    });
    // The sentence names the pointer and the tool, never a value of the manifest.
    const marker = `m${randomUUID().replaceAll("-", "")}`;
    const [refused] = refusalsFor(ruled(`${marker} with run_read_query.`));
    expect(refusalSentence(refused as ManifestRefusal)).toBe(
      `The data analysis tool rule at ${RULE} does not name present_answer, the tool the workflow's answer is given with, so a run would never be told how to answer.`,
    );
    expect(`${JSON.stringify(refused)} ${refusalSentence(refused as ManifestRefusal)}`).not.toContain(marker);

    // The investigation's texts are still read against the investigation's tools, the group stated or not.
    for (const change of [
      (t: Json) => (t.investigation.toolRule = "Answer with present_answer."),
      (t: Json) => {
        t.dataAnalysis = dataAnalysis();
        t.investigation.toolRule = "Answer with present_answer.";
      },
    ]) {
      expect(refusalsFor(textManifest(change))).toEqual([
        refusal("agent-tool-not-offered", `${TEXT}/investigation/toolRule`),
      ]);
    }
    // Vacuity: the workflow's own three tools, and a tool written as an absence, are admitted.
    expect(
      refusalsFor(ruled("Read with run_read_query, present with present_answer, report with compose_report.")),
    ).toEqual([]);
    expect(refusalsFor(ruled("There is no inspect_schema: read with run_read_query, then present_answer."))).toEqual(
      [],
    );
  });

  test("a tool written as an absence is no naming, its no in any letter case and a sentence's first word among them", () => {
    const RULE = `${TEXT}/investigation/toolRule`;
    const ruled = (rule: unknown) => textManifest((t) => (t.investigation.toolRule = rule));

    expect(agentToolsNamedIn("No inspect_schema is held here; read with run_read_query.")).toEqual(["run_read_query"]);
    expect(agentToolsNamedIn("NO inspect_plan")).toEqual([]);
    expect(agentToolsNamedIn("nO profile_table")).toEqual([]);
    // Only a whole word "no" is an absence: a word ending in it, or one beginning with it, still names the tool.
    expect(agentToolsNamedIn("Know inspect_schema")).toEqual(["inspect_schema"]);
    expect(agentToolsNamedIn("nobody calls inspect_operations")).toEqual(["inspect_operations"]);

    expect(refusalsFor(ruled("No inspect_schema: read with run_read_query."))).toEqual([]);
    expect(refusalsFor(ruled("No inspect_schema. Use inspect_plan."))).toEqual([
      refusal("agent-tool-not-offered", RULE),
    ]);
  });

  test("a tool description or an omission advice naming a tool the investigation does not offer is refused at its pointer", () => {
    const RULE = `${TEXT}/investigation/toolRule`;
    const DESCRIPTION = `${TEXT}/investigation/toolDescription`;
    const ADVICE = `${TEXT}/grounding/omissionAdvice`;
    const texts = (change: (text: Json) => void) => textManifest(change);

    expect(
      refusalsFor(texts((t) => (t.investigation.toolDescription = "Run one read, then inspect_plan it."))),
    ).toEqual([refusal("agent-tool-not-offered", DESCRIPTION)]);
    expect(refusalsFor(texts((t) => (t.grounding.omissionAdvice = "Call inspect_schema for the rest.")))).toEqual([
      refusal("agent-tool-not-offered", ADVICE),
    ]);
    // A text written as parts is read as its parts joined, and refused at the text's pointer.
    expect(
      refusalsFor(texts((t) => (t.grounding.omissionAdvice = ["Read the rest with ", "profile_table", "."]))),
    ).toEqual([refusal("agent-tool-not-offered", ADVICE)]);
    // Each text at its own pointer, ordered by pointer as every refusal list is.
    expect(
      refusalsFor(
        texts((t) => {
          t.investigation.toolDescription = "Use present_answer.";
          t.investigation.toolRule = "Use compare_plans.";
          t.grounding.omissionAdvice = "Use inspect_operations.";
        }),
      ),
    ).toEqual([
      refusal("agent-tool-not-offered", ADVICE),
      refusal("agent-tool-not-offered", DESCRIPTION),
      refusal("agent-tool-not-offered", RULE),
    ]);
    expect(
      validator.validateEngine(texts((t) => (t.grounding.omissionAdvice = "Use inspect_plan.")).engines[0]),
    ).toEqual({
      admitted: false,
      refusals: [refusal("agent-tool-not-offered", "/statementLanguageData/agent/text/grounding/omissionAdvice")],
    });
    const [refused] = refusalsFor(texts((t) => (t.investigation.toolDescription = "Use inspect_operations.")));
    expect(refusalSentence(refused as ManifestRefusal)).toBe(
      `The text at ${DESCRIPTION} names a tool of Studio's agent that the workflow it is read in does not offer.`,
    );

    // Vacuity: the investigation's own tools, and a tool written as an absence, are admitted in either text.
    for (const admitted of [
      "Read with run_read_query, then file the answer with compose_report.",
      "There is no inspect_schema here; read with run_read_query.",
      "No inspect_schema: read with run_read_query.",
    ]) {
      expect(refusalsFor(texts((t) => (t.investigation.toolDescription = admitted)))).toEqual([]);
      expect(refusalsFor(texts((t) => (t.grounding.omissionAdvice = admitted)))).toEqual([]);
    }
  });

  test("a statement language's grounding states what an ungrounded plan is told as one to eight sentences, each a string and never parts or a fill", () => {
    const PLANNING = `${TEXT}/grounding/ungroundedPlanning`;
    const planned = (sentences: unknown) => textManifest((t) => (t.grounding.ungroundedPlanning = sentences));

    // Absent is admitted, as the fixture states none, and so are one sentence, eight, and one at the string bound.
    for (const admitted of [
      textManifest(() => {}),
      planned(["One sentence."]),
      planned(Array.from({ length: 8 }, (_, index) => `Sentence ${index + 1}.`)),
      planned(["s".repeat(8192)]),
    ]) {
      expect(refusalsFor(admitted)).toEqual([]);
      expect(validator.validateEngine(admitted.engines[0]).admitted).toBe(true);
    }

    // The list: absence is the only way to state none, so an empty list is refused, and so is a ninth sentence, a
    // string where the list belongs and null.
    for (const [sentences, kind] of [
      [[], "too-few"],
      [Array.from({ length: 9 }, (_, index) => `Sentence ${index + 1}.`), "too-many"],
      ["One sentence.", "wrong-type"],
      [null, "wrong-type"],
    ] as const) {
      expect(refusalsFor(planned(sentences))).toEqual([refusal(kind, PLANNING)]);
    }

    // Each sentence: one string of 1 to 8,192 code units, never a number, a list of parts or a fill.
    for (const [sentence, kind] of [
      ["", "out-of-range"],
      ["s".repeat(8193), "out-of-range"],
      [5, "wrong-type"],
      [["a", "b"], "wrong-type"],
      [{ fill: "noun" }, "wrong-type"],
    ] as const) {
      expect(refusalsFor(planned([sentence]))).toEqual([refusal(kind, `${PLANNING}/0`)]);
    }
    // A sentence is checked at its own pointer.
    expect(refusalsFor(planned(["One sentence.", ""]))).toEqual([refusal("out-of-range", `${PLANNING}/1`)]);
  });

  test("a plan sentence that names a tool of Studio's agent is refused at its pointer, and one written as an absence is admitted", () => {
    const PLANNING = `${TEXT}/grounding/ungroundedPlanning`;
    const planned = (sentences: unknown) => textManifest((t) => (t.grounding.ungroundedPlanning = sentences));

    // A plan holds no tool, so a sentence naming one, the investigation's own tools included, is refused.
    for (const tool of AGENT_TOOL_NAMES) {
      expect(refusalsFor(planned([`Call ${tool} first.`])), tool).toEqual([
        refusal("agent-tool-not-offered", `${PLANNING}/0`),
      ]);
    }
    // Each sentence at its own pointer: the second of two is refused at its index only.
    expect(refusalsFor(planned(["Draft from the names the question gives.", "Then call run_read_query."]))).toEqual([
      refusal("agent-tool-not-offered", `${PLANNING}/1`),
    ]);
    expect(refusalsFor(planned(["Use inspect_schema.", "Use compose_report."]))).toEqual([
      refusal("agent-tool-not-offered", `${PLANNING}/0`),
      refusal("agent-tool-not-offered", `${PLANNING}/1`),
    ]);
    // Under validateEngine, the pointer is the engine's own.
    expect(validator.validateEngine(planned(["Call run_read_query first."]).engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("agent-tool-not-offered", "/statementLanguageData/agent/text/grounding/ungroundedPlanning/0")],
    });

    // Vacuity: a tool written as an absence is no naming.
    expect(refusalsFor(planned(["There is no run_read_query in this mode."]))).toEqual([]);
    expect(refusalsFor(planned(["No run_read_query is offered; draft from the question's names."]))).toEqual([]);
  });

  test("an agent text holds no control character and no character that makes text read other than it is written", () => {
    const SUBJECT = `${TEXT}/copy/subject`;
    const BODY = `${TEXT}/posture/body`;

    for (const [name, character] of [
      ["a line feed", "\u000a"],
      ["a tab", "\u0009"],
      ["NUL", "\u0000"],
      ["DEL", "\u007f"],
      ["the next line control", "\u0085"],
      ["the line separator", "\u2028"],
      ["the paragraph separator", "\u2029"],
      ["the right-to-left override", "\u202e"],
      ["the left-to-right isolate", "\u2066"],
      ["the right-to-left mark", "\u200f"],
      ["the Arabic letter mark", "\u061c"],
    ]) {
      expect(refusalsFor(textManifest((t) => (t.copy.subject = `The subject holds ${name}: ${character}.`)))).toEqual([
        refusal("no-variant", SUBJECT),
      ]);
      expect(
        refusalsFor(textManifest((t) => (t.posture.body = ["Bounded to ", { fill: "rows" }, ` rows${character}`]))),
      ).toEqual([refusal("no-variant", BODY)]);
      expect(refusalsFor(mcpManifest((m) => (m.text.description = `Runs on Acme${character}.`)))).toEqual([
        refusal("no-variant", `${MCP_PART}/text/description`),
      ]);
      expect(
        refusalsFor(mcpManifest((m) => (m.text.readPast = ["read past the ", { fill: "shown" }, ` rows${character}`]))),
      ).toEqual([refusal("no-variant", `${MCP_PART}/text/readPast`)]);
      expect(refusalsFor(textManifest((t) => (t.writtenIn = `the request ${name}: ${character}`)))).toEqual([
        refusal("pattern-mismatch", `${TEXT}/writtenIn`),
      ]);
      expect(
        refusalsFor(textManifest((t) => (t.grounding.ungroundedPlanning = [`A plan holds ${name}: ${character}.`]))),
      ).toEqual([refusal("pattern-mismatch", `${TEXT}/grounding/ungroundedPlanning/0`)]);
    }

    for (const ordinary of [
      "Die Anfrage für „Straße“ ist abgelehnt.",
      "No-break space, ‧ and   and ⁥ and ⁪ sit beside the refused ranges.",
      'A JSON request such as {"read": "topics", "limit": 50} is written as it reads.',
    ]) {
      expect(refusalsFor(textManifest((t) => (t.copy.subject = ordinary)))).toEqual([]);
    }
  });

  test("a name rule's refused name or prefix that no admitted name could hold is refused at its pointer", () => {
    const NAME = `${REQUEST}/reads/1/checks/0/rule`;
    const refusedOf = (r: Json): Json => r.reads[1].checks[0].rule.refused;

    for (const [names, prefixes, pointer] of [
      [["Internal"], [], "names/0"],
      [["internal", "a\ud800"], [], "names/1"],
      [["\u{1F600}"], [], "names/0"],
      [["x".repeat(250)], [], "names/0"],
      [[], ["\ud800"], "prefixes/0"],
      [[], ["_", "A"], "prefixes/1"],
      [[], ["x".repeat(250)], "prefixes/0"],
    ] as const) {
      expect(
        refusalsFor(
          requestManifest((r) => (refusedOf(r)[0] = { names, prefixes, refusal: requestRefusal("internal") })),
        ),
      ).toEqual([refusal("request-name-refused-unreachable", `${NAME}/refused/0/${pointer}`)]);
    }
    // A name of the least length and a prefix of the greatest are reachable, so both are admitted.
    expect(
      refusalsFor(
        requestManifest((r) => {
          r.reads[1].checks[0].rule.minLength = 2;
          refusedOf(r)[0] = { names: ["ab"], prefixes: ["x".repeat(249)], refusal: requestRefusal("internal") };
        }),
      ),
    ).toEqual([]);
    expect(
      refusalsFor(requestManifest((r) => (r.reads[1].checks[0].rule.minLength = 9))).map(
        (item) => (item as SchemaRefusal).pointer,
      ),
    ).toEqual([`${NAME}/refused/0/names/0`]);
    // A rule whose ranges or length are already refused is not read for its refused names as well.
    expect(
      refusalsFor(requestManifest((r) => (r.reads[1].checks[0].rule.characters[0] = { from: "z", to: "a" }))),
    ).toEqual([refusal("request-name-range-reversed", `${NAME}/characters/0`)]);
  });

  test("the MCP tool's least timeout is bounded, and a contained text is one to eight code points", () => {
    const LEAST = `${MCP_PART}/leastTimeout`;
    const least = (ms: unknown, why: unknown = "Each read waits for its window to close.") =>
      mcpManifest((m) => (m.leastTimeout = { ms, why }));
    // Above the shared least of 500, and at most the 10,000 a call that names no timeout runs under.
    for (const ms of [501, 5000, 10000]) expect(refusalsFor(least(ms))).toEqual([]);
    for (const ms of [500, 10001]) expect(refusalsFor(least(ms))).toEqual([refusal("out-of-range", `${LEAST}/ms`)]);
    expect(refusalsFor(least(5000.5))).toEqual([refusal("wrong-type", `${LEAST}/ms`)]);
    // The reason is a text filled with no value.
    expect(refusalsFor(least(5000, ["Each read waits ", { fill: "seconds" }, " s."]))).toEqual([
      refusal("agent-text-fill-unknown", `${LEAST}/why/1/fill`),
    ]);

    const NAME = `${REQUEST}/reads/1/checks/0/rule`;
    /** The offsets read's topic rule, its first refused group listing `contains`, changed by `change`. */
    const containing = (contains: unknown, change: (rule: Json) => void = () => {}) =>
      requestManifest((r) => {
        const rule = r.reads[1].checks[0].rule;
        rule.refused[0] = { names: [], prefixes: [], contains, refusal: requestRefusal("internal") };
        change(rule);
      });
    expect(refusalsFor(containing(["-", "__", "abcdefgh"]))).toEqual([]);
    // Eight code points are eight, however many UTF-16 code units they take.
    const astral = "\u{1F600}".repeat(8);
    expect(
      refusalsFor(containing([astral], (rule) => rule.characters.push({ from: "\u{1F600}", to: "\u{1F600}" }))),
    ).toEqual([]);
    // An empty text, nine code points or a text listed twice: a rule is one of three kinds, so a name rule the schema
    // refuses has no kind it fits, and its form fits neither of its two kinds, refused at the form's pointer.
    for (const unlike of [[""], ["abcdefghi"], ["a", "a"], Array.from({ length: 17 }, (_, index) => `a${index}`)]) {
      expect(refusalsFor(containing(unlike))).toEqual([refusal("no-variant", REQUEST)]);
    }
    // A contained text no admitted name could hold refuses nothing, so it is refused at its pointer: a code point
    // outside every range, a lone surrogate, or more code points than the longest name.
    for (const [contains, index] of [
      [["a", "+"], 1],
      [["\ud800"], 0],
      [["\u{1F600}"], 0],
    ] as const) {
      expect(refusalsFor(containing(contains))).toEqual([
        refusal("request-name-refused-unreachable", `${NAME}/refused/0/contains/${index}`),
      ]);
    }
    // A rule of names of at most two code points, whose one refused group lists the contained text alone.
    const shortNames = (rule: Json) => {
      rule.maxLength = 2;
      rule.refused.length = 1;
    };
    expect(refusalsFor(containing(["abc"], shortNames))).toEqual([
      refusal("request-name-refused-unreachable", `${NAME}/refused/0/contains/0`),
    ]);
    expect(refusalsFor(containing(["ab"], shortNames))).toEqual([]);
  });

  test("each member added to a declared language later may be absent, and where present is checked", () => {
    const PLAN = `${TEXT}/posture/plan`;
    const plan = () => ({
      qualifier: "plans only",
      title: "Plan mode reads nothing",
      body: "A plan is written from what the run was told, and nothing is read.",
    });
    // Each member absent is admitted, as the fixture states none of them, and each at a value it states; a member
    // whose absence is its none refuses that none stated (#3253), as "the optional facts of the digest-pinned
    // segments" holds.
    for (const admitted of [
      agentManifest(),
      mcpManifest((m) => (m.leastTimeout = { ms: 5000, why: ["Each read waits for its window", "."] })),
      mcpManifest((m) => (m.answersWarnings = true)),
      mcpManifest((m) => (m.withholdsDatabase = true)),
      textManifest((t) => (t.investigation.planDeliverable = "prose")),
      textManifest((t) => (t.investigation.planDeliverable = "inherits")),
      textManifest((t) => (t.posture.plan = plan())),
      textManifest((t) => (t.posture.plan = { ...plan(), body: ["A plan is ", "written."] })),
      textManifest((t) => (t.writtenIn = "json")),
      textManifest((t) => (t.writtenIn = 'the JSON request {"topic": "orders", "limit": 50} and no other key')),
      textManifest((t) => (t.writtenIn = "w".repeat(2048))),
      requestManifest((r) => (r.reads[1].checks[0].rule.refused[0].contains = ["_"])),
    ]) {
      expect(refusalsFor(admitted)).toEqual([]);
      expect(validator.validateEngine(admitted.engines[0]).admitted).toBe(true);
    }

    // Where present, each is checked at its pointer.
    expect(refusalsFor(mcpManifest((m) => (m.leastTimeout = 5000)))).toEqual([
      refusal("wrong-type", `${MCP_PART}/leastTimeout`),
    ]);
    expect(refusalsFor(mcpManifest((m) => (m.leastTimeout = { ms: 5000 })))).toEqual([
      refusal("missing-key", `${MCP_PART}/leastTimeout`, "why"),
    ]);
    expect(refusalsFor(mcpManifest((m) => (m.leastTimeout = { ms: 5000, why: "w", grace: 1 })))).toEqual([
      refusal("unknown-key", `${MCP_PART}/leastTimeout`, "grace"),
    ]);
    // Each claim is stated only as true, so any other value is one the schema does not allow.
    expect(refusalsFor(mcpManifest((m) => (m.answersWarnings = "yes")))).toEqual([
      refusal("value-not-allowed", `${MCP_PART}/answersWarnings`),
    ]);
    expect(refusalsFor(mcpManifest((m) => (m.withholdsDatabase = 1)))).toEqual([
      refusal("value-not-allowed", `${MCP_PART}/withholdsDatabase`),
    ]);
    expect(refusalsFor(textManifest((t) => (t.investigation.planDeliverable = "verse")))).toEqual([
      refusal("value-not-allowed", `${TEXT}/investigation/planDeliverable`),
    ]);
    expect(refusalsFor(textManifest((t) => (t.posture.plan = "plans only")))).toEqual([refusal("wrong-type", PLAN)]);
    expect(refusalsFor(textManifest((t) => (t.posture.plan = { qualifier: "q", title: "t" })))).toEqual([
      refusal("missing-key", PLAN, "body"),
    ]);
    expect(refusalsFor(textManifest((t) => (t.posture.plan = { ...plan(), handover: "h" })))).toEqual([
      refusal("unknown-key", PLAN, "handover"),
    ]);
    // The written-in words are one line of display text up to 2,048 code units, never a list of parts or a fill.
    for (const [writtenIn, kind] of [
      ["w".repeat(2049), "out-of-range"],
      ["", "out-of-range"],
      [["json"], "wrong-type"],
      [{ fill: "rows" }, "wrong-type"],
    ] as const) {
      expect(refusalsFor(textManifest((t) => (t.writtenIn = writtenIn)))).toEqual([refusal(kind, `${TEXT}/writtenIn`)]);
    }
    // A rule is one of three kinds, so a name rule the schema refuses has no kind it fits, nor its form either kind.
    expect(refusalsFor(requestManifest((r) => (r.reads[1].checks[0].rule.refused[0].contains = "_")))).toEqual([
      refusal("no-variant", REQUEST),
    ]);
    // A plan posture's texts are filled with no value: the reads arm's rows and seconds are not theirs.
    expect(
      refusalsFor(
        textManifest(
          (t) =>
            (t.posture.plan = { ...plan(), qualifier: ["plans, ", { fill: "rows" }], title: [{ fill: "seconds" }] }),
        ),
      ),
    ).toEqual([
      refusal("agent-text-fill-unknown", `${PLAN}/qualifier/1/fill`),
      refusal("agent-text-fill-unknown", `${PLAN}/title/0/fill`),
    ]);
  });

  test("the rules run only on a manifest the schema admits", () => {
    const changed = manifest((m) => {
      m.engines.push(structuredClone(m.engines[0]));
      m.engines[1].location = "remote";
    });

    expect(refusalsFor(changed)).toEqual([refusal("value-not-allowed", "/engines/1/location")]);
  });
});

describe("the calls segment", () => {
  test("a manifest without its calls is refused as missing-key", () => {
    expect(refusalsFor(manifest((m) => delete m.calls))).toEqual([refusal("missing-key", "", "calls")]);
    expect(refusalsFor(manifest((m) => delete m.calls.console.cancel))).toEqual([
      refusal("missing-key", "/calls/console", "cancel"),
    ]);
  });

  test("a manifest that leaves out execute's honours is admitted, and one stating its default is refused as default-stated", () => {
    // Absence is the member's only spelling of honouring no request field (#3252).
    expect(refusalsFor(manifest((m) => delete m.calls.console.execute.honours))).toEqual([]);
    expect(refusalsFor(manifest((m) => (m.calls.console.execute.honours = [])))).toEqual([
      refusal("default-stated", "/calls/console/execute/honours"),
    ]);
  });

  test("console calls that leave out transaction are refused as missing-key", () => {
    expect(refusalsFor(manifest((m) => delete m.calls.console.transaction))).toEqual([
      refusal("missing-key", "/calls/console", "transaction"),
    ]);
    expect(refusalsFor(manifest((m) => (m.calls.console.transaction = "maybe")))).toEqual([
      refusal("value-not-allowed", "/calls/console/transaction"),
    ]);
    expect(refusalsFor(manifest((m) => (m.calls.console.transaction = "offered")))).toEqual([]);
  });

  test("a request field execute does not know, or one listed twice, is refused", () => {
    expect(refusalsFor(manifest((m) => (m.calls.console.execute.honours = ["params", "params"])))).toEqual([
      refusal("duplicate", "/calls/console/execute/honours/1"),
    ]);
    expect(refusalsFor(manifest((m) => (m.calls.console.execute.honours = ["rows"])))).toEqual([
      refusal("value-not-allowed", "/calls/console/execute/honours/0"),
    ]);
    expect(refusalsFor(manifest((m) => (m.calls.console.execute.honours = ["params", "offset"])))).toEqual([]);
    expect(refusalsFor(manifest((m) => (m.calls.console.execute.honours = ["params", "offset", "readOnly"])))).toEqual(
      [],
    );
    expect(refusalsFor(manifest((m) => (m.calls.console.execute.honours = ["readonly"])))).toEqual([
      refusal("value-not-allowed", "/calls/console/execute/honours/0"),
    ]);
  });

  test("an execute may state the statement sessions it serves, listing readOnly exactly where it honours readOnly, and leaving it out serves both", () => {
    const SESSIONS = "/calls/console/execute/sessions";
    const stating = (sessions: unknown, honours: readonly string[]) =>
      manifest((m) => {
        if (honours.length === 0) delete m.calls.console.execute.honours;
        else m.calls.console.execute.honours = [...honours];
        m.calls.console.execute.sessions = sessions;
      });
    // The member is optional, added to the schema later: the fixture, which writes none, is today's manifest.
    expect(refusalsFor(manifest())).toEqual([]);
    expect(refusalsFor(manifest((m) => (m.calls.console.execute.honours = ["readOnly"])))).toEqual([]);
    // Stated, it lists readOnly exactly where execute honours it.
    expect(refusalsFor(stating(["readOnly"], ["readOnly"]))).toEqual([]);
    expect(refusalsFor(stating(["editor", "readOnly"], ["readOnly"]))).toEqual([]);
    expect(refusalsFor(stating(["editor"], []))).toEqual([]);
    expect(refusalsFor(stating(["editor"], ["params"]))).toEqual([]);
    expect(refusalsFor(stating(["readOnly"], []))).toEqual([refusal("execute-sessions-honours-mismatch", SESSIONS)]);
    expect(refusalsFor(stating(["editor"], ["readOnly"]))).toEqual([
      refusal("execute-sessions-honours-mismatch", SESSIONS),
    ]);
    // The schema holds its shape: a non-empty list of distinct sessions it knows.
    expect(refusalsFor(stating([], []))).toEqual([refusal("too-few", SESSIONS)]);
    expect(refusalsFor(stating(["editor", "editor"], []))).toEqual([refusal("duplicate", `${SESSIONS}/1`)]);
    expect(refusalsFor(stating(["write"], []))).toEqual([refusal("value-not-allowed", `${SESSIONS}/0`)]);
    expect(refusalsFor(stating("editor", []))).toEqual([refusal("wrong-type", SESSIONS)]);
    // No refusal carries the value it refused.
    for (const value of [["readOnly"], ["write"], "editor"]) {
      for (const refused of refusalsFor(stating(value, []))) {
        expect(JSON.stringify(refused)).not.toContain(Array.isArray(value) ? (value[0] as string) : value);
      }
    }
    expect(refusalSentence(refusal("execute-sessions-honours-mismatch", SESSIONS))).toBe(
      `The statement sessions at ${SESSIONS} disagree with execute's honours: execute serves the read-only statement session exactly where it honours readOnly.`,
    );
  });

  test("a manifest may state its Test Connection check, and one that leaves the segment out offers none", () => {
    const CHECK = "/calls/testConnection";
    // The segment is optional: the fixture, which writes none, is admitted as it is.
    expect(refusalsFor(manifest())).toEqual([]);
    expect(refusalsFor(manifest((m) => (m.calls.testConnection = { check: "offered" })))).toEqual([]);
    expect(refusalsFor(manifest((m) => (m.calls.testConnection = { check: "not-offered" })))).toEqual([]);
    // Stated, the segment is closed and its one facet required.
    expect(refusalsFor(manifest((m) => (m.calls.testConnection = {})))).toEqual([
      refusal("missing-key", CHECK, "check"),
    ]);
    expect(refusalsFor(manifest((m) => (m.calls.testConnection = { check: "maybe" })))).toEqual([
      refusal("value-not-allowed", `${CHECK}/check`),
    ]);
    expect(refusalsFor(manifest((m) => (m.calls.testConnection = { check: true })))).toEqual([
      refusal("value-not-allowed", `${CHECK}/check`),
      refusal("wrong-type", `${CHECK}/check`),
    ]);
    expect(refusalsFor(manifest((m) => (m.calls.testConnection = { check: "offered", extra: 1 })))).toEqual([
      refusal("unknown-key", CHECK, "extra"),
    ]);
  });

  test("a console facet offer outside the vocabulary, or a key the calls segment does not define, is refused", () => {
    expect(refusalsFor(manifest((m) => (m.calls.console.cancel = "maybe")))).toEqual([
      refusal("value-not-allowed", "/calls/console/cancel"),
    ]);
    expect(refusalsFor(manifest((m) => (m.calls.explain = {})))).toEqual([refusal("unknown-key", "/calls", "explain")]);
    expect(refusalsFor(manifest((m) => (m.calls.console.explain = "offered")))).toEqual([
      refusal("unknown-key", "/calls/console", "explain"),
    ]);
  });
  test("calls that leave out objects, or objects that leave out tree, are refused as missing-key", () => {
    expect(refusalsFor(manifest((m) => delete m.calls.objects))).toEqual([refusal("missing-key", "/calls", "objects")]);
    expect(refusalsFor(manifest((m) => delete m.calls.objects.tree))).toEqual([
      refusal("missing-key", "/calls/objects", "tree"),
    ]);
    expect(refusalsFor(manifest((m) => (m.calls.objects.notAFacet = "offered")))).toEqual([
      refusal("unknown-key", "/calls/objects", "notAFacet"),
    ]);
    expect(refusalsFor(manifest((m) => (m.calls.objects.tree = "maybe")))).toEqual([
      refusal("value-not-allowed", "/calls/objects/tree"),
    ]);
    expect(refusalsFor(manifest((m) => (m.calls.objects.tree = "offered")))).toEqual([
      refusal("object-model-missing", "/engines/0"),
    ]);
    expect(refusalsFor(modelled())).toEqual([]);
  });
  test("objects that leave out source are refused as missing-key, and a source offer outside the vocabulary as value-not-allowed", () => {
    expect(refusalsFor(manifest((m) => delete m.calls.objects.source))).toEqual([
      refusal("missing-key", "/calls/objects", "source"),
    ]);
    expect(refusalsFor(manifest((m) => (m.calls.objects.source = "maybe")))).toEqual([
      refusal("value-not-allowed", "/calls/objects/source"),
    ]);
    expect(refusalsFor(manifest((m) => (m.calls.objects.source = "not-offered")))).toEqual([]);
  });
  test("calls that leave out maintenance, or maintenance that leaves out run or preview, are refused as missing-key", () => {
    expect(refusalsFor(manifest((m) => delete m.calls.maintenance))).toEqual([
      refusal("missing-key", "/calls", "maintenance"),
    ]);
    expect(refusalsFor(manifest((m) => delete m.calls.maintenance.run))).toEqual([
      refusal("missing-key", "/calls/maintenance", "run"),
    ]);
    expect(refusalsFor(manifest((m) => delete m.calls.maintenance.preview))).toEqual([
      refusal("missing-key", "/calls/maintenance", "preview"),
    ]);
    expect(refusalsFor(manifest((m) => (m.calls.maintenance.explain = "offered")))).toEqual([
      refusal("unknown-key", "/calls/maintenance", "explain"),
    ]);
    expect(refusalsFor(manifest((m) => (m.calls.maintenance.run = "maybe")))).toEqual([
      refusal("value-not-allowed", "/calls/maintenance/run"),
    ]);
    expect(refusalsFor(manifest((m) => (m.calls.maintenance = { run: "offered", preview: "offered" })))).toEqual([]);
  });
  test("calls that leave out monitoring, or monitoring that leaves out panel or poolStats, are refused as missing-key", () => {
    expect(refusalsFor(manifest((m) => delete m.calls.monitoring))).toEqual([
      refusal("missing-key", "/calls", "monitoring"),
    ]);
    expect(refusalsFor(manifest((m) => delete m.calls.monitoring.panel))).toEqual([
      refusal("missing-key", "/calls/monitoring", "panel"),
    ]);
    expect(refusalsFor(manifest((m) => delete m.calls.monitoring.poolStats))).toEqual([
      refusal("missing-key", "/calls/monitoring", "poolStats"),
    ]);
    expect(refusalsFor(manifest((m) => (m.calls.monitoring.sessions = "offered")))).toEqual([
      refusal("unknown-key", "/calls/monitoring", "sessions"),
    ]);
    expect(refusalsFor(manifest((m) => (m.calls.monitoring.panel = "maybe")))).toEqual([
      refusal("value-not-allowed", "/calls/monitoring/panel"),
    ]);
    expect(refusalsFor(manifest((m) => (m.calls.monitoring = { panel: "offered", poolStats: "offered" })))).toEqual([]);
  });
});

describe("the object model", () => {
  test("an engine declaration states its object model: its container levels, path shapes and name spelling, its kinds with their columns, source, edit flags and row actions, and its agent walk and schema diff scopes, every member required", () => {
    const stated = modelled((m) => {
      Object.assign(objectsOf(m), {
        containerLevels: [
          { id: "catalog", label: "Catalog", labelPlural: "Catalogs" },
          { id: "schema", label: "Schema", labelPlural: "Schemas" },
        ],
        containerPathShapes: "prefixes",
        containerNameSpelling: "engine",
        containersNameKinds: true,
        tablesNeedContainer: true,
        tablesAreDerivedGroupings: true,
        agentWalkScope: {
          mode: "session-default",
          alsoWalk: [["Main"], ["Main", "Other"]],
          whenNoDefault: { walk: "parent-default-children", skip: ["SYSTEM_SCHEMA"] },
        },
        schemaDiffScope: "agent-walk",
        maskedNameKinds: ["part"],
      });
      m.calls.objects.source = "offered";
      objectsOf(m).objectKinds.push(
        columnlessKind("routine", {
          role: "routine",
          sourceLanguage: "sql",
          acceptsSourceEdits: true,
          childKinds: ["item"],
          acceptsRowWrites: true,
          enumeratedBy: "key-browser",
          countIsListing: true,
          machineNames: "withheld",
          group: { id: "access-control", label: "Access Control" },
        }),
      );
      withRowAction(m, [{ id: "inspect", label: "Inspect", kinds: ["item"], activates: true }]);
    });

    expect(refusalsFor(modelled())).toEqual([]);
    expect(refusalsFor(stated)).toEqual([]);
    expect(refusalsFor(modelled((m) => (objectsOf(m).schemaDiffScope = "session-container")))).toEqual([]);
    expect(refusalsFor(modelled((m) => (objectsOf(m).containerLevels = [])))).toEqual([]);
    for (const member of Object.keys(objectModel())) {
      expect(refusalsFor(modelled((m) => delete objectsOf(m)[member]))).toEqual([
        refusal("missing-key", OBJECTS, member),
      ]);
    }
    for (const member of Object.keys(columnlessKind("item"))) {
      expect(refusalsFor(modelled((m) => delete objectsOf(m).objectKinds[0][member]))).toEqual([
        refusal("missing-key", `${OBJECTS}/objectKinds/0`, member),
      ]);
    }
    expect(refusalsFor(modelled((m) => (objectsOf(m).bogus = 1)))).toEqual([refusal("unknown-key", OBJECTS, "bogus")]);
    expect(
      refusalsFor(
        modelled((m) => {
          const [level] = objectsOf(m).containerLevels;
          objectsOf(m).containerLevels = [level, { ...level, id: "catalog" }, { ...level, id: "catalog" }];
        }),
      ),
    ).toEqual([refusal("too-many", `${OBJECTS}/containerLevels`)]);
    expect(refusalsFor(modelled((m) => (objectsOf(m).containerLevels[0].id = "table")))).toEqual([
      refusal("value-not-allowed", `${OBJECTS}/containerLevels/0/id`),
    ]);
    expect(refusalsFor(modelled((m) => (objectsOf(m).objectKinds[0].id = "Bad Id")))).toEqual([
      refusal("pattern-mismatch", `${OBJECTS}/objectKinds/0/id`),
    ]);
    expect(refusalsFor(modelled((m) => (objectsOf(m).objectKinds[0].role = "table")))).toEqual([
      refusal("value-not-allowed", `${OBJECTS}/objectKinds/0/role`),
    ]);
    expect(refusalsFor(modelled((m) => (objectsOf(m).containerPathShapes = null)))).toEqual([
      refusal("value-not-allowed", `${OBJECTS}/containerPathShapes`),
      refusal("wrong-type", `${OBJECTS}/containerPathShapes`),
    ]);
    expect(refusalsFor(modelled((m) => (objectsOf(m).agentWalkScope = { mode: "everything" })))).toEqual([
      refusal("no-variant", `${OBJECTS}/agentWalkScope`),
    ]);
    expect(
      refusalsFor(
        modelled((m) => {
          withRowAction(m);
          objectsOf(m).rowActions[0].kinds = [];
        }),
      ),
    ).toEqual([refusal("too-few", `${OBJECTS}/rowActions/0/kinds`)]);
  });

  test("an engine of a package that offers objects.tree is refused as object-model-missing unless its declaration states its object model", () => {
    const offered = manifest((m) => (m.calls.objects.tree = "offered"));

    expect(refusalsFor(offered)).toEqual([refusal("object-model-missing", "/engines/0")]);
    expect(refusalsFor(modelled())).toEqual([]);
    // The model is optional where the package offers no tree: an engine may state it, or leave it out.
    expect(refusalsFor(manifest())).toEqual([]);
    expect(refusalsFor(manifest((m) => (m.engines[0].objects = objectModel())))).toEqual([]);
    expect(refusalsFor(modelled((m) => (m.engines[0].objects = null)))).toEqual([refusal("wrong-type", OBJECTS)]);
  });

  test("a package that offers objects.source states an object model, and each kind's source language and source edits agree with its source", () => {
    const sourced = (change: (m: Json) => void = () => {}) =>
      manifest((m) => {
        m.calls.objects.source = "offered";
        m.engines[0].objects = objectModel();
        objectsOf(m).objectKinds.push(objectKind("routine", { role: "routine", sourceLanguage: "sql" }));
        change(m);
      });

    // A package that offers only objects.source states a model for every engine.
    expect(refusalsFor(manifest((m) => (m.calls.objects.source = "offered")))).toEqual([
      refusal("object-model-missing", "/engines/0"),
    ]);
    expect(refusalsFor(sourced())).toEqual([]);
    // A package that offers source with no kind with source is admitted, since one package serves several engines.
    expect(
      refusalsFor(manifest((m) => ((m.calls.objects.source = "offered"), (m.engines[0].objects = objectModel())))),
    ).toEqual([]);
    // A kind has source exactly where it states its language, and only a kind with source accepts source edits.
    const inconsistent = sourced((m) => {
      objectsOf(m).objectKinds[0].sourceLanguage = "sql";
      objectsOf(m).objectKinds[1].acceptsSourceEdits = true;
    });
    expect(refusalsFor(inconsistent)).toEqual([
      refusal("object-source-inconsistent", `${OBJECTS}/objectKinds/1/acceptsSourceEdits`),
    ]);
    // An engine read alone is held to the same rule, at pointers relative to it.
    expect(validator.validateEngine(inconsistent.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("object-source-inconsistent", "/objects/objectKinds/1/acceptsSourceEdits")],
    });
    expect(refusalSentence(refusal("object-source-inconsistent", `${OBJECTS}/objectKinds/1/acceptsSourceEdits`))).toBe(
      `The object kind member at ${OBJECTS}/objectKinds/1/acceptsSourceEdits accepts source edits for a kind that states no source language: only a kind with source, which states its source language, accepts source edits.`,
    );
    expect(refusalSentence(refusal("object-model-missing", "/engines/0"))).toBe(
      "The engine declaration at /engines/0 states no object model, which an engine of a package that offers objects.tree, objects.source or objects.keyScan states.",
    );
  });

  test("a kind with source in a package that does not offer objects.source is refused at its source language", () => {
    const withSource = (m: Json) =>
      objectsOf(m).objectKinds.push(
        objectKind("routine", { role: "routine", sourceLanguage: "sql" }),
        objectKind("view", { sourceLanguage: "sql" }),
      );

    expect(refusalsFor(modelled(withSource))).toEqual([
      refusal("object-source-not-offered", `${OBJECTS}/objectKinds/2/sourceLanguage`),
      refusal("object-source-not-offered", `${OBJECTS}/objectKinds/3/sourceLanguage`),
    ]);
    expect(
      refusalsFor(
        modelled((m) => {
          withSource(m);
          m.calls.objects.source = "offered";
        }),
      ),
    ).toEqual([]);
    // An engine read alone has no package calls, so it is not held to this rule.
    expect(validator.validateEngine(modelled(withSource).engines[0]).admitted).toBe(true);
    expect(refusalSentence(refusal("object-source-not-offered", `${OBJECTS}/objectKinds/2/sourceLanguage`))).toBe(
      `The source language at ${OBJECTS}/objectKinds/2/sourceLanguage gives its object kind a source, which an engine reads only through objects.source, and the package does not offer it.`,
    );
  });

  test("an engine states its key scan's shape exactly where its package offers objects.keyScan, and leaving both out is admitted", () => {
    const shape = () => ({
      defaultCount: 1_000,
      maxCount: 10_000,
      separator: "/",
      cursor: "decimal",
      pattern: "prefix",
      totalScope: "none",
    });
    const walked = (change: (m: Json) => void = () => {}) =>
      manifest((m) => {
        m.calls.objects.keyScan = "offered";
        m.engines[0].objects = { ...objectModel(), keyScan: shape() };
        change(m);
      });
    const SHAPE = `${OBJECTS}/keyScan`;

    // Both members are optional, added to the schema later: the fixture, which writes neither, is today's manifest.
    expect(refusalsFor(manifest())).toEqual([]);
    expect(refusalsFor(manifest((m) => (m.calls.objects.keyScan = "not-offered")))).toEqual([]);
    expect(refusalsFor(walked())).toEqual([]);
    // The offer needs a model, and the model needs the shape.
    expect(refusalsFor(manifest((m) => (m.calls.objects.keyScan = "offered")))).toEqual([
      refusal("object-model-missing", "/engines/0"),
    ]);
    expect(refusalsFor(walked((m) => delete objectsOf(m).keyScan))).toEqual([
      refusal("object-key-scan-missing", SHAPE),
    ]);
    // A shape where the package does not offer the facet is refused, and a model that leaves the shape out is admitted.
    expect(refusalsFor(walked((m) => (m.calls.objects.keyScan = "not-offered")))).toEqual([
      refusal("object-key-scan-not-offered", SHAPE),
    ]);
    expect(refusalsFor(walked((m) => delete m.calls.objects.keyScan))).toEqual([
      refusal("object-key-scan-not-offered", SHAPE),
    ]);
    expect(refusalsFor(modelled((m) => delete objectsOf(m).keyScan))).toEqual([]);
    // The default page fits the largest one.
    expect(refusalsFor(walked((m) => Object.assign(objectsOf(m).keyScan, { defaultCount: 11, maxCount: 10 })))).toEqual(
      [refusal("key-scan-count-inverted", `${SHAPE}/defaultCount`)],
    );
    expect(refusalsFor(walked((m) => Object.assign(objectsOf(m).keyScan, { defaultCount: 10, maxCount: 10 })))).toEqual(
      [],
    );
    // Each spelling is one of the values an engine needs so far, and the shape is closed; each refusal is the member's,
    // since the model states a shape or leaves it out (#3247).
    const refusedShape = (member: string, value: unknown) =>
      refusalsFor(walked((m) => (objectsOf(m).keyScan[member] = value)));
    expect(refusedShape("cursor", "base64")).toEqual([refusal("value-not-allowed", `${SHAPE}/cursor`)]);
    expect(refusalsFor(walked((m) => (objectsOf(m).keyScan.cursor = "opaque")))).toEqual([]);
    expect(refusedShape("pattern", "regex")).toEqual([refusal("value-not-allowed", `${SHAPE}/pattern`)]);
    expect(refusedShape("totalScope", "server")).toEqual([refusal("value-not-allowed", `${SHAPE}/totalScope`)]);
    expect(refusedShape("levels", { delimiter: "/" })).toEqual([refusal("no-variant", `${SHAPE}/levels`)]);
    // A walk that also answers one level at a time states levels as the literal true, or as an object naming its
    // root kind ("a level walk may name its root kind"), and nothing else.
    expect(refusalsFor(walked((m) => (objectsOf(m).keyScan.levels = true)))).toEqual([]);
    // Null is what leaving the level walk out already means, and false is no spelling of it.
    expect(refusedShape("levels", null)).toEqual([refusal("default-stated", `${SHAPE}/levels`)]);
    expect(refusedShape("levels", {})).toEqual([refusal("no-variant", `${SHAPE}/levels`)]);
    expect(refusedShape("levels", false)).toEqual([refusal("no-variant", `${SHAPE}/levels`)]);
    // A level walk nests by one code unit, so no folder is cut inside its separator; a key walk keeps up to four.
    const levelled = (separator: string) =>
      walked((m) => Object.assign(objectsOf(m).keyScan, { levels: true, separator }));
    expect(refusalsFor(levelled("::"))).toEqual([refusal("key-scan-levels-separator", `${SHAPE}/separator`)]);
    expect(validator.validateEngine(levelled("::").engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("key-scan-levels-separator", "/objects/keyScan/separator")],
    });
    expect(refusalsFor(walked((m) => (objectsOf(m).keyScan.separator = "::")))).toEqual([]);
    expect(refusedShape("database", true)).toEqual([
      refusal("value-not-allowed", `${SHAPE}/database`),
      refusal("wrong-type", `${SHAPE}/database`),
    ]);
    expect(refusedShape("maxCount", 10_001)).toEqual([refusal("out-of-range", `${SHAPE}/maxCount`)]);
    expect(refusedShape("defaultCount", 0)).toEqual([refusal("out-of-range", `${SHAPE}/defaultCount`)]);
    expect(refusedShape("separator", "")).toEqual([refusal("out-of-range", `${SHAPE}/separator`)]);
    expect(refusedShape("separator", "/////")).toEqual([refusal("out-of-range", `${SHAPE}/separator`)]);
    expect(refusalsFor(walked((m) => (m.calls.objects.keyScan = "maybe")))).toEqual([
      refusal("value-not-allowed", "/calls/objects/keyScan"),
    ]);
    // An engine read alone has no package calls, so only its model's own rule holds it.
    expect(validator.validateEngine(walked((m) => (m.calls.objects.keyScan = "not-offered")).engines[0]).admitted).toBe(
      true,
    );
    expect(refusalSentence(refusal("object-key-scan-missing", SHAPE))).toBe(
      `The object model at ${SHAPE} states no key scan shape, which an engine of a package that offers objects.keyScan states.`,
    );
    expect(refusalSentence(refusal("object-key-scan-not-offered", SHAPE))).toBe(
      `The key scan shape at ${SHAPE} is stated for an engine whose package does not offer objects.keyScan, through which alone a key scan is read.`,
    );
    expect(refusalSentence(refusal("key-scan-count-inverted", `${SHAPE}/defaultCount`))).toBe(
      `The key scan's default count at ${SHAPE}/defaultCount is above its maxCount, so no reader could ask for the default page.`,
    );
    expect(refusalSentence(refusal("key-scan-levels-separator", `${SHAPE}/separator`))).toBe(
      `The key scan's separator at ${SHAPE}/separator is longer than one UTF-16 code unit, and a walk that states levels nests by one, so a pattern cannot end inside it and cut a folder in two.`,
    );
  });

  test("a key scan shape that leaves levels out reads as no level walk, so no rule of a level walk holds it", () => {
    const SHAPE = `${OBJECTS}/keyScan`;
    const walked = (change: (m: Json) => void) =>
      manifest((m) => {
        m.calls.objects.keyScan = "offered";
        m.engines[0].objects = {
          ...objectModel(),
          keyScan: {
            defaultCount: 100,
            maxCount: 1_000,
            separator: "/",
            cursor: "decimal",
            pattern: "prefix",
            totalScope: "none",
          },
        };
        change(m);
      });
    const keysOnly = walked((m) => {
      delete objectsOf(m).keyScan.levels;
      Object.assign(objectsOf(m).keyScan, { separator: "::", pattern: "glob", totalScope: "walk", count: "hint" });
    });

    expect(refusalsFor(keysOnly)).toEqual([]);
    // The same shape stating a level walk is held to every rule of one.
    const levelled = walked((m) =>
      Object.assign(objectsOf(m).keyScan, {
        levels: true,
        separator: "::",
        pattern: "glob",
        totalScope: "walk",
        count: "hint",
      }),
    );
    expect(refusalsFor(levelled)).toEqual([
      refusal("key-scan-levels-spelling", `${SHAPE}/levels`),
      refusal("key-scan-levels-separator", `${SHAPE}/separator`),
    ]);
  });

  test("a level walk may name its root kind", () => {
    /**
     * The fixture's package offering objects.keyScan, its one engine's model stating no container level, the
     * fixture's kinds `item` (which the object tree lists) and `part`, a kind `entry` only the key browser enumerates,
     * and a prefix level walk under `/` whose root kind is `item`, then `change`.
     */
    const rooted = (change: (m: Json) => void = () => {}) =>
      manifest((m) => {
        m.calls.objects.keyScan = "offered";
        m.engines[0].objects = {
          ...objectModel(),
          containerLevels: [],
          keyScan: {
            defaultCount: 1_000,
            maxCount: 10_000,
            separator: "/",
            cursor: "opaque",
            pattern: "prefix",
            totalScope: "none",
            levels: { rootKind: "item" },
          },
        };
        objectsOf(m).objectKinds.push(objectKind("entry", { enumeratedBy: "key-browser" }));
        change(m);
      });
    const SHAPE = `${OBJECTS}/keyScan`;
    const ROOT_KIND = `${SHAPE}/levels/rootKind`;
    const rootedAs = (levels: unknown) => refusalsFor(rooted((m) => (objectsOf(m).keyScan.levels = levels)));

    // The object form is admitted, read alone too, and the literal true stays admitted beside it.
    expect(refusalsFor(rooted())).toEqual([]);
    expect(validator.validateEngine(rooted().engines[0]).admitted).toBe(true);
    expect(rootedAs(true)).toEqual([]);
    // The object states exactly one member, a kind id.
    expect(rootedAs({})).toEqual([refusal("no-variant", `${SHAPE}/levels`)]);
    expect(rootedAs({ rootKind: 1 })).toEqual([refusal("no-variant", `${SHAPE}/levels`)]);
    expect(rootedAs({ rootKind: "" })).toEqual([refusal("no-variant", `${SHAPE}/levels`)]);
    expect(rootedAs({ rootKind: "item", extra: 1 })).toEqual([refusal("no-variant", `${SHAPE}/levels`)]);
    expect(rootedAs(false)).toEqual([refusal("no-variant", `${SHAPE}/levels`)]);
    expect(rootedAs(null)).toEqual([refusal("default-stated", `${SHAPE}/levels`)]);
    // The root kind is a kind the model states.
    expect(rootedAs({ rootKind: "shelf" })).toEqual([refusal("object-kind-unstated", ROOT_KIND)]);
    expect(
      validator.validateEngine(rooted((m) => (objectsOf(m).keyScan.levels = { rootKind: "shelf" })).engines[0]),
    ).toEqual({
      admitted: false,
      refusals: [refusal("object-kind-unstated", "/objects/keyScan/levels/rootKind")],
    });
    // It names the first segment of the one key space of an engine with no container level.
    const contained = rooted(
      (m) => (objectsOf(m).containerLevels = [{ id: "schema", label: "Schema", labelPlural: "Schemas" }]),
    );
    expect(refusalsFor(contained)).toEqual([refusal("key-scan-root-kind-container", ROOT_KIND)]);
    // Its rows are drawn by the object tree, which offers Browse Keys on them.
    expect(rootedAs({ rootKind: "entry" })).toEqual([refusal("key-scan-root-kind-unlisted", ROOT_KIND)]);
    expect(rootedAs({ rootKind: "part" })).toEqual([]);
    // The two level rules read the object form as they read true.
    expect(refusalsFor(rooted((m) => (objectsOf(m).keyScan.separator = "::")))).toEqual([
      refusal("key-scan-levels-separator", `${SHAPE}/separator`),
    ]);
    const spelling = [refusal("key-scan-levels-spelling", `${SHAPE}/levels`)];
    expect(refusalsFor(rooted((m) => (objectsOf(m).keyScan.pattern = "glob")))).toEqual(spelling);
    expect(refusalsFor(rooted((m) => (objectsOf(m).keyScan.totalScope = "walk")))).toEqual(spelling);
    expect(refusalsFor(rooted((m) => (objectsOf(m).keyScan.count = "hint")))).toEqual(spelling);
    expect(refusalSentence(refusal("key-scan-root-kind-container", ROOT_KIND))).toBe(
      `The key scan's root kind at ${ROOT_KIND} is stated on an engine whose object model has a container level, and a root kind names the first segment of the one key space an engine without container levels walks.`,
    );
    expect(refusalSentence(refusal("key-scan-root-kind-unlisted", ROOT_KIND))).toBe(
      `The key scan's root kind at ${ROOT_KIND} names a kind only the key browser enumerates, which draws no row in the object tree to offer Browse Keys on.`,
    );
  });

  /**
   * The fixture with its package offering `objects.source` and `objects.edit`, its one engine stating `objectModel()`
   * and a kind `routine` that has source and accepts source edits, its write paths as the fixture states them (open),
   * then `change`.
   */
  const editing = (change: (m: Json) => void = () => {}) =>
    manifest((m) => {
      m.calls.objects.source = "offered";
      m.calls.objects.edit = "offered";
      m.engines[0].objects = objectModel();
      objectsOf(m).objectKinds.push(
        objectKind("routine", { role: "routine", sourceLanguage: "sql", acceptsSourceEdits: true }),
      );
      change(m);
    });
  const EDIT_OFFER = "/calls/objects/edit";

  test("a package that offers objects.edit validates with an editable kind and objects.source", () => {
    expect(refusalsFor(editing())).toEqual([]);
    // The write path may be gated as well as open: Studio's own gate holds either way.
    expect(
      refusalsFor(
        editing((m) => {
          writePathsOf(m).objectEdit = { reach: "gated", gate: { ...WRITE_PROOF } };
        }),
      ),
    ).toEqual([]);
    expect(refusalsFor(editing((m) => (m.calls.objects.edit = "maybe")))).toEqual([
      refusal("value-not-allowed", EDIT_OFFER),
    ]);
  });

  test("objects.edit without objects.source is refused", () => {
    expect(refusalsFor(editing((m) => (m.calls.objects.source = "not-offered")))).toEqual([
      refusal("object-edit-without-source", EDIT_OFFER),
      refusal("object-source-not-offered", `${OBJECTS}/objectKinds/2/sourceLanguage`),
    ]);
    expect(refusalSentence(refusal("object-edit-without-source", EDIT_OFFER))).toBe(
      `The offer at ${EDIT_OFFER} offers objects.edit without objects.source, whose source document alone carries an object's Edit offer.`,
    );
  });

  test("objects.edit with no editable kind is refused", () => {
    const uneditable = editing((m) => delete objectsOf(m).objectKinds[2].acceptsSourceEdits);
    expect(refusalsFor(uneditable)).toEqual([refusal("object-edit-no-kind", `${OBJECTS}/objectKinds`)]);
    expect(refusalSentence(refusal("object-edit-no-kind", `${OBJECTS}/objectKinds`))).toBe(
      `The object kinds at ${OBJECTS}/objectKinds state no kind that accepts source edits, which an engine of a package that offers objects.edit states.`,
    );
    // An engine with no object model is refused for the model alone, since the package offers objects.source.
    expect(refusalsFor(editing((m) => delete m.engines[0].objects))).toEqual([
      refusal("object-model-missing", "/engines/0"),
    ]);
  });

  test("an editable kind of a package that offers objects.edit states a write path on object edit", () => {
    const absent = editing((m) => {
      policyOf(m).writeReach = "none";
      safeguardsOf(m).writePaths = absentPaths();
    });
    const pointer = `${WRITE_PATHS}/objectEdit`;
    expect(refusalsFor(absent)).toEqual([refusal("object-edit-path-absent", pointer)]);
    expect(refusalSentence(refusal("object-edit-path-absent", pointer))).toBe(
      `The object edit write path at ${pointer} is absent for an engine whose package offers objects.edit and states a kind that accepts source edits, so the package has code that sends a write on that path.`,
    );
    // The same paths beside a package that does not offer the call are admitted.
    expect(
      refusalsFor(
        editing((m) => {
          policyOf(m).writeReach = "none";
          safeguardsOf(m).writePaths = absentPaths();
          delete m.calls.objects.edit;
        }),
      ),
    ).toEqual([]);
  });

  test("a manifest that leaves objects.edit out offers none", () => {
    // The minimal fixture writes no edit offer, as every manifest written before the facet does.
    expect(Object.hasOwn(manifest().calls.objects, "edit")).toBe(false);
    expect(refusalsFor(manifest())).toEqual([]);
    // A kind that accepts edits in a package that does not offer the call stays admitted: Studio withholds Edit by
    // the record's offer.
    expect(refusalsFor(editing((m) => delete m.calls.objects.edit))).toEqual([]);
    expect(refusalsFor(editing((m) => (m.calls.objects.edit = "not-offered")))).toEqual([]);
  });

  describe("a key scan shape that walks a numbered database by a glob pattern", () => {
    const SHAPE = `${OBJECTS}/keyScan`;
    /** The shape of a walk of one numbered database by a glob pattern, counted over the database, its count a hint. */
    const numbered = () => ({
      defaultCount: 1_000,
      maxCount: 10_000,
      separator: ":",
      cursor: "decimal",
      pattern: "glob",
      totalScope: "database",
      database: "numbered",
      count: "hint",
    });
    const walked = (change: (m: Json) => void = () => {}) =>
      manifest((m) => {
        m.calls.objects.keyScan = "offered";
        m.engines[0].objects = { ...objectModel(), keyScan: numbered() };
        change(m);
      });

    test("a key scan shape states a glob pattern, a database or walk total, a numbered database and a count hint", () => {
      // The fixture's model states one container level and its connection takes the database field.
      expect(refusalsFor(walked())).toEqual([]);
      expect(validator.validateEngine(walked().engines[0]).admitted).toBe(true);
      expect(refusalsFor(walked((m) => (objectsOf(m).keyScan.totalScope = "walk")))).toEqual([]);
      // Each new member is optional, and each states one value.
      expect(refusalsFor(walked((m) => delete objectsOf(m).keyScan.database))).toEqual([]);
      expect(refusalsFor(walked((m) => delete objectsOf(m).keyScan.count))).toEqual([]);
      expect(refusalsFor(walked((m) => (objectsOf(m).keyScan.database = "named")))).toEqual([
        refusal("value-not-allowed", `${SHAPE}/database`),
      ]);
      expect(refusalsFor(walked((m) => (objectsOf(m).keyScan.count = "exact")))).toEqual([
        refusal("value-not-allowed", `${SHAPE}/count`),
      ]);
    });

    test("a shape that states levels with a glob pattern, a total, a database or a count hint is refused key-scan-levels-spelling", () => {
      const levelled = (change: (shape: Json) => void) =>
        walked((m) => {
          m.engines[0].objects.keyScan = {
            defaultCount: 1_000,
            maxCount: 10_000,
            separator: ":",
            cursor: "decimal",
            pattern: "prefix",
            totalScope: "none",
            levels: true,
          };
          change(objectsOf(m).keyScan);
        });
      const spelling = [refusal("key-scan-levels-spelling", `${SHAPE}/levels`)];

      expect(refusalsFor(levelled(() => {}))).toEqual([]);
      expect(refusalsFor(levelled((shape) => (shape.pattern = "glob")))).toEqual(spelling);
      expect(refusalsFor(levelled((shape) => (shape.totalScope = "database")))).toEqual(spelling);
      expect(refusalsFor(levelled((shape) => (shape.totalScope = "walk")))).toEqual(spelling);
      expect(refusalsFor(levelled((shape) => (shape.database = "numbered")))).toEqual(spelling);
      expect(refusalsFor(levelled((shape) => (shape.count = "hint")))).toEqual(spelling);
      expect(validator.validateEngine(levelled((shape) => (shape.pattern = "glob")).engines[0])).toEqual({
        admitted: false,
        refusals: [refusal("key-scan-levels-spelling", "/objects/keyScan/levels")],
      });
      expect(refusalSentence(refusal("key-scan-levels-spelling", `${SHAPE}/levels`))).toBe(
        `The key scan's levels at ${SHAPE}/levels are stated beside a glob pattern, a total, a numbered database or a count hint, and a walk that answers one level at a time reads a prefix pattern with none of them.`,
      );
    });

    test("a numbered database under no container level, or under two, is refused key-scan-database-level", () => {
      const level = [refusal("key-scan-database-level", `${SHAPE}/database`)];

      expect(refusalsFor(walked((m) => (objectsOf(m).containerLevels = [])))).toEqual(level);
      expect(
        refusalsFor(
          walked(
            (m) =>
              (objectsOf(m).containerLevels = [
                { id: "catalog", label: "Database", labelPlural: "Databases" },
                { id: "schema", label: "Schema", labelPlural: "Schemas" },
              ]),
          ),
        ),
      ).toEqual(level);
      expect(
        refusalsFor(
          walked((m) => {
            objectsOf(m).containerLevels = [];
            delete objectsOf(m).keyScan.database;
          }),
        ),
      ).toEqual([]);
      expect(validator.validateEngine(walked((m) => (objectsOf(m).containerLevels = [])).engines[0])).toEqual({
        admitted: false,
        refusals: [refusal("key-scan-database-level", "/objects/keyScan/database")],
      });
      expect(refusalSentence(refusal("key-scan-database-level", `${SHAPE}/database`))).toBe(
        `The key scan's numbered database at ${SHAPE}/database is stated on an object model that does not state exactly one container level, the level whose containers are the numbered databases.`,
      );
    });

    test("a numbered database on an engine whose connection hands on no database field is refused key-scan-database-field", () => {
      const withoutDatabase = (m: Json) =>
        (connectionOf(m).fields = connectionOf(m).fields.filter((field: string) => field !== "database"));

      expect(refusalsFor(walked(withoutDatabase))).toEqual([refusal("key-scan-database-field", `${SHAPE}/database`)]);
      expect(
        refusalsFor(
          walked((m) => {
            withoutDatabase(m);
            delete objectsOf(m).keyScan.database;
          }),
        ),
      ).toEqual([]);
      expect(validator.validateEngine(walked(withoutDatabase).engines[0])).toEqual({
        admitted: false,
        refusals: [refusal("key-scan-database-field", "/objects/keyScan/database")],
      });
      expect(refusalSentence(refusal("key-scan-database-field", `${SHAPE}/database`))).toBe(
        `The key scan's numbered database at ${SHAPE}/database is stated for an engine whose connection takes no database field, the field that names the numbered database a session is in.`,
      );
    });
  });

  test("a repeated container level id or object kind id is refused at the later one's pointer", () => {
    const repeated = modelled((m) => {
      objectsOf(m).containerLevels = [
        { id: "schema", label: "Schema", labelPlural: "Schemas" },
        { id: "schema", label: "Folder", labelPlural: "Folders" },
      ];
      objectsOf(m).objectKinds.push(objectKind("item", { label: "Other" }), objectKind("item"));
    });

    expect(refusalsFor(repeated)).toEqual([
      refusal("object-level-duplicate", `${OBJECTS}/containerLevels/1/id`),
      refusal("object-kind-duplicate", `${OBJECTS}/objectKinds/2/id`),
      refusal("object-kind-duplicate", `${OBJECTS}/objectKinds/3/id`),
    ]);
  });

  test("a container level list other than none, schema, catalog, or catalog then schema is refused at the levels' pointer", () => {
    const level = (id: string, label: string) => ({ id, label, labelPlural: `${label}s` });
    const leveled = (levels: { id: string; label: string; labelPlural: string }[]) =>
      modelled((m) => (objectsOf(m).containerLevels = levels));

    expect(refusalsFor(leveled([level("schema", "Schema"), level("catalog", "Catalog")]))).toEqual([
      refusal("object-level-order", `${OBJECTS}/containerLevels`),
    ]);
    // Each list a shipped engine states is admitted: none, a lone schema, a lone catalog, and a catalog then the schema
    // inside it.
    expect(refusalsFor(leveled([]))).toEqual([]);
    expect(refusalsFor(leveled([level("schema", "Schema")]))).toEqual([]);
    expect(refusalsFor(leveled([level("catalog", "Database")]))).toEqual([]);
    expect(refusalsFor(leveled([level("catalog", "Catalog"), level("schema", "Schema")]))).toEqual([]);
    // A repeated level is the duplicate rule's refusal alone, not this one's too.
    expect(refusalsFor(leveled([level("catalog", "Catalog"), level("catalog", "Folder")]))).toEqual([
      refusal("object-level-duplicate", `${OBJECTS}/containerLevels/1/id`),
    ]);
    expect(
      validator.validateEngine(leveled([level("schema", "Schema"), level("catalog", "Catalog")]).engines[0]),
    ).toEqual({ admitted: false, refusals: [refusal("object-level-order", "/objects/containerLevels")] });
  });

  test("a second row action stating activates for a kind an earlier activating action names is refused at its activates", () => {
    const twice = modelled((m) =>
      withRowAction(m, [
        { id: "open", label: "Open", kinds: ["item"], activates: true },
        { id: "peek", label: "Peek", kinds: ["part"], activates: true },
        { id: "inspect", label: "Inspect", kinds: ["item"], activates: false },
        { id: "run", label: "Run", kinds: ["part", "item"], activates: true },
        { id: "again", label: "Again", kinds: ["item"], activates: true },
      ]),
    );

    expect(refusalsFor(twice)).toEqual([
      refusal("object-row-activation-duplicate", `${OBJECTS}/rowActions/3/activates`),
      refusal("object-row-activation-duplicate", `${OBJECTS}/rowActions/4/activates`),
    ]);
    // One activating action per kind, beside any number that do not activate, is admitted.
    const once = modelled((m) =>
      withRowAction(m, [
        { id: "open", label: "Open", kinds: ["item"], activates: true },
        { id: "peek", label: "Peek", kinds: ["part"], activates: true },
        { id: "inspect", label: "Inspect", kinds: ["item", "part"], activates: false },
      ]),
    );
    expect(refusalsFor(once)).toEqual([]);
    expect(validator.validateEngine(twice.engines[0])).toEqual({
      admitted: false,
      refusals: [
        refusal("object-row-activation-duplicate", "/objects/rowActions/3/activates"),
        refusal("object-row-activation-duplicate", "/objects/rowActions/4/activates"),
      ],
    });
  });

  test("a maintenance spec naming a kind the object model does not state is refused at its pointer", () => {
    const unstated = modelled((m) => {
      withMaintenance(m);
      maintenanceSpecsOf(m)[2].kinds = ["absent", "item", "gone"];
    });

    expect(refusalsFor(unstated)).toEqual([
      refusal("object-kind-unstated", `${MAINTENANCE_SPECS}/2/kinds/0`),
      refusal("object-kind-unstated", `${MAINTENANCE_SPECS}/2/kinds/2`),
    ]);
    expect(refusalsFor(modelled(withMaintenance))).toEqual([]);
    // A spec with no kind list runs on every relation kind, so it names no kind the model must state.
    expect(refusalsFor(modelled((m) => (withMaintenance(m), (maintenanceSpecsOf(m)[2].kinds = null))))).toEqual([]);
  });

  test("a masked kind the object model does not state is refused at its pointer", () => {
    expect(refusalsFor(modelled((m) => (objectsOf(m).maskedNameKinds = ["part", "missing"])))).toEqual([
      refusal("object-kind-unstated", `${OBJECTS}/maskedNameKinds/1`),
    ]);
    expect(refusalsFor(modelled((m) => (objectsOf(m).maskedNameKinds = ["part", "part"])))).toEqual([
      refusal("duplicate", `${OBJECTS}/maskedNameKinds/1`),
    ]);
  });

  test("a row action, a child kind, an attached kind or a catalog capture kind word naming a kind the object model does not state is refused at its pointer", () => {
    const unstated = modelled((m) => {
      withSqlDialect(m);
      sqlDialectOf(m).catalogCapture.kindWords[1].kind = "lost";
      withRowAction(m);
      objectsOf(m).rowActions[0].kinds = ["item", "missing"];
      objectsOf(m).objectKinds[0].childKinds = ["absent"];
      objectsOf(m).objectKinds[1].attachedTo = "gone";
    });
    const stated = modelled(withSqlDialect);

    expect(refusalsFor(unstated)).toEqual([
      refusal("object-kind-unstated", `${DIALECT}/catalogCapture/kindWords/1/kind`),
      refusal("object-kind-unstated", `${OBJECTS}/objectKinds/0/childKinds/0`),
      refusal("object-kind-unstated", `${OBJECTS}/objectKinds/1/attachedTo`),
      refusal("object-kind-unstated", `${OBJECTS}/rowActions/0/kinds/1`),
    ]);
    expect(refusalsFor(stated)).toEqual([]);
  });

  test("a child kind or an attached kind of a kind every session serves naming a kind served only where the open names it is refused at its pointer", () => {
    const openNamed = (m: Json) => {
      objectsOf(m).objectKinds.push({ ...objectKind("extra"), servedWhereOpenNames: true });
    };
    const reaching = modelled((m) => {
      openNamed(m);
      objectsOf(m).objectKinds[0].childKinds = ["part", "extra"];
      objectsOf(m).objectKinds[1].attachedTo = "extra";
    });

    expect(refusalsFor(reaching)).toEqual([
      refusal("object-kind-open-named", `${OBJECTS}/objectKinds/0/childKinds/1`),
      refusal("object-kind-open-named", `${OBJECTS}/objectKinds/1/attachedTo`),
    ]);
    // A kind served only where the open names it may name a kind every session serves, and another such kind.
    const reached = modelled((m) => {
      openNamed(m);
      objectsOf(m).objectKinds.push({
        ...objectKind("other"),
        servedWhereOpenNames: true,
        childKinds: ["item", "extra"],
      });
    });
    expect(refusalsFor(reached)).toEqual([]);
  });

  test("a maintenance spec kind or a catalog capture kind word of an engine that states no object model is refused at its pointer", () => {
    const unmodelled = manifest((m) => {
      withMaintenance(m);
      withSqlDialect(m);
      delete m.engines[0].objects;
    });

    // No model states any kind, so every kind the declaration names is unstated, whether or not the package offers
    // objects.tree.
    expect(refusalsFor(unmodelled)).toEqual([
      refusal("object-kind-unstated", `${DIALECT}/catalogCapture/kindWords/0/kind`),
      refusal("object-kind-unstated", `${DIALECT}/catalogCapture/kindWords/1/kind`),
      refusal("object-kind-unstated", `${DIALECT}/catalogCapture/kindWords/2/kind`),
      refusal("object-kind-unstated", `${MAINTENANCE_SPECS}/2/kinds/0`),
      refusal("object-kind-unstated", `${MAINTENANCE_SPECS}/2/kinds/1`),
      refusal("object-kind-unstated", `${MAINTENANCE_SPECS}/2/kinds/2`),
    ]);
    // A spec with no kind list and a dialect with no catalog capture name no kind, so they need no model.
    const unnamed = manifest((m) => {
      withMaintenance(m);
      maintenanceSpecsOf(m)[2].kinds = null;
      withSqlDialect(m);
      sqlDialectOf(m).catalogCapture = null;
      delete m.engines[0].objects;
    });
    expect(refusalsFor(unnamed)).toEqual([]);
  });

  test("an engine declaration's object model is refused at its own pointer under validateEngine", () => {
    const declaration = modelled((m) => {
      withMaintenance(m);
      maintenanceSpecsOf(m)[2].kinds = ["absent"];
      objectsOf(m).objectKinds.push(objectKind("item"));
      objectsOf(m).maskedNameKinds = ["missing"];
    }).engines[0] as Json;

    expect(validator.validateEngine(declaration)).toEqual({
      admitted: false,
      refusals: [
        refusal("object-kind-unstated", "/facets/maintenanceSpecs/2/kinds/0"),
        refusal("object-kind-unstated", "/objects/maskedNameKinds/0"),
        refusal("object-kind-duplicate", "/objects/objectKinds/5/id"),
      ],
    });
    // A declaration read alone has no package calls, so the model's absence and the kinds an engine with no model names
    // are the manifest's rules, not the engine's.
    expect(validator.validateEngine(manifest().engines[0])).toEqual({ admitted: true, engine: manifest().engines[0] });
    const unmodelled = manifest((m) => (withMaintenance(m), withSqlDialect(m), delete m.engines[0].objects)).engines[0];
    expect(validator.validateEngine(unmodelled)).toEqual({ admitted: true, engine: unmodelled });
  });

  test("an object model refusal carries no value of the manifest", () => {
    const planted = `planted${randomUUID().replaceAll("-", "")}`;
    const refusals = refusalsFor(
      modelled((m) => {
        objectsOf(m).maskedNameKinds = [planted];
        objectsOf(m).objectKinds.push(objectKind(planted), objectKind(planted));
        withRowAction(m);
        objectsOf(m).rowActions[0].kinds = [`${planted}x`];
      }),
    );

    expect(refusals).toEqual([
      refusal("object-kind-duplicate", `${OBJECTS}/objectKinds/3/id`),
      refusal("object-kind-unstated", `${OBJECTS}/rowActions/0/kinds/0`),
    ]);
    expect(JSON.stringify(refusals)).not.toContain(planted);
    for (const item of refusals) expect(refusalSentence(item)).not.toContain(planted);
  });

  test("an agent walk scope of none reads no container, and is refused beside a container it names, a rule for when no default is marked, a schema diff that reads the agent walk, or a model with no kind the tree lists", () => {
    const SCOPE = `${OBJECTS}/agentWalkScope`;
    const withheld = (change: (m: Json) => void = () => {}) =>
      modelled((m) => {
        objectsOf(m).agentWalkScope = { mode: "none" };
        change(m);
      });

    // A scope of none reads no container, beside a schema diff of none or of the session's container.
    expect(refusalsFor(withheld())).toEqual([]);
    expect(refusalsFor(withheld((m) => (objectsOf(m).schemaDiffScope = "session-container")))).toEqual([]);
    // It names no container the walk also reads and no rule for when no default is marked.
    expect(refusalsFor(withheld((m) => (objectsOf(m).agentWalkScope.alsoWalk = [["Main"]])))).toEqual([
      refusal("agent-walk-none-reads-containers", `${SCOPE}/alsoWalk`),
    ]);
    expect(
      refusalsFor(
        withheld((m) => (objectsOf(m).agentWalkScope.whenNoDefault = { walk: "parent-default-children", skip: [] })),
      ),
    ).toEqual([refusal("agent-walk-none-reads-containers", `${SCOPE}/whenNoDefault`)]);
    // A schema diff that reads the agent walk has no walk to read.
    expect(refusalsFor(withheld((m) => (objectsOf(m).schemaDiffScope = "agent-walk")))).toEqual([
      refusal("agent-walk-none-schema-diff", `${OBJECTS}/schemaDiffScope`),
    ]);
    // The tree it keeps offered lists at least one kind: a model whose every kind only the key browser lists, or with no
    // kind at all, withholds nothing.
    const keyBrowsed = withheld((m) => {
      for (const kind of objectsOf(m).objectKinds) kind.enumeratedBy = "key-browser";
    });
    expect(refusalsFor(keyBrowsed)).toEqual([refusal("agent-walk-none-unlisted", `${SCOPE}/mode`)]);
    const kindless = withheld((m) => {
      objectsOf(m).objectKinds = [];
      delete objectsOf(m).rowActions;
    });
    expect(refusalsFor(kindless)).toEqual([refusal("agent-walk-none-unlisted", `${SCOPE}/mode`)]);
    // An engine read alone is held to the same rules, at its own pointers.
    const all = withheld((m) => {
      for (const kind of objectsOf(m).objectKinds) kind.enumeratedBy = "key-browser";
      objectsOf(m).agentWalkScope.alsoWalk = [["Main"]];
      objectsOf(m).agentWalkScope.whenNoDefault = { walk: "parent-default-children", skip: [] };
      objectsOf(m).schemaDiffScope = "agent-walk";
    }).engines[0] as Json;
    expect(validator.validateEngine(all)).toEqual({
      admitted: false,
      refusals: [
        refusal("agent-walk-none-reads-containers", "/objects/agentWalkScope/alsoWalk"),
        refusal("agent-walk-none-unlisted", "/objects/agentWalkScope/mode"),
        refusal("agent-walk-none-reads-containers", "/objects/agentWalkScope/whenNoDefault"),
        refusal("agent-walk-none-schema-diff", "/objects/schemaDiffScope"),
      ],
    });
    // A refusal carries no value of the manifest.
    const planted = `planted${randomUUID().replaceAll("-", "")}`;
    const named = refusalsFor(withheld((m) => (objectsOf(m).agentWalkScope.alsoWalk = [[planted]])));
    expect(named).toEqual([refusal("agent-walk-none-reads-containers", `${SCOPE}/alsoWalk`)]);
    expect(JSON.stringify(named)).not.toContain(planted);
    expect(refusalSentence(refusal("agent-walk-none-reads-containers", `${SCOPE}/alsoWalk`))).toBe(
      `The agent walk scope member at ${SCOPE}/alsoWalk names a container to read, and a scope of none reads no container: leave alsoWalk and whenNoDefault out.`,
    );
    expect(refusalSentence(refusal("agent-walk-none-schema-diff", `${OBJECTS}/schemaDiffScope`))).toBe(
      `The schema diff scope at ${OBJECTS}/schemaDiffScope reads the agent walk, and an agent walk scope of none walks no container: state session-container or null.`,
    );
    expect(refusalSentence(refusal("agent-walk-none-unlisted", `${SCOPE}/mode`))).toBe(
      `The agent walk scope at ${SCOPE}/mode is none, and the object model states no kind the object tree lists, so there is no inventory to withhold: state the scope only on a model with a kind whose enumeratedBy is null.`,
    );
  });
});

describe("an engine that reaches the whole server when its server-level field is empty", () => {
  const SERVER_LEVEL = "/engines/0/connection/serverLevel";
  const FIELD = `${SERVER_LEVEL}/field`;
  const DATABASE_LEVEL = { field: "database", label: "Database", labelPlural: "Databases" };
  /** The fixture offering objects.tree, its one engine stating `objectModel()` and the database server level, then `change`. */
  const serverLevel = (change: (m: Json) => void = () => {}) =>
    modelled((m) => {
      connectionOf(m).serverLevel = { ...DATABASE_LEVEL };
      change(m);
    });
  /** A field the engine declares for itself with a dialog, listed in its fields, with `facts` over an identity field's. */
  const declaring = (m: Json, name: string, facts: Json = {}) => {
    const connection = connectionOf(m);
    connection.fields = [...connection.fields, name];
    connection.declaredFields = [
      ...(connection.declaredFields ?? []),
      {
        name,
        class: "identity",
        cacheKey: true,
        fingerprint: false,
        agentIdentity: true,
        dialog: {
          control: { kind: "text", typing: "unchecked" },
          save: "typed",
        },
        ...facts,
      },
    ];
    dialogIn(connection).labels = [...(dialogIn(connection).labels ?? []), { field: name, text: `The ${name}` }];
  };

  test("is admitted with a schema level and its server level's field among the connection's fields", () => {
    expect(objectsOf(serverLevel()).containerLevels.map(({ id }: Json) => id)).toEqual(["schema"]);
    expect(connectionOf(serverLevel()).serverLevel).toEqual(DATABASE_LEVEL);
    expect(connectionOf(serverLevel()).fields).toContain("database");
    expect(refusalsFor(serverLevel())).toEqual([]);
    expect(validator.validateEngine(serverLevel().engines[0]).admitted).toBe(true);
    // A model with no container level is admitted too: the databases are then its one level.
    expect(refusalsFor(serverLevel((m) => (objectsOf(m).containerLevels = [])))).toEqual([]);
  });

  test("a connection that still states serverLevelWithoutDatabase is refused as an unknown key, and one that leaves serverLevel out is admitted", () => {
    const CONNECTION = "/engines/0/connection";
    const stale = manifest((m) => {
      delete connectionOf(m).serverLevel;
      connectionOf(m).serverLevelWithoutDatabase = false;
    });

    expect(refusalsFor(stale)).toEqual([refusal("unknown-key", CONNECTION, "serverLevelWithoutDatabase")]);
    // The member left out is the engine's only spelling of no server level (#3252).
    expect(refusalsFor(manifest((m) => delete connectionOf(m).serverLevel))).toEqual([]);
  });

  test("a server level whose field the connection does not take is refused as server-level-field-undeclared", () => {
    const withoutDatabase = serverLevel(
      (m) => (connectionOf(m).fields = connectionOf(m).fields.filter((field: string) => field !== "database")),
    );

    expect(refusalsFor(withoutDatabase)).toEqual([refusal("server-level-field-undeclared", FIELD)]);
    expect(validator.validateEngine(withoutDatabase.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("server-level-field-undeclared", "/connection/serverLevel/field")],
    });
    expect(refusalSentence(refusal("server-level-field-undeclared", FIELD))).toBe(
      `The server level's field at ${FIELD} is not one of the fields the engine's connection takes, and Studio sets that field to each database's name on the database's session.`,
    );
  });

  test("a server level whose field names no database on the server is refused as server-level-field-role, and a declared agent-identity field outside the fingerprint is admitted", () => {
    // Fields the connection takes that pick the server or carry a credential: a listing written into one would redirect
    // the session.
    for (const field of ["host", "password"]) {
      const named = serverLevel((m) => (connectionOf(m).serverLevel.field = field));
      expect(refusalsFor(named)).toEqual([refusal("server-level-field-role", FIELD)]);
      expect(validator.validateEngine(named.engines[0])).toEqual({
        admitted: false,
        refusals: [refusal("server-level-field-role", "/connection/serverLevel/field")],
      });
    }
    const viaConnectionString = serverLevel((m) => {
      connectionOf(m).fields = [...connectionOf(m).fields, "connectionString"];
      connectionOf(m).serverLevel.field = "connectionString";
    });
    expect(refusalsFor(viaConnectionString)).toContainEqual(refusal("server-level-field-role", FIELD));
    // A declared field outside the agent identity, or inside the server fingerprint, names no one database.
    for (const facts of [{ agentIdentity: false }, { fingerprint: true }]) {
      const declared = serverLevel((m) => {
        declaring(m, "tenantDatabase", facts);
        connectionOf(m).serverLevel.field = "tenantDatabase";
      });
      expect(refusalsFor(declared)).toEqual([refusal("server-level-field-role", FIELD)]);
    }
    // A declared agent-identity field outside the fingerprint is admitted; serviceName is no field of the vocabulary
    // (#3309), so an engine that names its databases by it declares it as such a field.
    const service = serverLevel((m) => {
      declaring(m, "serviceName");
      connectionOf(m).serverLevel = {
        field: "serviceName",
        label: "Pluggable database",
        labelPlural: "Pluggable databases",
      };
    });
    expect(refusalsFor(service)).toEqual([]);
    const declared = serverLevel((m) => {
      declaring(m, "tenantDatabase");
      connectionOf(m).serverLevel.field = "tenantDatabase";
    });
    expect(refusalsFor(declared)).toEqual([]);
    expect(refusalSentence(refusal("server-level-field-role", FIELD))).toBe(
      `The server level's field at ${FIELD} is not one that names a database on the server: database of the contract's vocabulary, or a field the engine declares as its agent identity and outside its server fingerprint.`,
    );
  });

  test("an engine that states no object model, or whose package does not offer objects.tree, is refused as server-level-model-unstated", () => {
    const unmodelled = manifest((m) => (connectionOf(m).serverLevel = { ...DATABASE_LEVEL }));
    const untreed = serverLevel((m) => (m.calls.objects.tree = "not-offered"));

    expect(refusalsFor(unmodelled)).toEqual([refusal("server-level-model-unstated", SERVER_LEVEL)]);
    expect(refusalsFor(untreed)).toEqual([refusal("server-level-model-unstated", SERVER_LEVEL)]);
    // The package's offer is the manifest's, so a declaration read alone is held to the rest only.
    expect(validator.validateEngine(unmodelled.engines[0]).admitted).toBe(true);
    expect(refusalSentence(refusal("server-level-model-unstated", SERVER_LEVEL))).toBe(
      `The server level at ${SERVER_LEVEL} is stated for an engine that states no object model, or whose package does not offer objects.tree, the call that lists the server's databases.`,
    );
  });

  test("a model that already states a catalog level is refused as server-level-catalog-declared", () => {
    const LEVELS = "/engines/0/objects/containerLevels";
    const catalog = { id: "catalog", label: "Database", labelPlural: "Databases" };
    const schema = { id: "schema", label: "Schema", labelPlural: "Schemas" };

    for (const levels of [[catalog], [catalog, schema]]) {
      const declared = serverLevel((m) => (objectsOf(m).containerLevels = levels));
      expect(refusalsFor(declared)).toEqual([refusal("server-level-catalog-declared", LEVELS)]);
      expect(validator.validateEngine(declared.engines[0])).toEqual({
        admitted: false,
        refusals: [refusal("server-level-catalog-declared", "/objects/containerLevels")],
      });
    }
    // The same model without the server level is admitted.
    expect(refusalsFor(modelled((m) => (objectsOf(m).containerLevels = [catalog, schema])))).toEqual([]);
    expect(refusalSentence(refusal("server-level-catalog-declared", LEVELS))).toBe(
      `The container levels at ${LEVELS} already state a catalog level, and Studio puts the server's databases above the levels of an engine that reaches the whole server.`,
    );
  });

  test("a model that states a key scan is refused as server-level-key-scan", () => {
    const SHAPE = "/engines/0/objects/keyScan";
    const scanned = serverLevel((m) => {
      m.calls.objects.keyScan = "offered";
      objectsOf(m).keyScan = {
        defaultCount: 1_000,
        maxCount: 10_000,
        separator: "/",
        cursor: "decimal",
        pattern: "prefix",
        totalScope: "none",
      };
    });

    expect(refusalsFor(scanned)).toEqual([refusal("server-level-key-scan", SHAPE)]);
    expect(validator.validateEngine(scanned.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("server-level-key-scan", "/objects/keyScan")],
    });
    expect(refusalSentence(refusal("server-level-key-scan", SHAPE))).toBe(
      `The key scan at ${SHAPE} is stated for an engine that reaches the whole server, and a key scan is never sent to one database's session.`,
    );
  });

  test("an engine that opens a local file is refused as server-level-local-file", () => {
    const local = serverLevel((m) => (connectionOf(m).opensLocalFile = true));

    expect(refusalsFor(local)).toEqual([refusal("server-level-local-file", SERVER_LEVEL)]);
    expect(validator.validateEngine(local.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("server-level-local-file", "/connection/serverLevel")],
    });
    expect(refusalSentence(refusal("server-level-local-file", SERVER_LEVEL))).toBe(
      `The server level at ${SERVER_LEVEL} is stated for an engine that opens a local file, which has no server to reach.`,
    );
  });
});

describe("proxy variables", () => {
  const PROXY_VARIABLES = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"];
  const purpose = `purpose-${randomUUID()}`;
  const declared = (name: string) => ({ name, purpose });

  test("a proxy variable declared in runtime.env is refused as env-proxy-variable", () => {
    for (const name of PROXY_VARIABLES) {
      const changed = manifest((m) => (m.runtime.env = [declared("EXAMPLEDB_HOME"), declared(name)]));

      const refusals = refusalsFor(changed);

      expect(refusals).toEqual([refusal("env-proxy-variable", "/runtime/env/1/name")]);
      expect(JSON.stringify(refusals)).not.toContain(purpose);
      expect(refusalSentence(refusals[0] as ManifestRefusal)).not.toContain(name);
    }
    expect(refusalsFor(manifest((m) => (m.runtime.env = [declared("EXAMPLEDB_PROXY_HOME")])))).toEqual([]);
  });

  test("a lower-case proxy variable is refused by the name pattern", () => {
    for (const name of PROXY_VARIABLES.map((item) => item.toLowerCase())) {
      const changed = manifest((m) => (m.runtime.env = [declared(name)]));

      expect(refusalsFor(changed)).toEqual([refusal("pattern-mismatch", "/runtime/env/0/name")]);
    }
  });
});

describe("a declared variable whose value is a path", () => {
  const purpose = `purpose-${randomUUID()}`;
  const declared = (stated?: unknown) =>
    manifest(
      (m) => (m.runtime.env = [{ name: "EXAMPLEDB_HOME", purpose, ...(stated === undefined ? {} : { path: stated }) }]),
    );

  test("a manifest whose environment declaration states path is admitted, and one stating path false is refused as default-stated", () => {
    // Absence is the member's only spelling of a variable of any other kind (#3257).
    expect(refusalsFor(declared(true))).toEqual([]);
    expect(refusalsFor(declared())).toEqual([]);
    expect(refusalsFor(declared(false))).toEqual([refusal("default-stated", "/runtime/env/0/path")]);
    expect(refusalsFor(declared("yes"))).toEqual([
      refusal("value-not-allowed", "/runtime/env/0/path"),
      refusal("wrong-type", "/runtime/env/0/path"),
    ]);
  });
});

describe("the runtime state directory", () => {
  const purpose = `purpose-${randomUUID()}`;
  const stated = (name: string, environment = "ACME_STATE_ROOT", env: string[] | null = ["ACME_STATE_ROOT"]) =>
    manifest((m) => {
      if (env !== null) m.runtime.env = env.map((variable) => ({ name: variable, purpose }));
      m.runtime.stateDirectory = { name, environment };
    });
  const NAME = "/runtime/stateDirectory/name";

  test("a runtime state directory names one segment and a variable the manifest declares", () => {
    expect(refusalsFor(stated("acme-state"))).toEqual([]);
    expect(refusalsFor(stated("a"))).toEqual([]);
    expect(refusalsFor(stated("acme2-state-3"))).toEqual([]);
    expect(refusalsFor(stated("a".repeat(64)))).toEqual([]);

    for (const name of ["Acme-state", "acme.state", "acme/state", "acme\\state", "-acme", "acme-", "acme--state", ""]) {
      expect(refusalsFor(stated(name))).toEqual([refusal("pattern-mismatch", NAME)]);
    }
    expect(refusalsFor(stated("a".repeat(65)))).toEqual([refusal("out-of-range", NAME)]);
    expect(refusalsFor(stated("acme-state", "acme_state_root", ["ACME_STATE_ROOT"]))).toEqual([
      refusal("pattern-mismatch", "/runtime/stateDirectory/environment"),
    ]);

    for (const key of ["name", "environment"]) {
      const missing = stated("acme-state");
      delete missing.runtime.stateDirectory[key];
      expect(refusalsFor(missing)).toEqual([refusal("missing-key", "/runtime/stateDirectory", key)]);
    }
    const extra = stated("acme-state");
    extra.runtime.stateDirectory.path = "/var/lib/acme";
    expect(refusalsFor(extra)).toEqual([refusal("unknown-key", "/runtime/stateDirectory", "path")]);

    const undeclared = refusal("state-directory-environment-undeclared", "/runtime/stateDirectory/environment");
    expect(refusalsFor(stated("acme-state", "ACME_STATE_ROOT", ["ACME_HOME"]))).toEqual([undeclared]);
    expect(refusalsFor(stated("acme-state", "ACME_STATE_ROOT", null))).toEqual([undeclared]);
    expect(refusalSentence(undeclared)).toBe(
      "The state directory variable at /runtime/stateDirectory/environment is not one the manifest declares in runtime.env.",
    );
    expect(JSON.stringify(refusalsFor(stated("acme-state", "ACME_STATE_ROOT", ["ACME_HOME"])))).not.toContain(purpose);
  });
});

describe("the runtime metadata endpoint", () => {
  const purpose = `purpose-${randomUUID()}`;
  const AT = "/runtime/metadataEndpoint";
  const stated = (endpoint: Json, env: string[] | null = ["ACME_SERVER_IDENTITY", "ACME_METADATA_HOST"]) =>
    manifest((m) => {
      if (env !== null) m.runtime.env = env.map((variable) => ({ name: variable, purpose }));
      m.runtime.metadataEndpoint = endpoint;
    });
  const ENDPOINT = {
    optInEnv: "ACME_SERVER_IDENTITY",
    hostEnv: "ACME_METADATA_HOST",
    defaultHost: "metadata.acme.internal",
  };

  test("a runtime metadata endpoint names its opt-in variable, its host variable or null, and one default host", () => {
    expect(refusalsFor(stated(ENDPOINT))).toEqual([]);
    expect(refusalsFor(stated({ ...ENDPOINT, hostEnv: null }, ["ACME_SERVER_IDENTITY"]))).toEqual([]);
    expect(refusalsFor(stated({ ...ENDPOINT, defaultHost: "169.254.169.254" }))).toEqual([]);

    for (const defaultHost of ["Metadata.acme", "http://metadata", "metadata:80", "-metadata", "meta data", ""]) {
      expect(refusalsFor(stated({ ...ENDPOINT, defaultHost }))).toEqual([
        refusal("pattern-mismatch", `${AT}/defaultHost`),
      ]);
    }
    expect(refusalsFor(stated({ ...ENDPOINT, optInEnv: "acme_server_identity" }))).toEqual([
      refusal("pattern-mismatch", `${AT}/optInEnv`),
    ]);
    for (const key of ["optInEnv", "hostEnv", "defaultHost"]) {
      const missing = stated({ ...ENDPOINT });
      delete missing.runtime.metadataEndpoint[key];
      expect(refusalsFor(missing)).toEqual([refusal("missing-key", AT, key)]);
    }
    expect(refusalsFor(stated({ ...ENDPOINT, port: 80 }))).toEqual([refusal("unknown-key", AT, "port")]);
  });

  test("both variables of a metadata endpoint are ones the manifest declares in runtime.env, each refused at its own member", () => {
    const optIn = refusal("metadata-endpoint-env-undeclared", `${AT}/optInEnv`);
    const host = refusal("metadata-endpoint-env-undeclared", `${AT}/hostEnv`);
    expect(refusalsFor(stated(ENDPOINT, ["ACME_METADATA_HOST"]))).toEqual([optIn]);
    expect(refusalsFor(stated(ENDPOINT, ["ACME_SERVER_IDENTITY"]))).toEqual([host]);
    // Refusals are answered in pointer order.
    expect(refusalsFor(stated(ENDPOINT, null))).toEqual([host, optIn]);
    expect(refusalSentence(optIn)).toBe(
      "The metadata endpoint variable at /runtime/metadataEndpoint/optInEnv is not one the manifest declares in runtime.env.",
    );
    expect(JSON.stringify(refusalsFor(stated(ENDPOINT, ["ACME_HOME"])))).not.toContain(purpose);
  });
});

describe("runtime native packages", () => {
  const declaring = (target: Json) => manifest((m) => (m.runtime.native = [{ ...NATIVE, targets: [target] }]));
  const FILE = "/runtime/native/0/targets/0/file";

  test("runtime.native states each target's addon file", () => {
    expect(refusalsFor(declaring({ os: "linux", cpu: "x64", libc: "glibc", file: "dist/acme.node" }))).toEqual([]);
    expect(refusalsFor(declaring({ os: "darwin", cpu: "arm64", file: "acme.darwin-arm64.node" }))).toEqual([]);
    expect(refusalsFor(declaring({ os: "linux", cpu: "x64", libc: "glibc" }))).toEqual([
      refusal("missing-key", "/runtime/native/0/targets/0", "file"),
    ]);
    for (const file of [
      "dist/acme.so",
      "dist/acme.NODE",
      "../acme.node",
      "./acme.node",
      "/dist/acme.node",
      "dist//acme.node",
      ".node",
    ]) {
      expect([file, refusalsFor(declaring({ os: "linux", cpu: "x64", file }))]).toEqual([
        file,
        [refusal("pattern-mismatch", FILE)],
      ]);
    }
    expect(refusalsFor(declaring({ os: "linux", cpu: "x64", file: `${"a".repeat(252)}.node` }))).toEqual([
      refusal("out-of-range", FILE),
    ]);
  });

  test("runtime.native targets may state the libraries their addon loads", () => {
    const TARGET = { os: "linux", cpu: "x64", libc: "glibc", file: "dist/linux-x64/acme.node" };
    const LIBRARIES = "/runtime/native/0/targets/0/libraries";
    const withLibraries = (libraries: unknown) => declaring({ ...TARGET, libraries });
    expect(refusalsFor(withLibraries(["dist/linux-x64/libacme.so"]))).toEqual([]);
    expect(refusalsFor(withLibraries(["dist/win32-x64/acme.dll", "dist/win32-x64/acme-extra.dll"]))).toEqual([]);
    expect(refusalsFor(withLibraries([]))).toEqual([refusal("too-few", LIBRARIES)]);
    expect(refusalsFor(withLibraries(Array.from({ length: 9 }, (_, index) => `dist/lib${index}.so`)))).toEqual([
      refusal("too-many", LIBRARIES),
    ]);
    expect(refusalsFor(withLibraries(["dist/libacme.so", "dist/libacme.so"]))).toEqual([
      refusal("duplicate", `${LIBRARIES}/1`),
    ]);
    expect(refusalsFor(withLibraries("dist/libacme.so"))).toEqual([refusal("wrong-type", LIBRARIES)]);
    for (const library of ["../libacme.so", "./libacme.so", "dist/../libacme.so", "/dist/libacme.so", "dist//a.so"]) {
      expect([library, refusalsFor(withLibraries([library]))]).toEqual([
        library,
        [refusal("pattern-mismatch", `${LIBRARIES}/0`)],
      ]);
    }
    expect(refusalsFor(withLibraries([`dist/${"a".repeat(252)}`]))).toEqual([
      refusal("out-of-range", `${LIBRARIES}/0`),
    ]);
  });
});

describe("the contract a manifest was built against", () => {
  test("a manifest built against another contract is refused as PROVIDER_CONTRACT_UNSUPPORTED without schema refusals", () => {
    const changed = manifest((m) => {
      m.contract = "0.2";
      m.engines = "not a list";
      m.bogus = true;
    });

    expect(validator.validate(changed)).toEqual({
      admitted: false,
      refusals: [{ code: "PROVIDER_CONTRACT_UNSUPPORTED", contract: "0.2" }],
    });
  });

  test("the envelope is read first: a missing contract is the only refusal", () => {
    const changed = manifest((m) => {
      delete m.contract;
      m.bogus = true;
    });

    expect(refusalsFor(changed)).toEqual([refusal("missing-key", "", "contract")]);
  });
});

describe("one engine declaration", () => {
  const engine = () => manifest().engines[0] as Json;

  test("an engine declaration is admitted on its own", () => {
    const declaration = engine();

    expect<unknown>(validator.validateEngine(declaration)).toEqual({ admitted: true, engine: declaration });
  });

  test("an engine declaration's refusals point into the declaration", () => {
    const declaration = { ...engine(), bogus: 1 };

    expect(validator.validateEngine(declaration)).toEqual({
      admitted: false,
      refusals: [refusal("unknown-key", "", "bogus")],
    });
  });

  test("an engine declaration is held to the rules of its own connection", () => {
    const declaration = engine();
    declaration.connection.refused = [{ field: "password", refusal: randomUUID() }];

    expect(validator.validateEngine(declaration)).toEqual({
      admitted: false,
      refusals: [refusal("refused-field-declared", "/connection/refused/0")],
    });
  });
  test("an engine declaration's field rules are held to the rules the schema cannot state, at pointers into it", () => {
    const declaration = engine();
    declaration.connection.fields = ["user", "password", "database"];
    declaration.connection.fieldRules = [
      fieldRule("user", { format: format("^(a"), charRange: { min: 2, max: 1, sentence: "s" } }),
      fieldRule("user", { required: "r" }),
      fieldRule("warehouse"),
    ];

    expect(validator.validateEngine(declaration)).toEqual({
      admitted: false,
      refusals: [
        refusal("char-range-inverted", "/connection/fieldRules/0/charRange"),
        refusal("pattern-invalid", "/connection/fieldRules/0/format/pattern/source"),
        refusal("field-rule-duplicate", "/connection/fieldRules/1/field"),
        refusal("field-rule-empty", "/connection/fieldRules/2"),
        refusal("field-undeclared", "/connection/fieldRules/2/field"),
      ],
    });
  });

  test("an engine declaration's connection string is held to the rules the schema cannot state, at pointers into it", () => {
    const declaration = engine();
    declaration.connection.connectionString = { scheme: "exampledb" };

    expect(validator.validateEngine(declaration)).toEqual({
      admitted: false,
      refusals: [refusal("scheme-without-paste", "/connection/connectionString/scheme")],
    });
  });

  test("an engine declaration's fence aliases are held to the rules the schema cannot state, at pointers into it", () => {
    const declaration = engine();
    declaration.editor.fenceAliases = ["exampledb", "sql", "exampleql"];

    expect(validator.validateEngine(declaration)).toEqual({
      admitted: false,
      refusals: [
        refusal("fence-alias-engine-id", "/editor/fenceAliases/0"),
        refusal("fence-alias-generic", "/editor/fenceAliases/1"),
      ],
    });
  });

  test("an engine declaration's trailing limit clauses are held to the rules the schema cannot state, at pointers into it", () => {
    const declaration = engine();
    declaration.sqlText.grammar.trailingLimitClauses = [clause("(LIMIT"), clause("LIMIT"), clause("[")];

    expect(validator.validateEngine(declaration)).toEqual({
      admitted: false,
      refusals: [
        refusal("pattern-invalid", "/sqlText/grammar/trailingLimitClauses/0/source"),
        refusal("pattern-invalid", "/sqlText/grammar/trailingLimitClauses/2/source"),
      ],
    });
  });

  test("an engine declaration's SQL writing facts are held to the rules the schema cannot state, at pointers into it", () => {
    const declaration = engine();
    const writing = writingFactsOf(declaration);
    writing.export.typeVocabulary.floatType = typePattern("^(x$", "i");
    writing.export.typeVocabulary.numericWrapper = typePattern("^x$");
    writing.export.typeVocabulary.bareTypeFamily.integer.push("money");
    writing.export.bareSpelling = [
      { name: "bit", spelling: "bit(64)" },
      { name: "bit", spelling: "bit(1)" },
    ];

    expect(validator.validateEngine(declaration)).toEqual({
      admitted: false,
      refusals: [
        refusal("type-name-duplicate", "/sqlWriting/export/bareSpelling/1/name"),
        // money is the numeric family's last name, and integer comes before numeric in the schema's kind order.
        refusal("type-name-duplicate", "/sqlWriting/export/typeVocabulary/bareTypeFamily/numeric/5"),
        refusal("pattern-invalid", "/sqlWriting/export/typeVocabulary/floatType/source"),
        refusal("wrapper-group-count", "/sqlWriting/export/typeVocabulary/numericWrapper/source"),
      ],
    });
  });

  test("an engine declaration's migration DDL is refused at its own pointer under validateEngine", () => {
    const declaration = kafkaManifest().engines[0] as Json;
    declaration.migrationDdl.refusal = "Apache Kafka: Cannot generate table DDL.";

    expect(validator.validateEngine(kafkaManifest().engines[0])).toEqual({
      admitted: true,
      engine: kafkaManifest().engines[0],
    });
    expect(validator.validateEngine(declaration)).toEqual({
      admitted: false,
      refusals: [refusal("no-variant", "/migrationDdl")],
    });
  });

  test("an engine declaration's editor language is refused at its own pointer under validateEngine", () => {
    const declaration = kafkaManifest().engines[0] as Json;
    declaration.editor.language.accent = "border-hue-amber/40";

    expect(validator.validateEngine(declaration)).toEqual({
      admitted: false,
      refusals: [refusal("pattern-mismatch", "/editor/language/accent")],
    });
  });

  test("an engine declaration's claims are held to the rules the schema cannot state, at pointers into it", () => {
    const declaration = engine();
    Object.assign(declaration.policy, { deniedFileAccessRefusal: DENIED_FILE_ACCESS_REFUSAL });
    delete declaration.policy.readRootsRequired;
    Object.assign(declaration.mcp, { statementRead: true, agentCredentialRequired: true });

    expect(validator.validateEngine(declaration)).toEqual({
      admitted: false,
      refusals: [
        refusal("agent-credential-form-missing", "/mcp/agentCredentialRequired"),
        refusal("statement-read-unexposed", "/mcp/statementRead"),
        refusal("denied-file-access-unread", "/policy/deniedFileAccessRefusal"),
      ],
    });

    const seeded = kafkaManifest().engines[0] as Json;
    seeded.policy.agentCredentialForm = "none";
    expect(validator.validateEngine(seeded)).toEqual({
      admitted: false,
      refusals: [refusal("agent-credential-without-form", "/connection/agentCredential")],
    });
  });

  test("an engine declaration's safeguards and its new claims are held to their rules, at pointers into it", () => {
    const declaration = kafkaManifest().engines[0] as Json;
    declaration.policy.writeReach = "open";
    declaration.policy.maskingExemptColumns = maskingExemption("address");
    delete declaration.safeguards.writePaths.editor.proof;
    declaration.safeguards.inlineEditRefusedColumns = inlineEditRefusal("(");
    declaration.safeguards.metadataOnly.push(structuredClone(declaration.safeguards.metadataOnly[0]));
    declaration.safeguards.metadataOnly[1].columns.push({ column: "rack", kind: "name" });

    expect(validator.validateEngine(declaration)).toEqual({
      admitted: false,
      refusals: [
        refusal("masking-exemption-unanchored", "/policy/maskingExemptColumns/column"),
        refusal("write-reach-summary-differs", "/policy/writeReach"),
        refusal("pattern-invalid", "/safeguards/inlineEditRefusedColumns/type"),
        refusal("metadata-column-duplicate", "/safeguards/metadataOnly/1/columns/3/column"),
        refusal("metadata-operation-duplicate", "/safeguards/metadataOnly/4/operation"),
        refusal("editor-write-path-unproven", "/safeguards/writePaths/editor/proof"),
      ],
    });
  });

  test("an engine declaration's maintenance specs are held to their rules, at pointers into it", () => {
    const shaped = kafkaManifest();
    withMaintenance(shaped);
    const declaration = shaped.engines[0] as Json;
    declaration.facets.maintenance = ["vacuum", "check", "compact", "kill", "analyze"];
    declaration.facets.maintenanceSpecs.push(maintenanceSpec("kill", "Kill Again", false, false));
    respecified(declaration.facets.maintenanceSpecs[0], { perEntity: false, global: false });
    respecified(declaration.facets.maintenanceSpecs[1], { preview: true });
    respecified(declaration.facets.maintenanceSpecs[3], { title: null });
    respecified(declaration.facets.maintenanceSpecs[2], { global: true });

    expect(validator.validateEngine(declaration)).toEqual({
      admitted: false,
      refusals: [
        refusal("maintenance-spec-missing", "/facets/maintenance/4"),
        refusal("maintenance-spec-unplaced", "/facets/maintenanceSpecs/0"),
        refusal("maintenance-preview-unplaced", "/facets/maintenanceSpecs/1/preview"),
        refusal("maintenance-typed-target-unasked", "/facets/maintenanceSpecs/2/confirmation"),
        refusal("maintenance-spec-unlisted", "/facets/maintenanceSpecs/2/operation"),
        refusal("maintenance-typed-confirmation-unasked", "/facets/maintenanceSpecs/3/confirmation"),
        refusal("maintenance-description-undrawn", "/facets/maintenanceSpecs/3/description"),
        refusal("maintenance-spec-duplicate", "/facets/maintenanceSpecs/5/operation"),
      ],
    });
  });

  test("an engine declaration's agent overlay is held to its rules, at pointers into it", () => {
    const declaration = dialected(() => {}).engines[0] as Json;
    const dialectOf = declaration.agent.overlay.dialect;
    dialectOf.catalogRead = null;
    dialectOf.planEstimate = { kind: "prefix", prefix: "EXPLAIN ANALYZE" };
    dialectOf.profileComposition.incomparableType.source = "(";
    dialectOf.profileComposition.uncountableType.source = "[";
    dialectOf.catalogCapture.kindWords.push({ word: "v", kind: "table" });
    const unspoken = kafkaManifest().engines[0] as Json;
    unspoken.agent = { overlay: { planning: { relations: false, rules: ["Read one table per statement."] } } };
    const sqlWithout = dialected(() => {}).engines[0] as Json;
    delete sqlWithout.agent.overlay;
    const otherWith = kafkaManifest().engines[0] as Json;
    otherWith.agent.overlay = { dialect: sqlDialect() };

    expect(validator.validateEngine(declaration)).toEqual({
      admitted: false,
      refusals: [
        refusal("catalog-capture-without-catalog-read", "/agent/overlay/dialect/catalogCapture"),
        refusal("capture-kind-word-duplicate", "/agent/overlay/dialect/catalogCapture/kindWords/3/word"),
        refusal("plan-estimate-prefix-executes", "/agent/overlay/dialect/planEstimate/prefix"),
        refusal("pattern-invalid", "/agent/overlay/dialect/profileComposition/incomparableType/source"),
        refusal("pattern-invalid", "/agent/overlay/dialect/profileComposition/uncountableType/source"),
        refusal("statistics-without-catalog-read", "/agent/overlay/dialect/statistics"),
      ],
    });
    expect(validator.validateEngine(unspoken)).toEqual({
      admitted: false,
      refusals: [refusal("agent-overlay-unspoken", "/agent/overlay")],
    });
    expect(validator.validateEngine(sqlWithout)).toEqual({
      admitted: false,
      refusals: [refusal("agent-dialect-missing", "/agent/overlay/dialect")],
    });
    expect(validator.validateEngine(otherWith)).toEqual({
      admitted: false,
      refusals: [refusal("agent-dialect-unspoken", "/agent/overlay/dialect")],
    });
  });

  test("an engine declaration's write reach is refused at its own pointer under validateEngine", () => {
    const declaration = kafkaManifest().engines[0] as Json;
    declaration.policy.writeReach = "partial";

    expect(validator.validateEngine(declaration)).toEqual({
      admitted: false,
      refusals: [refusal("value-not-allowed", "/policy/writeReach")],
    });
  });

  test("an engine declaration's statement language data is refused at its own pointer under validateEngine", () => {
    const stated = (name: string, change: (data: Json) => void = () => {}) => {
      const declaration = kafkaManifest().engines[0] as Json;
      declaration.statementLanguageData = languageData(name);
      change(declaration.statementLanguageData);
      return declaration;
    };

    expect(validator.validateEngine(stated("otherql"))).toEqual({
      admitted: false,
      refusals: [refusal("statement-language-name-differs", "/statementLanguageData/name")],
    });
    expect(validator.validateEngine(stated("kafkaread", (d) => (d.confirmation.reader = "parses-statement")))).toEqual({
      admitted: false,
      refusals: [refusal("value-not-allowed", "/statementLanguageData/confirmation/reader")],
    });
    expect(validator.validateEngine(stated("kafkaread", (d) => (d.confirmation.operations = ["drop"])))).toEqual({
      admitted: false,
      refusals: [refusal("confirmation-operations-unread", "/statementLanguageData/confirmation/operations")],
    });
    const sqlData = engine();
    sqlData.statementLanguageData = languageData("sql");
    expect(validator.validateEngine(sqlData)).toEqual({
      admitted: false,
      refusals: [refusal("statement-language-data-sql", "/statementLanguageData/name")],
    });
  });

  test("an engine declaration's dialog is held to the rules the schema cannot state, at pointers into it", () => {
    const declaration = engine();
    dialogIn(declaration.connection).hints = [{ field: "warehouse", text: "w" }];
    dialogIn(declaration.connection).order = ["host", "role"];

    expect(validator.validateEngine(declaration)).toEqual({
      admitted: false,
      refusals: [
        refusal("field-undeclared", "/connection/dialog/hints/0/field"),
        refusal("field-undeclared", "/connection/dialog/order/1"),
      ],
    });
  });
});

describe("refusals carry no value", () => {
  /** Every string value replaced by `planted`, keys kept, so every pattern and vocabulary check fails on it. */
  function plant(value: unknown, planted: string): unknown {
    if (typeof value === "string") return planted;
    if (Array.isArray(value)) return value.map((item) => plant(item, planted));
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plant(item, planted)]));
    }
    return value;
  }

  test("no refusal carries a value of the manifest", () => {
    const planted = `planted-${randomUUID()}`;
    const changed = plant(
      manifest((m) => {
        signInShaped(m);
        dialogOf(m).labels = [{ field: "user", text: "Login" }];
        dialogOf(m).hints = [{ field: "user", text: "The login name." }];
        dialogOf(m).placeholders = [{ field: "user", text: "admin" }];
        connectionOf(m).credentialWarnings = [{ kind: "no-secret", message: "Set a password." }];
        connectionOf(m).fieldRules = [
          fieldRule("host", {
            required: "Host is required.",
            format: { pattern: { source: "^[a-z]+$", flags: "u" }, sentence: "Host must be letters." },
            charRange: { min: 1, max: 9, sentence: "Host is too long." },
          }),
        ];
        connectionOf(m).import = { label: "Import kubeconfig", importer: "importer" };
        connectionOf(m).refused = [{ field: "warehouse", refusal: "Warehouse is refused." }];
        Object.assign(connectionStringOf(m), {
          scheme: "exampledb",
          paste: { reader: "pasteReader", catchAll: true, formats: ["exampledb://"] },
          seedCheck: "seedCheck",
        });
        m.engines[0].editor = {
          commitKeyword: "EXEC",
          consentDeadline: { chip: "Killed at its timeout", sentence: "The read ends at the timeout." },
          fenceAliases: ["exampleql", "sql"],
          explainFormat: "postgres-json",
          dialect: dialect(["--token"]),
        };
        everyGrammarFact(m);
        sqlTextOf(m).redaction = { kind: "sql", nameQuote: "`" };
        sqlTextOf(m).updateTarget.extraSetOperators = ["MINUS"];
        sqlTextOf(m).completion = { formatSegment: "formatSegment", readQuotedQualifier: "readQuotedQualifier" };
        sqlTextOf(m).readQueryForms = { statements: "a SELECT" };
        everySqlWritingHook(m);
      }),
      planted,
    ) as Json;
    changed.contract = "0.1";
    changed.engines[0].connection.defaults.port = planted;
    changed.engines[0].connection.seedOnly = plant(SEED_ONLY, planted);
    changed.runtime.env = [{ name: "HTTPS_PROXY", purpose: planted }];

    const refusals = refusalsFor(changed);
    const engineVerdict = validator.validateEngine(changed.engines[0]);

    expect(refusals.length).toBeGreaterThan(10);
    expect(engineVerdict.admitted).toBe(false);
    expect(JSON.stringify(refusals)).not.toContain(planted);
    expect(JSON.stringify(engineVerdict)).not.toContain(planted);
    for (const item of refusals) expect(refusalSentence(item)).not.toContain(planted);

    const sentence = `planted-${randomUUID()} cannot confine file access.`;
    const ruled = manifest((m) => (policyOf(m).deniedFileAccessRefusal = sentence));
    const ruledRefusals = refusalsFor(ruled);

    expect(ruledRefusals).toEqual([refusal("denied-file-access-unread", `${POLICY}/deniedFileAccessRefusal`)]);
    expect(JSON.stringify(ruledRefusals)).not.toContain(sentence);
    for (const item of ruledRefusals) expect(refusalSentence(item)).not.toContain(sentence);

    const formed = kafkaManifest();
    policyOf(formed).agentCredentialForm = "none";
    connectionOf(formed).agentCredential = { supersededBy: ["password"] };
    const formRefusals = refusalsFor(formed);

    expect(formRefusals).toEqual([refusal("agent-credential-without-form", "/engines/0/connection/agentCredential")]);
    for (const item of formRefusals) expect(refusalSentence(item)).not.toContain('"password"');

    const name = randomUUID()
      .replaceAll("-", "")
      .replace(/[0-9]/g, (digit) => "ghijklmnop".charAt(Number(digit)));
    const safeguarded = manifest((m) => {
      policyOf(m).maskingExemptColumns = maskingExemption(name);
      safeguardsOf(m).metadataOnly = [metadataOperation(name, [name]), metadataOperation(name, [name, name])];
    });
    const safeguardRefusals = refusalsFor(safeguarded);

    expect(safeguardRefusals).toEqual([
      refusal("masking-exemption-unanchored", `${POLICY}/maskingExemptColumns/column`),
      refusal("metadata-column-duplicate", `${METADATA_ONLY}/1/columns/1/column`),
      refusal("metadata-operation-duplicate", `${METADATA_ONLY}/1/operation`),
    ]);
    expect(JSON.stringify(safeguardRefusals)).not.toContain(name);
    for (const item of safeguardRefusals) expect(refusalSentence(item)).not.toContain(name);

    const label = `Label ${randomUUID()}`;
    const unlisted = manifest((m) => {
      withMaintenance(m);
      maintenanceSpecsOf(m).push(maintenanceSpec("analyze", label, true, false, { description: label, title: label }));
    });
    const maintenanceRefusals = refusalsFor(unlisted);

    expect(maintenanceRefusals).toEqual([refusal("maintenance-spec-unlisted", `${MAINTENANCE_SPECS}/5/operation`)]);
    expect(JSON.stringify(maintenanceRefusals)).not.toContain(label);
    for (const item of maintenanceRefusals) expect(refusalSentence(item)).not.toContain(label);

    const word = `w${randomUUID().replaceAll("-", "")}`;
    const repeatedWord = dialected((m) => {
      sqlDialectOf(m).catalogCapture.kindWords = [
        { word, kind: "table" },
        { word, kind: "view" },
      ];
    });
    const overlayRefusals = refusalsFor(repeatedWord);

    expect(overlayRefusals).toEqual([
      refusal("capture-kind-word-duplicate", `${DIALECT}/catalogCapture/kindWords/1/word`),
    ]);
    expect(JSON.stringify(overlayRefusals)).not.toContain(word);
    for (const item of overlayRefusals) expect(refusalSentence(item)).not.toContain(word);
  });

  test("no SQL writing rule refusal carries the pattern or the type name it refuses", () => {
    const name = `t${randomUUID().replaceAll("-", "")}`;
    const invalid = `^(${randomUUID()}$`;
    const ungrouped = `^${randomUUID()}$`;
    const changed = manifest((m) => {
      vocabularyOf(m).floatType = typePattern(invalid, "i");
      vocabularyOf(m).numericWrapper = typePattern(ungrouped);
      vocabularyOf(m).bareTypeFamily.text.push(name);
      vocabularyOf(m).bareTypeFamily.binary.push(name);
      sqlWritingOf(m).export.bareSpelling = [
        { name, spelling: "bit(64)" },
        { name, spelling: "bit(1)" },
      ];
    });

    const refusals = refusalsFor(changed);

    expect(refusals.map((item) => (item as SchemaRefusal).rule)).toEqual([
      "type-name-duplicate",
      "type-name-duplicate",
      "pattern-invalid",
      "wrapper-group-count",
    ]);
    for (const item of refusals) {
      for (const value of [name, invalid, ungrouped]) {
        expect(JSON.stringify(item)).not.toContain(value);
        expect(refusalSentence(item)).not.toContain(value);
      }
    }
  });

  test("no statement language data refusal carries the name or the operation it refuses", () => {
    const requested = `q${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const declared = `q${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const operation = `op${randomUUID().replaceAll("-", "")}`;
    const changed = kafkaManifest();
    agentOf(changed).statementLanguage = requested;
    changed.engines[0].statementLanguageData = languageData(declared);
    changed.engines[0].statementLanguageData.confirmation.operations = [operation];

    const refusals = refusalsFor(changed);

    expect(refusals).toEqual([
      refusal("confirmation-operations-unread", `${CONFIRMATION}/operations`),
      refusal("statement-language-name-differs", `${LANGUAGE_DATA}/name`),
    ]);
    for (const item of refusals) {
      for (const value of [requested, declared, operation]) {
        expect(JSON.stringify(item)).not.toContain(value);
        expect(refusalSentence(item)).not.toContain(value);
      }
    }

    const key = `k${randomUUID().replaceAll("-", "")}`;
    const read = `r${randomUUID().replaceAll("-", "")}`;
    const code = `c${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const sentence = `S${randomUUID()}.`;
    const planted = { code, sentence };
    const fill = `f${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const formed = requestManifest((r) => {
      r.reads[0].value = read;
      r.reads[1].value = read;
      r.reads[0].refuses[0] = { key, refusal: planted };
      r.common[0].rule = { kind: "integer", minimum: 9, maximum: 1, default: 5, refusal: planted };
      r.reads[1].checks[0].rule.characters = [
        { from: "\ud800", to: "z" },
        { from: "z", to: "a" },
      ];
      r.reads[1].checks[0].rule.minLength = 300;
      r.reads[1].checks.push({ key: "after", absent: planted, rule: r.common[0].rule });
      r.reads[0].checks[0].rule.refused[0].names = [".", `${key}.`];
    });
    formed.engines[0].statementLanguageData.name = declared;
    formed.engines[0].statementLanguageData.agent.text.copy.subject = [sentence, { fill }];
    const mcpFill = `f${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    formed.engines[0].statementLanguageData.agent.mcp.text.readPast = [sentence, { fill: mcpFill }];
    delete formed.engines[0].agent;

    const formRefusals = refusalsFor(formed);

    expect(new Set(formRefusals.map((item) => (item as SchemaRefusal).rule))).toEqual(
      new Set<SchemaRefusalRule>([
        "request-key-undeclared",
        "request-key-unruled",
        "request-key-ruled-twice",
        "request-read-duplicate",
        "request-integer-range-empty",
        "request-integer-default-outside",
        "request-name-range-reversed",
        "request-name-range-not-one-character",
        "request-name-length-empty",
        "request-name-refused-unreachable",
        "agent-text-fill-unknown",
        "statement-language-agent-unspoken",
      ]),
    );
    for (const item of formRefusals) {
      for (const value of [key, read, code, sentence, declared, fill, mcpFill]) {
        expect(JSON.stringify(item)).not.toContain(value);
        expect(refusalSentence(item)).not.toContain(value);
      }
    }

    const tool = `run_${randomUUID().replaceAll("-", "")}_write`;
    const toolRefusals = refusalsFor(mcpManifest((m) => (m.tool = tool)));
    expect(toolRefusals).toEqual([refusal("pattern-mismatch", `${MCP_PART}/tool`)]);
    for (const item of toolRefusals) {
      expect(JSON.stringify(item)).not.toContain(tool);
      expect(refusalSentence(item)).not.toContain(tool);
    }
  });

  test("no fence alias refusal carries the alias it refuses", () => {
    const tag = `q${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const keyword = `K${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const changed = manifest((m) => {
      m.engines.push({ ...structuredClone(m.engines[0]), id: tag });
      m.compatibility.push({ ...structuredClone(m.compatibility[0]), engine: tag });
      m.engines[0].editor.commitKeyword = keyword;
      m.engines[0].editor.fenceAliases = [tag, "sql"];
      m.engines[1].editor.fenceAliases = [tag];
    });

    const refusals = refusalsFor(changed);

    expect(refusals).toEqual([
      refusal("fence-alias-engine-id", "/engines/0/editor/fenceAliases/0"),
      refusal("fence-alias-generic", "/engines/0/editor/fenceAliases/1"),
      refusal("fence-alias-duplicate", "/engines/1/editor/fenceAliases/0"),
      refusal("fence-alias-engine-id", "/engines/1/editor/fenceAliases/0"),
    ]);
    for (const item of refusals) {
      expect(JSON.stringify(item)).not.toContain(tag);
      expect(refusalSentence(item)).not.toContain(tag);
      expect(refusalSentence(item)).not.toContain(keyword);
    }
  });
});

describe("refusalSentence", () => {
  test("words each rule in one sentence naming the pointer, and the key where there is one", () => {
    for (const rule of SCHEMA_REFUSAL_RULES) {
      const sentence = refusalSentence(refusal(rule, "/engines/0/connection", "refused"));

      expect(sentence).toMatch(/^[A-Z][^]*\.$/);
      expect(sentence).not.toMatch(/\. [A-Z]/);
      expect(sentence).toContain("/engines/0/connection");
      if (rule === "unknown-key" || rule === "missing-key") expect(sentence).toContain('"refused"');
    }
  });

  test("names the top level for an empty pointer", () => {
    expect(refusalSentence(refusal("unknown-key", "", "bogus"))).toBe(
      'The manifest has the key "bogus" at the top level, which the provider contract does not define there.',
    );
  });

  test("quotes an unknown key as a JSON string, so a key with a line break stays on one line", () => {
    expect(refusalSentence(refusal("unknown-key", "", "a\nb"))).toBe(
      'The manifest has the key "a\\nb" at the top level, which the provider contract does not define there.',
    );
    expect(refusalSentence(refusal("missing-key", "/engines/0", 'say "hi"'))).toBe(
      'The manifest lacks the key "say \\"hi\\"" at /engines/0, which the provider contract requires there.',
    );
  });

  test("names the contract a manifest declares that the host does not serve", () => {
    expect(refusalSentence({ code: "PROVIDER_CONTRACT_UNSUPPORTED", contract: "0.2" })).toBe(
      "The manifest was built against provider contract 0.2, which this SDK does not serve.",
    );
  });
});

describe("errorsOf", () => {
  test("raises when a validation failed without reporting why, rather than answer no refusal", () => {
    const silent = Object.assign(() => false, { errors: null }) as unknown as Parameters<typeof errorsOf>[0];

    expect(() => errorsOf(silent)).toThrow("The manifest validator failed a value without reporting why.");
  });
});

describe("how ajv's errors become refusals", () => {
  const error = (keyword: string, instancePath: string, params: Record<string, unknown> = {}) => ({
    keyword,
    instancePath,
    schemaPath: `#/${keyword}`,
    params,
  });

  test("a keyword no rule maps is thrown by name rather than dropped", () => {
    expect(() => refusalsOf([error("multipleOf", "/x")])).toThrow('"multipleOf"');
  });

  test("nested failed variants at one pointer give one no-variant refusal and drop every error under it", () => {
    const refusals = refusalsOf([
      error("required", "/a", { missingProperty: "b" }),
      error("pattern", "/a/c"),
      error("oneOf", "/a"),
      error("oneOf", "/a"),
      error("oneOf", "/a/d"),
      error("type", "/ab"),
    ]);

    expect(refusals).toEqual([refusal("no-variant", "/a"), refusal("wrong-type", "/ab")]);
  });

  test("a repeated item is refused at the later of the two indices ajv names, in either order", () => {
    expect(refusalsOf([error("uniqueItems", "/a", { i: 0, j: 2 })])).toEqual([refusal("duplicate", "/a/2")]);
    expect(refusalsOf([error("uniqueItems", "/b", { i: 3, j: 1 })])).toEqual([refusal("duplicate", "/b/3")]);
  });
});

describe("an engine's sample", () => {
  const at = "/engines/0/sample";

  /** A sample of run-time bytes: its digest and size are computed here, never written as literals. */
  function sample(): Json {
    const bytes = randomBytes(64);
    return {
      name: "Sample store",
      fileName: "sample.db",
      asset: "sample/data.db",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      bytes: bytes.length,
    };
  }

  /** The minimal fixture's engine opening a local file by its database field, stating `change`d sample. */
  function sampled(change: (s: Json) => void = () => {}): Json {
    return manifest((m) => {
      m.engines[0].connection.opensLocalFile = true;
      const stated = sample();
      change(stated);
      m.engines[0].sample = stated;
    });
  }

  test("a sample states its name, file name, asset, digest and size, and an asset or a file name that leaves its directory is refused by member", () => {
    // No sample: the member is optional, and an engine with none has no such key.
    const plain = validator.validate(manifest());
    expect(plain.admitted).toBe(true);
    expect(plain.admitted && Object.hasOwn(plain.manifest.engines[0] ?? {}, "sample")).toBe(false);

    // All five stated: admitted by the whole manifest's validator and by the one engine's.
    const stated = sampled();
    expect(refusalsFor(stated)).toEqual([]);
    expect(validator.validateEngine(stated.engines[0]).admitted).toBe(true);

    // Each member is required, and no other is admitted.
    for (const member of ["name", "fileName", "asset", "sha256", "bytes"]) {
      expect(refusalsFor(sampled((s) => delete s[member]))).toEqual([refusal("missing-key", at, member)]);
    }
    expect(refusalsFor(sampled((s) => (s.roles = ["*"])))).toEqual([refusal("unknown-key", at, "roles")]);

    // The size is a whole, positive number of bytes up to 16 MiB; the digest is lower-case hex.
    expect(refusalsFor(sampled((s) => (s.bytes = 0)))).toEqual([refusal("out-of-range", `${at}/bytes`)]);
    expect(refusalsFor(sampled((s) => (s.bytes = 1.5)))).toEqual([refusal("wrong-type", `${at}/bytes`)]);
    expect(refusalsFor(sampled((s) => (s.bytes = 16 * 1024 * 1024 + 1)))).toEqual([
      refusal("out-of-range", `${at}/bytes`),
    ]);
    expect(refusalsFor(sampled((s) => (s.bytes = 16 * 1024 * 1024)))).toEqual([]);
    expect(refusalsFor(sampled((s) => (s.sha256 = s.sha256.toUpperCase())))).toEqual([
      refusal("pattern-mismatch", `${at}/sha256`),
    ]);

    // The listed name holds no bidi override and no line separator.
    for (const name of ["Sample \u202e store", "Sample\u2028store"]) {
      expect(refusalsFor(sampled((s) => (s.name = name)))).toEqual([refusal("pattern-mismatch", `${at}/name`)]);
    }
    expect(refusalsFor(sampled((s) => (s.name = "")))).toEqual([refusal("out-of-range", `${at}/name`)]);

    // An asset is a package-relative POSIX path with no dot segment, and a file name is one segment.
    const marker = `m${randomUUID().replaceAll("-", "")}`;
    const leaving = [
      "../x",
      "a/../b",
      "./a",
      "/a",
      "C:/a",
      "a\\b",
      "a//b",
      "a/",
      ".hidden",
      "",
      "a\u0000b",
      `../${marker}`,
    ];
    for (const value of leaving) {
      expect(refusalsFor(sampled((s) => (s.asset = value)))).toEqual([refusal("pattern-mismatch", `${at}/asset`)]);
      expect(refusalsFor(sampled((s) => (s.fileName = value)))).toEqual([
        refusal("pattern-mismatch", `${at}/fileName`),
      ]);
    }
    expect(refusalsFor(sampled((s) => (s.asset = "a".repeat(257))))).toEqual([refusal("out-of-range", `${at}/asset`)]);
    expect(refusalsFor(sampled((s) => (s.asset = "a".repeat(256))))).toEqual([]);
    for (const value of ["a/b", "a.", "a".repeat(65)]) {
      expect(refusalsFor(sampled((s) => (s.fileName = value)))).toEqual([
        refusal("pattern-mismatch", `${at}/fileName`),
      ]);
    }

    // No refusal carries the value it refuses.
    const refused = refusalsFor(
      sampled((s) => {
        s.asset = `../${marker}`;
        s.fileName = `${marker}/x`;
      }),
    );
    expect(refused).toHaveLength(2);
    for (const item of refused) {
      expect(JSON.stringify(item)).not.toContain(marker);
      expect(refusalSentence(item)).not.toContain(marker);
    }
  });

  test("a sample is declared only by an engine that opens a local file by its database field", () => {
    const local = sampled();
    expect(refusalsFor(local)).toEqual([]);

    const remote = sampled();
    remote.engines[0].connection.opensLocalFile = false;
    expect(refusalsFor(remote)).toEqual([refusal("sample-without-local-file", at)]);
    expect(validator.validateEngine(remote.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("sample-without-local-file", "/sample")],
    });

    const unnamed = sampled();
    unnamed.engines[0].connection.fields = ["host", "port", "user", "password"];
    expect(refusalsFor(unnamed)).toEqual([refusal("sample-without-local-file", at)]);

    expect(refusalSentence(refusal("sample-without-local-file", at))).toBe(
      "The sample at /engines/0/sample is stated for an engine that does not open a local file by its database field, which is where Studio lists the sample's copy.",
    );
  });
});

describe("an engine's container discovery", () => {
  const at = "/engines/0/discovery";

  /** A discovery of two variants: one recognised by its images, one by an env key on an image CapRover built. */
  function discovery(): Json {
    return {
      variants: [
        { label: "ExampleDB", images: ["exampledb", "example/exampledb-server"], envMatch: "EXAMPLE_PASSWORD" },
        { label: "ExampleDB Lite", images: ["example/lite"] },
      ],
      envKeys: ["EXAMPLE_USER", "EXAMPLE_PASSWORD"],
      connection: "discoveredConnection",
    };
  }

  /** The minimal fixture whose engine states `change`d discovery. */
  function discovering(change: (d: Json) => void = () => {}, edit: (m: Json) => void = () => {}): Json {
    return manifest((m) => {
      const stated = discovery();
      change(stated);
      m.engines[0].discovery = stated;
      edit(m);
    });
  }

  /** The fixture with a second engine, `otherdb`, its compatibility entry and `stated` discovery. */
  function withOther(m: Json, stated: Json): void {
    m.engines.push({ ...structuredClone(m.engines[0]), id: "otherdb", discovery: stated });
    m.compatibility.push({ ...structuredClone(m.compatibility[0]), engine: "otherdb" });
  }

  test("a discovery states its variants, the env keys Studio hands its function and the function's name, each member required, and a variant its label", () => {
    // No discovery: the member is optional, and an engine with none has no such key.
    const plain = validator.validate(manifest());
    expect(plain.admitted).toBe(true);
    expect(plain.admitted && Object.hasOwn(plain.manifest.engines[0] ?? {}, "discovery")).toBe(false);

    // Stated: admitted by the whole manifest's validator and by the one engine's.
    const stated = discovering();
    expect(refusalsFor(stated)).toEqual([]);
    expect(validator.validateEngine(stated.engines[0]).admitted).toBe(true);

    for (const member of ["variants", "envKeys", "connection"]) {
      expect(refusalsFor(discovering((d) => delete d[member]))).toEqual([refusal("missing-key", at, member)]);
    }
    expect(refusalsFor(discovering((d) => delete d.variants[0].label))).toEqual([
      refusal("missing-key", `${at}/variants/0`, "label"),
    ]);
    expect(refusalsFor(discovering((d) => (d.port = 5432)))).toEqual([refusal("unknown-key", at, "port")]);
    expect(refusalsFor(discovering((d) => (d.variants[0].port = 5432)))).toEqual([
      refusal("unknown-key", `${at}/variants/0`, "port"),
    ]);

    // One to 16 variants, one to 16 env keys, no key twice, 1 to 32 images.
    expect(refusalsFor(discovering((d) => (d.variants = [])))).toEqual([refusal("too-few", `${at}/variants`)]);
    expect(
      refusalsFor(
        discovering(
          (d) =>
            (d.variants = Array.from({ length: 17 }, (_, index) => ({
              label: `V${index}`,
              images: [`example/v${index}`],
            }))),
        ),
      ),
    ).toEqual([refusal("too-many", `${at}/variants`)]);
    expect(refusalsFor(discovering((d) => (d.envKeys = [])))).toEqual([refusal("too-few", `${at}/envKeys`)]);
    expect(
      refusalsFor(discovering((d) => d.envKeys.push(...Array.from({ length: 15 }, (_, index) => `EXAMPLE_${index}`)))),
    ).toEqual([refusal("too-many", `${at}/envKeys`)]);
    expect(refusalsFor(discovering((d) => d.envKeys.push("EXAMPLE_USER")))).toEqual([
      refusal("duplicate", `${at}/envKeys/2`),
    ]);
    expect(
      refusalsFor(discovering((d) => (d.variants[1].images = Array.from({ length: 33 }, (_, i) => `example/i${i}`)))),
    ).toEqual([refusal("too-many", `${at}/variants/1/images`)]);

    // The function's name is a function name; a label is one line of 1 to 64 code units.
    expect(refusalsFor(discovering((d) => (d.connection = "Discovered")))).toEqual([
      refusal("pattern-mismatch", `${at}/connection`),
    ]);
    expect(refusalsFor(discovering((d) => (d.variants[0].label = "")))).toEqual([
      refusal("out-of-range", `${at}/variants/0/label`),
    ]);
    expect(refusalsFor(discovering((d) => (d.variants[0].label = "x".repeat(65))))).toEqual([
      refusal("out-of-range", `${at}/variants/0/label`),
    ]);
    for (const label of ["Example\u202eDB", "Example\u2028DB", "Example\nDB"]) {
      expect(refusalsFor(discovering((d) => (d.variants[0].label = label)))).toEqual([
        refusal("pattern-mismatch", `${at}/variants/0/label`),
      ]);
    }

    // An env key is an environment variable name, in any case, as CapRover templates write them.
    for (const key of ["DFLY_requirepass", "_KEY", "K".repeat(128)]) {
      expect(refusalsFor(discovering((d) => d.envKeys.push(key)))).toEqual([]);
    }
    for (const key of ["1KEY", "EXAMPLE-PASSWORD", "", "K".repeat(129), "KEY\u202e"]) {
      expect(refusalsFor(discovering((d) => d.envKeys.push(key)))).toEqual([
        refusal("pattern-mismatch", `${at}/envKeys/2`),
      ]);
    }
    expect(refusalsFor(discovering((d) => (d.variants[0].envMatch = "example-password")))).toEqual([
      refusal("pattern-mismatch", `${at}/variants/0/envMatch`),
    ]);
  });

  test("a variant that leaves out its images or its env match is admitted, and one stating its default is refused as default-stated", () => {
    // The first variant states both, so either left out leaves the other to recognise it.
    expect(refusalsFor(discovering((d) => delete d.variants[0].images))).toEqual([]);
    expect(refusalsFor(discovering((d) => delete d.variants[0].envMatch))).toEqual([]);
    expect(refusalsFor(discovering((d) => (d.variants[0].images = [])))).toEqual([
      refusal("default-stated", `${at}/variants/0/images`),
    ]);
    expect(refusalsFor(discovering((d) => (d.variants[0].envMatch = null)))).toEqual([
      refusal("default-stated", `${at}/variants/0/envMatch`),
    ]);
  });

  test("a discovery that leaves out its command password flag is admitted, one stating a flag is held to its form, and one stating its default is refused as default-stated", () => {
    const authFromFlag = "--auth-from";
    expect(refusalsFor(discovering((d) => (d.commandPasswordFlag = authFromFlag)))).toEqual([]);
    for (const flag of ["-a", "--", "--Auth", "--1auth", `--a${"b".repeat(63)}`, "--auth from", "--auth\u202e"]) {
      expect({ flag, refusals: refusalsFor(discovering((d) => (d.commandPasswordFlag = flag))) }).toEqual({
        flag,
        refusals: [refusal("pattern-mismatch", `${at}/commandPasswordFlag`)],
      });
    }
    expect(refusalsFor(discovering((d) => (d.commandPasswordFlag = null)))).toEqual([
      refusal("default-stated", `${at}/commandPasswordFlag`),
    ]);
  });

  test("an image is a repository path as discovery parses it: no tag, digest or registry host, and no library namespace", () => {
    const image = (value: string) => discovering((d) => (d.variants[1].images = [value]));
    for (const value of ["redis", "my.image", "eqalpha/keydb", "a/b/c", "timescale/timescaledb-ha", "a__b/c_d.e"]) {
      expect({ value, refusals: refusalsFor(image(value)) }).toEqual({ value, refusals: [] });
    }
    for (const value of [
      "postgres:16",
      "postgres@sha256:abc",
      "docker.io/postgres",
      "ghcr.io/acme/db",
      "localhost/db",
      "registry:5000/db",
      "library/postgres",
      "Postgres",
      "a//b",
      "/a",
      "a/",
      "-a",
      "",
    ]) {
      expect({ value, refusals: refusalsFor(image(value)) }).toEqual({
        value,
        refusals: [refusal("pattern-mismatch", `${at}/variants/1/images/0`)],
      });
    }
    expect(refusalsFor(image(`a/${"b".repeat(254)}`))).toEqual([refusal("out-of-range", `${at}/variants/1/images/0`)]);
  });

  test("a discovery is stated only beside a default port, and every variant is recognised by an image or a declared env key", () => {
    // A manifest that states discovery and leaves its defaults out (#3253).
    const portless = discovering(
      () => {},
      (m) => delete m.engines[0].connection.defaults,
    );
    expect(refusalsFor(portless)).toEqual([refusal("discovery-without-default-port", at)]);
    expect(validator.validateEngine(portless.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("discovery-without-default-port", "/discovery")],
    });

    expect(refusalsFor(discovering((d) => (d.variants[0].envMatch = "EXAMPLE_TOKEN")))).toEqual([
      refusal("discovery-env-match-undeclared", `${at}/variants/0/envMatch`),
    ]);
    expect(refusalsFor(discovering((d) => delete d.variants[1].images))).toEqual([
      refusal("discovery-variant-unmatched", `${at}/variants/1`),
    ]);
    // A variant with no image is recognised by its env key alone, on an image CapRover built.
    expect(refusalsFor(discovering((d) => delete d.variants[0].images))).toEqual([]);
    expect(refusalsFor(discovering((d) => (d.variants[1].label = "ExampleDB")))).toEqual([
      refusal("discovery-label-duplicate", `${at}/variants/1/label`),
    ]);
    expect(validator.validateEngine(discovering((d) => (d.variants[1].label = "ExampleDB")).engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("discovery-label-duplicate", "/discovery/variants/1/label")],
    });
  });

  test("an image or an env match is stated once in a manifest, across its engines, and the repeat is refused", () => {
    // Within one engine: an image twice in one variant, or in two, and one env match on two variants.
    expect(refusalsFor(discovering((d) => d.variants[0].images.push("exampledb")))).toEqual([
      refusal("discovery-image-duplicate", `${at}/variants/0/images/2`),
    ]);
    const twice = discovering((d) => d.variants[1].images.push("example/exampledb-server"));
    expect(refusalsFor(twice)).toEqual([refusal("discovery-image-duplicate", `${at}/variants/1/images/1`)]);
    expect(validator.validateEngine(twice.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("discovery-image-duplicate", "/discovery/variants/1/images/1")],
    });
    expect(refusalsFor(discovering((d) => (d.variants[1].envMatch = "EXAMPLE_PASSWORD")))).toEqual([
      refusal("discovery-env-match-duplicate", `${at}/variants/1/envMatch`),
    ]);

    // Across engines: the later engine's repeat is refused, and a distinct one is admitted.
    const other = (change: (d: Json) => void) =>
      manifest((m) => {
        m.engines[0].discovery = discovery();
        const stated = discovery();
        stated.variants = [{ label: "Other", images: ["otherdb"], envMatch: "OTHER_PASSWORD" }];
        stated.envKeys = ["OTHER_PASSWORD", "EXAMPLE_PASSWORD"];
        change(stated);
        withOther(m, stated);
      });
    expect(refusalsFor(other(() => {}))).toEqual([]);
    expect(refusalsFor(other((d) => d.variants[0].images.push("example/lite")))).toEqual([
      refusal("discovery-image-duplicate", "/engines/1/discovery/variants/0/images/1"),
    ]);
    // Another engine may read a key the first matches on; it may not match on it.
    expect(refusalsFor(other((d) => (d.variants[0].envMatch = "EXAMPLE_PASSWORD")))).toEqual([
      refusal("discovery-env-match-duplicate", "/engines/1/discovery/variants/0/envMatch"),
    ]);
  });

  test("each discovery refusal has its sentence, which carries no value", () => {
    const marker = `M${randomUUID().replaceAll("-", "")}`;
    const refused = refusalsFor(
      discovering((d) => {
        d.envKeys.push(marker);
        d.variants[0].envMatch = `${marker}_X`;
        d.variants[0].images.push("exampledb");
      }),
    );
    expect(refused).toEqual([
      refusal("discovery-env-match-undeclared", `${at}/variants/0/envMatch`),
      refusal("discovery-image-duplicate", `${at}/variants/0/images/2`),
    ]);
    for (const item of refused) {
      expect(JSON.stringify(item)).not.toContain(marker);
      expect(refusalSentence(item)).not.toContain(marker);
    }
    expect(
      [
        "discovery-without-default-port",
        "discovery-image-duplicate",
        "discovery-env-match-undeclared",
        "discovery-env-match-duplicate",
        "discovery-label-duplicate",
        "discovery-variant-unmatched",
      ].map((rule) => refusalSentence(refusal(rule as SchemaRefusalRule, "/engines/0/discovery"))),
    ).toEqual([
      "The container discovery at /engines/0/discovery is stated for an engine whose connection states no default port, which is the port Studio connects a discovered container on.",
      "The image at /engines/0/discovery repeats an image an earlier variant of the manifest lists, so one container would be recognised twice.",
      "The env match at /engines/0/discovery names no key of its discovery's envKeys, so its function would never be handed the key that recognised the container.",
      "The env match at /engines/0/discovery repeats a key an earlier variant of the manifest matches on, so one container would be recognised twice.",
      "The variant label at /engines/0/discovery repeats the label of an earlier variant of the engine.",
      "The variant at /engines/0/discovery lists no image and states no env match, so no container is ever recognised as it.",
    ]);
  });
});

describe("an engine's resource discovery", () => {
  const at = "/engines/0/resourceDiscovery";

  /**
   * A resource discovery of one planted kind that states every optional member the validator admits together, each at a
   * value other than its none: every one but `users.defaultUser`, which is refused beside a field of the resource and is
   * stated in the kind `defaultUserKind` makes.
   */
  function resourceDiscovery(): Json {
    return {
      connection: "resourceConnection",
      kinds: [
        {
          slug: "widget",
          label: "Acme Widget Operator",
          group: "widgets.acme.example",
          version: "v1",
          kind: "Widget",
          plural: "widgets",
          service: { name: "{name}-svc", nameField: "service" },
          secret: {
            type: "example.test/basic",
            name: "{name}-{db}-{user}",
            kept: ["username", "secret", "dbname"],
            others: ["uri"],
            ownerLabel: "acme.example/widget",
            nameNormalized: true,
            supplied: { field: "supplied", required: ["username", "secret"] },
          },
          fields: [
            { id: "tls", at: "/spec/tls/enabled", as: "boolean" },
            { id: "service", at: "/spec/serviceName", as: "serviceName" },
            { id: "supplied", at: "/spec/bootstrap/secret/name", as: "reference" },
          ],
          users: {
            at: "/spec/users",
            name: "label",
            fields: [
              { id: "db", at: "/db", as: "word63", absent: "main" },
              { id: "secret", at: "/secretName", as: "objectName" },
              { id: "roles", at: "/roles", as: "word63", each: "/db" },
            ],
            secretNameField: "secret",
            secretNamespaceAt: "/secretNamespace",
            databasesAt: "/databases",
          },
          tlsField: "tls",
          reserves: ["/spec/certificates/serverSecret", "/spec/roles/*/secret/name"],
          reservedSuffixes: ["-ca"],
          reservedNames: ["acme-root-ca"],
        },
      ],
      refusals: [{ id: "user", sentence: "the credential Secret {secret} holds a user other than {user}" }],
    };
  }

  /** The minimal fixture whose engine states the `change`d resource discovery, the manifest then `edit`ed. */
  function resourceDiscovering(change: (d: Json) => void = () => {}, edit: (m: Json) => void = () => {}): Json {
    return manifest((m) => {
      const stated = resourceDiscovery();
      change(stated);
      m.engines[0].resourceDiscovery = stated;
      edit(m);
    });
  }

  /** Makes the kind of `d` one with a default user: it reads no field of the resource, so nothing refers to one. */
  function defaultUserKind(d: Json): void {
    const kind = d.kinds[0];
    delete kind.fields;
    delete kind.tlsField;
    delete kind.service.nameField;
    delete kind.secret.supplied;
    kind.users.defaultUser = true;
  }

  /** Adds a second kind to `d`, its own slug, label and resource, then `change`d. */
  function secondKind(d: Json, change: (kind: Json) => void = () => {}): void {
    const kind = structuredClone(d.kinds[0]);
    kind.slug = "gadget";
    kind.label = "Acme Gadget Operator";
    kind.plural = "gadgets";
    change(kind);
    d.kinds.push(kind);
  }

  test("a resource discovery stating every optional member is admitted, and an engine with none has no such key", () => {
    const plain = validator.validate(manifest());
    expect(plain.admitted && Object.hasOwn(plain.manifest.engines[0] ?? {}, "resourceDiscovery")).toBe(false);
    expect(refusalsFor(resourceDiscovering())).toEqual([]);
    expect(validator.validateEngine(resourceDiscovering().engines[0]).admitted).toBe(true);
    expect(refusalsFor(resourceDiscovering(defaultUserKind))).toEqual([]);
  });

  // Each optional member is left out where the engine has none (#3256): absence is the member's only spelling of none,
  // and its default stated is refused as default-stated.
  test.each<[string, (d: Json) => void, (d: Json) => void]>([
    ["refusals", (d) => delete d.refusals, (d) => (d.refusals = [])],
    ["kinds/0/reserves", (d) => delete d.kinds[0].reserves, (d) => (d.kinds[0].reserves = [])],
    [
      "kinds/0/secret/nameNormalized",
      (d) => delete d.kinds[0].secret.nameNormalized,
      (d) => (d.kinds[0].secret.nameNormalized = false),
    ],
    [
      "kinds/0/users/defaultUser",
      (d) => {
        defaultUserKind(d);
        delete d.kinds[0].users.defaultUser;
      },
      (d) => {
        defaultUserKind(d);
        d.kinds[0].users.defaultUser = false;
      },
    ],
    [
      "kinds/0/secret/ownerLabel",
      (d) => delete d.kinds[0].secret.ownerLabel,
      (d) => (d.kinds[0].secret.ownerLabel = null),
    ],
    [
      "kinds/0/users/fields/0/absent",
      // A user field without an absent text is no slot of the Secret's name template.
      (d) => {
        delete d.kinds[0].users.fields[0].absent;
        d.kinds[0].secret.name = "{name}-{user}";
      },
      (d) => (d.kinds[0].users.fields[0].absent = null),
    ],
    ["kinds/0/fields/0/each", (d) => delete d.kinds[0].fields[0].each, (d) => (d.kinds[0].fields[0].each = null)],
  ])(
    "a manifest that leaves out %s is admitted, and one stating its default is refused as default-stated",
    (pointer, leaveOut, stateNone) => {
      expect(refusalsFor(resourceDiscovering(leaveOut))).toEqual([]);
      expect(refusalsFor(resourceDiscovering(stateNone))).toEqual([refusal("default-stated", `${at}/${pointer}`)]);
    },
  );

  test("a resource discovery is stated only beside a default port, the port Studio connects a resource on", () => {
    // A manifest that states a resource discovery and leaves its defaults out (#3253).
    const portless = resourceDiscovering(
      () => {},
      (m) => delete m.engines[0].connection.defaults,
    );
    expect(refusalsFor(portless)).toEqual([refusal("resource-discovery-without-default-port", at)]);
    expect(validator.validateEngine(portless.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("resource-discovery-without-default-port", "/resourceDiscovery")],
    });
  });

  // One row per rule the schema cannot state: each manifest breaks only that rule and is refused at its pointer.
  const suppliedField = "supplied";
  test.each<[SchemaRefusalRule, string, (d: Json) => void, string]>([
    [
      "resource-kind-slug-duplicate",
      "a slug two kinds state",
      (d) => secondKind(d, (k) => (k.slug = "widget")),
      "kinds/1/slug",
    ],
    [
      "resource-kind-resource-duplicate",
      "a group and plural two kinds state",
      (d) => secondKind(d, (k) => (k.plural = "widgets")),
      "kinds/1",
    ],
    [
      "resource-kind-label-duplicate",
      "a label two kinds of the engine state",
      (d) => secondKind(d, (k) => (k.label = "Acme Widget Operator")),
      "kinds/1/label",
    ],
    [
      "resource-field-id-duplicate",
      "an id a field and a user field state",
      (d) => d.kinds[0].fields.push({ id: "db", at: "/spec/db", as: "word63" }),
      "kinds/0/users/fields/0/id",
    ],
    [
      "resource-field-id-duplicate",
      "an id two fields of the resource state",
      (d) => d.kinds[0].fields.push({ id: "tls", at: "/spec/tlsMode", as: "boolean" }),
      "kinds/0/fields/3/id",
    ],
    [
      "resource-field-id-slot",
      "a user field whose id is the {name} slot, stating an absent text",
      (d) => d.kinds[0].users.fields.push({ id: "name", at: "/name", as: "word63", absent: "main" }),
      "kinds/0/users/fields/3/id",
    ],
    [
      "resource-field-id-slot",
      "a user field whose id is the {user} slot, stating no absent text",
      (d) => d.kinds[0].users.fields.push({ id: "user", at: "/user", as: "word63" }),
      "kinds/0/users/fields/3/id",
    ],
    [
      "resource-field-reference-unknown",
      "a TLS field that names no field",
      (d) => (d.kinds[0].tlsField = "missing"),
      "kinds/0/tlsField",
    ],
    [
      "resource-field-reference-unknown",
      "a TLS field that names a field of another class",
      (d) => (d.kinds[0].tlsField = "service"),
      "kinds/0/tlsField",
    ],
    [
      "resource-field-reference-unknown",
      "a TLS field that names a list field",
      (d) => {
        d.kinds[0].fields.push({ id: "flags", at: "/spec/flags", as: "boolean", each: "/on" });
        d.kinds[0].tlsField = "flags";
      },
      "kinds/0/tlsField",
    ],
    [
      "resource-field-reference-unknown",
      "a Service name field that names a field of another class",
      (d) => (d.kinds[0].service.nameField = "tls"),
      "kinds/0/service/nameField",
    ],
    [
      "resource-field-reference-unknown",
      "a supplied Secret's field that names a user field",
      (d) => (d.kinds[0].secret.supplied.field = "secret"),
      "kinds/0/secret/supplied/field",
    ],
    [
      "resource-field-reference-unknown",
      "a user's Secret name field that names a field of the resource",
      (d) => (d.kinds[0].users.secretNameField = suppliedField),
      "kinds/0/users/secretNameField",
    ],
    [
      "resource-field-absent-misplaced",
      "an absent text on a list field",
      (d) => (d.kinds[0].users.fields[2].absent = "none"),
      "kinds/0/users/fields/2/absent",
    ],
    [
      "resource-field-absent-misplaced",
      "an absent text on a boolean field",
      (d) => d.kinds[0].users.fields.push({ id: "admin", at: "/admin", as: "boolean", absent: "no" }),
      "kinds/0/users/fields/3/absent",
    ],
    [
      "resource-field-absent-misplaced",
      "an absent text on a field of the resource",
      (d) => (d.kinds[0].fields[1].absent = "primary"),
      "kinds/0/fields/1/absent",
    ],
    [
      "resource-template-slot-unknown",
      "a Service name with a slot other than {name}",
      (d) => (d.kinds[0].service.name = "{name}-{user}"),
      "kinds/0/service/name",
    ],
    [
      "resource-template-slot-unknown",
      "a Secret name with a slot no field states",
      (d) => (d.kinds[0].secret.name = "{name}-{other}"),
      "kinds/0/secret/name",
    ],
    [
      "resource-template-slot-unknown",
      "a Secret name with a user field that states no absent text",
      (d) => (d.kinds[0].secret.name = "{name}-{secret}"),
      "kinds/0/secret/name",
    ],
    [
      "resource-template-slot-unknown",
      "a Secret name with a field of the resource",
      (d) => (d.kinds[0].secret.name = "{name}-{tls}"),
      "kinds/0/secret/name",
    ],
    [
      "resource-template-slot-unknown",
      "a Secret name with {user} in a kind without users",
      (d) => {
        delete d.kinds[0].users;
        d.kinds[0].secret.name = "{name}-{user}";
      },
      "kinds/0/secret/name",
    ],
    [
      "resource-secret-key-repeated",
      "a key both kept and among the others",
      (d) => d.kinds[0].secret.others.push("dbname"),
      "kinds/0/secret/others/1",
    ],
    [
      "resource-supplied-key-unkept",
      "a supplied Secret's required key that is not kept",
      (d) => d.kinds[0].secret.supplied.required.push("uri"),
      "kinds/0/secret/supplied/required/2",
    ],
    [
      "resource-supplied-secret-untyped",
      "a supplied Secret beside the generic Secret type",
      (d) => (d.kinds[0].secret.type = "Opaque"),
      "kinds/0/secret/supplied",
    ],
    [
      "resource-default-user-beside-fields",
      "a default user in a kind that reads a field of the resource",
      (d) => (d.kinds[0].users.defaultUser = true),
      "kinds/0/users/defaultUser",
    ],
    [
      "resource-refusal-id-duplicate",
      "a refusal id stated twice",
      (d) => d.refusals.push({ id: "user", sentence: "the user {user} is refused" }),
      "refusals/1/id",
    ],
    [
      "resource-refusal-slot-unknown",
      "a refusal sentence with a slot outside its set",
      (d) => (d.refusals[0].sentence = "the credential Secret {secret} holds the key {key}"),
      "refusals/0/sentence",
    ],
    [
      "resource-pointer-outside-spec",
      "a field of the resource outside its spec",
      (d) => (d.kinds[0].fields[0].at = "/status/tls"),
      "kinds/0/fields/0/at",
    ],
    [
      "resource-pointer-outside-spec",
      "a field of the resource under a member whose name only begins with spec",
      (d) => (d.kinds[0].fields[0].at = "/specification/tls"),
      "kinds/0/fields/0/at",
    ],
    [
      "resource-pointer-outside-spec",
      "a field of the resource in its user list",
      (d) => (d.kinds[0].fields[0].at = "/spec/users/tls"),
      "kinds/0/fields/0/at",
    ],
    [
      "resource-pointer-outside-spec",
      "a user list outside the spec",
      (d) => (d.kinds[0].users.at = "/users"),
      "kinds/0/users/at",
    ],
    [
      "resource-pointer-outside-spec",
      "a reserve path outside the spec",
      (d) => (d.kinds[0].reserves[0] = "/metadata/annotations/secret"),
      "kinds/0/reserves/0",
    ],
  ])("%s: %s is refused at its pointer", (rule, _title, change, pointer) => {
    expect(refusalsFor(resourceDiscovering(change))).toEqual([refusal(rule, `${at}/${pointer}`)]);
    expect(validator.validateEngine(resourceDiscovering(change).engines[0])).toEqual({
      admitted: false,
      refusals: [refusal(rule, `/resourceDiscovery/${pointer}`)],
    });
  });

  test("a kind's slug, and its group and plural pair, are stated once in a manifest, across its engines", () => {
    const other = (change: (kind: Json) => void) =>
      manifest((m) => {
        m.engines[0].resourceDiscovery = resourceDiscovery();
        const stated = resourceDiscovery();
        stated.kinds[0].slug = "gadget";
        stated.kinds[0].plural = "gadgets";
        change(stated.kinds[0]);
        m.engines.push({ ...structuredClone(m.engines[0]), id: "otherdb", resourceDiscovery: stated });
        m.compatibility.push({ ...structuredClone(m.compatibility[0]), engine: "otherdb" });
      });
    // A label is the engine's own, so another engine may repeat it.
    expect(refusalsFor(other(() => {}))).toEqual([]);
    expect(refusalsFor(other((k) => (k.slug = "widget")))).toEqual([
      refusal("resource-kind-slug-duplicate", "/engines/1/resourceDiscovery/kinds/0/slug"),
    ]);
    expect(refusalsFor(other((k) => (k.plural = "widgets")))).toEqual([
      refusal("resource-kind-resource-duplicate", "/engines/1/resourceDiscovery/kinds/0"),
    ]);
    // The same plural in another group is another resource.
    expect(
      refusalsFor(
        other((k) => {
          k.plural = "widgets";
          k.group = "widgets.other.example";
        }),
      ),
    ).toEqual([]);
  });

  test("each resource discovery refusal has its sentence, which carries no value", () => {
    const marker = `m${randomUUID().replaceAll("-", "")}`;
    const refused = refusalsFor(
      resourceDiscovering((d) => {
        d.kinds[0].secret.name = `{name}-{${marker.slice(0, 20)}}`;
        d.kinds[0].secret.others.push(marker);
        d.kinds[0].secret.kept.push(marker);
      }),
    );
    expect(refused).toEqual([
      refusal("resource-template-slot-unknown", `${at}/kinds/0/secret/name`),
      refusal("resource-secret-key-repeated", `${at}/kinds/0/secret/others/1`),
    ]);
    for (const item of refused) {
      expect(JSON.stringify(item)).not.toContain(marker.slice(0, 20));
      expect(refusalSentence(item)).not.toContain(marker.slice(0, 20));
    }
    const rules: readonly SchemaRefusalRule[] = [
      "resource-discovery-without-default-port",
      "resource-kind-slug-duplicate",
      "resource-kind-resource-duplicate",
      "resource-kind-label-duplicate",
      "resource-field-id-duplicate",
      "resource-field-id-slot",
      "resource-field-reference-unknown",
      "resource-field-absent-misplaced",
      "resource-template-slot-unknown",
      "resource-secret-key-repeated",
      "resource-supplied-key-unkept",
      "resource-supplied-secret-untyped",
      "resource-default-user-beside-fields",
      "resource-refusal-id-duplicate",
      "resource-refusal-slot-unknown",
      "resource-pointer-outside-spec",
    ];
    expect(rules.map((rule) => refusalSentence(refusal(rule, "/engines/0/resourceDiscovery")))).toEqual([
      "The resource discovery at /engines/0/resourceDiscovery is stated for an engine whose connection states no default port, which is the port Studio connects a discovered resource on where its function answers none.",
      "The resource kind slug at /engines/0/resourceDiscovery repeats the slug of an earlier kind of the manifest, so the deployment's kind list would name two kinds by it.",
      "The resource kind at /engines/0/resourceDiscovery states the API group and plural of an earlier kind of the manifest, so one resource would be listed as two kinds.",
      "The resource kind label at /engines/0/resourceDiscovery repeats the label of an earlier kind of the engine.",
      "The field id at /engines/0/resourceDiscovery repeats the id of an earlier field of its kind or of its kind's users.",
      "The user field id at /engines/0/resourceDiscovery is name or user, the slots a Secret name template fills from the resource's and the user's names, so a template could not tell the field from the name.",
      "The field reference at /engines/0/resourceDiscovery names no field of the level and class its member reads, or names a list field.",
      "The absent text at /engines/0/resourceDiscovery is stated on a list field, a boolean field or a field of the resource, and only a user field of one text value is read in its place.",
      "The name template at /engines/0/resourceDiscovery holds a slot outside its set: {name} in a Service name, and in a Secret name also {user} where the kind has users and the id of a user field that states an absent text.",
      "The Secret key at /engines/0/resourceDiscovery among the others is also kept, so a key would be both exported and never kept.",
      "The required key at /engines/0/resourceDiscovery of a supplied Secret is not kept, and only kept keys are exported.",
      "The supplied Secret at /engines/0/resourceDiscovery is stated for a kind whose Secret type is Opaque, so a generic Secret tied to nothing would be kept.",
      "The default user at /engines/0/resourceDiscovery is stated for a kind that reads a field of the resource, so the row named after a resource without users would keep a spec with no user list, which Studio's export reader refuses.",
      "The refusal id at /engines/0/resourceDiscovery repeats the id of an earlier refusal of the engine.",
      "The refusal sentence at /engines/0/resourceDiscovery holds a slot other than {secret}, {user}, {service}, {name} and {namespace}.",
      "The path at /engines/0/resourceDiscovery does not lead into the resource's spec, or leads into its user list from a field of the resource itself.",
    ]);
  });
});

describe("declared composite literals and column statements", () => {
  const EXPORT = `${SQL_WRITING}/export`;
  const COMPOSITES = `${EXPORT}/compositeLiterals`;

  /** The three measured composite spellings: containers by call name, a list by suffix, and keyword containers. */
  const callForms = (): Json => ({
    array: { declared: "call", name: "Array", open: "[", close: "]" },
    map: { spelled: "interleaved", name: "Map", cell: "record", open: "map(", close: ")" },
    row: { spelled: "positional", name: "Tuple", open: "tuple(", close: ")" },
    numberType: typePattern("^(U?Int\\d+|Float\\d+|BFloat16|Decimal\\d*(\\(.*\\))?)$"),
  });
  const suffixForms = (): Json => ({
    array: { declared: "suffix", open: "[", close: "]" },
    map: { spelled: "pairs", name: "MAP", cell: "entries", separator: ": ", open: "MAP {", close: "}" },
    row: { spelled: "named", name: "STRUCT", separator: ": ", open: "{", close: "}" },
    numberType: typePattern("^(tinyint|smallint|integer|bigint|double|decimal(\\(.*\\))?)$", "i"),
  });
  const keywordForms = (): Json => ({
    array: { declared: "call", name: "array", open: "ARRAY[", close: "]" },
    map: { spelled: "arrays", name: "map", cell: "record", open: "MAP(", close: ")" },
    row: { spelled: "positional", name: "row", open: "ROW(", close: ")" },
    numberType: typePattern("^(tinyint|smallint|integer|int|bigint|double)$", "i"),
  });

  /** The minimal fixture whose one engine states `forms` as its composite literals. */
  const composing = (forms: Json): Json => manifest((m) => (sqlWritingOf(m).export.compositeLiterals = forms));

  test("a composite literal form states each container's text, and one that holds a quote or a line break is refused", () => {
    for (const forms of [callForms(), suffixForms(), keywordForms()]) {
      const admitted = composing(forms);
      expect(refusalsFor(admitted)).toEqual([]);
      expect(validator.validateEngine(admitted.engines[0]).admitted).toBe(true);
    }
    const onlyArray = callForms();
    onlyArray.map = null;
    onlyArray.row = null;
    expect(refusalsFor(composing(onlyArray))).toEqual([]);

    // A text that could end a literal, end a statement or the line, or open a comment is no form of a container, and so
    // no form of the SQL writing (#3253): one no-variant refusal at the segment.
    const bent = (bend: (forms: Json) => void): Json => {
      const forms = callForms();
      bend(forms);
      return composing(forms);
    };
    expect(refusalsFor(bent((f) => (f.array.open = "['")))).toEqual([refusal("no-variant", SQL_WRITING)]);
    expect(refusalsFor(bent((f) => (f.map.close = ")\n")))).toEqual([refusal("no-variant", SQL_WRITING)]);
    for (const text of ['"', "`", "\\", ";", "#", "$", "--", "/*", "*/", "\u2028"]) {
      expect([text, refusalsFor(bent((f) => (f.row.open = `tuple(${text}`)))]).toEqual([
        text,
        [refusal("no-variant", SQL_WRITING)],
      ]);
    }
    for (const text of ["", "a".repeat(17)]) {
      expect(refusalsFor(bent((f) => (f.row.close = text)))).toEqual([refusal("no-variant", SQL_WRITING)]);
    }
    const suffix = suffixForms();
    suffix.map.separator = " -- ";
    expect(refusalsFor(composing(suffix))).toEqual([refusal("no-variant", SQL_WRITING)]);
    expect(refusalsFor(bent((f) => (f.map.name = "Map Of")))).toEqual([refusal("no-variant", SQL_WRITING)]);
    expect(refusalsFor(bent((f) => (f.map.cell = "pairs")))).toEqual([refusal("no-variant", SQL_WRITING)]);
    expect(refusalsFor(bent((f) => delete f.numberType))).toEqual([refusal("no-variant", SQL_WRITING)]);

    // The rules the schema cannot state.
    // A typed literal of the package's own stands beside the forms: Studio asks it first, then the forms.
    const typed = composing(callForms());
    sqlWritingOf(typed).export.typedLiteral = "typedLiteral";
    expect(refusalsFor(typed)).toEqual([]);
    const empty = bent((f) => Object.assign(f, { array: null, map: null, row: null }));
    expect(refusalsFor(empty)).toEqual([refusal("composite-literals-empty", COMPOSITES)]);
    expect(refusalsFor(bent((f) => (f.row.name = "map")))).toEqual([
      refusal("composite-name-duplicate", `${COMPOSITES}/row/name`),
    ]);
    const unlisted = keywordForms();
    unlisted.array = null;
    expect(refusalsFor(composing(unlisted))).toEqual([
      refusal("composite-map-arrays-without-array", `${COMPOSITES}/map/spelled`),
    ]);
    expect(refusalsFor(bent((f) => (f.numberType = typePattern("^(Int$"))))).toEqual([
      refusal("pattern-invalid", `${COMPOSITES}/numberType/source`),
    ]);
    const declaration = composing(callForms()).engines[0];
    writingFactsOf(declaration).export.typedLiteral = "typedLiteral";
    expect(validator.validateEngine(declaration).admitted).toBe(true);
  });

  /** A column change restated in one statement that removes a dropped default of a removable kind. */
  const restating = (otherKind = "-- Acme: Cannot remove the {kind} property of column {name}."): Json => ({
    restate: {
      words: "MODIFY COLUMN",
      nullability: "inType",
      removeDroppedDefault: {
        words: "REMOVE",
        kinds: ["DEFAULT", "MATERIALIZED", "ALIAS"],
        otherKind: declined(otherKind),
      },
    },
  });
  const OWN_CLAUSE = { ownClauseDefaultKinds: ["MATERIALIZED", "ALIAS", "EPHEMERAL"] };

  /** The minimal fixture whose one engine states `columnDef` and `modifyColumn`. */
  const columns = (columnDef: unknown, modifyColumn: unknown): Json =>
    manifest((m) => Object.assign(migrationDdlOf(m), { columnDef, modifyColumn }));

  test("a column statement form states its default kinds and its removal, and an unknown nullability spelling is refused", () => {
    const owned = columns(OWN_CLAUSE, restating());
    expect(refusalsFor(owned)).toEqual([]);
    expect(validator.validateEngine(owned.engines[0]).admitted).toBe(true);
    const nullOrNotNull = {
      restate: { words: "MODIFY COLUMN", nullability: "nullOrNotNull", removeDroppedDefault: null },
    };
    expect(refusalsFor(columns("columnDefStandard", nullOrNotNull))).toEqual([]);

    // The migration DDL is one of its forms, so a shape no form takes is one refusal at the segment.
    const bentRestatement = (bend: (facts: Json) => void): Json => {
      const form = restating();
      bend(form.restate);
      return columns(OWN_CLAUSE, form);
    };
    for (const shaped of [
      bentRestatement((r) => (r.nullability = "notNull")),
      bentRestatement((r) => (r.words = "MODIFY COLUMN;")),
      bentRestatement((r) => (r.removeDroppedDefault.words = "REMOVE;")),
      bentRestatement((r) => (r.removeDroppedDefault.kinds = ["Default"])),
      bentRestatement((r) => (r.removeDroppedDefault.otherKind = declined("-- Acme\nDROP TABLE t;"))),
      bentRestatement((r) => delete r.removeDroppedDefault),
      columns({ ownClauseDefaultKinds: ["DEFAULT"] }, restating()),
      columns({ ownClauseDefaultKinds: ["materialized"] }, restating()),
      columns({ ownClauseDefaultKinds: [] }, restating()),
      columns(restating(), "modifyColumnStandard"),
      manifest((m) => Object.assign(migrationDdlOf(m), { createIndex: restating() })),
      manifest((m) => Object.assign(migrationDdlOf(m), { addColumn: OWN_CLAUSE })),
    ]) {
      expect(refusalsFor(shaped)).toEqual([refusal("no-variant", MIGRATION_DDL)]);
    }

    // The rules the schema cannot state: a removal kind names a default kind, and the declined line names only its fills.
    const REMOVAL = `${MIGRATION_DDL}/modifyColumn/restate/removeDroppedDefault`;
    expect(refusalsFor(columns("columnDefStandard", restating()))).toEqual([
      refusal("column-removal-kind-undeclared", `${REMOVAL}/kinds/1`),
      refusal("column-removal-kind-undeclared", `${REMOVAL}/kinds/2`),
    ]);
    const unknownKind = restating();
    unknownKind.restate.removeDroppedDefault.kinds = ["DEFAULT", "CODEC"];
    expect(refusalsFor(columns(OWN_CLAUSE, unknownKind))).toEqual([
      refusal("column-removal-kind-undeclared", `${REMOVAL}/kinds/1`),
    ]);
    expect(
      refusalsFor(columns(OWN_CLAUSE, restating("-- Acme: Cannot remove the {kind} property of {column}."))),
    ).toEqual([refusal("migration-decline-fill-unknown", `${REMOVAL}/otherKind`)]);
    expect(validator.validateEngine(columns("columnDefStandard", restating()).engines[0])).toEqual({
      admitted: false,
      refusals: [
        refusal("column-removal-kind-undeclared", "/migrationDdl/modifyColumn/restate/removeDroppedDefault/kinds/1"),
        refusal("column-removal-kind-undeclared", "/migrationDdl/modifyColumn/restate/removeDroppedDefault/kinds/2"),
      ],
    });
  });
});

describe("an editor language's completion table", () => {
  const COMPLETION = "/engines/0/editor/language/completionData";

  /** The fixture's one engine writing tabs in a language of its own that states `tokenizer` and `table`, then `change`. */
  const completing = (table: Json, tokenizer: Json, change: (data: Json) => void = () => {}) =>
    modelled((m) => {
      statingKinds(m, ["shelf", "box"]);
      Object.assign(languageOf(m), {
        queryLanguage: "json",
        monacoId: "examplewords",
        tokenizerData: tokenizer,
        completionData: table,
      });
      change(languageOf(m).completionData);
    });
  const statement = (change?: (data: Json) => void) => completing(statementCompletion(), statementTokenizer(), change);
  const command = (change?: (data: Json) => void) => completing(commandCompletion(), commandTokenizer(), change);

  test("a completion table within its bounds is admitted", () => {
    expect(refusalsFor(statement())).toEqual([]);
    expect(refusalsFor(command())).toEqual([]);
    expect(refusalsFor(modelled())).toEqual([]);
  });

  test("a completion table past a bound is refused at its pointer", () => {
    const words = (count: number, stem = "w") => Array.from({ length: count }, (_, index) => `${stem}${index}`);
    const cases: [string, () => Json, SchemaRefusal][] = [
      [
        "nine trigger characters",
        () => statement((data) => (data.triggerCharacters = [".", ",", ";", ":", "[", "(", "{", "<", "$"])),
        refusal("too-many", `${COMPLETION}/triggerCharacters`),
      ],
      [
        "a trigger of two characters",
        () => statement((data) => (data.triggerCharacters[0] = "::")),
        refusal("pattern-mismatch", `${COMPLETION}/triggerCharacters/0`),
      ],
      [
        "seventeen word lists",
        () =>
          statement((data) => {
            for (let index = 1; index < 17; index++)
              data.wordLists.push({ name: `list${index}`, kind: "keyword", words: ["x"] });
          }),
        refusal("too-many", `${COMPLETION}/wordLists`),
      ],
      [
        "a word list of 257 words",
        () => statement((data) => (data.wordLists[0].words = words(257))),
        refusal("too-many", `${COMPLETION}/wordLists/0/words`),
      ],
      [
        "an empty word list",
        () => statement((data) => (data.wordLists[0].words = [])),
        refusal("too-few", `${COMPLETION}/wordLists/0/words`),
      ],
      [
        "a word of 65 characters",
        () => statement((data) => (data.wordLists[0].words[0] = "w".repeat(65))),
        refusal("out-of-range", `${COMPLETION}/wordLists/0/words/0`),
      ],
      [
        "a word with two spaces in a row",
        () => statement((data) => (data.wordLists[0].words[0] = "two  words")),
        refusal("pattern-mismatch", `${COMPLETION}/wordLists/0/words/0`),
      ],
      [
        "a word twice in one list",
        () => statement((data) => data.wordLists[0].words.push("TAKE")),
        refusal("duplicate", `${COMPLETION}/wordLists/0/words/5`),
      ],
      [
        "nine name lists",
        () =>
          statement((data) => {
            for (let index = 1; index < 9; index++)
              data.nameLists.push({ ...data.nameLists[0], name: `names${index}` });
          }),
        refusal("too-many", `${COMPLETION}/nameLists`),
      ],
      [
        "nine object kinds on a name list",
        () => statement((data) => (data.nameLists[0].objectKinds = words(9, "kind"))),
        refusal("too-many", `${COMPLETION}/nameLists/0/objectKinds`),
      ],
      [
        "a detail of 65 characters",
        () => statement((data) => (data.wordLists[0].detail = "d".repeat(65))),
        refusal("pattern-mismatch", `${COMPLETION}/wordLists/0/detail`),
      ],
      [
        "an item kind outside the closed list",
        () => statement((data) => (data.wordLists[0].kind = "snippet")),
        refusal("value-not-allowed", `${COMPLETION}/wordLists/0/kind`),
      ],
      [
        "a quote neither shell-word nor delimiters",
        () => statement((data) => (data.nameLists[0].quote = "backticks")),
        refusal("no-variant", `${COMPLETION}/nameLists/0/quote`),
      ],
      [
        "five escapes",
        () => statement((data) => (data.nameLists[0].quote.escapes = words(5, "").map(() => ({ of: "]", as: "]]" })))),
        // The quote is one of two forms, so a failure inside the delimited form is the quote's failed variant.
        refusal("no-variant", `${COMPLETION}/nameLists/0/quote`),
      ],
      [
        "seventeen positions",
        () => statement((data) => (data.positions = Array.from({ length: 17 }, () => data.positions[0]))),
        refusal("too-many", `${COMPLETION}/positions`),
      ],
      ["no position", () => statement((data) => (data.positions = [])), refusal("too-few", `${COMPLETION}/positions`)],
      [
        "thirteen states on a position",
        () => statement((data) => (data.positions[0].states = words(13, "s"))),
        refusal("too-many", `${COMPLETION}/positions/0/states`),
      ],
      [
        "nine offers on a position",
        () => statement((data) => (data.positions[0].offers = Array.from({ length: 9 }, () => ({ names: "shelves" })))),
        refusal("too-many", `${COMPLETION}/positions/0/offers`),
      ],
      [
        "an offer of two kinds",
        () => statement((data) => (data.positions[0].offers[0] = { names: "shelves", words: "keywords" })),
        refusal("no-variant", `${COMPLETION}/positions/0/offers/0`),
      ],
      [
        "a token outside the theme's",
        () => statement((data) => (data.positions[0].typed.tokens = ["type"])),
        refusal("value-not-allowed", `${COMPLETION}/positions/0/typed/tokens/0`),
      ],
      [
        "sixty-five commands",
        () =>
          command((data) => {
            const [first] = data.commandLine.commands;
            data.commandLine.commands = Array.from({ length: 65 }, (_, index) => ({ ...first, path: [`c${index}`] }));
          }),
        refusal("too-many", `${COMPLETION}/commandLine/commands`),
      ],
      [
        "a command path of five words",
        () => command((data) => (data.commandLine.commands[0].path = words(5, "p"))),
        refusal("too-many", `${COMPLETION}/commandLine/commands/0/path`),
      ],
      [
        "thirty-three flags on a command",
        () =>
          command(
            (data) =>
              (data.commandLine.commands[0].flags = words(33, "--f").map((name) => ({ name, takesValue: false }))),
          ),
        refusal("too-many", `${COMPLETION}/commandLine/commands/0/flags`),
      ],
      [
        "thirty-three global flags",
        () =>
          command(
            (data) =>
              (data.commandLine.globalFlags = words(33, "--g").map((name) => ({
                name,
                takesValue: false,
                offered: true,
              }))),
          ),
        refusal("too-many", `${COMPLETION}/commandLine/globalFlags`),
      ],
      [
        "a flag without its leading dash",
        () => command((data) => (data.commandLine.commands[0].flags[0].name = "recursive")),
        refusal("pattern-mismatch", `${COMPLETION}/commandLine/commands/0/flags/0/name`),
      ],
      [
        "thirty-three closed values",
        () => command((data) => (data.commandLine.commands[1].flags[1].values = words(33, "v"))),
        refusal("too-many", `${COMPLETION}/commandLine/commands/1/flags/1/values`),
      ],
      [
        "a five character prompt",
        () => command((data) => (data.commandLine.lead.prompts = [">>>>>"])),
        refusal("pattern-mismatch", `${COMPLETION}/commandLine/lead/prompts/0`),
      ],
      [
        "a member over 32,768 bytes",
        () =>
          statement((data) => {
            for (let index = 1; index < 16; index++)
              data.wordLists.push({ name: `list${index}`, kind: "keyword", words: words(256, "word") });
          }),
        refusal("completion-too-large", COMPLETION),
      ],
      [
        "an unknown member",
        () => statement((data) => (data.positions[0].typed.next = true)),
        { ...refusal("unknown-key", `${COMPLETION}/positions/0/typed`), key: "next" },
      ],
    ];
    expect(cases.map(([name, build]) => [name, refusalsFor(build())])).toEqual(
      cases.map(([name, , expected]) => [name, [expected]]),
    );
  });

  const LANGUAGE_AT = "/engines/0/editor/language";
  /** The statement table with one position offering its word list, so the table may leave its name lists out. */
  const wordsOnly = (data: Json): void => {
    data.positions = [
      { states: ["root"], typed: { tokens: ["identifier"], run: false }, offers: [{ words: "keywords" }] },
    ];
  };
  /** The statement table with its word offer taken out, so the table may leave its word lists out. */
  const namesOnly = (data: Json): void => {
    data.positions[1].offers = data.positions[1].offers.filter((offer: Json) => !("words" in offer));
  };
  // Each converted member of a tokenizer and a completion table by its pointer under the editor language, the table it
  // is read in, a change that leaves it out and a change that states its default (#3252): absence is the member's only
  // spelling of none, and its default stated is refused as default-stated.
  const converted: readonly (readonly [
    string,
    "statement" | "command",
    (language: Json) => void,
    (language: Json) => void,
  ])[] = [
    [
      "tokenizerData/wordLists",
      "command",
      (language) => delete language.tokenizerData.wordLists,
      (language) => (language.tokenizerData.wordLists = []),
    ],
    [
      "tokenizerData/lineComment",
      "command",
      (language) => delete language.tokenizerData.lineComment,
      (language) => (language.tokenizerData.lineComment = null),
    ],
    [
      "tokenizerData/autoClosingPairs",
      "command",
      (language) => delete language.tokenizerData.autoClosingPairs,
      (language) => (language.tokenizerData.autoClosingPairs = []),
    ],
    [
      "completionData/wordLists",
      "statement",
      (language) => {
        namesOnly(language.completionData);
        delete language.completionData.wordLists;
      },
      (language) => {
        namesOnly(language.completionData);
        language.completionData.wordLists = [];
      },
    ],
    [
      "completionData/nameLists",
      "statement",
      (language) => {
        wordsOnly(language.completionData);
        delete language.completionData.nameLists;
      },
      (language) => {
        wordsOnly(language.completionData);
        language.completionData.nameLists = [];
      },
    ],
    [
      "completionData/positions/0/typed/tokens",
      "statement",
      (language) => delete language.completionData.positions[0].typed.tokens,
      (language) => (language.completionData.positions[0].typed.tokens = []),
    ],
    [
      "completionData/positions/0/typed/texts",
      "statement",
      (language) => delete language.completionData.positions[0].typed.texts,
      (language) => (language.completionData.positions[0].typed.texts = []),
    ],
    [
      "completionData/positions/0/typed/open",
      "statement",
      (language) => delete language.completionData.positions[0].typed.open,
      (language) => (language.completionData.positions[0].typed.open = []),
    ],
    [
      "completionData/commandLine/lead/prompts",
      "command",
      (language) => delete language.completionData.commandLine.lead.prompts,
      (language) => (language.completionData.commandLine.lead.prompts = []),
    ],
    [
      "completionData/commandLine/globalFlags/0/offered",
      "command",
      (language) => delete language.completionData.commandLine.globalFlags[0].offered,
      (language) => (language.completionData.commandLine.globalFlags[0].offered = false),
    ],
  ];

  test.each(converted)(
    "a manifest that leaves out %s is admitted, and one stating its default is refused as default-stated",
    (pointer, table, leaveOut, stateNone) => {
      const read = table === "statement" ? statement : command;
      const changed = (change: (language: Json) => void): Json => {
        const draft = read();
        change(languageOf(draft));
        return draft;
      };
      expect(refusalsFor(changed(leaveOut))).toEqual([]);
      expect(refusalsFor(changed(stateNone))).toEqual([refusal("default-stated", `${LANGUAGE_AT}/${pointer}`)]);
    },
  );
});

/** The pointer of the first curated reading of the fixture's one engine's statement language data. */
const READING = `${LANGUAGE_DATA}/agent/readings/0`;

/**
 * A curated reading of the planted language `acmeread` in every shape a reading takes: a required label field and an
 * optional bounded text field, a refusal that writes an event, the completed reading's evidence with a held notice,
 * the database assessment workflow, and the held bar with the shortfalls it reads. Each text Studio fills a value into
 * is written as parts naming only the fills its text takes.
 */
function curatedReading(): Json {
  return {
    id: "sample",
    cost: "heavy",
    rowCeiling: 50,
    input: [
      { name: "space", kind: "dnsLabel", required: true },
      { name: "filter", kind: "text", required: false, maxLength: 256 },
    ],
    tool: {
      name: "sample_widgets",
      description: "Sample the widgets of one space, narrowed by a filter. More than 50 widgets are refused.",
    },
    text: {
      label: ["widget sample of ", { fill: "space" }],
      overCeiling: ["That sample holds more than ", { fill: "ceiling" }, " rows, so none of it was kept."],
      overBudget: ["That sample holds more than the ", { fill: "allowed" }, " bytes this run may carry."],
    },
    refusals: [
      {
        code: "SAMPLER_OFFLINE",
        text: "This server runs no sampler, so nothing could be sampled. Report that, and what else you established.",
        headline: "This server runs no sampler",
        event: {
          kind: "sampler-offline",
          timeline: { headline: "No sampler", detail: ["No sampler answers in ", { fill: "space" }, "."] },
          priorProgress: ["No sampler answers in space ", { fill: "space" }, ". Asking again will not change that."],
        },
      },
    ],
    evidence: {
      event: "widgets-sampled",
      timeline: {
        headline: ["Sampled the widgets of ", { fill: "space" }],
        detail: [{ fill: "rows" }, " widget(s)."],
      },
      priorProgress: ["The widgets of ", { fill: "space" }, " were already sampled, artifact ", { fill: "artifact" }],
      heldNotice: "You have a widget sample in hand: cite it when you call compose_report.",
    },
    workflow: {
      type: "database-assessment",
      classifierDescription: "the health of a space's widgets",
      objective: "Your objective is the health of this server's widgets in one space.",
      planStatement: "the read that samples each widget",
      toolRule: "Call sample_widgets on the space before you report, and explain it with run_read_query.",
    },
    goal: {
      verifier: "agent-database-assessment-acmeread.1",
      bar: "held",
      shortfalls: {
        none: {
          id: "no-widget-sample",
          sentence: "No widgets were sampled, so the space's health was never established.",
          notice: "Your compose_report call was not run. Call sample_widgets, and then call compose_report again.",
        },
        unavailable: { id: "no-widget-sampler", sentence: "This server runs no sampler." },
      },
    },
  };
}

/**
 * The planted `acmeread` fixture offering the agent reading call, its language stating the readings `readings` builds
 * from a fresh `curatedReading`, then changed by `change`, whose first argument is the language's agent part and whose
 * second is the manifest.
 */
function readingManifest(
  change: (agent: Json, m: Json) => void = () => {},
  readings: (reading: Json) => Json[] = (reading) => [reading],
): Json {
  let draft: Json = {};
  const built = agentManifest((agent) => {
    agent.readings = readings(curatedReading());
    draft = agent;
  });
  built.calls.agent = { reading: "offered" };
  change(draft, built);
  return built;
}

/** A second reading of the language, on the query optimization workflow, its names its own, under the cited bar. */
function secondReading(): Json {
  const reading = curatedReading();
  reading.id = "gauge";
  reading.tool.name = "gauge_widgets";
  reading.tool.description = "Gauge the widgets of one space.";
  delete reading.refusals;
  reading.evidence.event = "widgets-gauged";
  delete reading.evidence.heldNotice;
  reading.workflow.type = "query-optimization";
  reading.workflow.toolRule = "Call gauge_widgets on the space, and cite it when you call compose_report.";
  reading.goal = {
    verifier: "agent-query-optimization-acmeread.1",
    bar: "cited",
    shortfalls: {
      none: { id: "no-widget-gauge", sentence: "No widgets were gauged.", notice: "Call gauge_widgets first." },
      uncited: { id: "no-gauge-cited", sentence: "The report cites no gauge.", notice: "Cite the gauge." },
    },
  };
  return reading;
}

describe("curated readings", () => {
  test("a declared curated reading within its bounds validates", () => {
    expect(refusalsFor(readingManifest())).toEqual([]);
    expect(
      refusalsFor(
        readingManifest(
          () => {},
          (reading) => [reading, secondReading()],
        ),
      ),
    ).toEqual([]);
    // A text written as one string takes no fill, and every optional member may be left out.
    const plain = readingManifest((agent) => {
      const [reading] = agent.readings;
      reading.text.label = "widget sample";
      delete reading.evidence.heldNotice;
      delete reading.workflow.planStatement;
      delete reading.input[1].maxLength;
      reading.input = [reading.input[0]];
      delete reading.refusals;
      delete reading.goal.shortfalls.unavailable;
    });
    expect(refusalsFor(plain)).toEqual([]);
    // The bounds themselves: a ceiling of 1,000 rows and a text field of 1,024 code units.
    const atBounds = readingManifest((agent) => {
      agent.readings[0].rowCeiling = 1000;
      agent.readings[0].input[1].maxLength = 1024;
    });
    expect(refusalsFor(atBounds)).toEqual([]);
    // The generated type states the reading as the schema does.
    const typed: AgentCuratedReading = curatedReading() as AgentCuratedReading;
    expect(typed.workflow.type).toBe("database-assessment");
  });

  test("an absent readings list reads as none and an empty one is refused", () => {
    expect(refusalsFor(agentManifest())).toEqual([]);
    // An empty list is what leaving the readings out already means.
    expect(refusalsFor(readingManifest((agent) => (agent.readings = [])))).toEqual([
      refusal("default-stated", `${LANGUAGE_DATA}/agent/readings`),
    ]);
    const five = readingManifest(
      () => {},
      () =>
        ["a", "b", "c", "d", "e"].map((id) => {
          const reading = curatedReading();
          reading.id = id;
          return reading;
        }),
    );
    expect(refusalsFor(five)).toEqual([refusal("too-many", `${LANGUAGE_DATA}/agent/readings`)]);
  });

  test("a reading's id, tool name and workflow are unique in its language, and none is Studio's", () => {
    const pair = (change: (second: Json) => void) =>
      readingManifest(
        () => {},
        (reading) => {
          const second = secondReading();
          change(second);
          return [reading, second];
        },
      );
    expect(refusalsFor(pair((second) => (second.id = "sample")))).toEqual([
      refusal("agent-reading-id-duplicate", `${LANGUAGE_DATA}/agent/readings/1/id`),
    ]);
    expect(refusalsFor(readingManifest((agent) => (agent.readings[0].id = "query")))).toEqual([
      refusal("agent-reading-id-reserved", `${READING}/id`),
    ]);
    expect(
      refusalsFor(
        pair((second) => {
          second.tool.name = "sample_widgets";
          second.workflow.toolRule = "Call sample_widgets, and cite it when you call compose_report.";
        }),
      ),
    ).toEqual([refusal("agent-reading-tool-duplicate", `${LANGUAGE_DATA}/agent/readings/1/tool/name`)]);
    expect(refusalsFor(pair((second) => (second.workflow.type = "database-assessment")))).toEqual([
      refusal("agent-reading-verifier-misnamed", `${LANGUAGE_DATA}/agent/readings/1/goal/verifier`),
      refusal("agent-reading-workflow-duplicate", `${LANGUAGE_DATA}/agent/readings/1/workflow/type`),
    ]);
    // Each of Studio's own tools is refused as a reading's tool, and only the reading's own name is read so.
    for (const tool of AGENT_STUDIO_TOOL_NAMES) {
      const studio = readingManifest((agent) => {
        agent.readings[0].tool.name = tool;
        agent.readings[0].workflow.toolRule = "Explain the sample with run_read_query.";
        agent.readings[0].goal.shortfalls.none.notice = "Call compose_report again.";
        agent.readings[0].evidence.heldNotice = "Cite the sample.";
      });
      expect(refusalsFor(studio), tool).toEqual([refusal("agent-reading-tool-studio", `${READING}/tool/name`)]);
    }
    expect(refusalsFor(readingManifest((agent) => (agent.readings[0].tool.name = "sample")))).toEqual([
      refusal("pattern-mismatch", `${READING}/tool/name`),
    ]);
    expect(refusalsFor(readingManifest((agent) => (agent.readings[0].id = "Sample")))).toEqual([
      refusal("pattern-mismatch", `${READING}/id`),
    ]);
  });

  test("a reading's input is one to four fields of the closed kinds, each within its bound", () => {
    const field = (index: number) => ({ name: `field${index}`, kind: "dnsLabel", required: false });
    const cases: [string, (reading: Json) => void, SchemaRefusal][] = [
      ["no field", (reading) => (reading.input = []), refusal("too-few", `${READING}/input`)],
      [
        "five fields",
        (reading) => (reading.input = [0, 1, 2, 3, 4].map(field)),
        refusal("too-many", `${READING}/input`),
      ],
      [
        "a name twice",
        (reading) => (reading.input[1].name = "space"),
        refusal("agent-reading-field-duplicate", `${READING}/input/1/name`),
      ],
      [
        "a name a stored event holds",
        (reading) => (reading.input[1].name = "artifact"),
        refusal("agent-reading-field-reserved", `${READING}/input/1/name`),
      ],
      [
        "a name a text fills",
        (reading) => (reading.input[1].name = "rows"),
        refusal("agent-reading-field-reserved", `${READING}/input/1/name`),
      ],
      [
        "a name an object inherits",
        (reading) => (reading.input[1].name = "constructor"),
        refusal("agent-reading-field-reserved", `${READING}/input/1/name`),
      ],
      [
        "an upper-case name",
        (reading) => (reading.input[1].name = "labelSelector"),
        refusal("pattern-mismatch", `${READING}/input/1/name`),
      ],
      [
        "a length on a label",
        (reading) => (reading.input[0].maxLength = 63),
        refusal("agent-reading-field-length-unpaired", `${READING}/input/0/maxLength`),
      ],
      [
        "no length on a text",
        (reading) => delete reading.input[1].maxLength,
        refusal("agent-reading-field-length-unpaired", `${READING}/input/1`),
      ],
      [
        "a text past 1,024",
        (reading) => (reading.input[1].maxLength = 1025),
        refusal("out-of-range", `${READING}/input/1/maxLength`),
      ],
      [
        "a kind outside the vocabulary",
        (reading) => (reading.input[1].kind = "pattern"),
        refusal("value-not-allowed", `${READING}/input/1/kind`),
      ],
    ];
    expect(
      cases.map(([name, change]) => [name, refusalsFor(readingManifest((agent) => change(agent.readings[0])))]),
    ).toEqual(cases.map(([name, , expected]) => [name, [expected]]));
    // Four fields validate, and each text that fills a field the reading no longer states is refused at that fill.
    expect(refusalsFor(readingManifest((agent) => (agent.readings[0].input = [0, 1, 2, 3].map(field))))).toEqual(
      [
        `${READING}/evidence/priorProgress/1/fill`,
        `${READING}/evidence/timeline/headline/1/fill`,
        `${READING}/refusals/0/event/priorProgress/1/fill`,
        `${READING}/refusals/0/event/timeline/detail/1/fill`,
        `${READING}/text/label/1/fill`,
      ].map((pointer) => refusal("agent-text-fill-unknown", pointer)),
    );
  });

  test("a reading's request field is admitted by its language's reader, once, with no length and filled by no text", () => {
    const named = (agent: Json): void => {
      agent.request.reader = "readAcmeRequest";
      agent.request.readerRefusals = { failed: requestRefusal("unreadable"), answered: [] };
    };
    const request = (reading: Json): void => {
      reading.input[1] = { name: "command", kind: "request", required: true };
    };
    expect(
      refusalsFor(
        readingManifest((agent) => {
          named(agent);
          request(agent.readings[0]);
        }),
      ),
    ).toEqual([]);
    // The language's form names no reader, so nothing admits a request field.
    expect(refusalsFor(readingManifest((agent) => request(agent.readings[0])))).toEqual([
      refusal("agent-reading-request-field-without-reader", `${READING}/input/1`),
    ]);
    // A second request field, and a length on one: the form's maxCharacters bounds a request.
    expect(
      refusalsFor(
        readingManifest((agent) => {
          named(agent);
          request(agent.readings[0]);
          agent.readings[0].input.push({ name: "other", kind: "request", required: false, maxLength: 64 });
        }),
      ),
    ).toEqual([
      refusal("agent-reading-request-field-repeated", `${READING}/input/2`),
      refusal("agent-reading-field-length-unpaired", `${READING}/input/2/maxLength`),
    ]);
    // A request may span lines, so no text fills it, the label included.
    expect(
      refusalsFor(
        readingManifest((agent) => {
          named(agent);
          request(agent.readings[0]);
          agent.readings[0].text.label = ["plan of ", { fill: "command" }];
        }),
      ),
    ).toEqual([refusal("agent-text-fill-unknown", `${READING}/text/label/1/fill`)]);
  });

  test("a reading's ceiling and cost are within the stated bounds", () => {
    const cases: [string, (reading: Json) => void, SchemaRefusal][] = [
      ["a ceiling of 0", (reading) => (reading.rowCeiling = 0), refusal("out-of-range", `${READING}/rowCeiling`)],
      [
        "a ceiling of 1,001",
        (reading) => (reading.rowCeiling = 1001),
        refusal("out-of-range", `${READING}/rowCeiling`),
      ],
      ["a fractional ceiling", (reading) => (reading.rowCeiling = 1.5), refusal("wrong-type", `${READING}/rowCeiling`)],
      ["a cost outside the two", (reading) => (reading.cost = "free"), refusal("value-not-allowed", `${READING}/cost`)],
      [
        "an access level",
        (reading) => (reading.accessLevel = "metadata"),
        { ...refusal("unknown-key", READING), key: "accessLevel" },
      ],
    ];
    expect(
      cases.map(([name, change]) => [name, refusalsFor(readingManifest((agent) => change(agent.readings[0])))]),
    ).toEqual(cases.map(([name, , expected]) => [name, [expected]]));
    expect(refusalsFor(readingManifest((agent) => (agent.readings[0].cost = "light")))).toEqual([]);
    expect(refusalsFor(readingManifest((agent) => (agent.readings[0].rowCeiling = 1)))).toEqual([]);
  });

  test("a refusal code and an event kind are of their forms and never Studio's", () => {
    for (const code of AGENT_STUDIO_READING_REFUSAL_CODES) {
      expect(refusalsFor(readingManifest((agent) => (agent.readings[0].refusals[0].code = code))), code).toEqual([
        refusal("agent-reading-refusal-studio", `${READING}/refusals/0/code`),
      ]);
    }
    for (const kind of AGENT_STUDIO_EVENT_KINDS) {
      // A kind of one word fails the form first; every kind of two words or more is read as Studio's.
      const expected = /^[a-z]+(-[a-z]+){1,3}$/.test(kind)
        ? [refusal("agent-reading-event-studio", `${READING}/evidence/event`)]
        : [refusal("pattern-mismatch", `${READING}/evidence/event`)];
      expect(refusalsFor(readingManifest((agent) => (agent.readings[0].evidence.event = kind))), kind).toEqual(
        expected,
      );
    }
    expect(
      refusalsFor(readingManifest((agent) => (agent.readings[0].refusals[0].event.kind = "table-profiled"))),
    ).toEqual([refusal("agent-reading-event-studio", `${READING}/refusals/0/event/kind`)]);
    expect(
      refusalsFor(readingManifest((agent) => (agent.readings[0].refusals[0].event.kind = "widgets-sampled"))),
    ).toEqual([refusal("agent-reading-event-duplicate", `${READING}/refusals/0/event/kind`)]);
    const twice = readingManifest((agent) => {
      const [reading] = agent.readings;
      reading.refusals.push({ ...reading.refusals[0], event: { ...reading.refusals[0].event, kind: "sampler-down" } });
    });
    expect(refusalsFor(twice)).toEqual([refusal("agent-reading-refusal-duplicate", `${READING}/refusals/1/code`)]);
    // Unique in the language, so a second reading's event and code are read against the first's.
    const across = readingManifest(
      () => {},
      (reading) => {
        const second = secondReading();
        second.evidence.event = "widgets-sampled";
        second.refusals = [{ code: "SAMPLER_OFFLINE", text: "No sampler.", headline: "No sampler" }];
        return [reading, second];
      },
    );
    expect(refusalsFor(across)).toEqual([
      refusal("agent-reading-event-duplicate", `${LANGUAGE_DATA}/agent/readings/1/evidence/event`),
      refusal("agent-reading-refusal-duplicate", `${LANGUAGE_DATA}/agent/readings/1/refusals/0/code`),
    ]);
    const forms: [string, (reading: Json) => void, string][] = [
      ["a lower-case code", (reading) => (reading.refusals[0].code = "offline"), `${READING}/refusals/0/code`],
      ["a two-letter code", (reading) => (reading.refusals[0].code = "NO"), `${READING}/refusals/0/code`],
      ["a one-word kind", (reading) => (reading.evidence.event = "sampled"), `${READING}/evidence/event`],
      ["a five-word kind", (reading) => (reading.evidence.event = "a-b-c-d-e"), `${READING}/evidence/event`],
    ];
    expect(
      forms.map(([name, change]) => [name, refusalsFor(readingManifest((agent) => change(agent.readings[0])))]),
    ).toEqual(forms.map(([name, , pointer]) => [name, [refusal("pattern-mismatch", pointer)]]));
    const five = readingManifest((agent) => {
      const [reading] = agent.readings;
      reading.refusals = ["A", "B", "C", "D", "E"].map((letter) => ({
        code: `SAMPLER_${letter}`,
        text: "No sampler.",
        headline: "No sampler",
      }));
      delete reading.goal.shortfalls.unavailable;
    });
    expect(refusalsFor(five)).toEqual([refusal("too-many", `${READING}/refusals`)]);
  });

  test("a reading's event kind is never Studio's tag declared-evidence", () => {
    // Studio stores a reading's event under its own kind `declared-evidence`, the package's spelling beside it, so a
    // reading that spelled its event as that tag would read back as Studio's own kind.
    expect(refusalsFor(readingManifest((agent) => (agent.readings[0].evidence.event = "declared-evidence")))).toEqual([
      refusal("agent-reading-event-studio", `${READING}/evidence/event`),
    ]);
    expect(
      refusalsFor(readingManifest((agent) => (agent.readings[0].refusals[0].event.kind = "declared-evidence"))),
    ).toEqual([refusal("agent-reading-event-studio", `${READING}/refusals/0/event/kind`)]);
  });

  test("a goal names its verifier by its workflow and language and states exactly the shortfalls its bar reads", () => {
    const cases: [string, (reading: Json) => void, SchemaRefusal[]][] = [
      [
        "another language's verifier",
        (reading) => (reading.goal.verifier = "agent-database-assessment-acmeother.1"),
        [refusal("agent-reading-verifier-misnamed", `${READING}/goal/verifier`)],
      ],
      [
        "another workflow's verifier",
        (reading) => (reading.goal.verifier = "agent-query-optimization-acmeread.1"),
        [refusal("agent-reading-verifier-misnamed", `${READING}/goal/verifier`)],
      ],
      [
        "a verifier with no version",
        (reading) => (reading.goal.verifier = "agent-database-assessment-acmeread"),
        [refusal("pattern-mismatch", `${READING}/goal/verifier`)],
      ],
      [
        "a cited bar with no uncited shortfall",
        (reading) => (reading.goal.bar = "cited"),
        [refusal("agent-reading-shortfall-unpaired", `${READING}/goal/shortfalls`)],
      ],
      [
        "a held bar with an uncited shortfall",
        (reading) =>
          (reading.goal.shortfalls.uncited = { id: "no-sample-cited", sentence: "Uncited.", notice: "Cite." }),
        [refusal("agent-reading-shortfall-unpaired", `${READING}/goal/shortfalls/uncited`)],
      ],
      [
        "an unavailable shortfall and no refusal event",
        (reading) => delete reading.refusals[0].event,
        [refusal("agent-reading-shortfall-unpaired", `${READING}/goal/shortfalls/unavailable`)],
      ],
      [
        "a refusal event and no unavailable shortfall",
        (reading) => delete reading.goal.shortfalls.unavailable,
        [refusal("agent-reading-shortfall-unpaired", `${READING}/goal/shortfalls`)],
      ],
      [
        "a shortfall of Studio's",
        (reading) => (reading.goal.shortfalls.none.id = "no-table-profile"),
        [refusal("agent-reading-shortfall-studio", `${READING}/goal/shortfalls/none/id`)],
      ],
      [
        "a shortfall stated twice",
        (reading) => (reading.goal.shortfalls.unavailable.id = "no-widget-sample"),
        [refusal("agent-reading-shortfall-duplicate", `${READING}/goal/shortfalls/unavailable/id`)],
      ],
      [
        "a one-word shortfall",
        (reading) => (reading.goal.shortfalls.none.id = "unsampled"),
        [refusal("pattern-mismatch", `${READING}/goal/shortfalls/none/id`)],
      ],
      [
        "a bar outside the two",
        (reading) => (reading.goal.bar = "any"),
        [refusal("value-not-allowed", `${READING}/goal/bar`)],
      ],
    ];
    expect(
      cases.map(([name, change]) => [name, refusalsFor(readingManifest((agent) => change(agent.readings[0])))]),
    ).toEqual(cases.map(([name, , expected]) => [name, expected]));
    for (const shortfall of AGENT_STUDIO_SHORTFALLS) {
      const expected = /^[a-z]+(-[a-z]+){1,4}$/.test(shortfall)
        ? [refusal("agent-reading-shortfall-studio", `${READING}/goal/shortfalls/none/id`)]
        : [refusal("pattern-mismatch", `${READING}/goal/shortfalls/none/id`)];
      expect(
        refusalsFor(readingManifest((agent) => (agent.readings[0].goal.shortfalls.none.id = shortfall))),
        shortfall,
      ).toEqual(expected);
    }
    // Unique in the language: a second reading's shortfall is read against the first's.
    const across = readingManifest(
      () => {},
      (reading) => {
        const second = secondReading();
        second.goal.shortfalls.uncited.id = "no-widget-sampler";
        return [reading, second];
      },
    );
    expect(refusalsFor(across)).toEqual([
      refusal("agent-reading-shortfall-duplicate", `${LANGUAGE_DATA}/agent/readings/1/goal/shortfalls/uncited/id`),
    ]);
  });

  test("a reading text names only the values Studio fills it with", () => {
    expect(AGENT_READING_TEXT_FILLS).toEqual({
      label: { fields: true, values: [] },
      overCeiling: { fields: false, values: ["ceiling"] },
      overBudget: { fields: false, values: ["allowed"] },
      evidenceTimeline: { fields: true, values: ["rows"] },
      evidencePriorProgress: { fields: true, values: ["artifact"] },
      refusalTimeline: { fields: true, values: [] },
      refusalPriorProgress: { fields: true, values: [] },
    });
    expect(Object.isFrozen(AGENT_READING_TEXT_FILLS)).toBe(true);
    expect(Object.isFrozen(AGENT_READING_TEXT_FILLS.label.values)).toBe(true);
    const fill = (name: string) => [{ fill: name }];
    const cases: [string, (reading: Json) => void, string][] = [
      ["a label filled with rows", (reading) => (reading.text.label = fill("rows")), `${READING}/text/label/0/fill`],
      [
        "the row advice filled with a field",
        (reading) => (reading.text.overCeiling = fill("space")),
        `${READING}/text/overCeiling/0/fill`,
      ],
      [
        "the byte advice filled with the ceiling",
        (reading) => (reading.text.overBudget = fill("ceiling")),
        `${READING}/text/overBudget/0/fill`,
      ],
      [
        "the evidence headline filled with the artifact",
        (reading) => (reading.evidence.timeline.headline = fill("artifact")),
        `${READING}/evidence/timeline/headline/0/fill`,
      ],
      [
        "the evidence progress filled with rows",
        (reading) => (reading.evidence.priorProgress = fill("rows")),
        `${READING}/evidence/priorProgress/0/fill`,
      ],
      [
        "a refusal's timeline filled with rows",
        (reading) => (reading.refusals[0].event.timeline.detail = fill("rows")),
        `${READING}/refusals/0/event/timeline/detail/0/fill`,
      ],
      [
        "a refusal's progress filled with the artifact",
        (reading) => (reading.refusals[0].event.priorProgress = fill("artifact")),
        `${READING}/refusals/0/event/priorProgress/0/fill`,
      ],
      [
        "a tool description filled with the ceiling",
        (reading) => (reading.tool.description = fill("ceiling")),
        `${READING}/tool/description/0/fill`,
      ],
      [
        "a refusal's text filled",
        (reading) => (reading.refusals[0].text = fill("space")),
        `${READING}/refusals/0/text/0/fill`,
      ],
      [
        "a refusal's headline filled",
        (reading) => (reading.refusals[0].headline = fill("space")),
        `${READING}/refusals/0/headline/0/fill`,
      ],
      [
        "the held notice filled",
        (reading) => (reading.evidence.heldNotice = fill("space")),
        `${READING}/evidence/heldNotice/0/fill`,
      ],
      [
        "a workflow objective filled",
        (reading) => (reading.workflow.objective = fill("space")),
        `${READING}/workflow/objective/0/fill`,
      ],
      [
        "a shortfall sentence filled",
        (reading) => (reading.goal.shortfalls.none.sentence = fill("space")),
        `${READING}/goal/shortfalls/none/sentence/0/fill`,
      ],
      [
        "a shortfall notice filled",
        (reading) => (reading.goal.shortfalls.none.notice = fill("space")),
        `${READING}/goal/shortfalls/none/notice/0/fill`,
      ],
    ];
    expect(
      cases.map(([name, change]) => [name, refusalsFor(readingManifest((agent) => change(agent.readings[0])))]),
    ).toEqual(cases.map(([name, , pointer]) => [name, [refusal("agent-text-fill-unknown", pointer)]]));
    // A line is at most 256 UTF-16 code units and a paragraph at most 2,048, counted over its string parts.
    const line = "x".repeat(256);
    const paragraph = "y".repeat(2048);
    expect(
      refusalsFor(
        readingManifest((agent) => {
          const [reading] = agent.readings;
          reading.refusals[0].headline = line;
          reading.text.overCeiling = [paragraph.slice(1), { fill: "ceiling" }, "z"];
        }),
      ),
    ).toEqual([]);
    expect(
      refusalsFor(
        readingManifest((agent) => {
          const [reading] = agent.readings;
          reading.refusals[0].headline = [line, "x"];
          reading.text.overCeiling = [paragraph, { fill: "ceiling" }, "z"];
        }),
      ),
    ).toEqual([
      // Parts each within the bound are summed, the fills not counted.
      refusal("agent-reading-text-over-bound", `${READING}/refusals/0/headline`),
      refusal("agent-reading-text-over-bound", `${READING}/text/overCeiling`),
    ]);
    // One string past the bound is no text of its kind at all.
    expect(
      refusalsFor(readingManifest((agent) => (agent.readings[0].workflow.classifierDescription = `${line}x`))),
    ).toEqual([refusal("no-variant", `${READING}/workflow/classifierDescription`)]);
  });

  test("a reading's rule and description name only the tools its workflow is offered", () => {
    const cases: [string, (reading: Json) => void, string][] = [
      [
        "a rule naming a profile",
        (reading) => (reading.workflow.toolRule = "Call profile_table, then sample_widgets."),
        `${READING}/workflow/toolRule`,
      ],
      [
        "a description naming present_answer",
        (reading) => (reading.tool.description = "Sample the widgets, then call present_answer."),
        `${READING}/tool/description`,
      ],
      [
        "a held notice naming recommend_change",
        (reading) => (reading.evidence.heldNotice = "Call recommend_change, citing the sample."),
        `${READING}/evidence/heldNotice`,
      ],
      [
        "a shortfall notice naming inspect_plan",
        (reading) => (reading.goal.shortfalls.none.notice = "Call inspect_plan."),
        `${READING}/goal/shortfalls/none/notice`,
      ],
      [
        "a refusal's text naming inspect_schema",
        (reading) => (reading.refusals[0].text = "Call inspect_schema instead."),
        `${READING}/refusals/0/text`,
      ],
    ];
    expect(
      cases.map(([name, change]) => [name, refusalsFor(readingManifest((agent) => change(agent.readings[0])))]),
    ).toEqual(cases.map(([name, , pointer]) => [name, [refusal("agent-tool-not-offered", pointer)]]));
    // Another reading's tool is a tool its workflow is not offered, and so is a reading's tool in the investigation.
    const across = readingManifest(
      (agent) => {
        agent.readings[1].workflow.toolRule = "Call gauge_widgets and sample_widgets, and cite them.";
        agent.text.investigation.toolRule = `${agent.text.investigation.toolRule} Then call gauge_widgets.`;
      },
      (reading) => [reading, secondReading()],
    );
    expect(refusalsFor(across)).toEqual([
      refusal("agent-tool-not-offered", `${LANGUAGE_DATA}/agent/readings/1/workflow/toolRule`),
      refusal("agent-tool-not-offered", `${TEXT}/investigation/toolRule`),
    ]);
    // A naming written as an absence does not count.
    expect(
      refusalsFor(
        readingManifest((agent) => (agent.readings[0].workflow.toolRule = "There is no profile_table here.")),
      ),
    ).toEqual([]);
  });

  test("a reading is stated only where the package offers the reading call, and the call only where a reading is stated", () => {
    expect(refusalsFor(readingManifest((_agent, m) => (m.calls.agent.reading = "not-offered")))).toEqual([
      refusal("agent-reading-call-not-offered", `${LANGUAGE_DATA}/agent/readings`),
    ]);
    expect(refusalsFor(readingManifest((_agent, m) => delete m.calls.agent))).toEqual([
      refusal("agent-reading-call-not-offered", `${LANGUAGE_DATA}/agent/readings`),
    ]);
    const unused = agentManifest();
    unused.calls.agent = { reading: "offered" };
    expect(refusalsFor(unused)).toEqual([refusal("agent-reading-call-unused", "/calls/agent/reading")]);
    const declined = agentManifest();
    declined.calls.agent = { reading: "not-offered" };
    expect(refusalsFor(declined)).toEqual([]);
    // An engine read alone states its readings whatever a package offers: the call is the manifest's rule.
    const engine = readingManifest().engines[0];
    expect(validator.validateEngine(engine)).toEqual({ admitted: true, engine });
  });

  test("every reading rule is worded in one sentence", () => {
    for (const rule of SCHEMA_REFUSAL_RULES.filter((name) => name.startsWith("agent-reading-"))) {
      expect(refusalSentence(refusal(rule, READING)), rule).toContain(READING);
    }
  });
});

/** The pointer of the recommendation card of the fixture's one engine's statement language data. */
const CARD = `${LANGUAGE_DATA}/agent/card`;

/** The cited reading a card names: `secondReading`, its rule naming recommend_change, which its workflow is offered. */
function cardReading(): Json {
  const reading = secondReading();
  reading.workflow.toolRule = "Call gauge_widgets, call recommend_change for one resize, and cite the gauge.";
  return reading;
}

/**
 * The planted `acmeread` fixture stating `curatedReading` and `cardReading` and the planted card (`plantedCard`),
 * changed by `change`, whose first argument is the card and whose second is the language's agent part.
 */
function cardManifest(change: (card: Json, agent: Json) => void = () => {}): Json {
  return readingManifest(
    (agent) => {
      agent.card = plantedCard();
      change(agent.card, agent);
    },
    (reading) => [reading, cardReading()],
  );
}

/** A leaf of a card: an optional text of at most eight code units named `name`. */
const cardLeaf = (name: string): Json => ({ name, kind: "text", required: false, maxLength: 8 });

/** A group of a card named `name`, holding `fields`. */
const cardGroup = (name: string, fields: Json[]): Json => ({ name, kind: "group", fields });

describe("recommendation cards", () => {
  test("a declared recommendation card within its bounds validates, and its reading's workflow is offered recommend_change", () => {
    expect(refusalsFor(cardManifest())).toEqual([]);
    // The generated type states the card as the schema does.
    const typed: AgentRecommendationCard = plantedCard();
    expect(typed.fields.map(({ kind }) => kind)).toEqual(["dnsLabel", "text", "text", "group", "group"]);
    // Absent, a language states no card; null is no card the schema admits, since absent is the one way to state none.
    expect(refusalsFor(readingManifest())).toEqual([]);
    expect(refusalsFor(cardManifest((_card, agent) => (agent.card = null)))).toEqual([refusal("wrong-type", CARD)]);
    // The bounds themselves: eight fields at the top, a group of four holding a group of four, sixteen leaves in all,
    // no answered refusal, and a text at its longest.
    const atBounds = cardManifest((card) => {
      card.fields = [
        { name: "space", kind: "dnsLabel", required: true },
        { name: "ownerKind", kind: "text", required: true, maxLength: 1024 },
        cardGroup("current", [cardGroup("limits", ["a", "b", "c", "d"].map(cardLeaf)), cardLeaf("e"), cardLeaf("f")]),
        cardGroup("proposed", [cardGroup("limits", ["a", "b", "c", "d"].map(cardLeaf))]),
        cardLeaf("g"),
        cardLeaf("h"),
        cardLeaf("i"),
        cardLeaf("j"),
      ];
      card.checkRefusals.answered = [];
      card.timeline.headline = "x".repeat(256);
    });
    expect(refusalsFor(atBounds)).toEqual([]);
    // The rule of the reading the card names may call recommend_change; the same rule on another reading may not.
    expect(
      refusalsFor(cardManifest((_card, agent) => (agent.readings[0].workflow.toolRule = "Call recommend_change."))),
    ).toEqual([refusal("agent-tool-not-offered", `${READING}/workflow/toolRule`)]);
    expect(
      refusalsFor(
        readingManifest(
          () => {},
          (reading) => [reading, cardReading()],
        ),
      ),
    ).toEqual([refusal("agent-tool-not-offered", `${LANGUAGE_DATA}/agent/readings/1/workflow/toolRule`)]);
  });

  test("a card's change word is of its form and never Studio's", () => {
    expect([...AGENT_STUDIO_CARD_CHANGES]).toEqual(["index", "rewrite"]);
    expect(Object.isFrozen(AGENT_STUDIO_CARD_CHANGES)).toBe(true);
    for (const change of AGENT_STUDIO_CARD_CHANGES) {
      expect(refusalsFor(cardManifest((card) => (card.change = change))), change).toEqual([
        refusal("agent-card-change-studio", `${CARD}/change`),
      ]);
    }
    // A language pack's word is no word of Studio's own card, and one to three words joined by hyphens are admitted.
    for (const change of ["resources", "document-index", "a-b-c"]) {
      expect(refusalsFor(cardManifest((card) => (card.change = change))), change).toEqual([]);
    }
    for (const change of ["Resize", "a-b-c-d", "re_size", "", "-resize"]) {
      expect(refusalsFor(cardManifest((card) => (card.change = change))), change).toEqual([
        refusal("pattern-mismatch", `${CARD}/change`),
      ]);
    }
    expect(refusalsFor(cardManifest((card) => (card.change = "x".repeat(33))))).toEqual([
      refusal("out-of-range", `${CARD}/change`),
    ]);
  });

  test("a card names a reading of its language whose bar is cited", () => {
    expect(refusalsFor(cardManifest((card) => (card.reading = "nosuch")))).toEqual([
      refusal("agent-card-reading-not-stated", `${CARD}/reading`),
      // The reading's rule names recommend_change, which only the workflow of the reading a card names is offered.
      refusal("agent-tool-not-offered", `${LANGUAGE_DATA}/agent/readings/1/workflow/toolRule`),
    ]);
    const held = cardManifest((card, agent) => {
      card.reading = "sample";
      agent.readings[1].workflow.toolRule = "Call gauge_widgets, and cite the gauge.";
    });
    expect(refusalsFor(held)).toEqual([refusal("agent-card-reading-not-cited", `${CARD}/reading`)]);
    // A language that states no reading states no reading a card could name.
    expect(refusalsFor(agentManifest((agent) => (agent.card = plantedCard())))).toEqual([
      refusal("agent-card-reading-not-stated", `${CARD}/reading`),
    ]);
  });

  test("a card's fields are leaves and groups within their bounds, each name unique in its level and none reserved", () => {
    const cases: [string, (card: Json) => void, SchemaRefusal[]][] = [
      ["no field", (card) => (card.fields = []), [refusal("too-few", `${CARD}/fields`)]],
      [
        "nine fields",
        (card) => card.fields.push(...["a", "b", "c", "d"].map(cardLeaf)),
        [refusal("too-many", `${CARD}/fields`)],
      ],
      [
        "a group of five",
        (card) => card.fields[3].fields.push(...["a", "b", "c", "d"].map(cardLeaf)),
        [refusal("no-variant", `${CARD}/fields/3`)],
      ],
      ["an empty group", (card) => (card.fields[3].fields = []), [refusal("no-variant", `${CARD}/fields/3`)]],
      [
        "a group below the second level",
        (card) => card.fields[3].fields[0].fields.push(cardGroup("deep", [cardLeaf("a")])),
        [refusal("no-variant", `${CARD}/fields/3`)],
      ],
      [
        "a name outside its form",
        (card) => (card.fields[2].name = "Note"),
        [refusal("no-variant", `${CARD}/fields/2`)],
      ],
      [
        "a name twice at the top",
        (card) => card.fields.push(cardLeaf("note")),
        [refusal("agent-card-field-duplicate", `${CARD}/fields/5/name`)],
      ],
      [
        "a name twice in a group",
        (card) => (card.fields[3].fields[0].fields[1].name = "low"),
        [refusal("agent-card-field-duplicate", `${CARD}/fields/3/fields/0/fields/1/name`)],
      ],
      [
        "an inherited member's name in a group",
        (card) => (card.fields[4].fields[0].fields[0].name = "constructor"),
        [refusal("agent-card-field-reserved", `${CARD}/fields/4/fields/0/fields/0/name`)],
      ],
      [
        "an inherited member's name at the top",
        (card) => card.fields.push(cardLeaf("toString")),
        [refusal("agent-card-field-reserved", `${CARD}/fields/5/name`)],
      ],
      [
        "a length on a label",
        (card) => (card.fields[0].maxLength = 8),
        [refusal("agent-card-field-length-unpaired", `${CARD}/fields/0/maxLength`)],
      ],
      [
        "no length on a text",
        (card) => delete card.fields[3].fields[0].fields[0].maxLength,
        [refusal("agent-card-field-length-unpaired", `${CARD}/fields/3/fields/0/fields/0`)],
      ],
      [
        "seventeen leaves",
        (card) =>
          card.fields.push(
            cardGroup("a", ["a", "b", "c", "d"].map(cardLeaf)),
            cardGroup("b", ["a", "b", "c", "d"].map(cardLeaf)),
            cardGroup("c", ["a", "b"].map(cardLeaf)),
          ),
        [refusal("agent-card-leaves-over-bound", `${CARD}/fields`)],
      ],
    ];
    expect(cases.map(([name, change]) => [name, refusalsFor(cardManifest(change))])).toEqual(
      cases.map(([name, , expected]) => [name, expected]),
    );
    // Each name a stored event holds beside the fields is reserved at the top, and only there.
    for (const name of ["kind", "atMs", "change", "rationale", "evidence", "statement", "artifact"]) {
      expect(refusalsFor(cardManifest((card) => card.fields.push(cardLeaf(name)))), name).toEqual([
        refusal("agent-card-field-reserved", `${CARD}/fields/5/name`),
      ]);
      expect(refusalsFor(cardManifest((card) => card.fields[3].fields.push(cardLeaf(name)))), name).toEqual([]);
    }
    // A name a level states may be stated again at another level, and sixteen leaves are within the bound.
    expect(refusalsFor(cardManifest((card) => card.fields[3].fields.push(cardLeaf("space"))))).toEqual([]);
    const sixteen = cardManifest((card) =>
      card.fields.push(
        cardGroup("a", ["a", "b", "c", "d"].map(cardLeaf)),
        cardGroup("b", ["a", "b", "c", "d"].map(cardLeaf)),
        cardGroup("c", [cardLeaf("a")]),
      ),
    );
    expect(refusalsFor(sixteen)).toEqual([]);
  });

  test("a card's check refusals state each code once", () => {
    const answered = (codes: string[]) =>
      cardManifest((card) => (card.checkRefusals.answered = codes.map((code) => requestRefusal(code))));
    expect(refusalsFor(answered(["not-a-size", "too-big", "not-a-size"]))).toEqual([
      refusal("agent-card-refusal-repeated", `${CARD}/checkRefusals/answered/2`),
    ]);
    expect(refusalsFor(answered(["resize-unchecked"]))).toEqual([
      refusal("agent-card-refusal-repeated", `${CARD}/checkRefusals/answered/0`),
    ]);
    const seventeen = Array.from({ length: 17 }, (_, index) => `code-${index}`);
    expect(refusalsFor(answered(seventeen))).toEqual([refusal("too-many", `${CARD}/checkRefusals/answered`)]);
    expect(refusalsFor(answered(seventeen.slice(1)))).toEqual([]);
    // A card states its check and its refusals, both.
    expect(refusalsFor(cardManifest((card) => delete card.check))).toEqual([refusal("missing-key", CARD, "check")]);
    expect(refusalsFor(cardManifest((card) => delete card.checkRefusals))).toEqual([
      refusal("missing-key", CARD, "checkRefusals"),
    ]);
  });

  test("a card text fills only the fields it takes, and names only the tools its reading's workflow is offered", () => {
    expect(AGENT_CARD_TEXT_FILLS).toEqual({
      toolDescription: { requiredLeaves: false, leafGroups: false },
      recorded: { requiredLeaves: true, leafGroups: false },
      priorProgress: { requiredLeaves: true, leafGroups: false },
      headline: { requiredLeaves: false, leafGroups: false },
      caveat: { requiredLeaves: false, leafGroups: false },
      quoted: { requiredLeaves: true, leafGroups: true },
    });
    expect(Object.isFrozen(AGENT_CARD_TEXT_FILLS)).toBe(true);
    expect(Object.isFrozen(AGENT_CARD_TEXT_FILLS.quoted)).toBe(true);
    const filled = (fill: string): (string | Json)[] => ["x ", { fill }];
    const cases: [string, (card: Json) => void, string][] = [
      ["an optional leaf in the recorded text", (card) => (card.text.recorded = filled("note")), "text/recorded/1"],
      ["a group in the recorded text", (card) => (card.text.recorded = filled("current")), "text/recorded/1"],
      ["no path of the card", (card) => (card.text.priorProgress = filled("owner")), "text/priorProgress/1"],
      ["a path one name too deep", (card) => (card.text.recorded = filled("space.low")), "text/recorded/1"],
      ["a group holding a group", (card) => (card.timeline.quoted = filled("current")), "timeline/quoted/1"],
      ["an optional leaf quoted", (card) => (card.timeline.quoted = filled("current.limits.low")), "timeline/quoted/1"],
      ["a fill in the headline", (card) => (card.timeline.headline = filled("space")), "timeline/headline/1"],
      ["a fill in the caveat", (card) => (card.timeline.caveat = filled("space")), "timeline/caveat/1"],
      ["a fill in the description", (card) => (card.tool.description = filled("space")), "tool/description/1"],
    ];
    expect(cases.map(([name, change]) => [name, refusalsFor(cardManifest(change))])).toEqual(
      cases.map(([name, , pointer]) => [name, [refusal("agent-card-fill-not-taken", `${CARD}/${pointer}`)]]),
    );
    // A required leaf and a group of leaves are quoted, and a required leaf in a group is recorded.
    const taken = cardManifest((card) => {
      card.fields[3].fields[0].fields[0].required = true;
      card.text.recorded = ["x ", { fill: "current.limits.low" }, " ", { fill: "space" }];
      card.timeline.quoted = [{ fill: "ownerKind" }, " ", { fill: "proposed.limits" }, " ", { fill: "space" }];
    });
    expect(refusalsFor(taken)).toEqual([]);
    // A line is at most 256 UTF-16 code units and a paragraph at most 2,048, counted over its string parts.
    expect(
      refusalsFor(
        cardManifest((card) => {
          card.timeline.headline = ["x".repeat(256), "x"];
          card.text.recorded = ["y".repeat(2048), { fill: "space" }, "z"];
        }),
      ),
    ).toEqual([
      refusal("agent-card-text-over-bound", `${CARD}/text/recorded`),
      refusal("agent-card-text-over-bound", `${CARD}/timeline/headline`),
    ]);
    // The texts the model is told name only the tools the reading's workflow is offered.
    const told: [string, (card: Json) => void, string][] = [
      [
        "a description naming profile_table",
        (card) => (card.tool.description = "Call profile_table."),
        "tool/description",
      ],
      [
        "a recorded text naming present_answer",
        (card) => (card.text.recorded = "Call present_answer."),
        "text/recorded",
      ],
      [
        "a resumed text naming another reading's tool",
        (card) => (card.text.priorProgress = "Call sample_widgets."),
        "text/priorProgress",
      ],
    ];
    expect(told.map(([name, change]) => [name, refusalsFor(cardManifest(change))])).toEqual(
      told.map(([name, , pointer]) => [name, [refusal("agent-tool-not-offered", `${CARD}/${pointer}`)]]),
    );
    const offered = cardManifest((card) => {
      card.tool.description = "Cite what gauge_widgets answered, then call compose_report.";
      card.text.recorded = "Recorded. Call recommend_change again only for another resize.";
      card.text.priorProgress = "A resize was already recommended; call run_read_query to explain it.";
    });
    expect(refusalsFor(offered)).toEqual([]);
  });

  test("every card rule is worded in one sentence", () => {
    const rules = SCHEMA_REFUSAL_RULES.filter((name) => name.startsWith("agent-card-"));
    expect(rules).toHaveLength(10);
    for (const rule of rules) expect(refusalSentence(refusal(rule, CARD)), rule).toContain(CARD);
  });
});

describe("the optional facts of the SQL text and the SQL writing", () => {
  const ENGINE = "/engines/0";
  // Each converted member by its pointer, a change that removes it and a change that states its default (#3247):
  // absence is the member's only spelling of none, and its default stated is refused as default-stated.
  const converted: readonly (readonly [string, (engine: Json) => void, (engine: Json) => void])[] = [
    [
      "sqlText/updateTarget/selectListHeads",
      (engine) => delete engine.sqlText.updateTarget.selectListHeads,
      (engine) => (engine.sqlText.updateTarget.selectListHeads = []),
    ],
    [
      "sqlWriting/export/typeVocabulary/bareTypeFamily/boolean",
      (engine) => delete writingFactsOf(engine).export.typeVocabulary.bareTypeFamily.boolean,
      (engine) => (writingFactsOf(engine).export.typeVocabulary.bareTypeFamily.boolean = []),
    ],
    // An engine whose result carries every integer, timestamp or binary type's parameters, or has no such type, leaves
    // the family out.
    ...(["integer", "timestamp", "binary"] as const).map(
      (kind) =>
        [
          `sqlWriting/export/typeVocabulary/bareTypeFamily/${kind}`,
          (engine: Json) => delete writingFactsOf(engine).export.typeVocabulary.bareTypeFamily[kind],
          (engine: Json) => (writingFactsOf(engine).export.typeVocabulary.bareTypeFamily[kind] = []),
        ] as const,
    ),
    [
      "sqlWriting/export/createTableKey",
      (engine) => delete writingFactsOf(engine).export.createTableKey,
      (engine) => (writingFactsOf(engine).export.createTableKey = null),
    ],
    // An engine whose driver declares no type in a wrapper's spelling leaves the wrapper out (#3253).
    [
      "sqlWriting/export/typeVocabulary/numericWrapper",
      (engine) => delete writingFactsOf(engine).export.typeVocabulary.numericWrapper,
      (engine) => (writingFactsOf(engine).export.typeVocabulary.numericWrapper = null),
    ],
    // An engine that adds no query opener or set operator to the shared ones leaves the list out (#3253).
    [
      "sqlText/updateTarget/extraQueryOpeners",
      (engine) => delete engine.sqlText.updateTarget.extraQueryOpeners,
      (engine) => (engine.sqlText.updateTarget.extraQueryOpeners = []),
    ],
    [
      "sqlText/updateTarget/extraSetOperators",
      (engine) => delete engine.sqlText.updateTarget.extraSetOperators,
      (engine) => (engine.sqlText.updateTarget.extraSetOperators = []),
    ],
    // An engine with no SQL text, SQL writing or migration DDL leaves the segment out (#3253); a written migration
    // stands only beside an SQL writing, so the SQL writing's rows leave the migration out with it.
    ["sqlText", (engine) => delete engine.sqlText, (engine) => (engine.sqlText = null)],
    [
      "sqlWriting",
      (engine) => {
        delete engine.sqlWriting;
        delete engine.migrationDdl;
      },
      (engine) => {
        engine.sqlWriting = null;
        delete engine.migrationDdl;
      },
    ],
    ["migrationDdl", (engine) => delete engine.migrationDdl, (engine) => (engine.migrationDdl = null)],
  ];

  test.each(converted)(
    "a manifest that leaves out %s is admitted, and one stating its default is refused as default-stated",
    (pointer, leaveOut, stateNone) => {
      expect(refusalsFor(manifest((draft) => leaveOut(draft.engines[0])))).toEqual([]);
      // A default stated under the SQL writing's facts fits neither form of the writing, the standard word or the facts
      // (#3253), so it stands beside the segment's no-variant refusal.
      expect(refusalsFor(manifest((draft) => stateNone(draft.engines[0])))).toEqual([
        ...(pointer.startsWith("sqlWriting/") ? [refusal("no-variant", SQL_WRITING)] : []),
        refusal("default-stated", `${ENGINE}/${pointer}`),
      ]);
    },
  );

  // Each deleted member by the object that held it and its key: no engine stated it and no package could, so it is
  // gone from the schema and refused as any unknown key is (#3247); under the SQL writing's facts an unknown key fits
  // neither form of the writing, so the refusal is the segment's no-variant (#3253).
  test.each([
    ["sqlWriting/export", "rewriteDeclared"],
    ["sqlWriting/export", "columnWriters"],
    ["sqlWriting", "insertDocuments"],
  ])("a manifest stating %s/%s fits no form of the SQL writing, as an unknown key", (owner, key) => {
    const stated = manifest((draft) => {
      const [, ...members] = owner.split("/");
      const holder = members.reduce((node: Json, member) => node[member], writingFactsOf(draft.engines[0]));
      holder[key] = null;
    });
    expect(refusalsFor(stated)).toEqual([refusal("no-variant", SQL_WRITING)]);
  });

  test("a refused migration states no transaction wrapper, and one that states it matches no form of the migration", () => {
    const refused = (wrapper: boolean) =>
      manifest((draft) => {
        draft.engines[0].migrationDdl = {
          tableDdl: "refused",
          refusal: "-- ExampleDB: Cannot generate table DDL. A topic holds no columns.",
          ...(wrapper ? { transactionWrapper: null } : {}),
        };
      });
    expect(refusalsFor(refused(false))).toEqual([]);
    // The refused form is a branch of the migration's oneOf, so a key it does not name fails every branch.
    expect(refusalsFor(refused(true))).toEqual([refusal("no-variant", `${ENGINE}/migrationDdl`)]);
  });

  // An engine whose SQL writing is Studio's standard one names it by one word in place of a record restating it (#3253).
  test("an engine may take Studio's standard SQL writing by name", () => {
    const standard = manifest((draft) => (draft.engines[0].sqlWriting = "standard"));
    expect(refusalsFor(standard)).toEqual([]);
    expect(validator.validateEngine(standard.engines[0]).admitted).toBe(true);
  });

  test("a word other than standard is refused as no-variant", () => {
    for (const word of ["Standard", "standard ", "shared", ""]) {
      expect([word, refusalsFor(manifest((draft) => (draft.engines[0].sqlWriting = word)))]).toEqual([
        word,
        [refusal("no-variant", SQL_WRITING)],
      ]);
    }
  });

  test("a written migration beside the standard writing is admitted", () => {
    const written = manifest((draft) => (draft.engines[0].sqlWriting = "standard"));
    expect(migrationDdlOf(written).tableDdl).toBe("written");
    expect(refusalsFor(written)).toEqual([]);
  });

  test("an agent dialect beside the standard writing is admitted", () => {
    const standard = dialected((m) => (m.engines[0].sqlWriting = "standard"));
    expect(refusalsFor(standard)).toEqual([]);
  });
});

describe("the optional facts of the digest-pinned segments", () => {
  const ENGINE = "/engines/0";
  /**
   * The minimal fixture whose editor language is a console stating each fact the console data may leave out: the short
   * form, body comments, and one route with its path parameter and a query key.
   */
  const consoleManifest = (): Json =>
    manifest((m) =>
      Object.assign(languageOf(m), {
        queryLanguage: "json",
        monacoId: "exampleconsole",
        consoleData: {
          dialect: {
            methods: ["GET"],
            pathPrefix: "/",
            shortForm: true,
            commentMarkers: ["#"],
            bodyComments: true,
            maxTextBytes: 4096,
            maxDepth: 32,
            maxNodes: 4096,
            maxNumericLeaves: 262_144,
            maxScalarLeaves: 32_768,
          },
          routes: [
            {
              method: "GET",
              template: "{device}/probe",
              op: "probe",
              class: "read",
              params: [{ name: "device", kind: "name" }],
              query: [{ name: "deviceType", kind: "text" }],
              body: "none",
            },
          ],
        },
      }),
    );
  /** The `acmeread` fixture whose request form's read `offsets` gives its `after` key a default. */
  const defaultingReads = (): Json => requestManifest((form) => (form.reads[1].checks[1].rule.default = 7));
  /** The `acmeread` fixture whose confirmation lets the safety analysis read its statements. */
  const analysed = (): Json => {
    const m = agentManifest();
    m.engines[0].statementLanguageData.confirmation.safetyAnalysis = true;
    return m;
  };
  /**
   * The minimal fixture whose grammar states one form of each confirmation list, one executing keyword and both
   * completion word lists.
   */
  const grammarStating = (): Json =>
    manifest((m) =>
      Object.assign(grammarOf(m), {
        confirmForms: [["PURGE", "WIDGET"]],
        confirmCodeForms: [["WIDGET_PURGE"]],
        confirmFormsWhen: [{ form: ["ALTER", "WIDGET"], when: "PURGE" }],
        confirmExemptForms: [["DROP", "SNAPSHOT"]],
        executingKeywords: ["ANALYZE"],
        completionWords: { keywords: ["WIDGET"], functions: ["NOW"] },
      }),
    );
  const consoleOf = (engine: Json): Json => engine.editor.language.consoleData;
  const requestOf = (engine: Json): Json => engine.statementLanguageData.agent.request;
  // Each converted member of the grammar, the statement language data or the console data by its pointer, the manifest
  // that states it, a change that removes it and a change that states its default (#3253): absence is the member's
  // only spelling of none, and its default stated is refused as default-stated, beside a no-variant at the union its
  // default fits no branch of (`UNIONS`). A reading that leaves its refusals out has no refusal to pair an unavailable
  // shortfall with, so both changes leave that shortfall out too. A pointer under the engine is written from it; a
  // member of the package, a compatibility entry's notes, is written from the manifest's root, and its two changes
  // take the manifest as their second argument.
  const unavailableLeftOut = (engine: Json) =>
    delete engine.statementLanguageData.agent.readings[0].goal.shortfalls.unavailable;
  const REQUEST = "statementLanguageData/agent/request";
  const OFFER = "editor/language/completionData/positions/1/offers/0";
  const UNIONS: Readonly<Record<string, string>> = {
    [`${REQUEST}/common/0/rule/default`]: REQUEST,
    [`${REQUEST}/reads/1/checks/1/rule/default`]: REQUEST,
    [`${REQUEST}/common/0/rule/refused/0/contains`]: REQUEST,
    [`${REQUEST}/reads/0/checks/0/rule/refused/0/contains`]: REQUEST,
    [`${OFFER}/columns/typeDetails`]: OFFER,
    [`${OFFER}/columns/omitTypes`]: OFFER,
  };
  /** The `acmeread` fixture whose common check is a name rule refusing the names that contain `zz`. */
  const containingCommon = (): Json =>
    requestManifest((form) => {
      form.common[0].rule = {
        kind: "name",
        characters: [{ from: "a", to: "z" }],
        minLength: 1,
        maxLength: 8,
        refused: [{ names: [], prefixes: [], contains: ["zz"], refusal: requestRefusal("limit") }],
        refusal: requestRefusal("limit"),
      };
    });
  /** The `acmeread` fixture whose read `topics` refuses an `after` cursor that contains `..`. */
  const containingRead = (): Json =>
    requestManifest((form) => (form.reads[0].checks[0].rule.refused[0].contains = [".."]));
  /** The `acmeread` fixture whose MCP tool states its least timeout and both of its claims. */
  const mcpStating = (): Json =>
    mcpManifest((mcp) =>
      Object.assign(mcp, {
        leastTimeout: { ms: 2000, why: "An Acme read waits on the broker for at least two seconds" },
        answersWarnings: true,
        withholdsDatabase: true,
      }),
    );
  /** The `acmeread` fixture whose posture states the words of a plan-mode run. */
  const planStating = (): Json =>
    textManifest(
      (text) =>
        (text.posture.plan = {
          qualifier: "plan only",
          title: "Plan mode reads no topic",
          body: "A plan-mode run names the reads it would make and makes none.",
        }),
    );
  /** The minimal fixture whose compatibility entry states one note. */
  const noting = (): Json => manifest((m) => (m.compatibility[0].notes = ["Measured on the server's default build."]));
  /** The fixture whose editor language states the planted statement completion table, its columns with both lists. */
  const columnsStating = (): Json =>
    modelled((m) => {
      statingKinds(m, ["shelf", "box"]);
      Object.assign(languageOf(m), {
        queryLanguage: "json",
        monacoId: "examplewords",
        tokenizerData: statementTokenizer(),
        completionData: statementCompletion(),
      });
    });
  const columnsOf = (engine: Json): Json => engine.editor.language.completionData.positions[1].offers[0].columns;
  const COLUMNS = `${OFFER}/columns`;
  const converted: readonly (readonly [
    string,
    () => Json,
    (engine: Json, root: Json) => void,
    (engine: Json, root: Json) => void,
  ])[] = [
    [
      "statementLanguageData",
      () => manifest((m) => (m.engines[0].statementLanguageData = languageData("acmeql"))),
      (engine) => delete engine.statementLanguageData,
      (engine) => (engine.statementLanguageData = null),
    ],
    [
      "statementLanguageData/confirmation/decidesAlone",
      agentManifest,
      (engine) => delete engine.statementLanguageData.confirmation.decidesAlone,
      (engine) => (engine.statementLanguageData.confirmation.decidesAlone = false),
    ],
    [
      "statementLanguageData/confirmation/safetyAnalysis",
      analysed,
      (engine) => delete engine.statementLanguageData.confirmation.safetyAnalysis,
      (engine) => (engine.statementLanguageData.confirmation.safetyAnalysis = false),
    ],
    [
      "statementLanguageData/agent/mcp",
      agentManifest,
      (engine) => delete engine.statementLanguageData.agent.mcp,
      (engine) => (engine.statementLanguageData.agent.mcp = null),
    ],
    [
      "statementLanguageData/agent/readings/0/refusals",
      readingManifest,
      (engine) => {
        unavailableLeftOut(engine);
        delete engine.statementLanguageData.agent.readings[0].refusals;
      },
      (engine) => {
        unavailableLeftOut(engine);
        engine.statementLanguageData.agent.readings[0].refusals = [];
      },
    ],
    [
      "statementLanguageData/agent/request/common/0/rule/default",
      requestManifest,
      (engine) => delete requestOf(engine).common[0].rule.default,
      (engine) => (requestOf(engine).common[0].rule.default = null),
    ],
    [
      "statementLanguageData/agent/request/reads/1/checks/1/rule/default",
      defaultingReads,
      (engine) => delete requestOf(engine).reads[1].checks[1].rule.default,
      (engine) => (requestOf(engine).reads[1].checks[1].rule.default = null),
    ],
    [
      "editor/language/consoleData/dialect/shortForm",
      consoleManifest,
      (engine) => delete consoleOf(engine).dialect.shortForm,
      (engine) => (consoleOf(engine).dialect.shortForm = false),
    ],
    [
      "editor/language/consoleData/dialect/bodyComments",
      consoleManifest,
      (engine) => delete consoleOf(engine).dialect.bodyComments,
      (engine) => (consoleOf(engine).dialect.bodyComments = false),
    ],
    [
      "editor/language/consoleData/routes/0/params",
      consoleManifest,
      (engine) => {
        consoleOf(engine).routes[0].template = "probe";
        delete consoleOf(engine).routes[0].params;
      },
      (engine) => Object.assign(consoleOf(engine).routes[0], { template: "probe", params: [] }),
    ],
    [
      "editor/language/consoleData/routes/0/query",
      consoleManifest,
      (engine) => delete consoleOf(engine).routes[0].query,
      (engine) => (consoleOf(engine).routes[0].query = []),
    ],
    ...(
      ["confirmForms", "confirmCodeForms", "confirmFormsWhen", "confirmExemptForms", "executingKeywords"] as const
    ).map(
      (member) =>
        [
          `sqlText/grammar/${member}`,
          grammarStating,
          (engine: Json) => delete engine.sqlText.grammar[member],
          (engine: Json) => (engine.sqlText.grammar[member] = []),
        ] as const,
    ),
    [
      "sqlText/grammar/completionWords",
      grammarStating,
      (engine) => delete engine.sqlText.grammar.completionWords,
      (engine) => (engine.sqlText.grammar.completionWords = null),
    ],
    [
      "sqlText/grammar/completionWords/keywords",
      grammarStating,
      (engine) => (engine.sqlText.grammar.completionWords = { functions: ["NOW"] }),
      (engine) => (engine.sqlText.grammar.completionWords = { keywords: [], functions: ["NOW"] }),
    ],
    [
      "sqlText/grammar/completionWords/functions",
      grammarStating,
      (engine) => (engine.sqlText.grammar.completionWords = { keywords: ["WIDGET"] }),
      (engine) => (engine.sqlText.grammar.completionWords = { keywords: ["WIDGET"], functions: [] }),
    ],
    ...(["answersWarnings", "withholdsDatabase"] as const).map(
      (member) =>
        [
          `statementLanguageData/agent/mcp/${member}`,
          mcpStating,
          (engine: Json) => delete engine.statementLanguageData.agent.mcp[member],
          (engine: Json) => (engine.statementLanguageData.agent.mcp[member] = false),
        ] as const,
    ),
    [
      "statementLanguageData/agent/mcp/leastTimeout",
      mcpStating,
      (engine) => delete engine.statementLanguageData.agent.mcp.leastTimeout,
      (engine) => (engine.statementLanguageData.agent.mcp.leastTimeout = null),
    ],
    [
      "statementLanguageData/agent/text/posture/plan",
      planStating,
      (engine) => delete engine.statementLanguageData.agent.text.posture.plan,
      (engine) => (engine.statementLanguageData.agent.text.posture.plan = null),
    ],
    [
      `${REQUEST}/common/0/rule/refused/0/contains`,
      containingCommon,
      (engine) => delete requestOf(engine).common[0].rule.refused[0].contains,
      (engine) => (requestOf(engine).common[0].rule.refused[0].contains = []),
    ],
    [
      `${REQUEST}/reads/0/checks/0/rule/refused/0/contains`,
      containingRead,
      (engine) => delete requestOf(engine).reads[0].checks[0].rule.refused[0].contains,
      (engine) => (requestOf(engine).reads[0].checks[0].rule.refused[0].contains = []),
    ],
    [
      "/compatibility/0/notes",
      noting,
      (_engine, root) => delete root.compatibility[0].notes,
      (_engine, root) => (root.compatibility[0].notes = []),
    ],
    ...(["typeDetails", "omitTypes"] as const).map(
      (member) =>
        [
          `${COLUMNS}/${member}`,
          columnsStating,
          (engine: Json) => delete columnsOf(engine)[member],
          (engine: Json) => (columnsOf(engine)[member] = []),
        ] as const,
    ),
  ];

  test.each(converted)(
    "a manifest that leaves out %s is admitted, and one stating its default is refused as default-stated",
    (pointer, base, leaveOut, stateNone) => {
      const union = UNIONS[pointer];
      const leftOut = base();
      leaveOut(leftOut.engines[0], leftOut);
      const statingNone = base();
      stateNone(statingNone.engines[0], statingNone);
      // Each base states the member, so the change that leaves it out is a change.
      expect(refusalsFor(base())).toEqual([]);
      expect(leftOut).not.toEqual(base());
      expect(refusalsFor(leftOut)).toEqual([]);
      expect(refusalsFor(statingNone)).toEqual([
        ...(union === undefined ? [] : [refusal("no-variant", `${ENGINE}/${union}`)]),
        refusal("default-stated", pointer.startsWith("/") ? pointer : `${ENGINE}/${pointer}`),
      ]);
    },
  );

  test("completion words that state no list are refused as too-few", () => {
    expect(refusalsFor(manifest((m) => (grammarOf(m).completionWords = {})))).toEqual([
      refusal("too-few", `${ENGINE}/sqlText/grammar/completionWords`),
    ]);
  });

  test("a route that writes a placeholder and leaves params out is refused as console-route-params-mismatch", () => {
    const placeholderAlone = consoleManifest();
    delete consoleOf(placeholderAlone.engines[0]).routes[0].params;

    expect(refusalsFor(placeholderAlone)).toEqual([
      refusal("console-route-params-mismatch", `${ENGINE}/editor/language/consoleData/routes/0/params`),
    ]);
  });
});

describe("the optional facts of the connection", () => {
  const CONNECTION = "/engines/0/connection";
  /**
   * The fixture's engine with one public text field of its own, `routeNote`, drawn by a text box `control` describes
   * with no icon, its dialog stating `dialogMembers` besides.
   */
  const declaringRouteNote = (m: Json, control: Json, dialogMembers: Json = {}): void => {
    connectionOf(m).fields.push("routeNote");
    connectionOf(m).declaredFields = [
      {
        name: "routeNote",
        class: "public",
        cacheKey: false,
        fingerprint: false,
        agentIdentity: false,
        dialog: { control, save: "typed", ...dialogMembers },
      },
    ];
    dialogOf(m).labels = [{ field: "routeNote", text: "Route note" }];
  };
  const readerPaste = (members: Json = {}) => ({
    reader: "pasteReader",
    formats: ["exampledb://"],
    claims: ["exampledb://"],
    ...members,
  });
  const formPaste = (members: Json = {}) => ({
    formats: ["exampledb://"],
    urlForm: { schemes: [{ scheme: "exampledb", defaultPort: 7443 }], ...members },
  });
  // Each converted member by its path, the oneOf parent that also matches none of its shapes where there is one, a
  // change that leaves it out and a change that states its default (#3247): absence is the member's only spelling of
  // none, and its default stated is refused as default-stated.
  const converted: readonly (readonly [string, string | null, (m: Json) => void, (m: Json) => void])[] = [
    [
      "connectionString/paste/catchAll",
      null,
      (m) => (connectionStringOf(m).paste = readerPaste()),
      (m) => (connectionStringOf(m).paste = readerPaste({ catchAll: false })),
    ],
    [
      "connectionString/paste/urlForm/queryParameter",
      null,
      (m) => (connectionStringOf(m).paste = formPaste()),
      (m) => (connectionStringOf(m).paste = formPaste({ queryParameter: null })),
    ],
    [
      "declaredFields/0/dialog/control/monospace",
      // A box drawn in the dialog's own font leaves monospace out (#3309); false is no value the control admits.
      "declaredFields/0/dialog",
      (m) => declaringRouteNote(m, { kind: "text", typing: "free" }),
      (m) => declaringRouteNote(m, { kind: "text", typing: "free", monospace: false }),
    ],
    [
      "declaredFields/0/dialog/control/numeric",
      // The control is a branch of the dialog's oneOf, so a value no branch admits fails every branch.
      "declaredFields/0/dialog",
      (m) => declaringRouteNote(m, { kind: "text", typing: "free" }),
      (m) => declaringRouteNote(m, { kind: "text", typing: "free", numeric: false }),
    ],
    [
      "declaredFields/0/dialog/icon",
      // A dialog drawn with no icon leaves it out (#3185); null is no icon the dialog's shape admits.
      "declaredFields/0/dialog",
      (m) => declaringRouteNote(m, { kind: "text", typing: "free" }),
      (m) => declaringRouteNote(m, { kind: "text", typing: "free" }, { icon: null }),
    ],
    [
      "declaredFields/0/dialog/advanced",
      // A field drawn in the open leaves advanced out (#3309); false is no value the dialog's shape admits.
      "declaredFields/0/dialog",
      (m) => declaringRouteNote(m, { kind: "text", typing: "free" }),
      (m) => declaringRouteNote(m, { kind: "text", typing: "free" }, { advanced: false }),
    ],
    [
      "dialog/shownWhen",
      null,
      // The dialog states an order, so it is a record of its own with or without its conditions.
      (m) => (connectionOf(m).dialog = { order: ["host"] }),
      (m) => (connectionOf(m).dialog = { order: ["host"], shownWhen: [] }),
    ],
    ["import", null, (m) => delete connectionOf(m).import, (m) => (connectionOf(m).import = null)],
    // A field rule that checks no length leaves its range out (#3253).
    [
      "fieldRules/0/charRange",
      null,
      (m) => (connectionOf(m).fieldRules = [fieldRule("host", { required: "Enter a host." })]),
      (m) => (connectionOf(m).fieldRules = [fieldRule("host", { required: "Enter a host.", charRange: null })]),
    ],
  ];

  test.each(converted)(
    "a manifest that leaves out %s is admitted, and one stating its default is refused as default-stated",
    (member, parent, leaveOut, stateNone) => {
      expect(refusalsFor(manifest(leaveOut))).toEqual([]);
      expect(refusalsFor(manifest(stateNone))).toEqual([
        ...(parent === null ? [] : [refusal("no-variant", `${CONNECTION}/${parent}`)]),
        refusal("default-stated", `${CONNECTION}/${member}`),
      ]);
    },
  );

  // Each deleted member is named by a function the package would export: no engine stated one and Studio bound none,
  // so each is gone from the schema and refused as any unknown key is (#3247).
  test("a manifest stating a host hint, a host identity, a URL TLS reader or a field rule check is refused as an unknown key", () => {
    const stated = (change: (m: Json) => void) => refusalsFor(manifest(change));

    expect(stated((m) => (connectionOf(m).hostHint = "hostHint"))).toEqual([
      refusal("unknown-key", CONNECTION, "hostHint"),
    ]);
    expect(stated((m) => (connectionOf(m).hostIdentity = "hostIdentity"))).toEqual([
      refusal("unknown-key", CONNECTION, "hostIdentity"),
    ]);
    expect(stated((m) => Object.assign(connectionStringOf(m), { urlTls: "urlTls", paste: readerPaste() }))).toEqual([
      refusal("unknown-key", `${CONNECTION}/connectionString`, "urlTls"),
    ]);
    expect(
      stated((m) => (connectionOf(m).fieldRules = [{ field: "host", required: "Enter a host.", check: "hostCheck" }])),
    ).toEqual([refusal("unknown-key", `${CONNECTION}/fieldRules/0`, "check")]);
  });

  /** The fixture's engine with one public text field of its own, `routeNote`, whose dialog is a free text box. */
  const declaringOwnField = (m: Json, members: Json = {}): void => {
    connectionOf(m).fields.push("routeNote");
    connectionOf(m).declaredFields = [
      {
        name: "routeNote",
        class: "public",
        cacheKey: false,
        fingerprint: false,
        agentIdentity: false,
        dialog: { control: { kind: "text", typing: "free" }, save: "typed" },
        ...members,
      },
    ];
    dialogOf(m).labels = [{ field: "routeNote", text: "Route note" }];
  };
  /** A paste reading a URL form of one scheme that states neither a reader, nor user and database, nor a TLS mode. */
  const bareFormPaste = (form: Json = {}, scheme: Json = {}, paste: Json = {}) => ({
    formats: ["exampledb://"],
    urlForm: { schemes: [{ scheme: "exampledb", defaultPort: 7443, ...scheme }], ...form },
    ...paste,
  });
  // Each member stage 4.3 of #3252 converts, by its path, a change that leaves it out and a change that states its
  // default: absence is the member's only spelling of none, and its default stated is refused as default-stated alone,
  // since its shape refuses the same pointer. The fixture states none of its connection string's members, so it leaves
  // the record out where a row leaves one of them out (#3253).
  const leftOutWhereNone: readonly (readonly [string, (m: Json) => void, (m: Json) => void])[] = [
    ["declaredFields", (m) => delete connectionOf(m).declaredFields, (m) => (connectionOf(m).declaredFields = [])],
    ["declaredFields/0/resolvable", (m) => declaringOwnField(m), (m) => declaringOwnField(m, { resolvable: false })],
    ["declaredFields/0/cosmetic", (m) => declaringOwnField(m), (m) => declaringOwnField(m, { cosmetic: false })],
    ["seedOnly", (m) => delete connectionOf(m).seedOnly, (m) => (connectionOf(m).seedOnly = null)],
    [
      "connectionString/dialogOffersUri",
      (m) => delete connectionOf(m).connectionString,
      (m) => (connectionStringOf(m).dialogOffersUri = false),
    ],
    [
      "connectionString/scheme",
      (m) => delete connectionOf(m).connectionString,
      (m) => (connectionStringOf(m).scheme = null),
    ],
    [
      "connectionString/paste",
      (m) => delete connectionOf(m).connectionString,
      (m) => (connectionStringOf(m).paste = null),
    ],
    [
      "connectionString/paste/reader",
      (m) => (connectionStringOf(m).paste = bareFormPaste()),
      (m) => (connectionStringOf(m).paste = bareFormPaste({}, {}, { reader: null })),
    ],
    [
      "connectionString/paste/urlForm/schemes/0/tls",
      (m) => (connectionStringOf(m).paste = bareFormPaste()),
      (m) => (connectionStringOf(m).paste = bareFormPaste({}, { tls: null })),
    ],
    [
      "connectionString/paste/urlForm/user",
      (m) => (connectionStringOf(m).paste = bareFormPaste()),
      (m) => (connectionStringOf(m).paste = bareFormPaste({ user: false })),
    ],
    [
      "connectionString/paste/urlForm/database",
      (m) => (connectionStringOf(m).paste = bareFormPaste()),
      (m) => (connectionStringOf(m).paste = bareFormPaste({ database: false })),
    ],
    ["agentCredential", (m) => delete connectionOf(m).agentCredential, (m) => (connectionOf(m).agentCredential = null)],
    ...(["labels", "hints", "placeholders", "options"] as const).map(
      (list) =>
        [
          `dialog/${list}`,
          // The dialog states an order, so it is a record of its own with or without the list.
          (m: Json) => (connectionOf(m).dialog = { order: ["host"] }),
          (m: Json) => (connectionOf(m).dialog = { order: ["host"], [list]: [] }),
        ] as const,
    ),
    ["hostUriSchemes", (m) => delete connectionOf(m).hostUriSchemes, (m) => (connectionOf(m).hostUriSchemes = [])],
  ];

  test.each(leftOutWhereNone)(
    "a manifest that leaves out %s is admitted, and one stating its default is refused as default-stated",
    (member, leaveOut, stateNone) => {
      expect(refusalsFor(manifest(leaveOut))).toEqual([]);
      expect(refusalsFor(manifest(stateNone))).toEqual([refusal("default-stated", `${CONNECTION}/${member}`)]);
    },
  );

  /** A dialog that states one label and `members`, so it is a record of its own whichever members it leaves out. */
  const labelledDialog = (members: Json = {}) => ({ labels: [{ field: "host", text: "Server" }], ...members });
  // Each member stage 4.5 of #3252 converts under the amended rule, by its path, a change that leaves it out and a change
  // that states its default, refused as default-stated alone.
  const leftOutUnderAmendedRule: readonly (readonly [string, (m: Json) => void, (m: Json) => void])[] = [
    [
      "dialog/order",
      (m) => (connectionOf(m).dialog = labelledDialog()),
      (m) => (connectionOf(m).dialog = labelledDialog({ order: [] })),
    ],
    [
      "dialog/absentValues",
      (m) => (connectionOf(m).dialog = labelledDialog()),
      (m) => (connectionOf(m).dialog = labelledDialog({ absentValues: [] })),
    ],
    [
      "readsTrustMaterial",
      (m) => delete connectionOf(m).readsTrustMaterial,
      (m) => (connectionOf(m).readsTrustMaterial = false),
    ],
    ["serverLevel", (m) => delete connectionOf(m).serverLevel, (m) => (connectionOf(m).serverLevel = null)],
  ];

  test.each(leftOutUnderAmendedRule)(
    "a manifest that leaves out %s is admitted, and one stating its default is refused as default-stated",
    (member, leaveOut, stateNone) => {
      expect(refusalsFor(manifest(leaveOut))).toEqual([]);
      expect(refusalsFor(manifest(stateNone))).toEqual([refusal("default-stated", `${CONNECTION}/${member}`)]);
    },
  );

  // Each engine-authored guard the stage after 4.4 of #3252 converts (the lead's third amendment, L2 Q1), and the connect
  // budget (L2 Q2), by its path, a change that leaves it out and a change that states its default, refused as
  // default-stated alone: every stated value is a refusal, caution, check or budget only the engine's author writes.
  const leftOutEngineAuthored: readonly (readonly [string, (m: Json) => void, (m: Json) => void])[] = [
    ["refused", (m) => delete connectionOf(m).refused, (m) => (connectionOf(m).refused = [])],
    [
      "connectionString/seedCheck",
      (m) => delete connectionOf(m).connectionString,
      (m) => (connectionStringOf(m).seedCheck = null),
    ],
    [
      "credentialWarnings",
      (m) => delete connectionOf(m).credentialWarnings,
      (m) => (connectionOf(m).credentialWarnings = []),
    ],
    ["fieldRules", (m) => delete connectionOf(m).fieldRules, (m) => (connectionOf(m).fieldRules = [])],
    [
      "fieldRules/0/required",
      (m) => (connectionOf(m).fieldRules = [fieldRule("host", { format: format("^[a-z]+$") })]),
      (m) => (connectionOf(m).fieldRules = [fieldRule("host", { format: format("^[a-z]+$"), required: null })]),
    ],
    [
      "fieldRules/0/format",
      (m) => (connectionOf(m).fieldRules = [fieldRule("host", { required: "Enter a host." })]),
      (m) => (connectionOf(m).fieldRules = [fieldRule("host", { required: "Enter a host.", format: null })]),
    ],
    ["connectBudgetMs", (m) => delete connectionOf(m).connectBudgetMs, (m) => (connectionOf(m).connectBudgetMs = null)],
  ];

  test.each(leftOutEngineAuthored)(
    "a manifest that leaves out %s is admitted, and one stating its default is refused as default-stated",
    (member, leaveOut, stateNone) => {
      expect(refusalsFor(manifest(leaveOut))).toEqual([]);
      expect(refusalsFor(manifest(stateNone))).toEqual([refusal("default-stated", `${CONNECTION}/${member}`)]);
    },
  );

  // A connection string names the engine's file only where the engine opens one (#3253): the acceptance is left out
  // where the file is named by its database alone, and the record where the engine states none of its members.
  test("a manifest that leaves out connectionString/accepted is admitted, and one stating its default is refused as default-stated", () => {
    const pasting = (members: Json) => (m: Json) =>
      (connectionOf(m).connectionString = { paste: readerPaste(), ...members });
    expect(refusalsFor(manifest(pasting({})))).toEqual([]);
    expect(refusalsFor(manifest(pasting({ accepted: false })))).toEqual([
      refusal("default-stated", `${CONNECTION}/connectionString/accepted`),
    ]);
  });

  test("a manifest that leaves the connection string out is admitted, and an empty connection string record is refused as too-few", () => {
    expect(refusalsFor(manifest((m) => delete connectionOf(m).connectionString))).toEqual([]);
    expect(refusalsFor(manifest((m) => (connectionOf(m).connectionString = {})))).toEqual([
      refusal("too-few", `${CONNECTION}/connectionString`),
    ]);
  });

  test("an engine that opens a local file and lists connectionString without accepting it is refused as local-file-string-unchecked", () => {
    const opening = (change: (m: Json) => void) =>
      manifest((m) => {
        connectionOf(m).opensLocalFile = true;
        change(m);
      });
    const listing = (m: Json) => connectionOf(m).fields.push("connectionString");
    const listed = manifest(listing);
    const index = connectionOf(listed).fields.indexOf("connectionString");

    expect(refusalsFor(opening(listing))).toEqual([
      refusal("local-file-string-unchecked", `${CONNECTION}/fields/${index}`),
    ]);
    // It accepts the string, so the file admission reads the file's name from it.
    expect(
      refusalsFor(
        opening((m) => {
          listing(m);
          connectionOf(m).connectionString = { accepted: true };
        }),
      ),
    ).toEqual([]);
    // It lists no connectionString, so its file is named by its database.
    expect(refusalsFor(opening(() => {}))).toEqual([]);
    // It opens no local file, so the string is handed on as its field.
    expect(refusalsFor(listed)).toEqual([]);
  });

  test("an engine that opens no local file and states accepted is refused as connection-string-accepted-unread", () => {
    const accepting = (change: (m: Json) => void) =>
      manifest((m) => {
        connectionOf(m).connectionString = { accepted: true };
        change(m);
      });
    const at = `${CONNECTION}/connectionString/accepted`;

    expect(refusalsFor(accepting(() => {}))).toEqual([refusal("connection-string-accepted-unread", at)]);
    expect(refusalsFor(accepting((m) => connectionOf(m).fields.push("connectionString")))).toEqual([
      refusal("connection-string-accepted-unread", at),
    ]);
  });

  // Each default the dialog fills in is left out where it fills in nothing, and the record where it fills in neither.
  test.each([
    ["defaults/port", { host: "localhost" }, { host: "localhost", port: null }],
    ["defaults/host", { port: 7000 }, { port: 7000, host: null }],
  ])(
    "a manifest that leaves out %s is admitted, and one stating its default is refused as default-stated",
    (member, leftOut, stated) => {
      expect(refusalsFor(manifest((m) => (connectionOf(m).defaults = leftOut)))).toEqual([]);
      expect(refusalsFor(manifest((m) => (connectionOf(m).defaults = stated)))).toEqual([
        refusal("default-stated", `${CONNECTION}/${member}`),
      ]);
    },
  );

  test("a manifest that leaves the defaults out is admitted, and an empty defaults record is refused as too-few", () => {
    expect(refusalsFor(manifest((m) => delete connectionOf(m).defaults))).toEqual([]);
    expect(refusalsFor(manifest((m) => (connectionOf(m).defaults = {})))).toEqual([
      refusal("too-few", `${CONNECTION}/defaults`),
    ]);
  });

  test("a manifest that leaves the dialog out is admitted, and an empty dialog is refused as too-few", () => {
    expect(refusalsFor(manifest((m) => delete connectionOf(m).dialog))).toEqual([]);
    expect(refusalsFor(manifest((m) => (connectionOf(m).dialog = {})))).toEqual([
      refusal("too-few", `${CONNECTION}/dialog`),
    ]);
  });

  test("a seed-only block stating a projection refusal is refused as an unknown key", () => {
    // Nothing read the sentence since the served records replaced the generated catalog: another engine's seed carrying
    // a seed-only field is refused at load, and its projection copies only the fields its own engine declares.
    const stated = manifest(
      (m) =>
        (connectionOf(m).seedOnly = {
          fields: ["database"],
          scope: "each",
          refusal: "{field} is ExampleDB only.",
          projectionRefusal: 'Seed connection "{id}" of type "{type}" carries an ExampleDB field.',
        }),
    );

    expect(refusalsFor(stated)).toEqual([refusal("unknown-key", `${CONNECTION}/seedOnly`, "projectionRefusal")]);
  });

  test("a manifest stating connection/agentCredential/form is refused as an unknown key", () => {
    // The seed credential's form is read from the agent credential form request (seedAgentCredentialForm), the one
    // statement of it, so a form stated beside the request is a second statement and is refused.
    const stated = manifest((m) => (connectionOf(m).agentCredential = { form: "pair", supersededBy: [] }));

    expect(policyOf(stated).agentCredentialForm).toBe("pair");
    expect(refusalsFor(stated)).toEqual([refusal("unknown-key", `${CONNECTION}/agentCredential`, "form")]);
  });
});

describe("the optional facts of the object model and the editor's dialect", () => {
  const ENGINE = "/engines/0";
  /** The model's agent walk scope reading the session's default container, then `members`. */
  const sessionDefaultScope = (members: Json = {}) => ({ mode: "session-default", ...members });
  // Each converted member by its path, the oneOf parent that also matches none of its shapes where there is one, a
  // change that leaves it out and a change that states its default (#3247): absence is the member's only spelling of
  // none, and its default stated is refused as default-stated. Each change is made to the fixture whose package offers
  // objects.tree and whose engine states `objectModel()`.
  const converted: readonly (readonly [string, string | null, (m: Json) => void, (m: Json) => void])[] = [
    ["objects/rowActions", null, (m) => delete objectsOf(m).rowActions, (m) => (objectsOf(m).rowActions = [])],
    [
      "objects/tablesNeedContainer",
      null,
      (m) => delete objectsOf(m).tablesNeedContainer,
      (m) => (objectsOf(m).tablesNeedContainer = false),
    ],
    [
      "objects/objectKinds/0/group",
      null,
      (m) => delete objectsOf(m).objectKinds[0].group,
      (m) => (objectsOf(m).objectKinds[0].group = null),
    ],
    [
      "objects/agentWalkScope/alsoWalk",
      // The scope is a branch of the member's oneOf with null, so a value no branch admits fails every branch.
      "objects/agentWalkScope",
      (m) => (objectsOf(m).agentWalkScope = sessionDefaultScope()),
      (m) => (objectsOf(m).agentWalkScope = sessionDefaultScope({ alsoWalk: [] })),
    ],
    ["objects/keyScan", null, (m) => delete objectsOf(m).keyScan, (m) => (objectsOf(m).keyScan = null)],
    [
      "editor/dialect/offersColumnProfiling",
      null,
      (m) => (editorOf(m).dialect = dialect()),
      (m) => (editorOf(m).dialect = { ...dialect(), offersColumnProfiling: false }),
    ],
    // A row whose history keeps a statement as typed leaves its mask out (#3253).
    [
      "editor/dialect/historyMask",
      null,
      (m) => (editorOf(m).dialect = dialect(null)),
      (m) => (editorOf(m).dialect = { ...dialect(null), historyMask: null }),
    ],
    // A row whose result export menu offers the SQL formats leaves the withholding out (#3253).
    [
      "editor/dialect/withholdsSqlExport",
      null,
      (m) => (editorOf(m).dialect = dialect()),
      (m) => (editorOf(m).dialect = { ...dialect(), withholdsSqlExport: false }),
    ],
  ];

  test.each(converted)(
    "a manifest that leaves out %s is admitted, and one stating its default is refused as default-stated",
    (member, parent, leaveOut, stateNone) => {
      expect(refusalsFor(modelled(leaveOut))).toEqual([]);
      expect(refusalsFor(modelled(stateNone))).toEqual([
        ...(parent === null ? [] : [refusal("no-variant", `${ENGINE}/${parent}`)]),
        refusal("default-stated", `${ENGINE}/${member}`),
      ]);
    },
  );

  test("a manifest stating editor/dialect/offersSqlExport is refused as an unknown key", () => {
    // A row states that it withholds the SQL export, and leaves it out where it offers it, so the offer is gone (#3253).
    for (const offered of [true, false]) {
      const stated = modelled((m) => (editorOf(m).dialect = { ...dialect(), offersSqlExport: offered }));
      expect(refusalsFor(stated)).toEqual([refusal("unknown-key", `${ENGINE}/editor/dialect`, "offersSqlExport")]);
    }
  });
});

describe("the optional facts of the agent overlay and the SQL statements", () => {
  const DIALECT = "/engines/0/agent/overlay/dialect";
  const WINDOW = "/engines/0/sqlStatements/previewTimeWindow";
  /** The fixture's engine stating SQL statement facts at their none values but a preview window, then `members`. */
  const windowed = (members: Json = {}) =>
    manifest((m) => {
      m.engines[0].sqlStatements = {
        identifierQuoting: null,
        terminator: "semicolon",
        previewTimeWindow: { column: "acme_at", since: "acme_now() - 7", note: "Reads the newest window.", ...members },
        selectRowBound: "limit",
        constantPredicate: true,
        multiRowInsert: true,
        countExpression: "COUNT(*)",
        requestFunctions: null,
      };
    });
  // Each converted member by its pointer, the manifest that leaves it out and the manifest that states its default
  // (#3247): absence is the member's only spelling of none, and its default stated is refused as default-stated.
  const converted: readonly (readonly [string, () => Json, () => Json])[] = [
    [
      `${DIALECT}/catalogRead/retry`,
      () => dialected((m) => delete sqlDialectOf(m).catalogRead.retry),
      () => dialected((m) => (sqlDialectOf(m).catalogRead.retry = null)),
    ],
    [
      `${DIALECT}/profileComposition/uncountableType`,
      () => dialected((m) => delete sqlDialectOf(m).profileComposition.uncountableType),
      () => dialected((m) => (sqlDialectOf(m).profileComposition.uncountableType = null)),
    ],
    [`${WINDOW}/examples`, () => windowed(), () => windowed({ examples: [] })],
    // The plan reading (#3255): an engine that states none is unverified, and one that leaves costed out is uncosted.
    [`${DIALECT}/planReading`, () => dialected(() => {}), () => dialected((m) => (sqlDialectOf(m).planReading = null))],
    [
      `${DIALECT}/planReading/costed`,
      () => dialected((m) => (sqlDialectOf(m).planReading = { summarise: "planSummarise" })),
      () => dialected((m) => (sqlDialectOf(m).planReading = { summarise: "planSummarise", costed: false })),
    ],
  ];

  test.each(converted)(
    "a manifest that leaves out %s is admitted, and one stating its default is refused as default-stated",
    (pointer, leftOut, statedDefault) => {
      expect(refusalsFor(leftOut())).toEqual([]);
      expect(refusalsFor(statedDefault())).toEqual([refusal("default-stated", pointer)]);
    },
  );

  test("a plan reading that leaves out summarise is refused as missing-key", () => {
    expect(refusalsFor(dialected((m) => (sqlDialectOf(m).planReading = { costed: true })))).toEqual([
      refusal("missing-key", `${DIALECT}/planReading`, "summarise"),
    ]);
  });

  test("a plan reading stated beside no estimating plan is refused as plan-reading-without-estimate", () => {
    const read = { summarise: "planSummarise", costed: true };
    const stated = dialected((m) => {
      delete sqlDialectOf(m).planEstimate;
      sqlDialectOf(m).planReading = read;
    });

    expect(refusalsFor(stated)).toEqual([refusal("plan-reading-without-estimate", `${DIALECT}/planReading`)]);
    expect(validator.validateEngine(stated.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("plan-reading-without-estimate", "/agent/overlay/dialect/planReading")],
    });
    expect(refusalsFor(dialected((m) => (sqlDialectOf(m).planReading = read)))).toEqual([]);
  });

  // Studio bound no grounding derivation and ran no package's SQL generator function, so no engine stated either and
  // a package that did was refused; both are gone from the schema and refused as any unknown key is (#3247).
  test("a manifest stating a grounding derivation or SQL generator forms is refused as an unknown key", () => {
    expect(refusalsFor(dialected((m) => (agentOf(m).overlay.grounding = null)))).toEqual([
      refusal("unknown-key", "/engines/0/agent/overlay", "grounding"),
    ]);
    expect(refusalsFor(manifest((m) => (m.engines[0].sqlGenerators = null)))).toEqual([
      refusal("unknown-key", "/engines/0", "sqlGenerators"),
    ]);
  });
});

describe("the optional facts of the object model", () => {
  const OBJECTS = "/engines/0/objects";
  // Each converted member by its pointer under the model, a change that removes it and a change that states its default
  // (#3252): absence is the member's only spelling of none, and its default stated is refused as default-stated. The
  // fixture's kind 0 is a relation with columns and kind 1 a kind without columns attached to it.
  const kindMember = (index: number, member: string, none: unknown) =>
    [
      `objectKinds/${index}/${member}`,
      (model: Json) => delete model.objectKinds[index][member],
      (model: Json) => (model.objectKinds[index][member] = none),
    ] as const;
  const converted: readonly (readonly [string, (model: Json) => void, (model: Json) => void])[] = [
    kindMember(0, "sourceLanguage", null),
    kindMember(1, "hasColumns", false),
    kindMember(0, "acceptsSourceEdits", false),
    kindMember(0, "childKinds", []),
    kindMember(0, "attachedTo", null),
    kindMember(0, "acceptsRowWrites", false),
    kindMember(0, "countIsListing", false),
    ["maskedNameKinds", (model) => delete model.maskedNameKinds, (model) => (model.maskedNameKinds = [])],
  ];

  test.each(converted)(
    "a manifest that leaves out %s is admitted, and one stating its default is refused as default-stated",
    (pointer, leaveOut, stateNone) => {
      expect(refusalsFor(modelled((m) => leaveOut(objectsOf(m))))).toEqual([]);
      expect(refusalsFor(modelled((m) => stateNone(objectsOf(m))))).toEqual([
        refusal("default-stated", `${OBJECTS}/${pointer}`),
      ]);
    },
  );

  test("a manifest that leaves out agentWalkScope/whenNoDefault is admitted, and one stating its default is refused as default-stated", () => {
    const scoped = (whenNoDefault: Json) =>
      modelled((m) => (objectsOf(m).agentWalkScope = { mode: "session-default", ...whenNoDefault }));

    expect(refusalsFor(scoped({}))).toEqual([]);
    // The member is under a oneOf parent, which also matches none of its shapes.
    expect(refusalsFor(scoped({ whenNoDefault: null }))).toEqual([
      refusal("no-variant", `${OBJECTS}/agentWalkScope`),
      refusal("default-stated", `${OBJECTS}/agentWalkScope/whenNoDefault`),
    ]);
  });

  test("a manifest stating an object kind's hasSource is refused as an unknown key", () => {
    // Whether a kind has source is whether it states its source language, so the restated fact is gone (#3252).
    for (const hasSource of [true, false]) {
      const stated = modelled((m) => (objectsOf(m).objectKinds[0].hasSource = hasSource));
      expect(refusalsFor(stated)).toEqual([refusal("unknown-key", `${OBJECTS}/objectKinds/0`, "hasSource")]);
    }
  });
});

describe("the optional facts of the editor", () => {
  const EDITOR = "/engines/0/editor";
  /** A dialect row that offers nothing, masks nothing and states no request templates, then `members`. */
  const row = (members: Json = {}) => ({ name: "kubectl", ...members });
  /** Implicit commit statements of one sequence, then `members`. */
  const committing = (members: Json = {}) => ({ statements: ["CREATE"], ...members });
  /** An editor that states an explain format and a plan of `members`. */
  const planned = (editor: Json, members: Json | null) => {
    editor.explainFormat = "acme-json";
    editor.plan = members;
  };
  // Each converted member by its pointer under the editor, a change that leaves it out and a change that states its
  // default (#3252): absence is the member's only spelling of none, and its default stated is refused as
  // default-stated.
  const converted: readonly (readonly [string, (editor: Json) => void, (editor: Json) => void])[] = [
    ["fenceAliases", (editor) => delete editor.fenceAliases, (editor) => (editor.fenceAliases = [])],
    ["explainFormat", (editor) => delete editor.explainFormat, (editor) => (editor.explainFormat = null)],
    [
      "dialect/offersCodeGeneration",
      (editor) => (editor.dialect = row()),
      (editor) => (editor.dialect = row({ offersCodeGeneration: false })),
    ],
    [
      "dialect/offersCountQuery",
      (editor) => (editor.dialect = row()),
      (editor) => (editor.dialect = row({ offersCountQuery: false })),
    ],
    [
      "dialect/generators",
      (editor) => (editor.dialect = row()),
      (editor) => (editor.dialect = row({ generators: null })),
    ],
    [
      "implicitCommit/exceptions",
      (editor) => (editor.implicitCommit = committing()),
      (editor) => (editor.implicitCommit = committing({ exceptions: [] })),
    ],
    // The plan's members (#3255): an engine that states no plan, or a plan that leaves a member out, reads it at its
    // absent reading.
    ["plan", (editor) => (editor.explainFormat = "acme-json"), (editor) => planned(editor, null)],
    [
      "plan/statement",
      (editor) => planned(editor, { render: "planRender" }),
      (editor) => planned(editor, { render: "planRender", statement: null }),
    ],
    [
      "plan/render",
      (editor) => planned(editor, { statement: "planStatement" }),
      (editor) => planned(editor, { statement: "planStatement", render: null }),
    ],
    [
      "plan/background",
      (editor) => planned(editor, { statement: "planStatement" }),
      (editor) => planned(editor, { statement: "planStatement", background: false }),
    ],
    [
      "plan/liveEstimate",
      (editor) => planned(editor, { statement: "planStatement" }),
      (editor) => planned(editor, { statement: "planStatement", liveEstimate: false }),
    ],
  ];

  test.each(converted)(
    "a manifest that leaves out %s is admitted, and one stating its default is refused as default-stated",
    (pointer, leaveOut, stateNone) => {
      expect(refusalsFor(manifest((m) => leaveOut(editorOf(m))))).toEqual([]);
      expect(refusalsFor(manifest((m) => stateNone(editorOf(m))))).toEqual([
        refusal("default-stated", `${EDITOR}/${pointer}`),
      ]);
    },
  );

  test("an empty plan record is refused as too-few", () => {
    expect(refusalsFor(manifest((m) => planned(editorOf(m), {})))).toEqual([refusal("too-few", `${EDITOR}/plan`)]);
  });

  test("a plan stated beside no explain format is refused as plan-without-format", () => {
    const stated = manifest((m) => (editorOf(m).plan = { statement: "planStatement", background: true }));

    expect(refusalsFor(stated)).toEqual([refusal("plan-without-format", `${EDITOR}/plan`)]);
    expect(validator.validateEngine(stated.engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("plan-without-format", "/editor/plan")],
    });
    expect(
      refusalsFor(manifest((m) => planned(editorOf(m), { statement: "planStatement", background: true }))),
    ).toEqual([]);
  });

  test("a manifest stating an editor language's console is refused as an unknown key", () => {
    // Whether a language is a console is whether it states console data, so the restated fact is gone (#3252).
    for (const value of [true, false]) {
      const stated = manifest((m) => (editorOf(m).language.console = value));
      expect(refusalsFor(stated)).toEqual([refusal("unknown-key", `${EDITOR}/language`, "console")]);
    }
  });
});

describe("the optional facts of the facets", () => {
  const FACETS = "/engines/0/facets";
  // Each converted member by its pointer under the facets, a change that leaves it out and a change that states its
  // default (#3252): absence is the member's only spelling of none, and its default stated is refused as
  // default-stated. A spec's member is read on the fixture's engine offering maintenance in every shipped shape.
  const converted: readonly (readonly [string, (m: Json) => void, (m: Json) => void])[] = [
    ["maintenance", (m) => delete facetsOf(m).maintenance, (m) => (facetsOf(m).maintenance = [])],
    ["maintenanceSpecs", (m) => delete facetsOf(m).maintenanceSpecs, (m) => (facetsOf(m).maintenanceSpecs = [])],
    ["agentReadings", (m) => delete facetsOf(m).agentReadings, (m) => (facetsOf(m).agentReadings = [])],
    [
      "maintenanceSpecs/1/perEntity",
      (m) => withMaintenance(m),
      (m) => {
        withMaintenance(m);
        maintenanceSpecsOf(m)[1].perEntity = false;
      },
    ],
    [
      "maintenanceSpecs/2/global",
      (m) => withMaintenance(m),
      (m) => {
        withMaintenance(m);
        maintenanceSpecsOf(m)[2].global = false;
      },
    ],
    [
      "maintenanceSpecs/0/title",
      (m) => withMaintenance(m),
      (m) => {
        withMaintenance(m);
        maintenanceSpecsOf(m)[0].title = null;
      },
    ],
    [
      "maintenanceSpecs/0/description",
      (m) => withMaintenance(m),
      (m) => {
        withMaintenance(m);
        maintenanceSpecsOf(m)[0].description = null;
      },
    ],
  ];

  test.each(converted)(
    "a manifest that leaves out %s is admitted, and one stating its default is refused as default-stated",
    (pointer, leaveOut, stateNone) => {
      expect(refusalsFor(manifest(leaveOut))).toEqual([]);
      expect(refusalsFor(manifest(stateNone))).toEqual([refusal("default-stated", `${FACETS}/${pointer}`)]);
    },
  );

  test("a maintenance list with no spec for an operation it lists is still refused when the specs are left out", () => {
    const unspecified = manifest((m) => {
      facetsOf(m).maintenance = ["vacuum", "kill"];
      delete facetsOf(m).maintenanceSpecs;
    });

    expect(refusalsFor(unspecified)).toEqual([
      refusal("maintenance-spec-missing", `${FACETS}/maintenance/0`),
      refusal("maintenance-spec-missing", `${FACETS}/maintenance/1`),
    ]);
  });

  test("a description on a spec placed over the whole database alone with no title is refused as maintenance-description-undrawn, and one a card or a row draws is admitted", () => {
    const described = (index: number, members: Json) =>
      manifest((m) => {
        withMaintenance(m);
        respecified(maintenanceSpecsOf(m)[index], { description: "Checks every table of the database.", ...members });
      });

    // The check spec is placed over the whole database alone and states no title, so no card draws its description.
    expect(refusalsFor(described(1, {}))).toEqual([
      refusal("maintenance-description-undrawn", `${MAINTENANCE_SPECS}/1/description`),
    ]);
    // With a title it is the body of its card, and a spec placed on a row draws it in the row's dialog.
    expect(refusalsFor(described(1, { title: "Check Database" }))).toEqual([]);
    expect(refusalsFor(described(0, {}))).toEqual([]);
    expect(refusalsFor(described(2, {}))).toEqual([]);
  });

  test("the undrawn description's refusal names the pointer and says why nothing draws it", () => {
    expect(refusalSentence(refusal("maintenance-description-undrawn", `${MAINTENANCE_SPECS}/1/description`))).toBe(
      `The maintenance description at ${MAINTENANCE_SPECS}/1/description is on a spec placed over the whole database alone with no title, so no card, typed dialog or row's dialog draws it: state a title or leave the description out.`,
    );
  });
});

describe("the optional facts of the agent", () => {
  /** The Kafka-shaped fixture, whose engine speaks a language of a family with no dialect, changed by `change`. */
  const spoken = (change: (m: Json) => void) => {
    const changed = kafkaManifest();
    change(changed);
    return changed;
  };
  // Each converted member by its pointer, the manifest that leaves it out and the manifest that states its default
  // (#3252): absence is the member's only spelling of none, and its default stated is refused as default-stated. The
  // statement language is left out with the agent it is the last member of; the overlay and its dialect on the Kafka
  // fixture, whose family binds no dialect; the dialect's members on the fixture's engine as an SQL engine.
  const converted: readonly (readonly [string, () => Json, () => Json])[] = [
    [
      "/engines/0/agent/statementLanguage",
      () => manifest((m) => delete m.engines[0].agent),
      () => manifest((m) => (m.engines[0].agent = { statementLanguage: null })),
    ],
    [OVERLAY, () => spoken((m) => delete agentOf(m).overlay), () => spoken((m) => (agentOf(m).overlay = null))],
    [
      DIALECT,
      () => spoken((m) => delete agentOf(m).overlay),
      () => spoken((m) => (agentOf(m).overlay = { dialect: null })),
    ],
    [
      `${DIALECT}/catalogRead/declaredSchema`,
      () => dialected((m) => delete sqlDialectOf(m).catalogRead.declaredSchema),
      () => dialected((m) => (sqlDialectOf(m).catalogRead.declaredSchema = null)),
    ],
    [
      `${DIALECT}/catalogRead/commandShaped`,
      () => dialected((m) => delete sqlDialectOf(m).catalogRead.commandShaped),
      () => dialected((m) => (sqlDialectOf(m).catalogRead.commandShaped = false)),
    ],
    [
      `${DIALECT}/catalogRead/mapRows`,
      () => dialected((m) => delete sqlDialectOf(m).catalogRead.mapRows),
      () => dialected((m) => (sqlDialectOf(m).catalogRead.mapRows = null)),
    ],
    [
      `${DIALECT}/planEstimate`,
      () => dialected((m) => delete sqlDialectOf(m).planEstimate),
      () => dialected((m) => (sqlDialectOf(m).planEstimate = null)),
    ],
    [
      `${DIALECT}/profileComposition`,
      () => dialected((m) => delete sqlDialectOf(m).profileComposition),
      () => dialected((m) => (sqlDialectOf(m).profileComposition = null)),
    ],
    [
      `${DIALECT}/statistics`,
      () => dialected((m) => delete sqlDialectOf(m).statistics),
      () => dialected((m) => (sqlDialectOf(m).statistics = null)),
    ],
    [
      `${DIALECT}/statistics/probe`,
      () => dialected((m) => delete sqlDialectOf(m).statistics.probe),
      () => dialected((m) => (sqlDialectOf(m).statistics.probe = null)),
    ],
    [
      `${DIALECT}/statistics/limitNote`,
      () => dialected((m) => delete sqlDialectOf(m).statistics.limitNote),
      () => dialected((m) => (sqlDialectOf(m).statistics.limitNote = null)),
    ],
  ];

  test.each(converted)(
    "a manifest that leaves out %s is admitted, and one stating its default is refused as default-stated",
    (pointer, leftOut, statedDefault) => {
      expect(refusalsFor(leftOut())).toEqual([]);
      expect(refusalsFor(statedDefault())).toEqual([refusal("default-stated", pointer)]);
    },
  );

  test("an empty agent and an empty overlay are refused as too-few", () => {
    expect(refusalsFor(manifest((m) => (m.engines[0].agent = {})))).toEqual([refusal("too-few", "/engines/0/agent")]);
    expect(refusalsFor(spoken((m) => (agentOf(m).overlay = {})))).toEqual([refusal("too-few", OVERLAY)]);
  });

  test("an SQL engine that leaves its dialect out is refused as agent-dialect-missing, and statistics beside no catalog read as statistics-without-catalog-read", () => {
    const planning = { relations: true, rules: ["Read one table per statement."] };

    expect(refusalsFor(dialected((m) => delete agentOf(m).overlay))).toEqual([
      refusal("agent-dialect-missing", DIALECT),
    ]);
    expect(refusalsFor(dialected((m) => (agentOf(m).overlay = { planning })))).toEqual([
      refusal("agent-dialect-missing", DIALECT),
    ]);
    const unread = (change: (dialect: Json) => void) =>
      dialected((m) => {
        Object.assign(sqlDialectOf(m), { catalogRead: null, catalogCapture: null });
        change(sqlDialectOf(m));
      });
    expect(refusalsFor(unread(() => undefined))).toEqual([
      refusal("statistics-without-catalog-read", `${DIALECT}/statistics`),
    ]);
    expect(refusalsFor(unread((dialect) => delete dialect.statistics))).toEqual([]);
  });
});

describe("a stated value equal to a member's absent reading", () => {
  const OBJECTS = "/engines/0/objects";
  // Each row: a member #3247 converted, a change stating its absent reading, and the refusals that statement answers: a
  // list of one or more stated empty, a claim that is true or left out stated false, a record with no null branch
  // stated null, and a member under a oneOf parent, whose parent also matches none of its shapes.
  const rows: readonly (readonly [string, (m: Json) => void, readonly SchemaRefusal[]])[] = [
    [
      "a list stated empty",
      (m) => (objectsOf(m).rowActions = []),
      [refusal("default-stated", `${OBJECTS}/rowActions`)],
    ],
    [
      "a claim that is true or left out stated false",
      (m) => (objectsOf(m).tablesNeedContainer = false),
      [refusal("default-stated", `${OBJECTS}/tablesNeedContainer`)],
    ],
    [
      "a record with no null branch stated null",
      (m) => (objectsOf(m).objectKinds[0].group = null),
      [refusal("default-stated", `${OBJECTS}/objectKinds/0/group`)],
    ],
    [
      "a member under a oneOf parent",
      (m) => (objectsOf(m).agentWalkScope = { mode: "session-default", alsoWalk: [] }),
      [
        refusal("no-variant", `${OBJECTS}/agentWalkScope`),
        refusal("default-stated", `${OBJECTS}/agentWalkScope/alsoWalk`),
      ],
    ],
  ];

  test.each(rows)(
    "a stated value equal to a member's absent reading is refused as default-stated at its pointer, and alone where the shape refuses the same pointer: %s",
    (_row, change, refusals) => {
      expect(refusalsFor(modelled(change))).toEqual(refusals);
      // An engine read alone is refused by the same rule, at the pointer under the engine.
      const engine = modelled(change).engines[0];
      const verdict = validator.validateEngine(engine);
      expect(verdict.admitted ? [] : verdict.refusals).toEqual(
        refusals.map((item) => ({ ...item, pointer: item.pointer.slice("/engines/0".length) })),
      );
    },
  );

  test("each item of a list on the member's path is read, and a statement at another value is not refused", () => {
    const stated = modelled((m) => {
      objectsOf(m).objectKinds[1].group = null;
      objectsOf(m).rowActions = [{ id: "inspect", label: "Inspect", kinds: ["item"], activates: false }];
    });

    expect(refusalsFor(stated)).toEqual([refusal("default-stated", `${OBJECTS}/objectKinds/1/group`)]);
  });

  test("the refusal names the pointer and says to remove the member", () => {
    expect(refusalSentence(refusal("default-stated", `${OBJECTS}/rowActions`))).toBe(
      `The value at ${OBJECTS}/rowActions is what leaving the member out already means: remove the member.`,
    );
  });
});

describe("the optional facts of the SQL readers, the SQL writing forms and the SQL statements", () => {
  const ENGINE = "/engines/0";
  /** SQL statement facts stating one fact, a double-quoted name, beside the member a row converts. */
  const statementFacts = (): Json => ({
    identifierQuoting: "double",
    terminator: "semicolon",
    previewTimeWindow: null,
    selectRowBound: "limit",
    constantPredicate: true,
    multiRowInsert: true,
    countExpression: "COUNT(*)",
    requestFunctions: null,
  });
  /** Forms offering the inline row edit and the test data, with the Create Table form `createTable` where stated. */
  const forms = (createTable?: Json | null): Json => ({
    ...(createTable === undefined ? {} : { createTable }),
    inlineRowEdit: "offered",
    testData: "offered",
  });
  /** A Create Table form with its key type and types alone. */
  const plainForm = (): Json => {
    const { keyType, types } = createTableForm();
    return { keyType, types };
  };
  // Each converted member by its pointer, a change that leaves it out and a change that states its default (#3252):
  // absence is the member's only spelling of none, and its default stated is refused as default-stated.
  const converted: readonly (readonly [string, (engine: Json) => void, (engine: Json) => void])[] = [
    [
      "sqlText/completion/readQuotedQualifier",
      (engine) => delete engine.sqlText.completion.readQuotedQualifier,
      (engine) => (engine.sqlText.completion.readQuotedQualifier = null),
    ],
    [
      "sqlText/paging/unpagedEndings",
      (engine) => (engine.sqlText.paging = { clause: "limit-offset" }),
      (engine) => (engine.sqlText.paging = { clause: "limit-offset", unpagedEndings: [] }),
    ],
    [
      "sqlText/readQueryForms/sessionPaging/pagesWithOffset",
      (engine) => (engine.sqlText.readQueryForms = { statements: "a SELECT", sessionPaging: { paging: "LIMIT n" } }),
      (engine) =>
        (engine.sqlText.readQueryForms = {
          statements: "a SELECT",
          sessionPaging: { paging: "LIMIT n", pagesWithOffset: false },
        }),
    ],
    [
      "sqlWriting/export/declareFromSample",
      (engine) => delete writingFactsOf(engine).export.declareFromSample,
      (engine) => (writingFactsOf(engine).export.declareFromSample = null),
    ],
    [
      "sqlWriting/forms/createTable",
      (engine) => (writingFactsOf(engine).forms = forms()),
      (engine) => (writingFactsOf(engine).forms = forms(null)),
    ],
    [
      "sqlWriting/forms/createTable/autoIncrement",
      (engine) => (writingFactsOf(engine).forms = forms({ ...plainForm(), columnConstraints: true })),
      (engine) =>
        (writingFactsOf(engine).forms = forms({ ...plainForm(), columnConstraints: true, autoIncrement: null })),
    ],
    [
      "sqlWriting/forms/createTable/columnConstraints",
      (engine) => (writingFactsOf(engine).forms = forms(plainForm())),
      (engine) => (writingFactsOf(engine).forms = forms({ ...plainForm(), columnConstraints: false })),
    ],
    [
      "sqlStatements/writtenIn",
      (engine) => (engine.sqlStatements = statementFacts()),
      (engine) => (engine.sqlStatements = { ...statementFacts(), writtenIn: null }),
    ],
  ];

  test.each(converted)(
    "a manifest that leaves out %s is admitted, and one stating its default is refused as default-stated",
    (pointer, leaveOut, stateNone) => {
      expect(refusalsFor(manifest((draft) => leaveOut(draft.engines[0])))).toEqual([]);
      // A default stated under the SQL writing's facts fits neither form of the writing, the standard word or the facts
      // (#3253), so it stands beside the segment's no-variant refusal.
      expect(refusalsFor(manifest((draft) => stateNone(draft.engines[0])))).toEqual([
        ...(pointer.startsWith("sqlWriting/") ? [refusal("no-variant", SQL_WRITING)] : []),
        refusal("default-stated", `${ENGINE}/${pointer}`),
      ]);
    },
  );

  test("forms that state no Create Table form and offer neither the inline row edit nor the test data are refused as writing-forms-empty, at their pointer", () => {
    const FORMS = `${SQL_WRITING}/forms`;
    const stating = (stated: Json) => manifest((m) => (sqlWritingOf(m).forms = stated));
    const empty = { inlineRowEdit: "not-offered", testData: "not-offered" };

    expect(refusalsFor(stating(empty))).toEqual([refusal("writing-forms-empty", FORMS)]);
    expect(validator.validateEngine(stating(empty).engines[0])).toEqual({
      admitted: false,
      refusals: [refusal("writing-forms-empty", "/sqlWriting/forms")],
    });
    expect(refusalSentence(refusal("writing-forms-empty", FORMS))).toBe(
      `The forms at ${FORMS} offer nothing: an engine that offers no Create Table form, no inline row edit and no test data leaves the member out.`,
    );
    // Each form offered alone is a fact.
    expect(refusalsFor(stating({ ...empty, inlineRowEdit: "offered" }))).toEqual([]);
    expect(refusalsFor(stating({ ...empty, testData: "offered" }))).toEqual([]);
    expect(refusalsFor(stating({ ...empty, createTable: plainForm() }))).toEqual([]);
  });

  test("a completion reader or a temporal literal named as text fits no form of its slot, read in a manifest or in one engine alone", () => {
    const COMPLETION = `${SQL_TEXT}/completion`;
    const named = manifest((m) => {
      sqlTextOf(m).completion = { formatSegment: "formatSegment", readQuotedQualifier: "readQuotedQualifier" };
      sqlWritingOf(m).temporalLiteral = "temporalLiteral";
    });

    expect(refusalsFor(named)).toEqual([
      refusal("no-variant", `${COMPLETION}/formatSegment`),
      refusal("wrong-type", `${COMPLETION}/readQuotedQualifier`),
      refusal("no-variant", SQL_WRITING),
    ]);
    expect(validator.validateEngine(named.engines[0]).admitted).toBe(false);
  });

  test("a migration stating reasons, in either form, is refused as a key the form does not name", () => {
    // No reader acts on the sentences, so the member is gone (#3252); each form is a branch of the migration's oneOf,
    // so the key fails every branch and the refusal is the segment's no-variant, as any other unknown key is.
    const MIGRATION = `${ENGINE}/migrationDdl`;
    const giving = (form: Json) =>
      manifest((m) => (m.engines[0].migrationDdl = { ...form, reasons: [`${randomUUID()}.`] }));
    const refused = refusedMigrationDdl();

    expect(refusalsFor(giving(migrationDdlOf(manifest())))).toEqual([refusal("no-variant", MIGRATION)]);
    expect(refusalsFor(giving(refused))).toEqual([refusal("no-variant", MIGRATION)]);
    expect(refusalsFor(manifest((m) => (m.engines[0].migrationDdl = refused)))).toEqual([]);
  });
});

describe("the optional claims of the policy and MCP segments", () => {
  const ENGINE = "/engines/0";
  // Each converted claim by its pointer, a change that leaves it out and a change that states its default (#3252): a
  // claim left out is requested at its absent reading, its restrictive value or a none that adds no request, and that
  // value stated is refused as default-stated. A claim whose absence reads true states its default as true.
  const converted: readonly (readonly [string, (engine: Json) => void, (engine: Json) => void])[] = [
    [
      "policy/readsFileAccessPosture",
      (engine) => delete engine.policy.readsFileAccessPosture,
      (engine) => (engine.policy.readsFileAccessPosture = true),
    ],
    [
      "policy/deniedFileAccessRefusal",
      (engine) => delete engine.policy.deniedFileAccessRefusal,
      (engine) => (engine.policy.deniedFileAccessRefusal = null),
    ],
    [
      "policy/singleWriterFile",
      (engine) => delete engine.policy.singleWriterFile,
      (engine) => (engine.policy.singleWriterFile = false),
    ],
    [
      "policy/readRootsRequired",
      (engine) => delete engine.policy.readRootsRequired,
      (engine) => (engine.policy.readRootsRequired = true),
    ],
    [
      "policy/maskingExemptColumns",
      (engine) => delete engine.policy.maskingExemptColumns,
      (engine) => (engine.policy.maskingExemptColumns = null),
    ],
    ["mcp/exposable", (engine) => delete engine.mcp.exposable, (engine) => (engine.mcp.exposable = false)],
    ["mcp/statementRead", (engine) => delete engine.mcp.statementRead, (engine) => (engine.mcp.statementRead = false)],
    [
      "mcp/metadataReadChangesState",
      (engine) => delete engine.mcp.metadataReadChangesState,
      (engine) => (engine.mcp.metadataReadChangesState = true),
    ],
  ];

  test.each(converted)(
    "a manifest that leaves out %s is admitted, and one stating its default is refused as default-stated",
    (pointer, leaveOut, stateNone) => {
      expect(refusalsFor(manifest((draft) => leaveOut(draft.engines[0])))).toEqual([]);
      expect(refusalsFor(manifest((draft) => stateNone(draft.engines[0])))).toEqual([
        refusal("default-stated", `${ENGINE}/${pointer}`),
      ]);
    },
  );

  test("a manifest that leaves out mcp.agentCredentialRequired is refused as missing-key", () => {
    // Its restrictive value is true, which the validator refuses beside no seed agent credential, so no absence can
    // read it: the claim stays required.
    expect(refusalsFor(manifest((draft) => delete mcpOf(draft).agentCredentialRequired))).toEqual([
      refusal("missing-key", `${MCP}`, "agentCredentialRequired"),
    ]);
  });
});

describe("the optional facts of the safeguards", () => {
  // Each converted safeguard by its pointer under the safeguards, a change that leaves it out, a change that states its
  // default and what the validator answers the manifest that leaves it out (#3252). A write path's proof is read on a
  // fixture whose four paths are absent, the editor's naming its proof; a proof left out names none, which the editor
  // path refuses. A proof stated as null fits no reach of its path, so it answers no-variant there beside default-stated.
  const converted: readonly (readonly [
    string,
    (engine: Json) => void,
    (engine: Json) => void,
    readonly SchemaRefusal[],
  ])[] = [
    [
      "writePaths/editor/proof",
      (engine) => delete engine.safeguards.writePaths.editor.proof,
      (engine) => (engine.safeguards.writePaths.editor.proof = null),
      [refusal("editor-write-path-unproven", `${WRITE_PATHS}/editor/proof`)],
    ],
    ...["objectEdit", "maintenance", "transaction"].map(
      (path) =>
        [
          `writePaths/${path}/proof`,
          (engine: Json) => delete engine.safeguards.writePaths[path].proof,
          (engine: Json) => (engine.safeguards.writePaths[path].proof = null),
          [],
        ] as const,
    ),
    [
      "inlineEditRefusedColumns",
      (engine) => delete engine.safeguards.inlineEditRefusedColumns,
      (engine) => (engine.safeguards.inlineEditRefusedColumns = null),
      [],
    ],
  ];

  test.each(converted)(
    "a manifest that leaves out %s reads it as none, and one stating its default is refused as default-stated",
    (pointer, leaveOut, stateNone, leftOut) => {
      const absent = (change: (engine: Json) => void) =>
        manifest((draft) => {
          policyOf(draft).writeReach = "none";
          safeguardsOf(draft).writePaths = absentPaths();
          change(draft.engines[0]);
        });
      const stated = refusalsFor(absent(stateNone));

      expect(refusalsFor(absent(leaveOut))).toEqual(leftOut);
      expect(stated).toContainEqual(refusal("default-stated", `${SAFEGUARDS}/${pointer}`));
      expect(stated).toEqual(
        pointer.startsWith("writePaths/")
          ? [
              refusal("no-variant", `${SAFEGUARDS}/${pointer.slice(0, -"/proof".length)}`),
              refusal("default-stated", `${SAFEGUARDS}/${pointer}`),
            ]
          : [refusal("default-stated", `${SAFEGUARDS}/${pointer}`)],
      );
    },
  );

  test("a manifest that leaves out safeguards.metadataOnly is refused as missing-key", () => {
    // Under its none, null, the host holds no read-only answer to a declared operation's columns and kinds, so a
    // provider that answers as it reads states null: the member stays required.
    expect(refusalsFor(manifest((draft) => delete safeguardsOf(draft).metadataOnly))).toEqual([
      refusal("missing-key", SAFEGUARDS, "metadataOnly"),
    ]);
  });
});

describe("the optional facts of the grant", () => {
  const AT = "/engines/0/grants/grants";
  /** The fixture's engine with a grant of `EVERY_CLAIM`, changed by `change`. */
  const granting = (change: (grants: Json) => void) =>
    manifest((m) => {
      const grants: Json = structuredClone(EVERY_CLAIM);
      change(grants);
      m.engines[0].grants = { grants };
    });

  // Each member a grant may leave out where it grants nothing for it (#3253): absence is the member's only spelling of
  // none, read at its absent reading, and its none stated is refused as default-stated.
  test.each(GRANT_MEMBERS_LEFT_OUT)(
    "a manifest that leaves out %s is admitted, and one stating its default is refused as default-stated",
    (member) => {
      const none = absentReading(`engines[].grants.grants.${member}` as AbsentReadingMember);

      expect(refusalsFor(granting((grants) => delete grants[member]))).toEqual([]);
      expect(refusalsFor(granting((grants) => (grants[member] = structuredClone(none))))).toEqual([
        refusal("default-stated", `${AT}/${member}`),
      ]);
    },
  );
});
