/**
 * Studio's grant of each policy, MCP, connection, agent mode and SQL text claim an engine declaration requests, its
 * agent overlay's claim that its catalog read is a command among them (docs/providers/CONTRACT.md, clauses M-54, M-82
 * and M-83): the one module that reads a request, `BUNDLED_CLAIM_REQUESTS` and a legacy engine's SQL text in
 * `BUNDLED_SQL_TEXT`, and Studio's review of each claim for each engine, and the module every gate reads in their
 * place.
 *
 * A claim is a request, never a fact Studio believes as declared (clause M-52). So each claim is granted as the more
 * restrictive of the engine's request and the row of Studio's record, and at the claim's restrictive value (clause
 * M-53) where the record holds no row, one rule per claim shape:
 * - `writeReach`, ordered `open`, `guarded`, `none` from the most restrictive: the more restrictive of the two, `open`
 *   where no row exists. An engine's `readOnlyEnforced` is true exactly where the granted write reach is not `open`.
 * - `readsFileAccessPosture`, `readRootsRequired`, `metadataReadChangesState` and `agentCredentialRequired`,
 *   restrictive when true: true where the request or the row is, or no row exists.
 * - `exposable` and `statementRead`, restrictive when false: true only where the request and the row both are. An
 *   engine read as requiring an agent credential whose granted seed agent credential is null, or whose granted agent
 *   credential form is `none`, which refuses every agent acquisition, is closed to MCP whatever its exposure request
 *   and row (clause M-55).
 * - `deniedFileAccessRefusal`, restrictive as a refusal: a request that refuses keeps its own sentence, a request of
 *   null takes the row's refusal, and takes `UNGRANTED_DENIED_FILE_ACCESS_SENTENCE`, core's own, where no row exists.
 * - `singleWriterFile`, where neither value is restrictive, since a second read-write handle on a single-writer file
 *   and one handle shared between users both overreach: the row where the request equals it, false where no row exists;
 *   any other request leaves the engine refused at every open with `UNGRANTED_SINGLE_WRITER_FILE_SENTENCE`, which the
 *   engine's `ungrantedRefusals` holds and the open check's `assertClaimsGranted` raises before anything is touched.
 * - `runtime.stateDirectory`, a claim of the package's manifest and not of an engine's request, which no row grants:
 *   honoured only for a package Studio's own distribution ships, and any other package that states one leaves each of
 *   its engines refused at every open with `UNGRANTED_STATE_DIRECTORY_SENTENCE`, held in `ungrantedRefusals` after the
 *   single-writer refusal (`StateDirectoryClaim`). A legacy engine has no manifest: the state directory its engine
 *   facets row declares is Studio's own record, so its claim states none.
 * - `runtime.metadataEndpoint`, a claim of the package's manifest and not of an engine's request, restrictive when
 *   false: `metadataEndpoint` is true only where the manifest states a metadata endpoint and the engine's row grants
 *   `metadataEndpoint`, and false where no row exists and for a legacy engine, which has no manifest. Only the open
 *   context reads it (`metadataEgressOf` in src/lib/provider-host/open-context.ts), and only together with the
 *   operator's opt-in and an operator-seeded connection.
 * - `agentCredentialForm`, unordered: the row where the request equals it, the record's null row read as `pair`, and
 *   `none` otherwise or where no row exists. The grant keeps the record's vocabulary, null for the pair.
 * - `maskingExemptColumns`, unordered: the row where the request equals it, column pattern and reason, and null
 *   otherwise or where no row exists.
 * - `connection.opensLocalFile`, restrictive when true: true where the request or the row is, or no row exists.
 * - `connection.hostPathFields`, a set a gate admits, each a field the engine declares for itself by its own name: the
 *   union of the request and the row, the row's fields first and the request's others after them in its order, the row
 *   itself where the request adds nothing; the request alone where no row exists. Whether a row reviewed those fields,
 *   which a package engine's offer of host files follows, is `hostFilesGranted`: the union cannot say it. A granted
 *   host path field that the engine does not declare with no dialog, or, under a row, that the row grants no class
 *   other than secret, leaves the engine refused at every open with `UNGRANTED_HOST_PATH_SENTENCE`, held in
 *   `ungrantedRefusals` after the single-writer and state-directory refusals, so Studio admits a file only for a field
 *   no browser or client can set and stores readable.
 * - `connection.serverLevelWithoutDatabase`, read per gate, since its two gates refuse at opposite values: at
 *   governance admission, which never grants a definition with no database of such an engine, restrictive when true,
 *   true where the request or the row is or no row exists; at the choice of database, which honours a caller's choice
 *   only on such an engine, restrictive when false, true only where the request and the row both are.
 * - `connection.sshTunnel`, restrictive as a refusal: a request that refuses keeps its own sentence, an offered request
 *   takes the row's sentence, or null where the row offers one, and takes `UNGRANTED_SSH_TUNNEL_SENTENCE`, core's own,
 *   where no row exists. The grant keeps the record's vocabulary, the sentence or null.
 * - `connection.agentCredential`, unordered: the row where the request equals it, form and superseding fields in order,
 *   and null otherwise or where no row exists.
 * - `connection.declaredFields`, the storage class of each connection field the engine declares for itself, restrictive
 *   at `secret`: the requested class where it is `secret` or where the row's `connectionFieldClasses` lists the field
 *   with that same class, and `secret` otherwise or where no row exists, granted as `connectionFieldClasses` in the
 *   request's order.
 * - `agent.statementLanguage`, unordered: the row where the request equals it and the row reviewed the engine's
 *   statement language data, and null, agent mode sending the engine no statement, otherwise or where no row exists.
 * - `facets.agentReadings`, a set a gate offers: the intersection of the request and the row, in the row's order,
 *   always a fresh frozen list, and the empty list where no row exists.
 * - `agent.overlay.dialect.catalogRead.commandShaped`, restrictive when false: true only where the request and the row
 *   both are, `catalogReadCommandShaped`. Its request is the claim projection's `agent.catalogReadCommandShaped`, false
 *   where the declaration's overlay, its dialect or its catalog read is null.
 * - The SQL text claims hold only for the grammar the row reviewed them with: the grammar is granted as reviewed,
 *   `reviewedGrammar`, only where the digest the request carries, `grammarSha256` (the SHA-256 of the grammar's
 *   canonical text, ./grammar-digest), is the row's `grammarSha256`, and under any other grammar, or where the row
 *   states none or no row exists, every SQL text claim is read at its restrictive value, but for an engine that states
 *   no SQL text: where its request carries no grammar digest and its row states none, it states statement language
 *   data and the row reviewed it, `sqlText.readsSqlText` and `decidesAlone` are the row's under the language digest
 *   alone, and `reviewedGrammar` stays false (`grantSqlText`).
 * - The statement language data an engine states is reviewed by digest too: the row reviewed it only where the digest
 *   the language data request carries, `languageSha256` (the SHA-256 of the data's canonical text, together with the console the engine states as data
 *   where it states one, ./language-digest),
 *   is the row's `languageSha256`, null equal to null, a row's null reviewing the engine as stating none. Under any
 *   other data, or where no row exists, `agent.statementLanguage`, `sqlText.readsSqlText` and `decidesAlone` are read
 *   at their restrictive values; `sqlText.redaction` and the exempt forms stay under the grammar digest alone.
 * - `sqlText.redaction`, unordered: the row's where the grammar is reviewed and the request equals it, kind, name quote
 *   and command reader's name, always a fresh frozen copy, and `none`, under which the query event log's redacted
 *   capture keeps nothing of a statement's text, otherwise. A `command` redaction is granted to a package engine as to
 *   a legacy one: where its row reviewed the grammar and grants the reader name the request names, whose function the
 *   package's table exports at `sqlText.redaction.reader`.
 * - `sqlText.readsSqlText`, restrictive when true: false only where the grammar and the language data are reviewed
 *   and the request and the row both are false, or, for an engine that states no SQL text, where its language data is
 *   reviewed and the row is false.
 * - `sqlText.grammar.confirmExemptForms`, a set the confirmation gate exempts: the requested forms the row lists, each
 *   compared word by word upper-cased as the gate compares a form, in the request's order, a form the request lists
 *   twice granted once at its first place, always a fresh frozen list with each form frozen, and the empty list under a
 *   grammar the row did not review.
 * - `decidesAlone`, which the grant reader reads from no declaration yet, a statement vocabulary row's own flag being
 *   its request: the row's where the grammar and the language data are reviewed, or, for an engine that states no SQL
 *   text, where its language data is reviewed, and false otherwise.
 * A record's row is looked up as an own property, so a key on the prototype chain is no row. A request value outside
 * its claim's vocabulary is refused by name, naming the claim and the engine, never read at a default; a write reach
 * or host path fields value of a register row outside it is refused naming Studio's record, the claim and the engine; an
 * agent credential row naming a superseding field that is not a text field a connection form draws is refused by
 * `legacyAgentCredentials` when the row is read, naming the engine and the field; and every other value is the
 * register's own, validated against its schema when it was read.
 *
 * Studio's review of each policy, MCP and connection claim, of the agent mode claims `agent.statementLanguage` and
 * `facets.agentReadings`, of the agent overlay's claim and of the SQL text claims for an engine is the engine's row of
 * the grant register, `@libredb/grant-register` (clause M-54): one call, `grantEngineClaims`, grants every claim of
 * one engine against its row, or at each claim's restrictive value where no row exists, for a legacy engine and a
 * package's alike. A legacy engine's SQL
 * text request is its bundled `readsSqlText` and exempt forms with its row's redaction and grammar digest
 * (`legacySqlTextRequest`), and its language data request its row's language digest (`legacyLanguageDataRequest`); a
 * package engine's are its admitted declaration's, with the digests of its grammar and of its statement language data
 * computed on the server by the server catalog's composer, so no module the browser loads hashes either, its SQL text
 * request being the restrictive one, with no digest, where it states no SQL text. A legacy engine's row is its legacy
 * row, keyed by `LEGACY_KEY` and the engine id: the register is read once, when this module loads, with
 * `SHIPPED_DATABASE_TYPES`, the legacy adapter's served set, and `legacyGrantRows` refuses by name a served engine the
 * register holds no legacy row for, so no served engine is read at a restrictive value by omission. A row's review
 * notes say why it holds its value. The rows are hand-reviewed data, never a projection of the declarations (clauses
 * M-52, M-53 and M-83). A register its schema or its code rules refuse fails this module's load, in the browser as on
 * the server. Studio's review of whether an engine's connections serve one session and whether agent mode executes
 * statements on it, two host facts no declaration requests, is the same legacy rows' `servesOneSession` and
 * `agentExecution`, which each engine's grants carry; no claim is granted from them. tests/unit/db/claim-record-readers.test.ts holds
 * that no other module of Studio's source loads the register, that none but the claim projection and the listed
 * readers of an engine record's grant reads a member named `agentReadings`, that none but the claim projection and the
 * catalog generator reads a member named `commandShaped` and none but this module and the catalog read's admission one
 * named `catalogReadCommandShaped`, and
 * tests/unit/db/engine-declaration-readers.test.ts that no other module reads a request. For every engine Studio ships
 * each request is its review row, so each grant equals that row there.
 *
 * A built provider's own declaration of its write reach, its file-access posture, a single-writer file, its agent
 * credential form, its masking exemption or its catalog sessions reaches no gate (clause M-57): each gate reads the
 * grant of the connection's engine record, `EngineRecord["grants"]` in ./server-catalog, which this module's
 * `grantEngineClaims` answers, and `catalogChoice` (./catalog-scope) honours the catalog sessions a provider declares
 * only where the record's grant at the choice of database, `serverLevelAtCatalogChoice`, holds.
 *
 * Each legacy engine's grants are granted once, when this module loads, from its bundled request and its legacy row,
 * and read through `legacyEngineGrants`, which every legacy record holds. The browser reads every grant from the
 * engine's entry in the page's engine catalog (src/lib/catalog/client-catalog.ts), never from this module. The server
 * catalog's composer grants an admitted provider package's engine through the same `grantEngineClaims`. The module holds
 * literals, generated data and the register's rows only, and the register's reader compiles no code, so the one browser
 * module that still loads it, the published library's records (src/lib/provider-host/legacy-adapter/records.ts,
 * composed when the library's bundle loads), loads it as it loads the records.
 */
