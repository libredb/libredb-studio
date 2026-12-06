/**
 * The legacy adapter's engine records: one `EngineRecord` (src/lib/db/server-catalog.ts) per engine Studio still serves
 * through its own legacy providers, so the server's engine catalog holds every engine in one record shape, a legacy
 * engine beside a provider package's.
 *
 * Each record is composed when this module loads, once per process, from Studio's committed tables and never from a
 * declaration read at run time:
 * - `displayName`: the label of its composed form entry (`CONNECTION_FORM`), which is its declaration's `displayName`;
 * - `catalog`: the engine's row of the generated catalog (`BUNDLED_CATALOG`);
 * - `connection`: its rows of the generated connection tables and flags, its credential warnings (none where the
 *   generated table holds no row) and its declared TLS modes (`BUNDLED_CONNECTION_FORMS`);
 * - `fieldRules`: the four members the field rule readers read of its composed form entry (`CONNECTION_FORM`), each
 *   only where the entry states it, so a named check is the function Studio's own source holds for the engine;
 * - `grants`: Studio's grant of its claims against its legacy row of the grant register (`legacyEngineGrants`);
 * - `statementGrammar`: its row of Studio's grammar table (`sqlGrammarFor`);
 * - `sqlText`: its declaration's SQL text as projected into `BUNDLED_SQL_TEXT`, by reference;
 * - `readQueryForms`: its row of Studio's hand table of `run_read_query`'s words (`READ_QUERY_FORMS`), by reference,
 *   null where the table holds none;
 * - `sqlWriting`: its row of Studio's SQL writing (`sqlWritingFor`), by reference;
 * - `statementLanguageRow`: its row as the one resolver (`statementLanguageRow`) answers it from its declaration's
 *   statement language data, projected into `BUNDLED_STATEMENT_LANGUAGE_DATA`, the console its client facts state as
 *   data (`statedConsole`), and Studio's code row of its id
 *   (`codeStatementLanguageRow`): the row compiled from the data where the declaration states some, else the code row,
 *   compiled here, once, when the record is composed, and frozen. The browser compiles its own copy from the engine's
 *   catalog entry (`engineStatementLanguageRow` in src/lib/db/destructive-commands.ts);
 * - `statementLanguageData`: its declaration's statement language data as projected into
 *   `BUNDLED_STATEMENT_LANGUAGE_DATA`, by reference, null where it states none;
 * - `explainReading`: `"declared"`, the explain value its grammar declares;
 * - `maintenance`: a frozen copy of its engine facets row's maintenance list (`ENGINE_FACETS`), which the facets census
 *   holds equal to its declaration's;
 * - `stateDirectory`: a frozen copy of the state directory its engine facets row declares, null where it declares none;
 * - `client`: its client facts, composed by `clientFactsOf` (src/lib/db/engine-catalog/projection.ts), the composer of a
 *   package engine's too, from its rows of the generated catalog, connection form, connection string and execution
 *   UI modules, the record's own connection tables, the fence aliases the generated alias table maps to it in its
 *   declaration's order, the generated query editor records, its declaration's SQL generator forms as projected into
 *   `BUNDLED_SQL_GENERATORS`, by reference, its declaration's SQL writing as projected into `BUNDLED_SQL_WRITING`,
 *   by reference, its declaration's migration DDL as projected into `BUNDLED_MIGRATION_DDL`, by reference, its
 *   declaration's statement language data as projected,
 *   no object model (no bundled declaration states one), its engine facets row's editor binding (`ENGINE_FACETS`),
 *   the query language, query dialect and explain format no generated module holds by engine, and its engine facets
 *   row's monitoring panels, the panels its bridged session reads, both of which the facets census holds equal to its
 *   declaration's. tests/unit/db/client-engine-facts.test.ts holds the whole of it equal to the
 *   client facts projection of its committed declaration;
 * - `source`: the legacy identity (./identity), with no digest and no package;
 * - `relatives`: none, one frozen empty list shared by every legacy record: a bundled engine's relatives are Studio's
 *   rows (`WIRE_COMPATIBLE_ENGINES` in src/lib/db/compatibility.ts) until it moves into its package;
 * - `presentation`: null: a bundled engine's icon and colour are its `DB_UI_CONFIG` row (src/lib/db-ui-config.ts) and
 *   its labels its provider's, until it moves into its package;
 * - `offers`: `LEGACY_OFFERS`, every offer a legacy provider makes today, the per-connection declarations among them.
 * The records are kept in one `Map`, typed read-only and keyed in the engine catalog's order, each record and every
 * plain object and array it holds frozen; a compiled pattern and a bound check are Studio's shared objects, held by
 * reference. Nothing here opens a session: a legacy record's open is `openLegacyEngine` (./open), which the one open
 * function (`openEngine` in ../open-engine) calls.
 */
