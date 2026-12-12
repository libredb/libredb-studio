/**
 * Studio's engine catalog, its data-only connection tables, its connection forms, its connection strings, each
 * engine's execution UI and fence aliases, its query dialects, tab type editors and editor languages, each engine's
 * SQL text, SQL writing and migration DDL, each engine's policy, MCP, connection and agent mode
 * claim requests, each engine's statement language data, and each engine's client facts, as projections of a set of
 * admitted engine declarations.
 *
 * The catalog answers which engines Studio ships, whether each is an engine the user already runs (`external`) or the
 * store Studio carries with it (`embedded`), and how long the host waits for an open of each: one entry per declaration,
 * holding its `location` and its `connection.connectBudgetMs` composed (`composeConnection` in ../connection-compose),
 * null where it takes the host's default, keyed by its `id`.
 *
 * The connection tables answer, per engine, the fields its connection takes (`connection.fields`), the fields only its
 * provider reads and how a seed of another type that carries one is refused (`connection.seedOnly`), the fields it
 * refuses by name (`connection.refused`), the credentials it warns about (`connection.credentialWarnings`), whether its
 * provider is handed the operator's trust material (`connection.readsTrustMaterial`), and whether a connection string
 * names the local file its provider opens and its dialog offers one (`connection.connectionString.accepted` and
 * `dialogOffersUri`, each composed, false where the declaration leaves it out).
 *
 * The connection forms answer, per engine, what its connection dialog draws: its `displayName`, and of its
 * `connection` the `defaults`, the `tls` offer, the `dialog`, the `hostUriSchemes`, the `hostReading`, the
 * `fieldRules` and the `import`, each as the declaration states it, the `defaults`, the `dialog`, the
 * `hostUriSchemes`, the `hostReading`, the `fieldRules` and the `import` only where it states them (`composeFormEntry` in ../connection-compose composes each one left out): a pattern as its source and flags, and a
 * function as the name the declaration gives it, which src/lib/db/connection-form.ts binds to no function, since no
 * package function runs in a browser: an import is read on Studio's server by the importer the engine's package exports.
 *
 * The connection strings answer, per engine, the scheme shown for it and the functions that read its connection string,
 * the `scheme`, `paste` and `seedCheck` of its `connection.connectionString`, each as the declaration states it and only
 * where it states it (`composeStringEntry` in ../connection-compose composes each one left out): a function as its
 * name, which nothing in the browser binds. A paste that states a URL form is read by Studio's reader
 * (src/lib/db/connection-string/index.ts), and a named paste reader and seed check are the package's own functions,
 * called on Studio's server.
 *
 * The editor facts answer, per engine, its execution UI, the keyword the rolled-back notice names and the consent card's
 * deadline (`editor.commitKeyword` and `editor.consentDeadline`), and, per alias, the engine each of its
 * `editor.fenceAliases` names. Every alias names one engine: an alias two declarations state, and an alias equal to
 * another declaration's engine id, are refused by name before any entry is built, the rules across a set of
 * declarations that admitting each declaration on its own cannot see. An alias equal to its own declaration's id, and
 * an alias that is a generic fence tag, are refused by the SDK's validator when the declaration is admitted.
 *
 * The query editor facts answer, per query dialect, the row its declarations state (`editor.dialect`), its tab type the
 * dialect's name; per tab type, the Monaco language its tabs render in (`editor.language.monacoId`), the tab type a
 * declaration's tabs open under being its dialect's name or, for a declaration with no dialect, its query language's
 * tab type; and per Monaco language, its accent, whether it is a console dialect and, where the declaration states them,
 * the console's dialect and routes as data, the language's tokenizer as data and its completion table as data
 * (`editor.language.accent`, `console`, `consoleData`, `tokenizerData` and `completionData`). Several declarations may
 * state one dialect, one tab type or one language, and each must state it alike: a dialect stated with different rows,
 * a tab type stated in different languages and a language stated with a different accent, console, console data,
 * tokenizer data or completion data are refused by name, naming both engines, before any entry is built. The dialect,
 * tab type and Monaco language vocabularies are closed, so the SDK's validator refuses a value outside them.
 *
 * The SQL text answers, per engine, whether its statement text is SQL, its grammar facts, its update target words and
 * its completion quoting (`sqlText.readsSqlText`, `grammar`, `updateTarget` and `completion`), each as the declaration
 * states it: a clause as its source and flags, each word list a list, and the completion quoting as data, which
 * src/lib/db/sql-grammar/index.ts composes into each engine's grammar row. A completion reader named as text fits no
 * form of its slot, so the SDK's validator refuses it before any entry is served. Its `sqlText.redaction` is a claim, so it is never projected: Studio grants it from the engine's register row.
 *
 * The SQL writing answers, per engine, its whole `sqlWriting` segment as the declaration states it: the word `standard`
 * as it is, or its facts with each type name list a list, each type pattern its source and flags, and each function its
 * name, which src/lib/db/sql-writing/index.ts
 * binds to Studio's own function when it composes each engine's SQL writing row. The segment holds no claim, and no SQL
 * writing fact is shared between engines, so nothing is refused across the set but a second declaration of one id.
 *
 * The migration DDL answers, per engine, its whole `migrationDdl` segment as the declaration states it: a refused form
 * as its refusal line, a written form as its transaction wrapper, its CREATE TABLE form and the names of its statement
 * writers, which src/lib/db/migration-ddl/index.ts binds to Studio's own functions when it composes each engine's
 * migration DDL row. The segment holds no claim, and no migration DDL fact is shared between
 * engines, so nothing is refused across the set but a second declaration of one id.
 *
 * The claim requests answer, per engine, its `policy` and `mcp` claims, each claim the declaration leaves out read at
 * its absent reading (`policyClaims`, `mcpClaims`), and its five connection claims,
 * `sshTunnel`, `hostPathFields`, `opensLocalFile`, `serverLevel` and `agentCredential`, as the
 * declaration states them, each member its own property, an agent credential form in the declaration's vocabulary,
 * `pair` included, a masking exemption as its column pattern and reason, a tunnel offered or refused with its sentence,
 * a server level as its field and the words of its level, or null, and a seed agent credential as the form its agent credential form claim names and the fields that supersede it, or null, and its three agent mode claims,
 * `facets.agentReadings`, `agent.statementLanguage` and `agent.overlay.dialect.catalogRead.commandShaped`, the curated
 * readings it asks agent mode to offer, none where it leaves the list out, the statement language it asks agent mode to send, or null where it leaves the language out, and whether its
 * catalog read is a command, carried as `agent.catalogReadCommandShaped` and false where it leaves the overlay, its
 * dialect or the claim out, or states its catalog read as null. Every member is a claim: a request, which only Studio's
 * grant reader, src/lib/db/claim-grants.ts, reads, granting each against Studio's review of the claim for the engine,
 * which src/lib/db/claim-grants.ts states, so no gate reads a request as declared. The `safeguards` segment, the evidence the write reach
 * request summarizes, is authored with them and never projected: no gate reads it.
 *
 * The statement language data answers, per engine, its whole `statementLanguageData` as the declaration states it,
 * composed by the SDK (`composeStatementLanguageData`), or null where it leaves it out: the confirmation row the gate compiles from it, and the request form, text
 * and MCP statement tool the agent's registries compose its language from. Its claims count only through the engine's
 * grants: the row's decides-alone only where the record grants it, and the language only where the engine's register
 * row reviewed the digest of exactly this data, so a reader never reads the data as granted.
 *
 * The client facts answer, per engine, what the browser reads of it (`ClientFactsEntry`): its display name and
 * location, its connection form and the connection tables a browser reads, its connection string, its editor facts,
 * the query dialect row, tab type editor and editor language its tabs open with, its explain format and how its plan is
 * asked (`PlanOffer`), its SQL generator forms, SQL writing and migration DDL as its declaration states them, its statement language data's name and
 * confirmation part only, its monitoring panels, and its object model or null. `clientFactsOf` composes one entry from a `ClientFactsSource`, the one composer
 * of a package engine's record's client facts (`composeServerCatalog` in ../server-catalog-compose, through
 * `projectClientFacts`), refusing by name a dialect, tab type or editor language its keyed records lack. No
 * grant, claim request, grammar, SQL text or language agent part is read into it.
 *
 * None of the members a projection reads is a claim but the policy, MCP, connection and agent mode claims, which only
 * the grant reader reads, and the confirmation gate's two, `sqlText.readsSqlText` and an exempt form of the grammar,
 * which the gate counts only where Studio's review record lists them. Each
 * takes `AuthoredDeclaration`, those members alone: an admitted `EngineDeclaration` is one; `projectClientFacts` takes
 * `ClientDeclaration`, those members and the two above.
 *
 * The projections are pure: their keys are the ids in ascending code-unit order, so the same set gives the same answer
 * whatever order it is admitted in, and removing a declaration gives exactly what a fresh build from the rest gives.
 * Two declarations of one id are refused by name before any entry is built. Every record, row and member they answer
 * is frozen, and a copy: no list or record of a declaration is handed out.
 *
 * A loader that admits a provider package at run time projects its set through these functions.
 */
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import {
  type ComposedStatementLanguageData,
  composeStatementLanguageData,
  type SeedAgentCredentialForm,
  seedAgentCredentialForm,
} from "@libredb/provider-sdk/compose";
import type {
  ConsoleData,
  EditorCompletion,
  EditorTokenizer,
  CredentialWarning,
  DeclaredConnectionField,
  DialectRequests,
  Editor,
  EditorAccent,
  EngineDeclaration,
  EngineLocation,
  HistoryMask,
  MaskingExemption,
  McpClaims,
  MigrationDdl,
  MonitoringPanels,
  ObjectModel,
  PolicyClaims,
  RefusedField,
  Safeguards,
  SqlRequestFunctions,
  SqlText,
  SqlWriting,
  StatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import { type ComposedAgent, composeAgent } from "@/lib/db/declared-agent-compose";
import { type ComposedConnection, type ComposedDeclaredField, composeConnection } from "@/lib/db/connection-compose";
import { composeSqlSegments } from "@/lib/db/sql-segments-compose";
import type { ProviderCapabilities } from "@/lib/db/types";

type Connection = EngineDeclaration["connection"];
type ConnectionStringOffer = NonNullable<Connection["connectionString"]>;

/** The members of a declaration the projections read, every one a member the declaration authors. */
export interface AuthoredDeclaration {
  readonly id: string;
  readonly displayName: EngineDeclaration["displayName"];
  readonly location: EngineLocation;
  readonly connection: {
    readonly fields: Connection["fields"];
    readonly declaredFields?: Connection["declaredFields"];
    readonly defaults?: Connection["defaults"];
    readonly seedOnly?: Connection["seedOnly"];
    readonly refused?: Connection["refused"];
    readonly connectionString?: {
      readonly accepted?: ConnectionStringOffer["accepted"];
      readonly dialogOffersUri?: ConnectionStringOffer["dialogOffersUri"];
      readonly scheme?: ConnectionStringOffer["scheme"];
      readonly paste?: ConnectionStringOffer["paste"];
      readonly seedCheck?: ConnectionStringOffer["seedCheck"];
    };
    readonly tls: Connection["tls"];
    readonly readsTrustMaterial?: Connection["readsTrustMaterial"];
    readonly sshTunnel: Connection["sshTunnel"];
    readonly hostPathFields: Connection["hostPathFields"];
    readonly opensLocalFile: Connection["opensLocalFile"];
    readonly serverLevel?: Connection["serverLevel"];
    readonly agentCredential?: Connection["agentCredential"];
    readonly dialog?: Connection["dialog"];
    readonly hostUriSchemes?: Connection["hostUriSchemes"];
    readonly hostReading?: Connection["hostReading"];
    readonly credentialWarnings?: Connection["credentialWarnings"];
    readonly fieldRules?: Connection["fieldRules"];
    readonly import?: Connection["import"];
    readonly connectBudgetMs?: Connection["connectBudgetMs"];
  };
  readonly facets: Pick<EngineDeclaration["facets"], "agentReadings">;
  readonly agent?: AuthoredAgent;
  readonly statementLanguageData?: StatementLanguageData;
  readonly editor: {
    readonly commitKeyword: Editor["commitKeyword"];
    readonly consentDeadline: Editor["consentDeadline"];
    readonly fenceAliases?: Editor["fenceAliases"];
    readonly dialect: Editor["dialect"];
    readonly language: Editor["language"];
  };
  readonly sqlText?: SqlTextEntry;
  readonly sqlWriting?: SqlWritingEntry;
  readonly migrationDdl?: MigrationDdlEntry;
  readonly policy: PolicyClaims;
  readonly mcp: McpClaims;
  readonly safeguards: Safeguards;
}

/** The SDK's `SqlText` as an engine that states SQL text states it. */
type StatedSqlText = NonNullable<SqlText>;

/**
 * One engine's SQL text as its declaration authors it: every member of the SDK's `SqlText` but its `redaction`, which
 * is a claim. A clause is its source and flags, each word list a list and each function its name.
 */
export interface SqlTextEntry {
  readonly readsSqlText: StatedSqlText["readsSqlText"];
  readonly grammar: StatedSqlText["grammar"];
  readonly updateTarget: StatedSqlText["updateTarget"];
  readonly completion: StatedSqlText["completion"];
}

/**
 * One engine's SQL writing as its declaration authors it, the SDK's `SqlWriting`: the word `standard`, which takes
 * Studio's standard SQL writing by name, or its facts (`SqlWritingFacts`), where a type pattern is its source and flags,
 * each type name list a list and each function its name.
 */
export type SqlWritingEntry = NonNullable<SqlWriting>;

/**
 * One engine's migration DDL as its declaration authors it, the SDK's `MigrationDdl`: refused, with its refusal line,
 * or written, with its transaction wrapper, its CREATE TABLE form and each statement writer as its name.
 */
export type MigrationDdlEntry = NonNullable<MigrationDdl>;

/**
 * The policy claims a declaration authors, composed (`policyClaims`): each claim the declaration leaves out at its
 * absent reading (`absentReading`), its restrictive value, or, for the denied file access refusal and the masking
 * exemption, null, no request of its own.
 */
export interface ComposedPolicyClaims {
  readonly writeReach: PolicyClaims["writeReach"];
  readonly readsFileAccessPosture: boolean;
  readonly deniedFileAccessRefusal: string | null;
  readonly singleWriterFile: boolean;
  readonly readRootsRequired: boolean;
  readonly agentCredentialForm: PolicyClaims["agentCredentialForm"];
  readonly maskingExemptColumns: MaskingExemption | null;
}

/**
 * The MCP claims a declaration authors, composed (`mcpClaims`): each claim the declaration leaves out at its absent
 * reading (`absentReading`), its restrictive value.
 */
export interface ComposedMcpClaims {
  readonly exposable: boolean;
  readonly statementRead: boolean;
  readonly metadataReadChangesState: boolean;
  readonly agentCredentialRequired: boolean;
}

/**
 * A seed agent credential as a declaration requests it: the form its agent credential form claim names
 * (`seedAgentCredentialForm`), which the manifest does not state, and the fields the declaration states supersede it.
 */
export interface SeedAgentCredentialRequest {
  readonly form: SeedAgentCredentialForm;
  readonly supersededBy: NonNullable<ComposedConnection["agentCredential"]>["supersededBy"];
}

/**
 * The connection claims a declaration authors, in the declaration's own member order: its server level composed
 * (`composeConnection`) and its seed agent credential request (`SeedAgentCredentialRequest`), each null where it states
 * none.
 */
export type ConnectionClaims = Pick<Connection, "sshTunnel" | "hostPathFields" | "opensLocalFile"> & {
  readonly serverLevel: ComposedConnection["serverLevel"];
  readonly agentCredential: SeedAgentCredentialRequest | null;
};

/**
 * The facets claim a declaration authors: the curated readings it asks agent mode to offer, composed, none where the
 * declaration leaves the list out.
 */
export type FacetClaims = Required<Pick<EngineDeclaration["facets"], "agentReadings">>;

/**
 * The agent claims a declaration authors, as the claim requests carry them, composed (`composeAgent`): the statement
 * language it asks agent mode to send, or null, and its agent overlay's claim that its catalog read is a command,
 * `catalogReadCommandShaped`, the overlay's `dialect.catalogRead.commandShaped`, false where the declaration leaves the
 * overlay, its dialect or the claim out, or states the catalog read as null.
 */
export interface AgentClaims {
  readonly statementLanguage: ComposedAgent["statementLanguage"];
  readonly catalogReadCommandShaped: boolean;
}

/**
 * The agent segment a declaration authors as the projections read it, left out where it states none: its statement
 * language, and its overlay, which only the claim requests read, for its one claim, `dialect.catalogRead.commandShaped`,
 * each read composed (`composeAgent`).
 */
export type AuthoredAgent = NonNullable<EngineDeclaration["agent"]>;

/**
 * One engine's claim requests as its declaration authors them, composed: its `policy` and `mcp` claims, each one the
 * declaration leaves out at its absent reading, its connection claims
 * and its agent mode claims, every member a claim Studio grants only through its grant reader,
 * src/lib/db/claim-grants.ts.
 */
export interface ClaimRequestEntry {
  readonly policy: ComposedPolicyClaims;
  readonly mcp: ComposedMcpClaims;
  readonly connection: ConnectionClaims;
  readonly facets: FacetClaims;
  readonly agent: AgentClaims;
}

/** The claim requests: one frozen entry per engine id, keyed in ascending code-unit order of the ids. */
export type ClaimRequests = Readonly<Record<string, ClaimRequestEntry>>;

/**
 * One engine's statement language data as the SDK composes it (`ComposedStatementLanguageData`): its confirmation row's
 * data and its agent part, or null where the engine leaves it out.
 */
export type StatementLanguageEntry = ComposedStatementLanguageData | null;

/** The statement language data: one frozen entry per engine id, null included, keyed in ascending code-unit order. */
export type StatementLanguageDatas = Readonly<Record<string, StatementLanguageEntry>>;

/** One engine's catalog entry: where the engine lives and its connect budget, null for the host's default. */
export interface CatalogEntry {
  readonly location: EngineLocation;
  readonly connectBudgetMs: ComposedConnection["connectBudgetMs"];
}

/** A catalog: one frozen entry per engine id, keyed in ascending code-unit order of the ids. */
export type EngineCatalog = Readonly<Record<string, CatalogEntry>>;

/**
 * The fields only one engine's provider reads, and how a seed of another type that carries one is refused: the
 * declaration's `connection.seedOnly`, its `scope` read as `kind`, and its sentence as the template it states.
 */
export interface SeedOnlyTemplate {
  /** Each field a seed of another type may not carry, of the contract's closed vocabulary or one the engine declares. */
  readonly fields: NonNullable<EngineDeclaration["connection"]["seedOnly"]>["fields"];
  /** "each": one refusal per present field; "set": one refusal for the whole set, at the first present field. */
  readonly kind: "each" | "set";
  /** The refusal sentence, in which `{field}` stands for the field refused. */
  readonly refusal: string;
}

/** The data-only connection tables, each keyed in ascending code-unit order of the ids, frozen at every level. */
export interface ConnectionTables {
  /** Each engine's fields, a field of the contract's closed vocabulary or one the engine declares for itself. */
  readonly fields: Readonly<Record<string, EngineDeclaration["connection"]["fields"]>>;
  /**
   * Each engine's fields of its own, `connection.declaredFields` composed (`composeConnection`), none where it declares
   * none, each entry as the declaration states it: its name, the class it asks to be stored as, its roles and its
   * dialog. Only the grant reader reads an entry's class; every other reader reads the class Studio grants
   * (src/lib/db/claim-grants.ts).
   */
  readonly declaredFields: Readonly<Record<string, ComposedConnection["declaredFields"]>>;
  readonly seedOnly: Readonly<Record<string, SeedOnlyTemplate | null>>;
  /**
   * Each refused field mapped to its sentence, in the order the declaration lists them, which is the order core
   * checks.
   */
  readonly refused: Readonly<Record<string, Readonly<Partial<Record<RefusedField["field"], string>>>>>;
  /** A row only for an engine that declares at least one warning. */
  readonly credentialWarnings: Readonly<Record<string, readonly CredentialWarning[]>>;
  readonly readsTrustMaterial: Readonly<Record<string, boolean>>;
  readonly connectionStringAccepted: Readonly<Record<string, boolean>>;
  readonly dialogOffersUri: Readonly<Record<string, boolean>>;
}

/**
 * One engine's connection form: its display name and the connection members its dialog reads, each as the declaration
 * states it, a function as its name. The SDK's types are read-only at every level, and the projection freezes them.
 */
export interface ConnectionFormEntry {
  readonly displayName: EngineDeclaration["displayName"];
  /** The defaults the dialog fills in, left out where the declaration states none. */
  readonly defaults?: Connection["defaults"];
  readonly tls: Connection["tls"];
  /** The dialog, left out where the declaration states none. */
  readonly dialog?: Connection["dialog"];
  /** The Host URI schemes, left out where the declaration states none. */
  readonly hostUriSchemes?: Connection["hostUriSchemes"];
  /** The host reading, left out where the declaration states none. */
  readonly hostReading?: Connection["hostReading"];
  /** The field rules, left out where the declaration states none. */
  readonly fieldRules?: Connection["fieldRules"];
  /** The import the dialog offers, left out where the declaration states none. */
  readonly import?: Connection["import"];
}

/** The connection forms: one frozen entry per engine id, keyed in ascending code-unit order of the ids. */
export type ConnectionForms = Readonly<Record<string, ConnectionFormEntry>>;

/**
 * One engine's connection string: the scheme shown for it, its paste (a named reader or a URL form) with its catch-all
 * flag and formats, and the name of its seed check, each as the declaration states it, a function as its name, and
 * each left out where the declaration states none. Its readers take it composed (`composeStringEntry`).
 */
export interface ConnectionStringEntry {
  readonly scheme?: ConnectionStringOffer["scheme"];
  readonly paste?: ConnectionStringOffer["paste"];
  readonly seedCheck?: ConnectionStringOffer["seedCheck"];
}

/** The connection strings: one frozen entry per engine id, keyed in ascending code-unit order of the ids. */
export type ConnectionStrings = Readonly<Record<string, ConnectionStringEntry>>;

/** One engine's execution UI: the keyword the rolled-back notice names, and the consent card's deadline or null. */
export interface ExecutionUiEntry {
  readonly commitKeyword: Editor["commitKeyword"];
  readonly consentDeadline: Editor["consentDeadline"];
}

/**
 * The editor facts: one frozen execution UI entry per engine id, keyed in ascending code-unit order of the ids, and one
 * frozen record mapping each fence alias to the engine id that declares it, keyed in ascending order of those ids and
 * then in each declaration's own order of its aliases.
 */
export interface EditorFacts {
  readonly executionUi: Readonly<Record<string, ExecutionUiEntry>>;
  readonly fenceAliases: Readonly<Record<string, string>>;
}

/**
 * One query dialect's row: the tab type its tabs open as, the dialect's name, and what the editor offers for it, every
 * member present, the history mask null where history keeps a statement as typed, the generators null where the row
 * states no request templates, and the request functions, the names of the package's own functions that write its
 * requests on Studio's server (src/lib/provider-host/dialect-requests.ts), present only where the row names them, as
 * the manifest states them. The tab type is a plain name here.
 */
export interface QueryDialectEntry {
  readonly tabType: string;
  readonly offersColumnProfiling: boolean;
  readonly offersCodeGeneration: boolean;
  readonly offersCountQuery: boolean;
  readonly offersSqlExport: boolean;
  readonly historyMask: HistoryMask | null;
  readonly generators: DialectRequests | null;
  readonly requestFunctions?: {
    readonly table: string;
    readonly select: string;
    readonly rowAction?: string;
    readonly count?: string;
    readonly insert?: string;
  };
}

/**
 * One tab type's editor: the Monaco language its tabs render in, a plain name here, as `HELD_DIALECT_EDITORS`
 * (src/lib/db/held-editor-languages.ts) holds Studio's own.
 */
export interface DialectEditorEntry {
  readonly monacoId: string;
}

/**
 * One Monaco language's facts: the accent an agent answer's statement block takes, whether it is a console, true
 * exactly where its declaration states the console's dialect and routes as data, those where it states them, and the
 * language's tokenizer and its completion table where its declaration states them as data, each member absent
 * otherwise. An engine's client facts
 * carry in this entry, for it alone, the tokenizer and completion table it states beside one of Studio's languages
 * (`besideCompletionOf`), which the shared entry of that language leaves out.
 */
export interface EditorLanguageEntry {
  readonly accent: EditorAccent;
  readonly console: boolean;
  readonly consoleData?: ConsoleData;
  readonly tokenizerData?: EditorTokenizer;
  readonly completionData?: EditorCompletion;
}

/** A tokenizer and the completion table stated beside it, under a language Studio holds (`besideCompletionOf`). */
export interface BesideCompletion {
  readonly tokenizerData: EditorTokenizer;
  readonly completionData: EditorCompletion;
}

/**
 * The query editor facts: one frozen row per stated query dialect, one frozen editor per tab type and one frozen entry
 * per stated Monaco language, each record keyed in ascending code-unit order of its keys.
 */
export interface QueryEditorFacts {
  readonly queryDialects: Readonly<Record<string, QueryDialectEntry>>;
  readonly dialectEditors: Readonly<Record<string, DialectEditorEntry>>;
  readonly editorLanguages: Readonly<Record<string, EditorLanguageEntry>>;
}

/**
 * The tab type a declaration with no query dialect opens its tabs under, per query language;
 * a declaration with a dialect opens them under the dialect's name. Its keys
 * are the query languages Studio holds, the names admission holds a declared query language to
 * (src/lib/db/studio-held-names.ts).
 */
export const QUERY_LANGUAGE_TAB_TYPES: Readonly<Record<ProviderCapabilities["queryLanguage"], string>> = Object.freeze({
  sql: "sql",
  json: "mongodb",
  promql: "promql",
  cypher: "cypher",
  influxql: "influxql",
});

/**
 * The tab type engine `id` opens its tabs under for `queryLanguage`, read as an own key of `QUERY_LANGUAGE_TAB_TYPES`.
 *
 * @throws {Error} Naming the engine and the query language, when Studio holds no tab type for it.
 */
function languageTabType(id: string, queryLanguage: string): string {
  const tabTypes: Readonly<Record<string, string>> = QUERY_LANGUAGE_TAB_TYPES;
  if (!Object.hasOwn(tabTypes, queryLanguage)) {
    throw new Error(
      `${id}: the query language ${JSON.stringify(queryLanguage)} is not one Studio holds a tab type for.`,
    );
  }
  return tabTypes[queryLanguage] as string;
}

/**
 * `declarations` in ascending code-unit order of their ids.
 *
 * @throws {Error} When two declarations state the same `id`, naming it.
 */
function inIdOrder<Declaration extends AuthoredDeclaration>(declarations: readonly Declaration[]): Declaration[] {
  const seen = new Set<string>();
  for (const declaration of declarations) {
    if (seen.has(declaration.id)) throw new Error(`The engine id ${JSON.stringify(declaration.id)} is declared twice.`);
    seen.add(declaration.id);
  }
  return [...declarations].sort((a, b) => (a.id < b.id ? -1 : 1));
}

/**
 * One frozen record over `ordered`, each declaration's value read by `read`, or no entry where `read` answers
 * undefined. A declaration is anything keyed by its engine's `id`: an authored declaration, or one paired with its
 * composed connection (`composeConnection`).
 */
function recordOf<Value, Declaration extends { readonly id: string }>(
  ordered: readonly Declaration[],
  read: (declaration: Declaration) => Value | undefined,
): Readonly<Record<string, Value>> {
  const entries: [string, Value][] = [];
  for (const declaration of ordered) {
    const value = read(declaration);
    if (value !== undefined) entries.push([declaration.id, value]);
  }
  return Object.freeze(Object.fromEntries(entries));
}

/**
 * The catalog of `declarations`, frozen with every entry.
 *
 * @throws {Error} When two declarations state the same `id`, naming it.
 */
export function projectCatalog(declarations: readonly AuthoredDeclaration[]): EngineCatalog {
  return recordOf(inIdOrder(declarations), (declaration) =>
    Object.freeze({
      location: declaration.location,
      connectBudgetMs: composeConnection(declaration.connection).connectBudgetMs,
    }),
  );
}

/** One credential warning, member by member in one order for every engine, frozen with its access list. */
function warningOf(warning: CredentialWarning): CredentialWarning {
  switch (warning.kind) {
    case "pair":
      return Object.freeze({
        kind: warning.kind,
        user: warning.user,
        password: warning.password,
        message: warning.message,
      });
    case "jwt":
      return Object.freeze({
        kind: warning.kind,
        noExp: warning.noExp,
        access: Object.freeze([...warning.access]),
        message: warning.message,
      });
    case "no-secret":
      return Object.freeze({ kind: warning.kind, message: warning.message });
  }
}

/**
 * The data-only connection tables of `declarations`, each read from the members every declaration authors.
 *
 * @throws {Error} When two declarations state the same `id`, naming it.
 */
export function projectConnectionTables(declarations: readonly AuthoredDeclaration[]): ConnectionTables {
  // Each declaration's connection composed once (`composeConnection`), read beside the members it does not compose.
  const ordered = inIdOrder(declarations).map(({ id, connection }) => ({
    id,
    connection,
    composed: composeConnection(connection),
  }));
  return Object.freeze({
    fields: recordOf(ordered, ({ connection }) => Object.freeze([...connection.fields])),
    declaredFields: recordOf(ordered, ({ composed }) => frozenCopy(composed.declaredFields)),
    seedOnly: recordOf(ordered, ({ composed: { seedOnly } }) =>
      seedOnly === null
        ? null
        : Object.freeze({
            fields: Object.freeze([...seedOnly.fields]),
            kind: seedOnly.scope,
            refusal: seedOnly.refusal,
          }),
    ),
    refused: recordOf(ordered, ({ composed }) =>
      Object.freeze(Object.fromEntries(composed.refused.map(({ field, refusal }) => [field, refusal]))),
    ),
    credentialWarnings: recordOf(ordered, ({ composed: { credentialWarnings } }) =>
      credentialWarnings.length === 0
        ? undefined
        : Object.freeze(credentialWarnings.map((warning) => warningOf(warning))),
    ),
    readsTrustMaterial: recordOf(ordered, ({ composed }) => composed.readsTrustMaterial),
    connectionStringAccepted: recordOf(ordered, ({ composed }) => composed.connectionString.accepted),
    dialogOffersUri: recordOf(ordered, ({ composed }) => composed.connectionString.dialogOffersUri),
  });
}

/**
 * A frozen copy of `value`, a member of a parsed declaration: each list and record copied in its own order and frozen,
 * each string, number, boolean and null as it is.
 */
function frozenCopy<Value>(value: Value): Value {
  if (Array.isArray(value)) return Object.freeze(value.map((item) => frozenCopy(item))) as Value;
  if (typeof value === "object" && value !== null) {
    return Object.freeze(
      Object.fromEntries(Object.entries(value).map(([member, inner]) => [member, frozenCopy(inner)])),
    ) as Value;
  }
  return value;
}

/**
 * The connection forms of `declarations`, each entry read from the members every declaration authors.
 *
 * @throws {Error} When two declarations state the same `id`, naming it.
 */
export function projectConnectionForms(declarations: readonly AuthoredDeclaration[]): ConnectionForms {
  return recordOf(inIdOrder(declarations), ({ displayName, connection }) =>
    frozenCopy<ConnectionFormEntry>({
      displayName,
      tls: connection.tls,
      // Copied by omission: canonicalJsonText refuses a member whose value is undefined.
      ...(connection.defaults === undefined ? {} : { defaults: connection.defaults }),
      ...(connection.fieldRules === undefined ? {} : { fieldRules: connection.fieldRules }),
      ...(connection.dialog === undefined ? {} : { dialog: connection.dialog }),
      ...(connection.hostUriSchemes === undefined ? {} : { hostUriSchemes: connection.hostUriSchemes }),
      ...(connection.hostReading === undefined ? {} : { hostReading: connection.hostReading }),
      ...(connection.import === undefined ? {} : { import: connection.import }),
    }),
  );
}

/**
 * The connection strings of `declarations`, each entry read from the members every declaration authors, an entry with
 * no member for a declaration that leaves its connection string out.
 *
 * @throws {Error} When two declarations state the same `id`, naming it.
 */
export function projectConnectionStrings(declarations: readonly AuthoredDeclaration[]): ConnectionStrings {
  return recordOf(inIdOrder(declarations), ({ connection: { connectionString } }) =>
    frozenCopy<ConnectionStringEntry>({
      // Copied by omission: canonicalJsonText refuses a member whose value is undefined.
      ...(connectionString?.scheme === undefined ? {} : { scheme: connectionString.scheme }),
      ...(connectionString?.paste === undefined ? {} : { paste: connectionString.paste }),
      ...(connectionString?.seedCheck === undefined ? {} : { seedCheck: connectionString.seedCheck }),
    }),
  );
}

/**
 * How an engine declares its plan is asked and drawn (`editor.plan`), each member read at its absent reading where it
 * leaves it out: the name of its plan statement function, null where it builds none and its plan is asked by request;
 * the name of its renderer, null where Studio draws the rows by its own neutral row drawing; whether a plan is asked
 * beside every run; and whether one is asked while the person types. The names are read on Studio's server alone.
 */
export interface ComposedEditorPlan {
  readonly statement: string | null;
  readonly render: string | null;
  readonly background: boolean;
  readonly liveEstimate: boolean;
}

/** The editor facts a declaration may leave out, as the projections read them (`composeEditorFacts`). */
export interface ComposedEditorFacts {
  readonly fenceAliases: readonly string[];
  readonly explainFormat: string | null;
  readonly plan: ComposedEditorPlan;
}

/**
 * The editor facts `editor` may leave out, each read at its absent reading where it does (`absentReading`): its fence
 * aliases, none where it states none, its explain format, null where it offers no explain, and its plan
 * (`ComposedEditorPlan`), every member at its absent reading where it leaves the plan out. The one reading of the
 * three members, for the projections below, the server catalog's set rules and plan offer
 * (../server-catalog-compose.ts) and the server's plan seam (src/lib/plan/server-plan.ts).
 */
export function composeEditorFacts(editor: {
  readonly fenceAliases?: Editor["fenceAliases"];
  readonly explainFormat?: Editor["explainFormat"];
  readonly plan?: Editor["plan"];
}): ComposedEditorFacts {
  const plan = editor.plan ?? absentReading("engines[].editor.plan");
  return {
    fenceAliases: editor.fenceAliases ?? absentReading("engines[].editor.fenceAliases"),
    explainFormat: editor.explainFormat ?? absentReading("engines[].editor.explainFormat"),
    plan: Object.freeze({
      statement: plan?.statement ?? absentReading("engines[].editor.plan.statement"),
      render: plan?.render ?? absentReading("engines[].editor.plan.render"),
      background: plan?.background ?? absentReading("engines[].editor.plan.background"),
      liveEstimate: plan?.liveEstimate ?? absentReading("engines[].editor.plan.liveEstimate"),
    }),
  };
}

/**
 * How a plan an engine declares (`plan`) is asked and when, as the editor reads it: by a statement its statement
 * function builds where it names one, and by request otherwise; beside every run and while the person types each where
 * it states so. The offer carries no function name.
 */
export function declaredPlanOffer(plan: ComposedEditorPlan): PlanOffer {
  return Object.freeze({
    asked: plan.statement === null ? "request" : "statement",
    background: plan.background,
    liveEstimate: plan.liveEstimate,
  });
}

/**
 * Each fence alias of `ordered` mapped to the engine id that declares it, in `ordered`'s order and then each
 * declaration's own order of its aliases.
 *
 * @throws {Error} When an alias is another declaration's engine id, naming the alias and its engine; when one
 * declaration states one alias twice, naming the alias and its engine; and when two declarations state one alias,
 * naming the alias and both engines in ascending id order.
 */
function fenceAliasesOf(ordered: readonly AuthoredDeclaration[]): Readonly<Record<string, string>> {
  const ids = new Set(ordered.map(({ id }) => id));
  const engines = new Map<string, string>();
  for (const { id, editor } of ordered) {
    for (const alias of composeEditorFacts(editor).fenceAliases) {
      if (alias !== id && ids.has(alias)) {
        throw new Error(
          `The fence alias ${JSON.stringify(alias)} of ${id} is the engine id of another admitted declaration.`,
        );
      }
      const earlier = engines.get(alias);
      if (earlier === id) {
        throw new Error(`The fence alias ${JSON.stringify(alias)} of ${id} is stated twice by its declaration.`);
      }
      if (earlier !== undefined) {
        throw new Error(`The fence alias ${JSON.stringify(alias)} is declared by both ${earlier} and ${id}.`);
      }
      engines.set(alias, id);
    }
  }
  return Object.freeze(Object.fromEntries(engines));
}

/**
 * The editor facts of `declarations`, each read from the members every declaration authors.
 *
 * @throws {Error} When two declarations state the same `id`, naming it; when a fence alias is another declaration's
 * engine id, naming the alias and its engine; when one declaration states one fence alias twice, naming the alias and
 * its engine; and when two declarations state one fence alias, naming the alias and both engines.
 */
export function projectEditorFacts(declarations: readonly AuthoredDeclaration[]): EditorFacts {
  const ordered = inIdOrder(declarations);
  const fenceAliases = fenceAliasesOf(ordered);
  return Object.freeze({
    executionUi: recordOf(ordered, ({ editor }) =>
      frozenCopy<ExecutionUiEntry>({ commitKeyword: editor.commitKeyword, consentDeadline: editor.consentDeadline }),
    ),
    fenceAliases,
  });
}

/** A frozen record of `entries`, keyed in ascending code-unit order of their keys. */
function inKeyOrder<Value>(entries: ReadonlyMap<string, Value>): Readonly<Record<string, Value>> {
  return Object.freeze(Object.fromEntries([...entries].sort(([a], [b]) => (a < b ? -1 : 1))));
}

/** The statements of one kind of query editor fact, each value under its key with the first declaration stating it. */
type Statements<Value> = Map<string, { readonly value: Value; readonly id: string }>;

/**
 * Records `value` under `key` in `stated`, the entry the declaration `id` states, or refuses it by name when an earlier
 * declaration stated another value under that key. Values are compared member by member, lists in their order, through
 * their JSON text: each value is built member by member in one order, so equal statements have equal text.
 *
 * @throws {Error} Naming the `subject` and its key, what differs (`difference`), the earlier declaration and `id`.
 */
function stateOnce<Value>(
  stated: Statements<Value>,
  { key, value, id }: { readonly key: string; readonly value: Value; readonly id: string },
  subject: string,
  difference: string,
): void {
  const earlier = stated.get(key);
  if (earlier === undefined) {
    stated.set(key, { value, id });
    return;
  }
  if (JSON.stringify(earlier.value) !== JSON.stringify(value)) {
    throw new Error(`The ${subject} ${JSON.stringify(key)} is stated ${difference} by ${earlier.id} and ${id}.`);
  }
}

/** The values of `stated`, each under its key. */
function valuesOf<Value>(stated: ReadonlyMap<string, { readonly value: Value }>): Map<string, Value> {
  return new Map([...stated].map(([key, { value }]) => [key, value]));
}

/**
 * The dialect row `dialect` states, frozen, member by member in one order, its flag list, request templates and request
 * function names copied; the column profile, code generation and count offers composed once, each false where the row
 * leaves it out, the SQL export offered unless the row states that it withholds it, and the request templates null
 * where it leaves them out (`absentReading`); the request functions left out where the row names none, and the row
 * action function, the count function and the Generate Test Data function each where it names none, as the manifest
 * leaves them out. The one reading of the row, for the catalog's dialect rows and the server
 * catalog's profile offer (`packageProfileOffer` in src/lib/db/server-catalog-compose.ts).
 */
export function dialectEntryOf(dialect: NonNullable<Editor["dialect"]>): QueryDialectEntry {
  return frozenCopy<QueryDialectEntry>({
    tabType: dialect.name,
    offersColumnProfiling:
      dialect.offersColumnProfiling ?? absentReading("engines[].editor.dialect.offersColumnProfiling"),
    offersCodeGeneration:
      dialect.offersCodeGeneration ?? absentReading("engines[].editor.dialect.offersCodeGeneration"),
    offersCountQuery: dialect.offersCountQuery ?? absentReading("engines[].editor.dialect.offersCountQuery"),
    offersSqlExport: !(dialect.withholdsSqlExport ?? absentReading("engines[].editor.dialect.withholdsSqlExport")),
    historyMask:
      dialect.historyMask === undefined
        ? absentReading("engines[].editor.dialect.historyMask")
        : { credentialFlags: dialect.historyMask.credentialFlags },
    generators: dialect.generators ?? absentReading("engines[].editor.dialect.generators"),
    ...(dialect.requestFunctions === undefined
      ? {}
      : {
          requestFunctions: {
            table: dialect.requestFunctions.table,
            select: dialect.requestFunctions.select,
            ...(dialect.requestFunctions.rowAction === undefined
              ? {}
              : { rowAction: dialect.requestFunctions.rowAction }),
            ...(dialect.requestFunctions.count === undefined ? {} : { count: dialect.requestFunctions.count }),
            ...(dialect.requestFunctions.insert === undefined ? {} : { insert: dialect.requestFunctions.insert }),
          },
        }),
  });
}

/**
 * The tokenizer and completion table `language` states beside one of `besideLanguages`, or null where its Monaco id is
 * none of them or it states no completion table beside its tokenizer. Stated together under a language Studio holds,
 * they are the engine's own, read for its editors' completion alone (`declaredEngineCompletions` in
 * src/lib/db/editor-language), so they are no fact of the language every engine speaking it shares.
 */
function besideCompletionOf(
  language: AuthoredDeclaration["editor"]["language"],
  besideLanguages: readonly string[],
): BesideCompletion | null {
  if (!besideLanguages.includes(language.monacoId)) return null;
  const { tokenizerData, completionData } = language;
  return tokenizerData === undefined || completionData === undefined ? null : { tokenizerData, completionData };
}

/**
 * The query editor facts of `declarations`, each read from `editor.dialect` and `editor.language`, members every
 * declaration authors. A tokenizer and completion table a declaration states together under one of
 * `besideLanguages`, the editor languages Studio holds, are left out of that language's entry: they are the engine's
 * own (`besideCompletionOf`), composed into its client facts alone (`clientFactsOf`).
 *
 * @throws {Error} When two declarations state the same `id`, naming it; and, declarations taken in ascending id order,
 * when a later one states a dialect with another row, a tab type in another language or a language with another accent,
 * console, console data or tokenizer data than an earlier one, naming the dialect, tab type or language and both engines; and when a declaration
 * with no dialect states a query language Studio holds no tab type for, naming the engine and the language.
 */
export function projectQueryEditorFacts(
  declarations: readonly AuthoredDeclaration[],
  besideLanguages: readonly string[] = [],
): QueryEditorFacts {
  const dialects: Statements<QueryDialectEntry> = new Map();
  const editors: Statements<DialectEditorEntry> = new Map();
  const languages: Statements<EditorLanguageEntry> = new Map();
  for (const { id, editor } of inIdOrder(declarations)) {
    const { dialect, language } = editor;
    if (dialect !== null) {
      stateOnce(dialects, { key: dialect.name, value: dialectEntryOf(dialect), id }, "dialect", "with different rows");
    }
    const tabType = dialect === null ? languageTabType(id, language.queryLanguage) : dialect.name;
    const tabEditor = Object.freeze({ monacoId: language.monacoId });
    stateOnce(editors, { key: tabType, value: tabEditor, id }, "tab type", "in different editor languages");
    const shared = besideCompletionOf(language, besideLanguages) === null;
    const facts = frozenCopy<EditorLanguageEntry>({
      accent: language.accent,
      // A language is a console exactly where it states its console data (#3252).
      console: language.consoleData !== undefined,
      ...(language.consoleData === undefined ? {} : { consoleData: language.consoleData }),
      ...(language.tokenizerData === undefined || !shared ? {} : { tokenizerData: language.tokenizerData }),
      ...(language.completionData === undefined || !shared ? {} : { completionData: language.completionData }),
    });
    stateOnce(
      languages,
      { key: language.monacoId, value: facts, id },
      "editor language",
      "with a different accent, console, tokenizer or completion table",
    );
  }
  return Object.freeze({
    queryDialects: inKeyOrder(valuesOf(dialects)),
    dialectEditors: inKeyOrder(valuesOf(editors)),
    editorLanguages: inKeyOrder(valuesOf(languages)),
  });
}

/**
 * The agent claims of an engine's agent segment, `agent`, composed (`composeAgent`): its statement language, null where
 * it leaves the language out, and its overlay's `dialect.catalogRead.commandShaped`, false where the segment leaves the
 * overlay, its dialect or the claim out, or states the catalog read as null (`AgentClaims`).
 */
function agentClaims(agent: AuthoredAgent | undefined): AgentClaims {
  const { statementLanguage, overlay } = composeAgent(agent);
  const dialect = overlay === null ? null : overlay.dialect;
  const catalogRead = dialect === null ? null : dialect.catalogRead;
  return {
    statementLanguage,
    catalogReadCommandShaped:
      catalogRead !== null &&
      (catalogRead.commandShaped ?? absentReading("engines[].agent.overlay.dialect.catalogRead.commandShaped")),
  };
}

/**
 * The policy claims `policy` requests, each claim the segment leaves out read at its absent reading (`absentReading`):
 * its restrictive value, false for the single-writer claim, and null for the denied file access refusal and the masking
 * exemption (`ComposedPolicyClaims`).
 */
function policyClaims(policy: PolicyClaims): ComposedPolicyClaims {
  return {
    writeReach: policy.writeReach,
    readsFileAccessPosture: policy.readsFileAccessPosture ?? absentReading("engines[].policy.readsFileAccessPosture"),
    deniedFileAccessRefusal:
      policy.deniedFileAccessRefusal ?? absentReading("engines[].policy.deniedFileAccessRefusal"),
    singleWriterFile: policy.singleWriterFile ?? absentReading("engines[].policy.singleWriterFile"),
    readRootsRequired: policy.readRootsRequired ?? absentReading("engines[].policy.readRootsRequired"),
    agentCredentialForm: policy.agentCredentialForm,
    maskingExemptColumns: policy.maskingExemptColumns ?? absentReading("engines[].policy.maskingExemptColumns"),
  };
}

/**
 * The MCP claims `mcp` requests, each claim the segment leaves out read at its absent reading (`absentReading`), its
 * restrictive value (`ComposedMcpClaims`).
 */
function mcpClaims(mcp: McpClaims): ComposedMcpClaims {
  return {
    exposable: mcp.exposable ?? absentReading("engines[].mcp.exposable"),
    statementRead: mcp.statementRead ?? absentReading("engines[].mcp.statementRead"),
    metadataReadChangesState: mcp.metadataReadChangesState ?? absentReading("engines[].mcp.metadataReadChangesState"),
    agentCredentialRequired: mcp.agentCredentialRequired,
  };
}

/**
 * The seed agent credential `id` requests: `credential`, the one its declaration states, in the form its agent
 * credential form claim `claim` names (`seedAgentCredentialForm`).
 *
 * @throws {Error} Naming the engine, for a claim of none, which takes no agent credential: the manifest validator
 * refuses a seed agent credential beside it (`agent-credential-without-form`), so reaching here is a host defect.
 */
function seedAgentCredentialRequest(
  id: string,
  claim: PolicyClaims["agentCredentialForm"],
  credential: NonNullable<ComposedConnection["agentCredential"]>,
): SeedAgentCredentialRequest {
  const form = seedAgentCredentialForm(claim);
  if (form === null) {
    throw new Error(
      `${id} states a seed agent credential beside the agent credential form claim none, which takes no agent credential: the manifest validator refuses such a declaration (agent-credential-without-form)`,
    );
  }
  return { form, supersededBy: credential.supersededBy };
}

/**
 * The policy, MCP, connection and agent mode claim requests of `declarations`, each entry the declaration's `policy`
 * and `mcp` segments composed (`policyClaims`, `mcpClaims`), each claim it leaves out at its absent reading, its
 * connection claims, its agent readings, and its agent claims composed (`agentClaims`), every member in the composer's
 * order, its seed agent credential request taking the form its agent credential form claim names
 * (`seedAgentCredentialForm`). No other member is read: the authored
 * `safeguards`, which no gate reads, included.
 *
 * @throws {Error} When two declarations state the same `id`, naming it; and, naming the engine, for a declaration that
 * states a seed agent credential beside the agent credential form claim none, which the manifest validator refuses
 * (`agent-credential-without-form`), so a host defect, never read as no credential.
 */
export function projectClaimRequests(declarations: readonly AuthoredDeclaration[]): ClaimRequests {
  return recordOf(inIdOrder(declarations), ({ id, policy, mcp, connection, facets, agent }) => {
    const { serverLevel, agentCredential: credential } = composeConnection(connection);
    const agentCredential =
      credential === null ? null : seedAgentCredentialRequest(id, policy.agentCredentialForm, credential);
    return frozenCopy<ClaimRequestEntry>({
      policy: policyClaims(policy),
      mcp: mcpClaims(mcp),
      connection: {
        sshTunnel: connection.sshTunnel,
        hostPathFields: connection.hostPathFields,
        opensLocalFile: connection.opensLocalFile,
        serverLevel,
        agentCredential,
      },
      facets: { agentReadings: facets.agentReadings ?? absentReading("engines[].facets.agentReadings") },
      agent: agentClaims(agent),
    });
  });
}

/**
 * The statement language data of `declarations`, each entry the declaration's `statementLanguageData` composed by the
 * SDK (`composeStatementLanguageData`), null where it leaves it out, so the record holds every admitted id, in its own
 * member order at every level.
 *
 * @throws {Error} When two declarations state the same `id`, naming it.
 */
function projectStatementLanguageData(declarations: readonly AuthoredDeclaration[]): StatementLanguageDatas {
  return recordOf(inIdOrder(declarations), ({ statementLanguageData }) =>
    frozenCopy<StatementLanguageEntry>(composeStatementLanguageData(statementLanguageData)),
  );
}

/**
 * How an engine's plan is asked and when, as the editor reads it: `asked` is `statement` where Studio's server builds a
 * plan statement of the engine's own language, and `request` where the editor's statement is sent with the execute
 * request field `plan`; `background` is whether the editor asks an estimate beside every run, and `liveEstimate`
 * whether it asks one while the person types. The three are the engine's, not a connection's: a connection answers
 * only whether it explains and in which format (`ProviderCapabilities.explainFormat`).
 */
export interface PlanOffer {
  readonly asked: "statement" | "request";
  readonly background: boolean;
  readonly liveEstimate: boolean;
}

/**
 * The four editor facts of one engine no keyed record of the query editor facts holds by engine: the query language
 * its tabs are written in, the name of its query dialect or null where it states none, the format of its query plans
 * or null where it offers no explain, and how that format's plan is asked, null exactly where the format is.
 */
export interface EditorBindingEntry {
  readonly queryLanguage: string;
  readonly queryDialect: string | null;
  readonly explainFormat: string | null;
  readonly plan: PlanOffer | null;
}

/**
 * A declaration as the client facts projection reads it: its authored members, its `editor.explainFormat` and
 * `editor.withholdsSchemaDiagram`, its `objects`, its `facets.monitoring`, the panels the dashboard draws, and its SQL
 * statement facts' `requestFunctions`. An admitted `EngineDeclaration` is one.
 */
export type ClientDeclaration = AuthoredDeclaration & {
  readonly editor: {
    readonly explainFormat?: Editor["explainFormat"];
    readonly plan?: Editor["plan"];
    readonly withholdsSchemaDiagram?: Editor["withholdsSchemaDiagram"];
  };
  readonly objects?: ObjectModel;
  readonly facets: { readonly monitoring: MonitoringPanels };
  readonly sqlStatements?: { readonly requestFunctions: SqlRequestFunctions };
};

/**
 * What one engine's client facts are composed from, each fact as its projection holds it, as the server catalog's
 * composer hands it to `clientFactsOf`.
 */
export interface ClientFactsSource {
  readonly id: string;
  readonly catalog: CatalogEntry;
  readonly form: ConnectionFormEntry;
  readonly fields: EngineDeclaration["connection"]["fields"];
  /**
   * The fields the engine declares for itself, as its declaration states them; empty for an engine that declares none.
   */
  readonly declaredFields: ComposedConnection["declaredFields"];
  readonly refused: Readonly<Partial<Record<RefusedField["field"], string>>>;
  readonly credentialWarnings: readonly CredentialWarning[];
  readonly connectionStringAccepted: boolean;
  readonly dialogOffersUri: boolean;
  readonly connectionString: ConnectionStringEntry;
  readonly executionUi: ExecutionUiEntry;
  /** The engine's own fence aliases, in its declaration's order. */
  readonly fenceAliases: readonly string[];
  /** Present, as true, where the engine withholds Studio's schema diagram, as its declaration states it. */
  readonly withholdsSchemaDiagram?: Editor["withholdsSchemaDiagram"];
  readonly binding: EditorBindingEntry;
  /** The keyed records its query dialect, its tab type's editor and its editor language are read from. */
  readonly queryEditor: QueryEditorFacts;
  /**
   * The tokenizer and completion table it states beside one of Studio's editor languages, composed into its editor
   * language's entry for its own editors' completion; null where it states none there.
   */
  readonly besideCompletion: BesideCompletion | null;
  /** The functions its SQL statement facts name for its requests, null where it names none or states no facts. */
  readonly sqlRequestFunctions: SqlRequestFunctions;
  readonly sqlWriting: SqlWritingEntry | null;
  readonly migrationDdl: MigrationDdlEntry | null;
  readonly statementLanguageData: StatementLanguageEntry;
  /** The monitoring panels the engine offers, each stated as offered or not. */
  readonly monitoring: MonitoringPanels;
  readonly objectModel: ObjectModel | null;
}

/** The confirmation part of an engine's statement language data: the language's name and its confirmation row's data. */
export interface LanguageConfirmationEntry {
  readonly name: ComposedStatementLanguageData["name"];
  readonly confirmation: ComposedStatementLanguageData["confirmation"];
}

/**
 * A field an engine declares for itself that the connection dialog draws, as the browser reads it: its name, whether it
 * is cosmetic (`declaredFieldNames` in src/lib/catalog/client-catalog.ts leaves such a field out of the names the
 * browser's resolution key reads) and how the dialog draws and saves it, never the class its declaration asks for,
 * which is a claim. The class the browser reads is
 * Studio's grant, served as the engine's `connectionFieldClasses` grant (`ClientEngineGrants` in
 * src/lib/catalog/client-catalog.ts). A field the engine declares with no dialog is no entry: the browser reads only its
 * name, in the engine's `operatorOnlyFields`.
 */
export interface ClientDeclaredField {
  readonly name: DeclaredConnectionField["name"];
  readonly cosmetic: ComposedDeclaredField["cosmetic"];
  readonly dialog: NonNullable<ComposedDeclaredField["dialog"]>;
}

/**
 * One engine's client facts: what the browser reads of the engine, every member declared data, frozen to its leaves and
 * JSON-serialisable.
 * - `displayName` and `location`: the engine's name and where it lives;
 * - `connection`: its connection form (`ConnectionFormEntry`) and its data-only connection tables a browser reads, the
 *   fields, the fields it declares for itself that the dialog draws, with their dialogs (`ClientDeclaredField`, in
 *   declaration order), the names of those it declares with no dialog (`operatorOnlyFields`, in declaration order),
 *   the refused fields with their sentences, the credential warnings and the connection string flags;
 * - `connectionString`: its connection string offer, each function as its name;
 * - `editor`: its execution UI, its fence aliases, its query language, its explain format and how its plan is asked
 *   (`PlanOffer`, null where it states no explain format), its query dialect's name and row or null for each, the tab type its tabs open under (the dialect's name, else its query language's tab type,
 *   `QUERY_LANGUAGE_TAB_TYPES`), that tab type's editor, that editor's language, and whether Studio offers the engine
 *   its schema diagram (`offersSchemaDiagram`, false exactly where its declaration states `editor.withholdsSchemaDiagram`);
 * - `sqlRequestFunctions`: the names of the package's own functions its SQL statement facts state for its tree click
 *   and Generate Query, each written on Studio's server (src/lib/provider-host/dialect-requests.ts), null where the
 *   engine names none;
 * - `sqlWriting`: the SQL writing its declaration states, the standard word as it is or each function as its name,
 *   null where it leaves it out
 *   (`composeSqlSegments` in src/lib/db/sql-segments-compose.ts). The
 *   browser binds each name in Studio's SQL writing function table under the engine's id (`sqlWritingOf`,
 *   src/lib/db/sql-writing/index.ts), and a package names only Studio's shared functions, which admission holds it to,
 *   but at its typed literal, type read from a sample, bound edit and
 *   CREATE TABLE key clause, where it may name a function of its own, which Studio calls on its server (src/lib/provider-host/server-sql-writing.ts);
 * - `migrationDdl`: the migration DDL its declaration states, each function as its name, each declined change as
 *   its line and each column statement as its data, null where it leaves it out. The schema diff composes its row once
 *   per entry (`migrationDdlOf`, src/lib/db/migration-ddl/index.ts), and a package names only Studio's shared
 *   functions, which the manifest validator holds it to, but at the column and
 *   drop slots where it may name a function of its own, whose migration Studio's server writes
 *   (src/lib/provider-host/server-sql-writing.ts);
 * - `languageConfirmation`: its statement language data's name and confirmation part, or null where it leaves the
 *   data out, never its agent part;
 * - `monitoring`: the seven monitoring panels, each offered or not, the panels its session reads (its package's
 *   declared `facets.monitoring`);
 * - `objectModel`: the object model its declaration states, or null.
 * It holds no claim request, no grant, no grammar, no SQL text, and no function.
 */
export interface ClientFactsEntry {
  readonly displayName: string;
  readonly location: EngineLocation;
  readonly connection: {
    readonly form: ConnectionFormEntry;
    readonly fields: EngineDeclaration["connection"]["fields"];
    readonly declaredFields: readonly ClientDeclaredField[];
    readonly operatorOnlyFields: readonly string[];
    readonly refused: Readonly<Partial<Record<RefusedField["field"], string>>>;
    readonly credentialWarnings: readonly CredentialWarning[];
    readonly connectionStringAccepted: boolean;
    readonly dialogOffersUri: boolean;
  };
  readonly connectionString: ConnectionStringEntry;
  readonly editor: {
    readonly executionUi: ExecutionUiEntry;
    readonly fenceAliases: readonly string[];
    readonly queryLanguage: string;
    readonly explainFormat: string | null;
    readonly plan: PlanOffer | null;
    readonly queryDialect: string | null;
    readonly dialect: QueryDialectEntry | null;
    readonly tabType: string;
    readonly tabEditor: DialectEditorEntry;
    readonly language: EditorLanguageEntry;
    readonly offersSchemaDiagram: boolean;
  };
  readonly sqlRequestFunctions: SqlRequestFunctions;
  readonly sqlWriting: SqlWritingEntry | null;
  readonly migrationDdl: MigrationDdlEntry | null;
  readonly languageConfirmation: LanguageConfirmationEntry | null;
  readonly monitoring: MonitoringPanels;
  readonly objectModel: ObjectModel | null;
}

/** The client facts: one frozen entry per engine id, keyed in ascending code-unit order of the ids. */
export type ClientFacts = Readonly<Record<string, ClientFactsEntry>>;

/**
 * `record[key]`, read as an own key.
 *
 * @throws {Error} Naming the engine `id` and the key, in `sentence`, when `record` holds no own `key`.
 */
function ownEntry<Value>(record: Readonly<Record<string, Value>>, key: string, id: string, sentence: string): Value {
  if (!Object.hasOwn(record, key)) throw new Error(`${id}: ${sentence.replace("{key}", JSON.stringify(key))}`);
  return record[key];
}

/**
 * The client facts of one engine, composed from `source`: the one composer of a package record's
 * client facts. Each list and record it builds is frozen; each member `source` holds is taken by reference, frozen as
 * its projection froze it.
 *
 * @throws {Error} Naming the engine and the key: when `source.queryEditor` holds no row of its query dialect, no editor
 * of its tab type or no entry of that editor's language, and when Studio holds no tab type for its query language.
 */
export function clientFactsOf(source: ClientFactsSource): ClientFactsEntry {
  const { id, binding, queryEditor, statementLanguageData } = source;
  const dialect =
    binding.queryDialect === null
      ? null
      : ownEntry(
          queryEditor.queryDialects,
          binding.queryDialect,
          id,
          "the query dialect {key} is not one its query editor facts hold a row for.",
        );
  const tabType = binding.queryDialect ?? languageTabType(id, binding.queryLanguage);
  const tabEditor = ownEntry(
    queryEditor.dialectEditors,
    tabType,
    id,
    "the tab type {key} is not one its query editor facts hold an editor for.",
  );
  const shared = ownEntry(
    queryEditor.editorLanguages,
    tabEditor.monacoId,
    id,
    "the editor language {key} is not one its query editor facts hold.",
  );
  const language = source.besideCompletion === null ? shared : Object.freeze({ ...shared, ...source.besideCompletion });
  return Object.freeze({
    displayName: source.form.displayName,
    location: source.catalog.location,
    connection: Object.freeze({
      form: source.form,
      fields: source.fields,
      declaredFields: Object.freeze(
        source.declaredFields.flatMap(({ name, cosmetic, dialog }) =>
          dialog === null ? [] : [Object.freeze({ name, cosmetic, dialog: frozenCopy(dialog) })],
        ),
      ),
      operatorOnlyFields: Object.freeze(
        source.declaredFields.filter(({ dialog }) => dialog === null).map(({ name }) => name),
      ),
      refused: source.refused,
      credentialWarnings: source.credentialWarnings,
      connectionStringAccepted: source.connectionStringAccepted,
      dialogOffersUri: source.dialogOffersUri,
    }),
    connectionString: source.connectionString,
    editor: Object.freeze({
      executionUi: source.executionUi,
      fenceAliases: Object.freeze([...source.fenceAliases]),
      queryLanguage: binding.queryLanguage,
      explainFormat: binding.explainFormat,
      plan: binding.plan === null ? null : Object.freeze({ ...binding.plan }),
      queryDialect: binding.queryDialect,
      dialect,
      tabType,
      tabEditor,
      language,
      offersSchemaDiagram: !(source.withholdsSchemaDiagram ?? absentReading("engines[].editor.withholdsSchemaDiagram")),
    }),
    sqlRequestFunctions: source.sqlRequestFunctions === null ? null : Object.freeze({ ...source.sqlRequestFunctions }),
    sqlWriting: source.sqlWriting,
    migrationDdl: source.migrationDdl,
    languageConfirmation:
      statementLanguageData === null
        ? null
        : Object.freeze({ name: statementLanguageData.name, confirmation: statementLanguageData.confirmation }),
    monitoring: Object.freeze({ ...source.monitoring }),
    objectModel: source.objectModel,
  });
}

/**
 * The client facts of `declarations`, each entry composed by `clientFactsOf` from the set's projections above and the
 * declaration's own query language, dialect name, explain format and object model, a frozen copy of each, how its
 * explain format's plan is asked as the declaration's composed plan (`composeEditorFacts`) states it
 * (`declaredPlanOffer`), whatever the format's name, and the tokenizer and completion table it states beside one of
 * `besideLanguages`, the editor languages Studio holds (`besideCompletionOf`), which its editor language's entry carries
 * for it alone. The plan offer carries no function name.
 *
 * @throws {Error} When two declarations state the same `id`, naming it, and every refusal of the projections it reads.
 */
export function projectClientFacts(
  declarations: readonly ClientDeclaration[],
  besideLanguages: readonly string[] = [],
): ClientFacts {
  const ordered = inIdOrder(declarations);
  const catalog = projectCatalog(ordered);
  const tables = projectConnectionTables(ordered);
  const forms = projectConnectionForms(ordered);
  const strings = projectConnectionStrings(ordered);
  const editorFacts = projectEditorFacts(ordered);
  const queryEditor = projectQueryEditorFacts(ordered, besideLanguages);
  const languageData = projectStatementLanguageData(ordered);
  return recordOf(ordered, (declaration) => {
    const { id, editor, sqlStatements, objects, facets } = declaration;
    const { sqlWriting, migrationDdl } = composeSqlSegments(declaration);
    const { explainFormat, plan } = composeEditorFacts(editor);
    return clientFactsOf({
      id,
      catalog: catalog[id],
      form: forms[id],
      fields: tables.fields[id],
      declaredFields: tables.declaredFields[id],
      refused: tables.refused[id],
      // The projection holds a row only for an engine that declares a warning.
      credentialWarnings: tables.credentialWarnings[id] ?? Object.freeze([]),
      connectionStringAccepted: tables.connectionStringAccepted[id],
      dialogOffersUri: tables.dialogOffersUri[id],
      connectionString: strings[id],
      executionUi: editorFacts.executionUi[id],
      fenceAliases: composeEditorFacts(editor).fenceAliases,
      withholdsSchemaDiagram: editor.withholdsSchemaDiagram,
      binding: {
        queryLanguage: editor.language.queryLanguage,
        queryDialect: editor.dialect?.name ?? null,
        explainFormat,
        plan: explainFormat === null ? null : declaredPlanOffer(plan),
      },
      queryEditor,
      besideCompletion: besideCompletionOf(editor.language, besideLanguages),
      sqlRequestFunctions: sqlStatements?.requestFunctions ?? null,
      sqlWriting: sqlWriting === null ? null : frozenCopy<SqlWritingEntry>(sqlWriting),
      migrationDdl: migrationDdl === null ? null : frozenCopy<MigrationDdlEntry>(migrationDdl),
      statementLanguageData: languageData[id],
      monitoring: facets.monitoring,
      objectModel: objects === undefined ? null : frozenCopy(objects),
    });
  });
}