import type {
  AgentCredentialFormClaim,
  AgentReading,
  McpClaims,
  NameQuote,
  PolicyClaims,
  StatementRedaction,
} from "@libredb/provider-sdk/manifest";
import {
  type GrantRegister,
  LEGACY_KEY,
  type RegisterConnectionFieldClass,
  type RegisterGrants,
  type RegisterRedaction,
  type RegisterRow,
  readGrantRegister,
} from "@libredb/grant-register";
import type { DatabaseConnection } from "@/lib/types";
import { SHIPPED_DATABASE_TYPES } from "./compatibility";
import { BODY_CONNECTION_FIELDS, type SeedAgentCredential } from "./connection-fields";
import type { BundledEngineId } from "./engine-catalog/catalog.generated";
import { BUNDLED_CLAIM_REQUESTS } from "./engine-catalog/claims.generated";
import { BUNDLED_DECLARED_FIELDS } from "./engine-catalog/connection.generated";
import { BUNDLED_SQL_TEXT } from "./engine-catalog/sql-text.generated";
import type {
  AgentClaims,
  ClaimRequestEntry,
  ConnectionClaims,
  FacetClaims,
  SqlTextEntry,
} from "./engine-catalog/projection";
import type { AgentCredentialForm, ProviderCapabilities } from "./types";
import type { WriteReach } from "./write-reach";

/**
 * The statement language bundled engine `T` requests, `agent.statementLanguage` of its generated claim request, as its
 * literal type. It carries no value to any gate: the agent packs' engine types read it. For every bundled engine the
 * request equals the engine's legacy row in the grant register (tests/unit/db/engine-declarations.test.ts), so the
 * type is the engine's granted statement language.
 */
export type StatementLanguageRequest<T extends BundledEngineId> =
  (typeof BUNDLED_CLAIM_REQUESTS)[T]["agent"]["statementLanguage"];

/** A masking exemption as Studio's record holds it: a column pattern and a reason, or null. */
type MaskingExemption = NonNullable<ProviderCapabilities["maskingExemptColumns"]> | null;

/** One record of Studio's, keyed by engine id; an id it holds no row for is read at the claim's restrictive value. */
type Rows<T> = Readonly<Record<string, T>>;

/**
 * A granted statement language, a name of `STATEMENT_LANGUAGE_NAME_FORM`, or null where none is granted. A grant is
 * always a register row's own value, which the register holds to that form, not to a list of Studio's languages.
 */
type StatementLanguage = string | null;

/**
 * Studio's review of each policy, MCP, connection and agent mode claim for one engine, keyed by the member requesting
 * it, each a record of that engine's row alone, or of none: the shape the rules below read.
 */
interface ClaimRecords {
  readonly writeReach: Rows<WriteReach>;
  readonly readsFileAccessPosture: Rows<boolean>;
  readonly deniedFileAccessRefusal: Rows<string | null>;
  readonly singleWriterFile: Rows<boolean>;
  readonly readRootsRequired: Rows<boolean>;
  readonly agentCredentialForm: Rows<AgentCredentialForm | null>;
  readonly maskingExemptColumns: Rows<MaskingExemption>;
  readonly exposable: Rows<boolean>;
  readonly statementRead: Rows<boolean>;
  readonly metadataReadChangesState: Rows<boolean>;
  readonly agentCredentialRequired: Rows<boolean>;
  readonly opensLocalFile: Rows<boolean>;
  readonly hostPathFields: Rows<readonly string[]>;
  readonly serverLevelWithoutDatabase: Rows<boolean>;
  /** The sentence a tunnel that is on is refused with, or null where the engine takes one. */
  readonly sshTunnel: Rows<string | null>;
  readonly agentCredential: Rows<SeedAgentCredential | null>;
  readonly statementLanguage: Rows<StatementLanguage>;
  readonly agentReadings: Rows<readonly AgentReading[]>;
  readonly catalogReadCommandShaped: Rows<boolean>;
  readonly connectionFieldClasses: Rows<readonly RegisterConnectionFieldClass[]>;
}