import type { CredentialWarning } from "@libredb/provider-sdk/manifest";
import { legacyEngineGrants } from "@/lib/db/claim-grants";
import { CONNECTION_FORM, type ConnectionFormSpec, type FieldRuleSpec } from "@/lib/db/connection-form";
import { composeDeclaredFieldRoles } from "@/lib/db/declared-field-roles";
import { codeStatementLanguageRow } from "@/lib/db/destructive-commands";
import { BUNDLED_CATALOG, type BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import {
  BUNDLED_CONNECTION_STRING_ACCEPTED,
  BUNDLED_DIALOG_OFFERS_URI,
  BUNDLED_READS_TRUST_MATERIAL,
} from "@/lib/db/engine-catalog/connection-flags.generated";
import { BUNDLED_CONNECTION_FORMS } from "@/lib/db/engine-catalog/connection-form.generated";
import { BUNDLED_CONNECTION_STRINGS } from "@/lib/db/engine-catalog/connection-string.generated";
import { BUNDLED_EXECUTION_UI, BUNDLED_FENCE_ALIASES } from "@/lib/db/engine-catalog/editor.generated";
import { clientFactsOf, type ConnectionFormEntry, type QueryEditorFacts } from "@/lib/db/engine-catalog/projection";
import {
  BUNDLED_DIALECT_EDITORS,
  BUNDLED_EDITOR_LANGUAGES,
  BUNDLED_QUERY_DIALECTS,
} from "@/lib/db/engine-catalog/query-editor.generated";
import { BUNDLED_SQL_GENERATORS } from "@/lib/db/engine-catalog/sql-generators.generated";
import { BUNDLED_SQL_TEXT } from "@/lib/db/engine-catalog/sql-text.generated";
import { BUNDLED_MIGRATION_DDL } from "@/lib/db/engine-catalog/migration-ddl.generated";
import { BUNDLED_SQL_WRITING } from "@/lib/db/engine-catalog/sql-writing.generated";
import { BUNDLED_STATEMENT_LANGUAGE_DATA } from "@/lib/db/engine-catalog/statement-language.generated";
import { ENGINE_FACETS } from "@/lib/db/engine-facets";
import type { EngineFacets } from "@/lib/db/engine-facets/types";
import {
  BUNDLED_CONNECTION_FIELDS,
  BUNDLED_CREDENTIAL_WARNINGS,
  BUNDLED_DECLARED_FIELDS,
  BUNDLED_REFUSED_FIELDS,
  BUNDLED_SEED_ONLY,
} from "@/lib/db/engine-catalog/connection.generated";
import type { EngineId, EngineOffers, EngineRecord } from "@/lib/db/server-catalog";
import { sqlGrammarFor } from "@/lib/db/sql-grammar";
import { sqlWritingFor } from "@/lib/db/sql-writing";
import { statedConsole, statementLanguageRow } from "@/lib/db/statement-language-row";
import { READ_QUERY_FORMS } from "@/lib/sql/read-query-forms";
import { LEGACY_ENGINE_IDS, LEGACY_SOURCE_NAME, LEGACY_SOURCE_VERSION } from "./identity";

/** What every legacy engine offers: everything a legacy provider serves today. */
export const LEGACY_OFFERS: EngineOffers = Object.freeze({
  legacyProvider: true,
  explain: true,
  database: true,
  catalog: true,
  unboundedPage: true,
  sshTunnel: true,
  hostFiles: true,
  testCautions: true,
  columnProfile: true,
  executionProfiles: true,
  objectEdit: true,
  keyScan: true,
  connectionDeclarations: true,
  readOnlyStatements: true,
  editorStatements: true,
});

/** A legacy record's relatives: none, since a bundled engine's are Studio's rows until it moves into its package. */
const NO_RELATIVES: EngineRecord["relatives"] = Object.freeze([]);

/** Each engine's credential warnings, read by id as text: the generated table holds a row only for an engine with one. */
const CREDENTIAL_WARNINGS: Readonly<Record<string, readonly CredentialWarning[]>> = BUNDLED_CREDENTIAL_WARNINGS;

/** The generated query editor records, keyed by dialect, tab type and editor language, each engine's editor read from. */
const BUNDLED_QUERY_EDITOR: QueryEditorFacts = Object.freeze({
  queryDialects: BUNDLED_QUERY_DIALECTS,
  dialectEditors: BUNDLED_DIALECT_EDITORS,
  editorLanguages: BUNDLED_EDITOR_LANGUAGES,
});

/** The fence aliases the generated alias table maps to engine `id`, in its declaration's order. */
function fenceAliasesOf(id: BundledEngineId): readonly string[] {
  return Object.keys(BUNDLED_FENCE_ALIASES).filter((alias) => BUNDLED_FENCE_ALIASES[alias] === id);
}

/** The legacy identity every legacy engine is served under. */
const LEGACY_SOURCE = Object.freeze({
  name: LEGACY_SOURCE_NAME,
  version: LEGACY_SOURCE_VERSION,
  digest: null,
  package: null,
});

/**
 * The members of engine `id`'s form entry the field rule readers read, each only where the entry states it, and, where
 * the engine declares fields of its own, the class Studio grants each (`fieldClasses`), which its legacy register row
 * decides (`legacyEngineGrants`): the static form entry holds no grant, since the browser reaches it.
 */
function fieldRulesOf(id: BundledEngineId): FieldRuleSpec {
  const { connectionFields, fieldRules, fieldShownWhen, fieldDefaults } = CONNECTION_FORM[id];
  const granted = legacyEngineGrants(id).connectionFieldClasses;
  return Object.freeze({
    connectionFields,
    ...(fieldRules === undefined ? {} : { fieldRules }),
    ...(fieldShownWhen === undefined ? {} : { fieldShownWhen }),
    ...(fieldDefaults === undefined ? {} : { fieldDefaults }),
    ...(granted.length === 0
      ? {}
      : {
          fieldClasses: Object.freeze(Object.fromEntries(granted.map(({ field, class: stored }) => [field, stored]))),
        }),
  });
}

/** The state directory engine `id`'s engine facets row declares, as a frozen copy, or null where it declares none. */
function stateDirectoryOf(id: BundledEngineId): EngineRecord["stateDirectory"] {
  const facets: EngineFacets = ENGINE_FACETS[id];
  const declared = facets.stateDirectory;
  return declared === undefined ? null : Object.freeze({ name: declared.name, environment: declared.environment });
}

/** The record of legacy engine `id`, composed from Studio's committed tables. */
function legacyRecord(id: BundledEngineId): EngineRecord {
  const facets: EngineFacets = ENGINE_FACETS[id];
  const form: ConnectionFormEntry = BUNDLED_CONNECTION_FORMS[id];
  const formSpec: ConnectionFormSpec = CONNECTION_FORM[id];
  const connection = Object.freeze({
    fields: BUNDLED_CONNECTION_FIELDS[id],
    seedOnly: BUNDLED_SEED_ONLY[id],
    refused: BUNDLED_REFUSED_FIELDS[id],
    credentialWarnings: CREDENTIAL_WARNINGS[id] ?? Object.freeze([]),
    tlsModes: form.tls.modes,
    readsTrustMaterial: BUNDLED_READS_TRUST_MATERIAL[id],
    connectionStringAccepted: BUNDLED_CONNECTION_STRING_ACCEPTED[id],
    dialogOffersUri: BUNDLED_DIALOG_OFFERS_URI[id],
    // A legacy engine's host is a bare host name; its own provider reads any other form.
    hostEndpoint: null,
    // A legacy provider answers its billed compute per connection, through its declarations.
    billedCompute: null,
    // The roles of the fields its declaration declares for itself, under its legacy register row's grant of their
    // classes, composed as a package engine's are.
    ...composeDeclaredFieldRoles(BUNDLED_DECLARED_FIELDS[id], legacyEngineGrants(id).connectionFieldClasses),
  });
  const client = clientFactsOf({
    id,
    catalog: BUNDLED_CATALOG[id],
    form,
    fields: connection.fields,
    declaredFields: BUNDLED_DECLARED_FIELDS[id],
    refused: connection.refused,
    credentialWarnings: connection.credentialWarnings,
    connectionStringAccepted: connection.connectionStringAccepted,
    dialogOffersUri: connection.dialogOffersUri,
    connectionString: BUNDLED_CONNECTION_STRINGS[id],
    executionUi: BUNDLED_EXECUTION_UI[id],
    fenceAliases: fenceAliasesOf(id),
    binding: facets.editor,
    queryEditor: BUNDLED_QUERY_EDITOR,
    // No bundled declaration states a tokenizer beside one of Studio's editor languages.
    besideCompletion: null,
    sqlGenerators: BUNDLED_SQL_GENERATORS[id],
    // A legacy engine writes its requests in the browser.
    sqlRequestFunctions: null,
    sqlWriting: BUNDLED_SQL_WRITING[id],
    migrationDdl: BUNDLED_MIGRATION_DDL[id],
    statementLanguageData: BUNDLED_STATEMENT_LANGUAGE_DATA[id],
    monitoring: facets.monitoring,
    objectModel: null,
  });
  return Object.freeze({
    id: id as string as EngineId,
    displayName: formSpec.label,
    source: LEGACY_SOURCE,
    catalog: BUNDLED_CATALOG[id],
    connection,
    fieldRules: fieldRulesOf(id),
    grants: legacyEngineGrants(id),
    statementGrammar: sqlGrammarFor(id).grammar,
    sqlText: BUNDLED_SQL_TEXT[id],
    // A legacy engine states no host paging: its provider's own prepare writes its pages until it moves into its package.
    paging: null,
    readQueryForms: READ_QUERY_FORMS[id],
    // A legacy engine states no schema refresh pattern: provider-meta answers its provider's own until it moves.
    schemaRefreshPattern: null,
    // A legacy engine states no implicit commit statements: provider-meta answers its provider's own until it moves.
    implicitCommit: null,
    // A legacy engine states no SQL statement facts: its provider answers its own capabilities and labels until it moves.
    sqlStatements: null,
    sqlWriting: sqlWritingFor(id),
    statementLanguageRow: statementLanguageRow(
      id,
      BUNDLED_STATEMENT_LANGUAGE_DATA[id],
      statedConsole(client.editor.tabEditor.monacoId, client.editor.language.consoleData),
      codeStatementLanguageRow(id),
      // A legacy declaration's language is read by core's readers alone: no package's reader is bound to it.
      null,
    ),
    statementLanguageData: BUNDLED_STATEMENT_LANGUAGE_DATA[id],
    explainReading: "declared",
    maintenance: Object.freeze([...facets.maintenance]),
    stateDirectory: stateDirectoryOf(id),
    client,
    relatives: NO_RELATIVES,
    presentation: null,
    offers: LEGACY_OFFERS,
  });
}

/** Every legacy engine's record, keyed by its id in the engine catalog's order, composed once when this module loads. */
export const LEGACY_ENGINES: ReadonlyMap<string, EngineRecord> = new Map(
  LEGACY_ENGINE_IDS.map((id) => [id, legacyRecord(id)]),
);