/** Studio's grant of each claim for every engine of a set, each table keyed by the set's engines. */
interface ClaimGrants<K extends string> {
  readonly writeReach: Readonly<Record<K, WriteReach>>;
  readonly readsFileAccessPosture: Readonly<Record<K, boolean>>;
  readonly deniedFileAccessRefusal: Readonly<Record<K, string | null>>;
  readonly singleWriterFile: Readonly<Record<K, boolean>>;
  readonly readRootsRequired: Readonly<Record<K, boolean>>;
  readonly agentCredentialForm: Readonly<Record<K, AgentCredentialForm | null>>;
  readonly maskingExemptColumns: Readonly<Record<K, MaskingExemption>>;
  readonly exposable: Readonly<Record<K, boolean>>;
  readonly statementRead: Readonly<Record<K, boolean>>;
  readonly metadataReadChangesState: Readonly<Record<K, boolean>>;
  readonly agentCredentialRequired: Readonly<Record<K, boolean>>;
  /** True exactly where the granted write reach is not `open`. */
  readonly readOnlyEnforced: Readonly<Record<K, boolean>>;
  /** The sentence every open of the engine is refused with, or null where its claims leave none. */
  readonly ungrantedRefusals: Readonly<Record<K, string | null>>;
  readonly opensLocalFile: Readonly<Record<K, boolean>>;
  readonly hostPathFields: Readonly<Record<K, readonly string[]>>;
  /** `connection.serverLevelWithoutDatabase` as governance admission reads it. */
  readonly serverLevelAtAdmission: Readonly<Record<K, boolean>>;
  /** `connection.serverLevelWithoutDatabase` as the choice of database reads it. */
  readonly serverLevelAtCatalogChoice: Readonly<Record<K, boolean>>;
  readonly sshTunnel: Readonly<Record<K, string | null>>;
  readonly agentCredential: Readonly<Record<K, SeedAgentCredential | null>>;
  readonly statementLanguage: Readonly<Record<K, StatementLanguage>>;
  readonly agentReadings: Readonly<Record<K, readonly AgentReading[]>>;
  readonly catalogReadCommandShaped: Readonly<Record<K, boolean>>;
}

/**
 * The legacy row of each engine of `engines` in `register`, keyed by engine in `engines`' order: the register's own
 * rows, deep-frozen by its reader, in a frozen record.
 *
 * @throws {Error} Naming the engine, for an engine of `engines` the register holds no legacy row for: such an engine is
 * never read at a restrictive value, since the legacy adapter serves it and its review is missing.
 */
export function legacyGrantRows(
  register: GrantRegister,
  engines: readonly string[],
): Readonly<Record<string, RegisterRow>> {
  return Object.freeze(
    Object.fromEntries(
      engines.map((engine) => {
        const row = register.rowFor({ legacy: LEGACY_KEY, engine });
        if (row === null) {
          throw new Error(`the grant register holds no legacy row for ${engine}, an engine the legacy adapter serves`);
        }
        return [engine, row];
      }),
    ),
  );
}

/**
 * The grant register Studio reads, once, when this module loads, with `SHIPPED_DATABASE_TYPES`, the legacy adapter's
 * served set: its `LEGACY_ENGINE_IDS` is defined as it. It holds legacy rows only: boot admission
 * (src/lib/provider-host/boot.ts) adds each operator package's lock grants and each bundled package's manifest
 * grants to it as package rows and hands that
 * register to the server catalog's composer, which looks up each admitted package engine's row in it, so no other
 * module of Studio's source loads the register.
 */
export const STUDIO_GRANT_REGISTER: GrantRegister = readGrantRegister(SHIPPED_DATABASE_TYPES);

/** The grant register's legacy rows of every engine Studio ships. */
const LEGACY_GRANT_ROWS = legacyGrantRows(STUDIO_GRANT_REGISTER, SHIPPED_DATABASE_TYPES);

/**
 * The agent credential of each engine of `rows`, the grants of a register row of either key, legacy or package, in
 * `rows`' order, its superseding fields narrowed to `fields`: a null grant stays null, and every other is a fresh
 * frozen form and list. The register holds a superseding field as plain text, so each is found by name in `fields` and
 * taken from there, never cast. Studio hands it `BODY_CONNECTION_FIELDS`, the text fields a connection form draws, and
 * never an engine's own row of `CONNECTION_FIELDS`, so reading a row reads no engine's connection row; that each legacy
 * row's superseding fields are among its engine's own connection fields is held by the agent credential census,
 * tests/unit/db/agent-credential-capability.test.ts.
 *
 * @throws {Error} Naming the engine and the field, for a superseding field `fields` does not hold: a misspelt field
 * would otherwise never equal a request, closing the engine to an agent credential silently.
 */
export function legacyAgentCredentials(
  rows: Readonly<Record<string, RegisterGrants>>,
  fields: readonly (keyof DatabaseConnection)[],
): Rows<SeedAgentCredential | null> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(rows).map(([engine, grants]) => {
        const credential = grants.agentCredential;
        if (credential === null) return [engine, null];
        const supersededBy = credential.supersededBy.map((name) => {
          const field = fields.find((candidate) => candidate === name);
          if (field === undefined) {
            throw new Error(
              `the grant register's row for ${engine} names ${JSON.stringify(name)} among the fields superseding its agent credential, which is not a text field a connection form draws`,
            );
          }
          return field;
        });
        return [engine, Object.freeze({ form: credential.form, supersededBy: Object.freeze(supersededBy) })];
      }),
    ),
  );
}

/**
 * The form of a host path field a declaration or a row may name, the SDK manifest's `declaredFieldName` pattern: a
 * lower-case letter, then up to 63 letters or digits, the name of a field the engine declares for itself.
 */
export const HOST_PATH_FIELD_NAME_FORM = /^[a-z][A-Za-z0-9]{0,63}$/;

/**
 * The form of a statement language a declaration may request, the schema's `statementLanguage` pattern: a lower-case
 * letter, then up to 31 lower-case letters or digits. A name of the form is a request whether or not Studio has a
 * module for it; only the engine's register row grants it.
 */
export const STATEMENT_LANGUAGE_NAME_FORM = /^[a-z][a-z0-9]{0,31}$/;

/**
 * The curated readings a declaration may request, the schema's `agentReading` enum, in its order: the vocabulary of
 * `facets.agentReadings`, the kinds `CURATED_OPERATION_KINDS` names.
 */
export const AGENT_READING_NAMES: readonly AgentReading[] = Object.freeze([
  "sessions",
  "slow-queries",
  "table-stats",
  "index-stats",
  "storage",
  "health",
]);

/**
 * The name quotes a `sql` redaction may name, the schema's `nameQuote` enum, in its order: the vocabulary of a `sql`
 * redaction's `nameQuote`.
 */
export const SQL_NAME_QUOTES: readonly NameQuote[] = Object.freeze(['"', "`", "[", null]);

/** Core's sentence for a connection whose file access is denied, on an engine Studio holds no refusal row for. */
export const UNGRANTED_DENIED_FILE_ACCESS_SENTENCE =
  "Connections of this engine require an administrator because Studio holds no grant that its provider confines file access for a caller whose file access is denied";

/** The sentence every open of an engine whose single-writer file request is not its grant is refused with. */
export const UNGRANTED_SINGLE_WRITER_FILE_SENTENCE =
  "Studio opens no connection of this engine because its request for how many handles one file may hold is not the one Studio granted, and a second read-write handle on one file can lose committed rows";

/**
 * The sentence every open of an engine is refused with whose granted host path fields (`grants.hostPathFields`) name a
 * field its declaration does not declare with no dialog, or, under a register row, one the row grants no class other
 * than secret: a field a browser or a client could set, or one stored sealed, so Studio admits no file for it.
 */
export const UNGRANTED_HOST_PATH_SENTENCE =
  "This engine's grant names a host path field that its declaration does not declare as set only by the operator's seed file and stored readable, so Studio admits no file for it and opens no connection of it.";

/**
 * Whether every field of `hostPathFields`, an engine's granted host path fields, is one its declaration declares with
 * no dialog (`connectionFields`), so only the operator's seed file or an embedder's own code sets it, and, where `row`
 * exists, one its granted classes (`classes`) do not store as secret, so the path it holds is stored readable. With no
 * row every declared field is stored as secret and no host file is offered (`hostFilesGranted`), so the class is not
 * read: the open check refuses a host path field such a connection sets.
 */
function hostPathFieldsFit(
  hostPathFields: readonly string[],
  connectionFields: ConnectionFieldRequest,
  classes: readonly GrantedFieldClass[],
  row: RegisterRow | null,
): boolean {
  return hostPathFields.every((field) => {
    const declared = connectionFields.declaredFields.find(({ name }) => name === field);
    if (declared === undefined || declared.dialog !== null) return false;
    return row === null || classes.some((entry) => entry.field === field && entry.class !== "secret");
  });
}

/**
 * The sentence every open of an engine is refused with whose provider package states a state directory
 * (`runtime.stateDirectory`) and is not one Studio's own distribution ships.
 */
export const UNGRANTED_STATE_DIRECTORY_SENTENCE =
  "Studio opens no connection of this engine because its provider package states a state directory, and this LibreDB Studio hands one only to a provider package its own distribution ships";

/**
 * Whether an engine's provider package states a state directory in its manifest (`runtime.stateDirectory`), and
 * whether Studio's own distribution ships the package (`ServingPackage.bundled` in ./server-catalog), as
 * `grantEngineClaims` reads them: the server catalog's composer hands a package engine's.
 */
export interface StateDirectoryClaim {
  readonly stated: boolean;
  readonly shipped: boolean;
}

/** A legacy engine's state directory claim: it has no manifest, and Studio's own distribution ships it. */
const LEGACY_STATE_DIRECTORY_CLAIM: StateDirectoryClaim = Object.freeze({ stated: false, shipped: true });

/** Core's sentence for a connection whose tunnel is on, on an engine Studio holds no tunnel row for. */
export const UNGRANTED_SSH_TUNNEL_SENTENCE =
  "This engine does not run through an SSH tunnel: Studio holds no grant that its provider reaches its server only through the one address a tunnel forwards. Turn the tunnel off.";

/** Refuses `value`, requested by `engine` at `claim`, as outside the claim's vocabulary. */
function refused(engine: string, claim: string, value: unknown): never {
  throw new Error(`${engine} requests ${claim} ${JSON.stringify(value)}, which is not a value of the claim`);
}

/** Refuses `value`, the row Studio's record of `claim` holds for `engine`, as outside the claim's vocabulary. */
function refusedRow(engine: string, claim: string, value: unknown): never {
  throw new Error(
    `Studio's record of ${claim} holds ${JSON.stringify(value)} for ${engine}, which is not a value of the claim`,
  );
}

/** `value` as a boolean request, or refused by name. */
function booleanRequest(engine: string, claim: string, value: unknown): boolean {
  if (typeof value !== "boolean") refused(engine, claim, value);
  return value;
}

/** The rank of a write reach from the most restrictive, `open` 0, or undefined for a value that is no write reach. */
function writeReachRank(value: unknown): number | undefined {
  switch (value) {
    case "open":
      return 0;
    case "guarded":
      return 1;
    case "none":
      return 2;
  }
  return undefined;
}

/** The write reaches by rank, `writeReachRank`'s inverse. */
const WRITE_REACH_BY_RANK: readonly WriteReach[] = ["open", "guarded", "none"];

/** `value` as an agent credential form request, or refused by name. */
function agentCredentialFormRequest(engine: string, value: unknown): AgentCredentialFormClaim {
  switch (value) {
    case "pair":
    case "token":
    case "service-account-key":
    case "dedicated-user":
    case "none":
      return value;
  }
  return refused(engine, "policy.agentCredentialForm", value);
}

/** `value` as a masking exemption request, a column pattern and a reason or null, or refused by name. */
function maskingExemptionRequest(engine: string, value: unknown): MaskingExemption {
  if (value === null) return null;
  if (
    typeof value === "object" &&
    typeof (value as { column?: unknown }).column === "string" &&
    typeof (value as { reason?: unknown }).reason === "string"
  ) {
    return value as NonNullable<MaskingExemption>;
  }
  return refused(engine, "policy.maskingExemptColumns", value);
}

/** Whether `value` is a list of host path fields, each a text of `HOST_PATH_FIELD_NAME_FORM`. */
function isHostPathFieldList(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) && value.every((field) => typeof field === "string" && HOST_PATH_FIELD_NAME_FORM.test(field))
  );
}

/** `value` as an SSH tunnel request, offered or refused with a sentence, or refused by name. */
function sshTunnelRequest(engine: string, value: unknown): ConnectionClaims["sshTunnel"] {
  if (typeof value === "object" && value !== null) {
    const { offered, refusal } = value as { offered?: unknown; refusal?: unknown };
    if (offered === true) return { offered };
    if (offered === false && typeof refusal === "string") return { offered, refusal };
  }
  return refused(engine, "connection.sshTunnel", value);
}

/** A seed agent credential as a declaration requests it: a form, and the fields that supersede it, read as text. */
interface AgentCredentialRequest {
  readonly form: SeedAgentCredential["form"];
  readonly supersededBy: readonly string[];
}

/**
 * `value` as a seed agent credential request, a fresh frozen form and list of superseding fields built from checked
 * values, or null, or refused by name. A superseding field is read as the text the declaration names, never as a field
 * of Studio's: the grant is the row's narrowed credential, which a request naming any other field never equals.
 */
function agentCredentialRequest(engine: string, value: unknown): AgentCredentialRequest | null {
  if (value === null) return null;
  if (typeof value === "object") {
    const { form, supersededBy } = value as { form?: unknown; supersededBy?: unknown };
    if ((form === "pair" || form === "dedicated-pair" || form === "secret") && Array.isArray(supersededBy)) {
      const fields = supersededBy.map((field: unknown) =>
        typeof field === "string" ? field : refused(engine, "connection.agentCredential", value),
      );
      return Object.freeze({ form, supersededBy: Object.freeze(fields) });
    }
  }
  return refused(engine, "connection.agentCredential", value);
}

/** `value` as a statement language request, a name of `STATEMENT_LANGUAGE_NAME_FORM` or null, or refused by name. */
function statementLanguageRequest(engine: string, value: unknown): string | null {
  if (value === null || (typeof value === "string" && STATEMENT_LANGUAGE_NAME_FORM.test(value))) return value;
  return refused(engine, "agent.statementLanguage", value);
}

/** `value` as an agent readings request, a list of `AGENT_READING_NAMES`, or refused by name. */
function agentReadingsRequest(engine: string, value: unknown): readonly AgentReading[] {
  if (Array.isArray(value) && value.every((reading) => AGENT_READING_NAMES.some((name) => name === reading))) {
    return value as readonly AgentReading[];
  }
  return refused(engine, "facets.agentReadings", value);
}

/** `value` as a denied file access refusal request, a sentence or null, or refused by name. */
function refusalRequest(engine: string, value: unknown): string | null {
  if (value === null || typeof value === "string") return value;
  return refused(engine, "policy.deniedFileAccessRefusal", value);
}

/** A SHA-256 digest as a request carries it, of a grammar or of language data: 64 lower-case hex characters. */
const GRAMMAR_SHA256 = /^[0-9a-f]{64}$/;

/** `value` as a redaction request, a `sql`, `command` or `none` redaction, or refused by name. */
function redactionRequest(engine: string, value: unknown): StatementRedaction {
  if (typeof value === "object" && value !== null) {
    const { kind, nameQuote, reader } = value as { kind?: unknown; nameQuote?: unknown; reader?: unknown };
    if (kind === "sql" && SQL_NAME_QUOTES.some((quote) => quote === nameQuote)) return value as StatementRedaction;
    if (kind === "command" && typeof reader === "string") return value as StatementRedaction;
    if (kind === "none") return value as StatementRedaction;
  }
  return refused(engine, "sqlText.redaction", value);
}

/** `value` as an exempt forms request, a list of forms each a list of words, or refused by name. */
function exemptFormsRequest(engine: string, value: unknown): readonly (readonly string[])[] {
  if (
    Array.isArray(value) &&
    value.every((form) => Array.isArray(form) && form.every((word) => typeof word === "string"))
  ) {
    return value as readonly (readonly string[])[];
  }
  return refused(engine, "sqlText.grammar.confirmExemptForms", value);
}

/** `value` as a grammar digest request, 64 lower-case hex characters or null, or refused by name. */
function grammarSha256Request(engine: string, value: unknown): string | null {
  if (value === null || (typeof value === "string" && GRAMMAR_SHA256.test(value))) return value;
  return refused(engine, "sqlText.grammarSha256", value);
}

/** `value` as a language data digest request, 64 lower-case hex characters or null, or refused by name. */
function languageSha256Request(engine: string, value: unknown): string | null {
  if (value === null || (typeof value === "string" && GRAMMAR_SHA256.test(value))) return value;
  return refused(engine, "statementLanguageData.languageSha256", value);
}

/** Whether a redaction request is the row: the same kind, and the same name quote or command reader's name. */
function sameRedaction(requested: StatementRedaction, row: RegisterRedaction): boolean {
  switch (requested.kind) {
    case "sql":
      return row.kind === "sql" && row.nameQuote === requested.nameQuote;
    case "command":
      return row.kind === "command" && row.reader === requested.reader;
    case "none":
      return row.kind === "none";
  }
}

/** Whether two forms have the same words in the same order, each compared upper-cased as the confirmation gate does. */
function sameForm(listed: readonly string[], asked: readonly string[]): boolean {
  return (
    listed.length === asked.length &&
    listed.every((word, index) => word.toUpperCase() === (asked[index] as string).toUpperCase())
  );
}

/** The row `rows` holds for `engine` as an own property, or `absent` where it holds none. */
function rowOf<T, A>(rows: Rows<T>, engine: string, absent: A): T | A {
  return Object.hasOwn(rows, engine) ? (rows[engine] as T) : absent;
}

/** A restrictive-true claim's grant: true where the request or the row is, or no row exists. */
function grantedTrue(engine: string, claim: string, requested: unknown, rows: Rows<boolean>): boolean {
  return booleanRequest(engine, claim, requested) || rowOf(rows, engine, true);
}

/** A restrictive-false claim's grant: true only where the request and the row both are. */
function grantedFalse(engine: string, claim: string, requested: unknown, rows: Rows<boolean>): boolean {
  return booleanRequest(engine, claim, requested) && rowOf(rows, engine, false);
}

/** One engine's grant of every claim, the same members `ClaimGrants` holds tables of. */
type EngineGrant = { readonly [M in keyof ClaimGrants<string>]: ClaimGrants<string>[M][string] };

/** The grant of the policy claims `policy` that `engine` requests, against `records`. */
function grantPolicy(engine: string, policy: PolicyClaims, records: ClaimRecords) {
  const row = rowOf<WriteReach, WriteReach>(records.writeReach, engine, "open");
  const reach = Math.min(
    writeReachRank(policy.writeReach) ?? refused(engine, "policy.writeReach", policy.writeReach),
    writeReachRank(row) ?? refusedRow(engine, "policy.writeReach", row),
  );
  const refusal = refusalRequest(engine, policy.deniedFileAccessRefusal);
  const singleWriterRequest = booleanRequest(engine, "policy.singleWriterFile", policy.singleWriterFile);
  const singleWriterGrant = rowOf(records.singleWriterFile, engine, false);
  const form = agentCredentialFormRequest(engine, policy.agentCredentialForm);
  const formRow = rowOf<AgentCredentialForm | null, undefined>(records.agentCredentialForm, engine, undefined);
  const exemption = maskingExemptionRequest(engine, policy.maskingExemptColumns);
  const exemptionRow = rowOf<MaskingExemption, null>(records.maskingExemptColumns, engine, null);
  return {
    writeReach: WRITE_REACH_BY_RANK[reach] as WriteReach,
    readsFileAccessPosture: grantedTrue(
      engine,
      "policy.readsFileAccessPosture",
      policy.readsFileAccessPosture,
      records.readsFileAccessPosture,
    ),
    deniedFileAccessRefusal:
      refusal ?? rowOf(records.deniedFileAccessRefusal, engine, UNGRANTED_DENIED_FILE_ACCESS_SENTENCE),
    singleWriterFile: singleWriterRequest === singleWriterGrant ? singleWriterGrant : false,
    singleWriterRefusal: singleWriterRequest === singleWriterGrant ? null : UNGRANTED_SINGLE_WRITER_FILE_SENTENCE,
    readRootsRequired: grantedTrue(
      engine,
      "policy.readRootsRequired",
      policy.readRootsRequired,
      records.readRootsRequired,
    ),
    agentCredentialForm: formRow !== undefined && form === (formRow ?? "pair") ? formRow : "none",
    maskingExemptColumns:
      exemption !== null &&
      exemptionRow !== null &&
      exemption.column === exemptionRow.column &&
      exemption.reason === exemptionRow.reason
        ? Object.freeze({ column: exemptionRow.column, reason: exemptionRow.reason })
        : null,
  } as const;
}

/**
 * The host path fields granted to `engine` requesting `requested`: the union of the request and the row of `records`,
 * the row's fields first, the row itself where the request adds nothing; the request alone where no row exists.
 */
function grantedHostPathFields(engine: string, requested: unknown, records: ClaimRecords): readonly string[] {
  if (!isHostPathFieldList(requested)) refused(engine, "connection.hostPathFields", requested);
  const row = rowOf<readonly string[], undefined>(records.hostPathFields, engine, undefined);
  if (row !== undefined && !isHostPathFieldList(row)) refusedRow(engine, "connection.hostPathFields", row);
  const base: readonly string[] = row ?? Object.freeze([]);
  const added = requested.filter((field, index) => !base.includes(field) && requested.indexOf(field) === index);
  return added.length === 0 ? base : Object.freeze([...base, ...added]);
}

/**
 * Whether `row`, an engine's register row or null, grants it the host files it requests: true exactly where a row
 * exists, `requested`, the host path fields its declaration names (`connection.hostPathFields`), names at least one
 * field, and the row's `hostPathFields` names every field of `granted`, the engine's `grants.hostPathFields`. All or
 * nothing: a grant holding a field the row does not name, which the union holds where the declaration requests it,
 * turns no host file on, and an engine whose declaration requests none is offered none whatever its row names. The
 * grant's value cannot answer this alone, since with no row it is the request, the same names a row naming them
 * answers. The server catalog's composer reads it for a package
 * engine's `offers.hostFiles` and for the claims an operator's lock grant loosens (`loosenedClaims` in
 * ./server-catalog-compose).
 */
export function hostFilesGranted(
  requested: readonly string[],
  granted: readonly string[],
  row: RegisterRow | null,
): boolean {
  if (row === null || requested.length === 0) return false;
  const reviewed: readonly string[] = row.grants.hostPathFields;
  return granted.every((field) => reviewed.includes(field));
}

/** Whether a request and a row are the same form with the same superseding fields, by name, in the same order. */
function sameAgentCredential(requested: AgentCredentialRequest, row: SeedAgentCredential): boolean {
  return (
    requested.form === row.form &&
    requested.supersededBy.length === row.supersededBy.length &&
    requested.supersededBy.every((field, index) => field === row.supersededBy[index])
  );
}

/**
 * One connection field an engine declares for itself and the class Studio grants it: how a stored value of the field is
 * kept (src/lib/storage/secret-fields.ts reads it): `secret` sealed, `public` readable, `identity` readable and bound
 * into every sealed value of its record.
 */
export interface GrantedFieldClass {
  readonly field: string;
  readonly class: "secret" | "public" | "identity";
}

/** The storage classes a declared field may request, `secret` the restrictive one. */
const DECLARED_FIELD_CLASSES: readonly GrantedFieldClass["class"][] = Object.freeze(["secret", "public", "identity"]);

/**
 * Whether `value` is a list of declared fields, each a name, a class of `DECLARED_FIELD_CLASSES` and a dialog, an object
 * or null.
 */
function isDeclaredFieldList(value: unknown): value is ConnectionFieldRequest["declaredFields"] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        typeof entry === "object" &&
        entry !== null &&
        typeof entry.name === "string" &&
        DECLARED_FIELD_CLASSES.includes(entry.class) &&
        typeof entry.dialog === "object",
    )
  );
}

/**
 * The class granted to each field `engine` declares for itself, `requested`, against `records`, in the request's
 * order, frozen: the requested class where it is `secret`, or where the row lists the field with that same class, and
 * `secret` otherwise and where no row exists.
 */
function grantedFieldClasses(engine: string, requested: unknown, records: ClaimRecords): readonly GrantedFieldClass[] {
  if (!isDeclaredFieldList(requested)) refused(engine, "connection.declaredFields", requested);
  const row = rowOf<readonly RegisterConnectionFieldClass[], readonly RegisterConnectionFieldClass[]>(
    records.connectionFieldClasses,
    engine,
    [],
  );
  return Object.freeze(
    requested.map(({ name, class: asked }) => {
      const granted = asked === "secret" || row.some((entry) => entry.field === name && entry.class === asked);
      return Object.freeze({ field: name, class: granted ? asked : "secret" });
    }),
  );
}

/** The grant of the connection claims `connection` that `engine` requests, against `records`. */
function grantConnection(engine: string, connection: ConnectionClaims, records: ClaimRecords) {
  const tunnel = sshTunnelRequest(engine, connection.sshTunnel);
  const credential = agentCredentialRequest(engine, connection.agentCredential);
  const credentialRow = rowOf<SeedAgentCredential | null, null>(records.agentCredential, engine, null);
  const serverLevel = "connection.serverLevelWithoutDatabase";
  return {
    opensLocalFile: grantedTrue(engine, "connection.opensLocalFile", connection.opensLocalFile, records.opensLocalFile),
    hostPathFields: grantedHostPathFields(engine, connection.hostPathFields, records),
    serverLevelAtAdmission: grantedTrue(
      engine,
      serverLevel,
      connection.serverLevelWithoutDatabase,
      records.serverLevelWithoutDatabase,
    ),
    serverLevelAtCatalogChoice: grantedFalse(
      engine,
      serverLevel,
      connection.serverLevelWithoutDatabase,
      records.serverLevelWithoutDatabase,
    ),
    sshTunnel: tunnel.offered ? rowOf(records.sshTunnel, engine, UNGRANTED_SSH_TUNNEL_SENTENCE) : tunnel.refusal,
    agentCredential:
      credential !== null && credentialRow !== null && sameAgentCredential(credential, credentialRow)
        ? credentialRow
        : null,
  } as const;
}

/** The grant of the agent mode claims `facets` and `agent` that `engine` requests, against `records`. */
function grantAgentMode(engine: string, facets: FacetClaims, agent: AgentClaims, records: ClaimRecords) {
  const language = statementLanguageRequest(engine, agent.statementLanguage);
  const readings = agentReadingsRequest(engine, facets.agentReadings);
  const row = rowOf(records.agentReadings, engine, undefined);
  const languageRow = rowOf(records.statementLanguage, engine, null);
  return {
    statementLanguage: language !== null && language === languageRow ? languageRow : null,
    agentReadings: Object.freeze((row ?? []).filter((reading) => readings.includes(reading))),
    catalogReadCommandShaped: grantedFalse(
      engine,
      "agent.overlay.dialect.catalogRead.commandShaped",
      agent.catalogReadCommandShaped,
      records.catalogReadCommandShaped,
    ),
  } as const;
}

/** The grant of every claim `requested` by `engine`, against `records`. */
function grantEngine(engine: string, requested: ClaimRequestEntry, records: ClaimRecords): EngineGrant {
  const policy = grantPolicy(engine, requested.policy, records);
  const connection = grantConnection(engine, requested.connection, records);
  const mcp: McpClaims = requested.mcp;
  const agentCredentialRequired = grantedTrue(
    engine,
    "mcp.agentCredentialRequired",
    mcp.agentCredentialRequired,
    records.agentCredentialRequired,
  );
  const exposed = grantedFalse(engine, "mcp.exposable", mcp.exposable, records.exposable);
  const takesNoAgentCredential = connection.agentCredential === null || policy.agentCredentialForm === "none";
  return {
    writeReach: policy.writeReach,
    readsFileAccessPosture: policy.readsFileAccessPosture,
    deniedFileAccessRefusal: policy.deniedFileAccessRefusal,
    singleWriterFile: policy.singleWriterFile,
    readRootsRequired: policy.readRootsRequired,
    agentCredentialForm: policy.agentCredentialForm,
    maskingExemptColumns: policy.maskingExemptColumns,
    exposable: exposed && !(agentCredentialRequired && takesNoAgentCredential),
    statementRead: grantedFalse(engine, "mcp.statementRead", mcp.statementRead, records.statementRead),
    metadataReadChangesState: grantedTrue(
      engine,
      "mcp.metadataReadChangesState",
      mcp.metadataReadChangesState,
      records.metadataReadChangesState,
    ),
    agentCredentialRequired,
    readOnlyEnforced: policy.writeReach !== "open",
    ungrantedRefusals: policy.singleWriterRefusal,
    ...connection,
    ...grantAgentMode(engine, requested.facets, requested.agent, records),
  };
}

/**
 * The SQL text claims of one engine as `grantEngineClaims` reads them, each checked against its claim's vocabulary:
 * `readsSqlText`, `confirmExemptForms` (`sqlText.grammar.confirmExemptForms`) and `redaction` as the declaration
 * states them, and `grammarSha256`, the digest of the grammar the declaration states (src/lib/db/grammar-digest.ts),
 * or null for none. The server catalog's composer hands a package engine's from its admitted declaration, the digest
 * computed on the server, or the restrictive request with a null digest where its `sqlText` is null, which
 * `grantSqlText` reads as an engine that states no SQL text; a legacy engine's is its bundled readsSqlText and exempt
 * forms with its legacy row's redaction and digest (`legacySqlTextRequest`).
 */
export interface SqlTextRequest {
  readonly readsSqlText: boolean;
  readonly confirmExemptForms: readonly (readonly string[])[];
  readonly redaction: StatementRedaction;
  readonly grammarSha256: string | null;
}

/**
 * The statement language data of one engine as `grantEngineClaims` reads it: `languageSha256`, the digest of the data
 * the declaration states, and of the console it states as data beside it (`engineLanguageSha256`,
 * src/lib/db/language-digest.ts), or null where it states no data. The server catalog's composer
 * hands a package engine's from its admitted declaration, the digest computed on the server; a legacy engine's is its
 * legacy row's digest (`legacyLanguageDataRequest`).
 */
export interface LanguageDataRequest {
  readonly languageSha256: string | null;
}

/**
 * The connection fields one engine declares for itself as `grantEngineClaims` reads them, each its name and the class
 * it asks to be stored as: `connection.declaredFields` of the declaration. The server catalog's composer hands a
 * package engine's from its admitted declaration; a legacy engine's is its projected declaration's
 * (`legacyConnectionFieldRequest`).
 */
export interface ConnectionFieldRequest {
  /**
   * Each field the engine declares for itself: its name, the class it asks for, and its dialog, null where no
   * connection dialog draws it and only the operator's seed file sets it, which a host path field must be.
   */
  readonly declaredFields: readonly {
    readonly name: string;
    readonly class: GrantedFieldClass["class"];
    readonly dialog: object | null;
  }[];
}

/**
 * Legacy engine `id`'s connection field request: the fields its committed declaration declares for itself, as the
 * engine catalog's generator projects them (`BUNDLED_DECLARED_FIELDS`), each its name and the class it asks for, which
 * its legacy register row grants or not, as a package engine's manifest grants are read against its row.
 */
function legacyConnectionFieldRequest(id: BundledEngineId): ConnectionFieldRequest {
  return { declaredFields: BUNDLED_DECLARED_FIELDS[id] };
}

/**
 * The redaction a SQL text claim is read at where no grant covers it: the query event log's redacted capture keeps
 * nothing of a statement's text.
 */
const NO_REDACTION: RegisterRedaction = Object.freeze({ kind: "none" });

/**
 * The grant of the SQL text claims `sqlText` that `engine` requests, against `row`, the engine's register row or null:
 * each claim at its restrictive value unless the row reviewed the grammar the request carries the digest of, and
 * `readsSqlText: false` and `decidesAlone` also only where `reviewedLanguage`, the row reviewed the engine's statement
 * language data. One exception for an engine that states no SQL text: where the request carries no grammar digest,
 * the row reviews no grammar, `statesLanguage`, the engine states statement language data, and the row reviewed it,
 * `readsSqlText` and `decidesAlone` are the row's under the language digest alone, since no grammar is read; the
 * redaction and the exempt forms, which only a reviewed grammar grants, stay restrictive, and `reviewedGrammar` false.
 */
function grantSqlText(
  engine: string,
  sqlText: SqlTextRequest,
  row: RegisterRow | null,
  reviewedLanguage: boolean,
  statesLanguage: boolean,
) {
  const redaction = redactionRequest(engine, sqlText.redaction);
  const readsSqlText = booleanRequest(engine, "sqlText.readsSqlText", sqlText.readsSqlText);
  const forms = exemptFormsRequest(engine, sqlText.confirmExemptForms);
  const digest = grammarSha256Request(engine, sqlText.grammarSha256);
  const reviewed = row !== null && row.grants.grammarSha256 !== null && digest === row.grants.grammarSha256;
  if (!reviewed) {
    const languageAlone =
      row !== null && digest === null && row.grants.grammarSha256 === null && statesLanguage && reviewedLanguage;
    return {
      redaction: NO_REDACTION,
      readsSqlText: languageAlone ? row.grants.readsSqlText : true,
      confirmExemptForms: Object.freeze([]),
      decidesAlone: languageAlone && row.grants.decidesAlone,
      reviewedGrammar: false,
    } as const;
  }
  const granted = row.grants;
  return {
    redaction: sameRedaction(redaction, granted.redaction) ? Object.freeze({ ...granted.redaction }) : NO_REDACTION,
    readsSqlText: readsSqlText || granted.readsSqlText || !reviewedLanguage,
    confirmExemptForms: Object.freeze(
      forms
        .filter(
          (form, index) =>
            granted.confirmExemptForms.some((listed) => sameForm(listed, form)) &&
            forms.findIndex((earlier) => sameForm(earlier, form)) === index,
        )
        .map((form) => Object.freeze([...form])),
    ),
    decidesAlone: reviewedLanguage && granted.decidesAlone,
    reviewedGrammar: true,
  } as const;
}

/**
 * Studio's grant of each claim of one engine, one value per member of `ClaimGrants`, with three host facts no
 * declaration requests, read from the engine's register row alone:
 * - `ownWords`: how the engine's own words reach the client, through core's scrub (`"scrubbed"`), or only as Studio's
 *   sentence naming their code (`"code-only"`, src/lib/api/package-errors.ts), which is what an engine with no row reads;
 * - `servesOneSession`: the reason the engine's connections serve their object tree from one session, or null, which is
 *   what an engine with no row reads;
 * - `agentExecution`: whether agent mode executes statements on the engine, false where no row exists;
 * the grant of each SQL text claim, for the grammar the row reviewed (`grantSqlText`):
 * - `redaction`: how the query event log keeps a statement of the engine, `none` where no grant covers it;
 * - `readsSqlText`: whether the confirmation gate reads the engine's text as SQL, true where no grant covers it, and
 *   false only for the statement language data the row reviewed, under the language digest alone for an engine that
 *   states no SQL text;
 * - `confirmExemptForms`: the forms the confirmation gate exempts, none where no grant covers them;
 * a fourth host fact the grant reader reads from no declaration yet, read from the row for the grammar and the
 * statement language data it reviewed, or for the language data alone for an engine that states no SQL text:
 * - `decidesAlone`: whether the engine's statement vocabulary may decide the confirmation gate's answer alone, false
 *   where no grant covers it; a vocabulary row's own flag is its request;
 * and three members that are no grant:
 * - `reviewedGrammar`: whether the row reviewed the grammar the request carries the digest of;
 * - `reviewedLanguage`: whether the engine states statement language data and the row reviewed the digest of exactly
 *   that data, which is what binds a package's confirmation reader the data names (`readPackageConfirmation` in
 *   src/lib/provider-host/package-functions.ts);
 * - `requestsStatementLanguage`: whether the declaration requests a statement language, whatever the row grants, which
 *   workflow availability reads to tell an engine whose requested language Studio has not reviewed from one that states
 *   none.
 */
export type EngineGrants = EngineGrant & {
  /** The class granted to each connection field the engine declares for itself, in its declaration's order. */
  readonly connectionFieldClasses: readonly GrantedFieldClass[];
  /**
   * Studio's grant of the metadata endpoint its package's manifest states (`runtime.metadataEndpoint`): true only where
   * the manifest states one and the engine's register row grants `metadataEndpoint`.
   */
  readonly metadataEndpoint: boolean;
  readonly ownWords: RegisterGrants["ownWords"];
  readonly servesOneSession: string | null;
  /**
   * Studio's grant of agent execution: whether agent mode executes statements on the engine itself. Every agent and MCP
   * statement gate reads it at run time, and an engine it does not grant is refused by name whatever its provider
   * implements: the start of a statement-sending agent run (`workflowAvailability`, src/lib/agent/agent-manifest.ts),
   * the factory's `agent-read-only` and `agent-handover` acquisition and the core read path every agent, hand-over and
   * MCP read-only statement passes (`runReadOnlyReading`; plan mode's statistics read under `agent-operations` does
   * not), both through `assertStatementsReviewed` (src/lib/db/statement-review.ts, `PROFILE_ENGINE_NOT_REVIEWED`), and
   * MCP's served set (src/lib/mcp/tools/served-engines.ts). A provider's read-only statement path is a second
   * precondition, required and never enough: a granted engine whose provider has no `queryReadOnly` is still refused
   * `PROFILE_UNSUPPORTED_BY_PROVIDER`. Each engine's boundary is its row's `reasons.agentExecution` note, where one is
   * written, and tests/unit/lib/agent/engine-support.test.ts holds the first-party providers to the rows in both
   * directions.
   *
   * Two things it deliberately does not say, because copy that compresses them overclaims (docs/AGENT.md, the "Agent
   * mode requires" paragraph): plan mode opens on every engine and runs no statement of the model's anywhere, and the
   * `operations` workflow opens without it in both modes, on every engine whose grants hold a curated reading
   * (`agentReadings`), because it composes no SQL. On an engine whose catalog read is a composed statement, both send
   * their grounding read under `agent-read-only`, so it passes this grant like any other statement; off the grant that
   * acquisition is refused and both run ungrounded. The browser reads it from the engine's entry in its engine catalog.
   */
  readonly agentExecution: boolean;
  readonly requestsStatementLanguage: boolean;
  readonly redaction: RegisterRedaction;
  readonly readsSqlText: boolean;
  readonly confirmExemptForms: readonly (readonly string[])[];
  readonly decidesAlone: boolean;
  readonly reviewedGrammar: boolean;
  readonly reviewedLanguage: boolean;
};

/** One engine's records of every claim, each holding no row: every claim is read at its restrictive value. */
const NO_ROW: ClaimRecords = Object.freeze({
  writeReach: Object.freeze({}),
  readsFileAccessPosture: Object.freeze({}),
  deniedFileAccessRefusal: Object.freeze({}),
  singleWriterFile: Object.freeze({}),
  readRootsRequired: Object.freeze({}),
  agentCredentialForm: Object.freeze({}),
  maskingExemptColumns: Object.freeze({}),
  exposable: Object.freeze({}),
  statementRead: Object.freeze({}),
  metadataReadChangesState: Object.freeze({}),
  agentCredentialRequired: Object.freeze({}),
  opensLocalFile: Object.freeze({}),
  hostPathFields: Object.freeze({}),
  serverLevelWithoutDatabase: Object.freeze({}),
  sshTunnel: Object.freeze({}),
  agentCredential: Object.freeze({}),
  statementLanguage: Object.freeze({}),
  agentReadings: Object.freeze({}),
  catalogReadCommandShaped: Object.freeze({}),
  connectionFieldClasses: Object.freeze({}),
});

/**
 * Engine `engine`'s records of every claim from `grants`, the grants of its register row: each member a record of that
 * engine's row alone, the agent credential narrowed by `legacyAgentCredentials` to the text fields a connection form
 * draws.
 */
function rowRecords(engine: string, grants: RegisterGrants): ClaimRecords {
  const one = <T>(value: T): Rows<T> => Object.freeze({ [engine]: value });
  return Object.freeze({
    writeReach: one(grants.writeReach),
    readsFileAccessPosture: one(grants.readsFileAccessPosture),
    deniedFileAccessRefusal: one(grants.deniedFileAccessRefusal),
    singleWriterFile: one(grants.singleWriterFile),
    readRootsRequired: one(grants.readRootsRequired),
    agentCredentialForm: one(grants.agentCredentialForm),
    maskingExemptColumns: one(grants.maskingExemptColumns),
    exposable: one(grants.exposable),
    statementRead: one(grants.statementRead),
    metadataReadChangesState: one(grants.metadataReadChangesState),
    agentCredentialRequired: one(grants.agentCredentialRequired),
    opensLocalFile: one(grants.opensLocalFile),
    hostPathFields: one(grants.hostPathFields),
    serverLevelWithoutDatabase: one(grants.serverLevelWithoutDatabase),
    sshTunnel: one(grants.sshTunnel),
    agentCredential: legacyAgentCredentials({ [engine]: grants }, BODY_CONNECTION_FIELDS),
    statementLanguage: one(grants.statementLanguage),
    agentReadings: one(grants.agentReadings),
    catalogReadCommandShaped: one(grants.catalogReadCommandShaped),
    connectionFieldClasses: one(grants.connectionFieldClasses),
  });
}

/**
 * Studio's grant of every policy, MCP, connection, agent mode and SQL text claim `requested` and `sqlText` by engine
 * `engine`, with `languageData` the digest of the statement language data it states and `connectionFields` the fields it
 * declares for itself, against `row`, the engine's row of
 * the grant register, or null where the register holds none, so every claim is read at its restrictive value; with
 * `stateDirectory` whether its package states a state directory and is one Studio's distribution ships; and with
 * `metadataEndpointStated` whether its package's manifest states a metadata endpoint. The one call
 * that grants an engine's claims, for a legacy engine and a package's alike: a legacy engine is handed its legacy row,
 * a package's engine its row keyed by the package's name, version and digest. The answer is frozen, each value the
 * register's own deep-frozen value or a fresh frozen one.
 *
 * @throws {Error} Naming both engines, for a row of another engine: a host defect, the row is never read. Naming the
 * engine, the claim and the value, for a request value outside its claim's vocabulary, the language data digest among
 * them; naming Studio's record, the claim, the value and the engine, for a row value outside it; naming the engine and
 * the field, for a row's superseding field that is not a text field a connection form draws.
 */
export function grantEngineClaims(
  engine: string,
  requested: ClaimRequestEntry,
  sqlText: SqlTextRequest,
  languageData: LanguageDataRequest,
  connectionFields: ConnectionFieldRequest,
  row: RegisterRow | null,
  stateDirectory: StateDirectoryClaim,
  metadataEndpointStated: boolean,
): EngineGrants {
  if (row !== null && row.engine !== engine) {
    throw new Error(`grantEngineClaims was handed the register row of ${row.engine} for ${engine}`);
  }
  const languageSha256 = languageSha256Request(engine, languageData.languageSha256);
  const reviewedLanguage = row !== null && languageSha256 === row.grants.languageSha256;
  const records = row === null ? NO_ROW : rowRecords(engine, row.grants);
  const granted = grantEngine(engine, requested, records);
  const unshippedState = stateDirectory.stated && !stateDirectory.shipped;
  const connectionFieldClasses = grantedFieldClasses(engine, connectionFields.declaredFields, records);
  const hostPathUnfit = !hostPathFieldsFit(granted.hostPathFields, connectionFields, connectionFieldClasses, row);
  return Object.freeze({
    ...granted,
    ungrantedRefusals:
      granted.ungrantedRefusals ??
      (unshippedState ? UNGRANTED_STATE_DIRECTORY_SENTENCE : null) ??
      (hostPathUnfit ? UNGRANTED_HOST_PATH_SENTENCE : null),
    connectionFieldClasses,
    metadataEndpoint: metadataEndpointStated && row !== null && row.grants.metadataEndpoint,
    statementLanguage: reviewedLanguage ? granted.statementLanguage : null,
    ownWords: row === null ? "code-only" : row.grants.ownWords,
    servesOneSession: row === null ? null : row.grants.servesOneSession,
    agentExecution: row === null ? false : row.grants.agentExecution,
    requestsStatementLanguage: requested.agent.statementLanguage !== null,
    reviewedLanguage: reviewedLanguage && languageSha256 !== null,
    ...grantSqlText(engine, sqlText, row, reviewedLanguage, languageSha256 !== null),
  });
}

/**
 * Legacy engine `id`'s SQL text request: the readsSqlText and exempt forms of its bundled SQL text, and its legacy
 * row's redaction and grammar digest. No projection carries a declaration's redaction or grammar digest, so the request
 * holds its row's own; tests/unit/db/engine-declarations.test.ts holds every legacy declaration's redaction, and the
 * digest of its grammar, equal to its row's, so the request is the declaration's by construction, and a changed
 * legacy grammar fails CI until its row is reviewed again.
 */
function legacySqlTextRequest(id: BundledEngineId): SqlTextRequest {
  const { grants } = LEGACY_GRANT_ROWS[id];
  const declared: SqlTextEntry = BUNDLED_SQL_TEXT[id];
  return {
    readsSqlText: declared.readsSqlText,
    confirmExemptForms: declared.grammar.confirmExemptForms,
    redaction: grants.redaction,
    grammarSha256: grants.grammarSha256,
  };
}

/**
 * Legacy engine `id`'s statement language data request: its legacy row's language digest. No projection carries a
 * declaration's language data digest, so the request holds its row's own;
 * tests/unit/db/grant-register-legacy-rows.test.ts holds every legacy row's digest equal to the digest of its
 * declaration's statement language data, null for null.
 */
function legacyLanguageDataRequest(id: BundledEngineId): LanguageDataRequest {
  return { languageSha256: LEGACY_GRANT_ROWS[id].grants.languageSha256 };
}

/** Every legacy engine's grants, keyed by its id in `SHIPPED_DATABASE_TYPES`' order, granted once at load. */
const LEGACY_ENGINE_GRANTS: ReadonlyMap<string, EngineGrants> = new Map(
  SHIPPED_DATABASE_TYPES.map((id) => [
    id,
    grantEngineClaims(
      id,
      BUNDLED_CLAIM_REQUESTS[id],
      legacySqlTextRequest(id),
      legacyLanguageDataRequest(id),
      legacyConnectionFieldRequest(id),
      LEGACY_GRANT_ROWS[id],
      LEGACY_STATE_DIRECTORY_CLAIM,
      false,
    ),
  ]),
);

/**
 * Studio's grant of each claim of legacy engine `id`: `grantEngineClaims` with its bundled request, its SQL text
 * request (`legacySqlTextRequest`), its language data request (`legacyLanguageDataRequest`), its connection field
 * request (`legacyConnectionFieldRequest`) and its legacy row, which
 * the legacy adapter's record of the engine holds (src/lib/provider-host/legacy-adapter/records.ts). The browser's
 * confirmation gate reads the grants the engine's catalog entry carries, composed from the record's
 * (src/lib/catalog/client-catalog-of.ts).
 *
 * @throws {Error} Naming the id, for an id the legacy adapter does not serve: a host defect.
 */
export function legacyEngineGrants(id: string): EngineGrants {
  const grants = LEGACY_ENGINE_GRANTS.get(id);
  if (grants === undefined) {
    throw new Error(
      `the grant reader holds no legacy grants for ${id}: the legacy adapter serves no engine of that id`,
    );
  }
  return grants;
}
