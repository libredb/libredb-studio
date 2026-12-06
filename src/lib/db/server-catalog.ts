/**
 * The server's engine catalog (docs/providers/CONTRACT.md, clauses C-106 and C-107): the process's one answer to which
 * engine a connection's `type` names and what serves it. One record shape for every engine, `EngineRecord`, in one Map:
 * the legacy adapter's records of the engines Studio still serves through its own legacy providers
 * (src/lib/provider-host/legacy-adapter/records.ts), beside the records of the engines the provider packages boot
 * admitted, composed once at boot by `composeServerCatalog` (./server-catalog-compose, which only the boot, the
 * published library's admission and its build's stage step call) and installed here, read through `serverEngine` and
 * `servedEngineRecord`.
 *
 * `serverEngine(type)` answers, in this order:
 * - `served`, for an engine the catalog's Map holds a record of, legacy or package alike, told apart by no kind: what
 *   a caller may do with the engine is what its record offers (`offers`), and who serves it is its `source`;
 * - `unavailable`, for an engine only refused packages name in the providers lock, with the codes they were refused
 *   with, sorted, each once;
 * - `refused`, for anything else, with `typeIdRefusal`'s own answer, so an absent, malformed or unknown type gets
 *   exactly the refusal it got before any package existed.
 * The legacy ids and the admitted packages' ids are disjoint, since admission and the composer's `engine-id` rule refuse
 * a package serving a legacy id, so a package never shadows a bundled engine. Each lookup is a `Map` lookup, so a type
 * a client sends that names an `Object.prototype` member, such as `"constructor"`, is unknown and never an inherited
 * member. No lookup asks whether the type is a `DatabaseType`: the Map is the one answer.
 *
 * An engine record holds:
 * - `id`, an `EngineId`, a type brand with no value at run time: server code that holds an engine's id from the
 *   catalog holds one, never a `DatabaseType`;
 * - `displayName`: the name the server's texts give the engine, a legacy engine's connection form label
 *   (`CONNECTION_FORM`, whose label is its declaration's `displayName`) and a package engine's declared `displayName`;
 * - `source`: the name and version the engine is served under, and for a package's engine the digest its lock entry
 *   pins and the admitted package (`ServedPackage`, its digest, directory, whether it is bundled, validated manifest,
 *   Studio's record of it and the session its declaration states), both null for a legacy engine, whose name is
 *   `@libredb/studio` at the root package.json's version (src/lib/provider-host/legacy-adapter/identity.ts);
 *   `servedPackage` reads the package and raises a host defect for a legacy record;
 * - `catalog`, `connection`, `fieldRules` and `statementGrammar`: the engine's catalog entry, its data-only connection
 *   tables, its field rules and the grammar its statements are confirmed under, composed for a package from its
 *   declaration with the projections Studio's generator projects its own declarations with, the grammar null where
 *   the declaration states no SQL text, and for a legacy engine from Studio's committed tables, never from a
 *   declaration read at run time;
 * - `sqlText`: the SQL text the engine's declaration states without its redaction, which is a claim: its
 *   `readsSqlText`, `grammar`, `updateTarget` and `completion` as declared, a legacy engine's entry of the generated SQL
 *   text by reference and a package engine's picked from its admitted declaration by reference, null where it states
 *   none. The client catalog serves it to the browser only where the record's grant says a register row reviewed the
 *   grammar it declares (`clientCatalogOf` in src/lib/catalog/client-catalog-of.ts);
 * - `paging`: that Studio writes the engine's bounded pages, its clause, its statement grammar and its unpaged endings
 *   compiled, composed once (`composeHostPaging` in ./host-paging) where its declaration states `sqlText.paging`, a
 *   register row reviewed the grammar it declares and its grants read its text as SQL, null otherwise and for every
 *   legacy engine, whose provider's own prepare writes its pages;
 * - `readQueryForms`: what `run_read_query` tells a caller about the engine's SQL, the statements it runs and its paging
 *   words (`ReadQueryForms` in src/lib/sql/read-query-forms.ts): a legacy engine's row of Studio's hand table
 *   (`READ_QUERY_FORMS`) by reference, null where the table holds none, and a package engine's composed once
 *   (`composeReadQueryForms`) from the statements its declaration's `sqlText.readQueryForms` states and either the
 *   clause of `paging` or the session's own paging words the forms state (`sessionPaging`), null where it states none,
 *   where its grants review no grammar or read no SQL text, or, for forms that state no session paging, where `paging`
 *   is null;
 * - `schemaRefreshPattern`: the source of the pattern its declaration's `editor.schemaRefresh` states, after which a
 *   statement re-reads the engine's object tree, null where it states none and for every legacy engine, whose
 *   provider answers its own;
 * - `implicitCommit`: the statements its declaration's `editor.implicitCommit` states end an open transaction
 *   implicitly and their exceptions, by reference, null where it states none and for every legacy engine, whose
 *   provider answers its own;
 * - `sqlStatements`: the SQL statement facts its declaration states, its generator quoting, terminator, preview window,
 *   written-in words and row bound, by reference, null where it states none and for every legacy engine, whose provider answers
 *   its own capabilities and labels;
 * - `sqlWriting`: the engine's SQL writing row, a legacy engine's row of Studio's SQL writing (`sqlWritingFor` in
 *   ./sql-writing) by reference and a package engine's composed once from the shared SQL writing functions its
 *   declaration names (`composeSharedSqlWriting`), null where it states none; no server reader reads it yet, and the
 *   readers move to it as the browser and the server read SQL writing from the engine catalog;
 * - `grants`: Studio's grant of each claim, the agent overlay's claim that its catalog read is a command among them,
 *   and of the four host facts it reads from no declaration, `grantEngineClaims` (./claim-grants) against the
 *   engine's row of the grant register: a legacy engine's legacy row, a package engine's row keyed by its
 *   package's name, version and digest, or, where the register holds none, each claim at its restrictive value; its
 *   SQL text claims only for the grammar the row reviewed, and whether it did, and its statement language,
 *   decides-alone and text-not-SQL claims also only for the statement language data the row reviewed, the last two
 *   under that data alone for an engine that states no SQL text;
 * - `statementLanguageRow`: the engine's statement language row, the one the confirmation gate, the console text bound
 *   and the editor's refusal read (`statementLanguageRow` in ./statement-language-row), composed for a package from
 *   the statement language data its declaration states, with its package's confirmation reader where that data names
 *   one and the register row reviewed it, and for a legacy engine from Studio's code row of its id, once, when the
 *   record is composed; null where the engine's statements are SQL, or where it states no SQL text and no
 *   statement language data;
 * - `statementLanguageData`: the statement language data the engine's declaration states, by reference, or null: a
 *   legacy engine's from the projection Studio generates from its declaration, a package engine's from its admitted
 *   declaration. It is no grant: the server's agent registries compose it only where `grants.statementLanguage` names
 *   it (`servedLanguageData` in ./operations/served-language-data);
 * - `explainReading`: how the gate reads the statement grammar's explain claim, `"declared"` for a legacy engine and
 *   `"either"` for a package's (`StatementReading` in src/lib/sql/dangerous-query.ts);
 * - `maintenance`: the maintenance operations the engine offers before Studio connects, a legacy engine's engine facets
 *   row's list and a package engine's declared one, which the maintenance routes read before any open;
 * - `client`: the engine's client facts, what the browser reads of it, every member declared data
 *   (`ClientFactsEntry` in ./engine-catalog/projection): its display name, location, connection form, connection
 *   tables, connection string, editor facts, explain format, its SQL generator forms, its SQL writing, its migration DDL, its statement language's
 *   confirmation part, its monitoring panels and its object model, composed by one composer (`clientFactsOf`) for a
 *   legacy engine from Studio's generated modules and its engine facets row and for a package engine from its
 *   declaration (`projectClientFacts`). It holds no grant, claim request, grammar, SQL text or language agent part;
 * - `relatives`: the compatible products the engine's package declares as its relatives (`DeclaredRelative`), the
 *   entries of its manifest's `compatibility` for the engine whose product is not its display name, in manifest order;
 *   none for a legacy engine, whose relatives are Studio's rows (`WIRE_COMPATIBLE_ENGINES` in ./compatibility) until
 *   it moves into its package;
 * - `presentation`: how the engine's package declares Studio draws it, its labels, icon and colour
 *   (docs/providers/CONTRACT.md, clause M-92), or null where it declares none and for a legacy engine, whose
 *   presentation is Studio's rows (`DB_UI_CONFIG` in src/lib/db-ui-config.ts and its provider's labels);
 * - `offers`: what the engine offers each server path that tells a legacy engine from a package's today, one member
 *   per difference, each true for a legacy engine and false for a package's (`EngineOffers`).
 *
 * Every server path that needs a legacy `DatabaseProvider` for a connection reads its record through
 * `legacyProviderEngine`, which reads the record's `legacyProvider` offer: the provider factory's entry points
 * (./factory), which read the record's grants and connection tables where they once read Studio's tables keyed by type.
 * A refused package's engine is refused there as `ProviderUnavailableError`, an engine whose record offers no legacy
 * provider as `PackageEngineUnsupportedError` (an engine whose session opens through its package), and every other
 * value exactly as `assertDatabaseType` refuses it. Only Test Connection, the query route, its cancel and a
 * transaction, a multi-statement script, a disconnect, the object tree's and the object source's reads, the monitoring,
 * health and maintenance requests, the provider metadata read, MCP and agent mode serve an engine whose record offers
 * no legacy provider in this Studio: each reads the type through `servedEngineRecord`, the routes when they resolve the
 * connection with its record through `resolveServedConnection` (src/lib/seed/resolve-connection.ts); Test Connection
 * then runs one test for every record, which reads what differs from the record's offers and grants (`testConnection`
 * in src/lib/api/test-connection.ts), the query route opens every record's cached editor session and runs a statement
 * on it with one run (`editorTarget` in src/lib/api/editor-provider.ts, `runEditorQuery` in
 * src/lib/api/editor-query.ts), the transaction route opens the same editor session and runs its transaction calls,
 * its statements and the units of its scripts on it (`editorTarget`; src/lib/api/editor-transaction.ts,
 * `openTransactionScript` in src/lib/api/editor-script.ts), the multi-query route opens the same editor session and
 * runs each unit of its script on it (`editorTarget`; `openEditorScript` in src/lib/api/editor-script.ts), refusing an
 * engine that states no SQL text before any open, the cancel route cancels a run on that session with one cancel
 * (`editorConsoleTarget`, `cancelEditorRun`), a disconnect removes every cache entry the record's key names
 * (`editorCacheKey` in ./factory), the six tree routes read every record's metadata session through one tree facade
 * (`metadataTreeTarget` in src/lib/api/editor-provider.ts, `objectTree` in src/lib/api/object-tree.ts), the source
 * route reads every record's editor session through one source facade (`editorSourceTarget` in
 * src/lib/api/editor-provider.ts, `objectSource` in src/lib/api/object-source.ts), refusing a package that does not
 * offer `objects.source` before any open, the monitoring and health routes read every record's metadata session, and
 * the pool statistics route its editor session, through one monitoring facade (`metadataMonitoringTarget` and
 * `editorMonitoringTarget` in src/lib/api/editor-provider.ts, `providerMonitoring` in
 * src/lib/api/provider-monitoring.ts), fleet health reads each row's metadata session through the same facade, reading
 * a legacy provider's per-connection declarations only where the record offers them (`connectionDeclarations`), and the
 * maintenance and preview routes run on every record's editor session, a kill on its metadata session, through one
 * maintenance facade, refusing an operation outside the record's maintenance list before any open
 * (`editorMaintenanceOpening` and `metadataMaintenanceOpening` in src/lib/api/editor-provider.ts, `providerMaintenance`
 * in src/lib/api/provider-maintenance.ts), all over the provider factory's opens of any record (`openEngineOnce`,
 * `getOrCreateEditorSession` and `getOrCreateMetadataSession` in ./factory), and the provider metadata route answers a
 * package's record its declared session's model (`declaredSessionModel`) and the capabilities composed from the record,
 * that model and its session's declared calls (`recordCapabilities` in ./client-capabilities) without any open. MCP's availability
 * (src/lib/mcp/availability.ts), which `list_connections` and every MCP tool answer before any open, reads
 * `servedEngineRefusal`'s message and then the record's grants, and the open checks of MCP's connection context
 * (src/lib/mcp/context.ts) read the record through `servedEngineRecord`; MCP's `inspect_schema` reads a provider
 * package's engine on the record's read-only metadata session (`readOnlyMetadataSession`), and the statement tool of
 * the language its row grants sends its statements on the record's read-only statement session where it offers
 * `readOnlyStatements` (`readOnlyStatementSession`). The object edit and key scan requests and the column profile
 * resolve through `resolveServedConnection` too and refuse an engine whose record does not offer them (`objectEdit`,
 * `keyScan`, `columnProfile`), the column profile reading an engine that offers it on its editor session; the
 * statement analysis does too, refuses an engine whose record states no statement
 * grammar, and answers a package's engine from its record, as provider-meta does, without any open; a package's engine
 * whose record offers `keyScan` is walked on its editor session through the host core, and one whose record offers
 * `objectEdit` is planned and applied on its editor session through the host core.
 * Agent mode's classify, runs and hand-over routes and an agent run's drive resolve through `resolveServedConnection`
 * too: a run grounds and takes its curated readings on the record's read-only metadata session
 * (`readOnlyMetadataSession`), and a run whose workflow sends statements is served through the record's read-only
 * statement session where it offers `readOnlyStatements`, and refused by availability otherwise.
 *
 * The published `DatabaseType`, `isDatabaseType`, `typeIdRefusal` and `assertDatabaseType` (./type-id) are unchanged.
 *
 * The installed catalog lives in a global under a registered symbol, as the host core does
 * (src/lib/provider-host/instance.ts), because Next.js loads instrumentation, which installs it, and each route
 * handler, which reads it, as separate module instances of one process. It is plain frozen data, Maps and the field
 * rules' compiled patterns and bound checks, which every bundle of one realm reads alike. It is installed once: a second
 * install is a host defect, refused by name, and so is a catalog that lacks a legacy engine's record or holds a record
 * whose `legacyProvider` offer disagrees with its id, because `legacyProviderEngine` and `legacyProviderType` read a
 * type as `DatabaseType` from that offer: a record offers a legacy provider exactly when the legacy adapter serves its
 * id.
 *
 * With nothing installed, the accessor answers from the legacy adapter's records alone. That is the documented state of
 * every process that runs no boot admission: the published library until its admission of the packages its build
 * carries (src/lib/provider-host/library-admission.ts), and a test that installs nothing. The VS Code backend child
 * runs one over Studio's bundled providers directory before it serves. It is not a fallback for a failed boot: a boot
 * whose admission cannot compose a catalog exits before it serves (src/lib/provider-host/boot.ts).
 *
 * A boot that has begun and not yet installed its catalog is a state of its own (`beginServerCatalogBoot`,
 * `serverCatalogBooting`), held under a second registered symbol beside the catalog: boot admission begins it before it
 * reads the providers directory, and the install ends it. A boot that ended by an error before its install is recorded
 * as unfinished (`endServerCatalogBootUnfinished`, `serverCatalogBootUnfinished`) under the same symbol, and stays so for
 * the life of the process. Every lookup above answers from the legacy records while a boot is pending or unfinished, as
 * with nothing installed; a reader whose answer is composed once per installed catalog reads the state and refuses a
 * read made while it is pending as a defect of Studio's own composition order, and one made after an unfinished boot as
 * that boot's, since a composition made then would be the bundled set (MCP's statement tools, `mcpStatementSurface` in
 * src/lib/mcp/tools/statement-arms.ts, and the client catalog `GET /api/engines` serves with the login page's engine
 * facts, `servedClientCatalog` and `loginCatalogFacts` in src/lib/catalog/served-client-catalog.ts).
 * `servedEngines` answers the Map of every served record, in catalog order, for such a composition, and
 * `unavailableEngines` the Map of the ids only refused packages name, with their codes.
 */
import type {
  BilledComputeAlways,
  BilledComputeNamed,
  CredentialWarning,
  EngineDeclaration,
  FieldName,
  ImplicitCommit,
  ObjectModel,
  Presentation,
  ProviderManifest,
  SqlStatements,
  StatementLanguageData,
  TlsMode,
} from "@libredb/provider-sdk/manifest";
import type { HostEndpointScheme } from "@libredb/provider-sdk/net";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import type { SqlWritingSpec } from "@/lib/db/sql-writing/types";
import type { EngineGrants } from "@/lib/db/claim-grants";
import type { HostPaging } from "@/lib/db/host-paging";
import type { ReadQueryForms } from "@/lib/sql/read-query-forms";
import type { DestructiveVocabulary } from "@/lib/db/destructive-vocabulary";
import type { StatementReading } from "@/lib/sql/dangerous-query";
import type { AdmittedProviderRecord } from "@/lib/provider-host/admission-record";
import type { DeclaredSession } from "@/lib/provider-host/core/contract-session";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import type { FieldRuleSpec } from "@/lib/db/connection-form";
import type {
  CatalogEntry,
  ClientFactsEntry,
  SeedOnlyTemplate,
  SqlTextEntry,
} from "@/lib/db/engine-catalog/projection";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import type { MaintenanceOperation, StateDirectoryDeclaration } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";
import {
  PackageEngineUnsupportedError,
  ProviderUnavailableError,
  type TypeIdRefusal,
  UnknownProviderError,
} from "./errors";
import {
  installedServerCatalog,
  serverCatalogBoot,
  serverCatalogBooting,
  serverCatalogBootUnfinished,
  setServerCatalogBoot,
  setServerCatalogSlot,
} from "./server-catalog-slot";
import { quoteTypeId, typeIdRefusal } from "./type-id";
import { unavailableTypeSentence } from "./type-id-sentences";

declare const ENGINE: unique symbol;

/** The id of an engine the server's catalog serves, legacy or package alike: a type brand, with no value at run time. */
export type EngineId = string & { readonly [ENGINE]: true };

/**
 * A connection of any engine the server knows, its type read as text: what the engine-neutral readers of a connection's
 * fields take (the cache key's frame, the connection fingerprint), which frame the type as text and read no row keyed
 * by it, and what the factory's opens of any record take (`getOrCreateEditorSession`, `openEngineOnce` in ./factory).
 */
export type EngineConnection = Omit<DatabaseConnection, "type"> & { readonly type: string };

/** The engine's own row of each data-only connection table. */
export interface EngineConnectionTables {
  /** The fields the engine takes, each of the contract's closed vocabulary or one the engine declares for itself. */
  readonly fields: EngineDeclaration["connection"]["fields"];
  readonly seedOnly: SeedOnlyTemplate | null;
  readonly refused: Readonly<Partial<Record<FieldName, string>>>;
  readonly credentialWarnings: readonly CredentialWarning[];
  /** The TLS modes the engine takes, the declaration's `connection.tls.modes`, which its open context reads. */
  readonly tlsModes: readonly TlsMode[];
  readonly readsTrustMaterial: boolean;
  readonly connectionStringAccepted: boolean;
  readonly dialogOffersUri: boolean;
  /**
   * That the engine's host holds one endpoint URL of these schemes rather than a bare host name: the declaration's
   * `connection.hostEndpoint`, copied and frozen, which core reads only through ./host-endpoint (the open check's host
   * step, the tunnel decision's far end and the tunnel's local rewrite). Null where the declaration states none, and for
   * every legacy record.
   */
  readonly hostEndpoint: { readonly schemes: readonly HostEndpointScheme[] } | null;
  /**
   * When a request on a connection of the engine resumes compute its service bills for: the declaration's
   * `connection.billedCompute`, copied and frozen, which core reads only through `recordResumesBilledCompute`
   * (./client-capabilities), so provider-meta answers `resumesBilledCompute` and fleet health answers `not-checked`
   * without an open. Null where the declaration states none, and for every legacy record, whose provider answers it per
   * connection through its declarations (`EngineOffers.connectionDeclarations`).
   */
  readonly billedCompute: BilledComputeAlways | BilledComputeNamed | null;
  /**
   * The fields the engine declares for itself that the provider cache key frames (`credentialDigest` in
   * ./provider-cache-key), in declaration order: each Studio stores as secret, whatever its declaration states, and
   * each whose declaration states `cacheKey: true`. This list and the four below are composed once with the record
   * from the declaration and Studio's grant of its classes (`composeDeclaredFieldRoles` in ./declared-field-roles),
   * frozen, and empty for an engine that declares no field of its own.
   */
  readonly cacheKeyFields: readonly string[];
  /**
   * The fields the engine declares for itself that the server fingerprint frames (`connectionFingerprint` in
   * ./connection-fingerprint), in declaration order: each whose declaration states `fingerprint: true` and that Studio
   * does not store as secret.
   */
  readonly fingerprintFields: readonly string[];
  /**
   * The fields the engine declares for itself that the agent's connection identity frames (`connectionIdentity` in
   * src/lib/agent/context-snapshot.ts), in declaration order: each whose declaration states `agentIdentity: true` and
   * that Studio does not store as secret.
   */
  readonly agentIdentityFields: readonly string[];
  /**
   * The fields the engine declares for itself in which a seed's whole-value environment or vault reference is resolved
   * (src/lib/seed/credential-resolver.ts), in declaration order: each whose declaration states `resolvable: true`.
   */
  readonly resolvableFields: readonly string[];
  /**
   * The fields the engine declares for itself with no dialog (`dialog: null`), in declaration order: fields only the
   * operator's seed file or an embedder's own code sets, which no connection dialog draws and the engine's `fields`
   * does not list. A connection a browser or a client supplies inline that sets one is refused by name
   * (`resolveServedConnection` in src/lib/seed/resolve-connection.ts), the managed connection list never sends one to
   * the browser (src/app/api/connections/managed/route.ts), and a provider package's open is handed one the connection
   * sets under its name (src/lib/provider-host/open-context.ts).
   */
  readonly operatorOnlyFields: readonly string[];
}

/**
 * The admitted package that serves an engine: its name, version, digest and directory, whether Studio's own
 * distribution ships it, and Studio's frozen record of it.
 */
export interface ServingPackage {
  readonly name: string;
  readonly version: string;
  /**
   * The digest its providers lock entry pins: the one boot's lock read verified against its files, or, for a package
   * the published library's build composed, the one its stage step verified (src/lib/provider-host/composed-admission.ts).
   */
  readonly digest: string;
  /**
   * The real path of its directory in the providers directory; null for a package the published library's build
   * composed, which has none at run time.
   */
  readonly directory: string | null;
  /**
   * Whether Studio's own distribution ships it: true for a package admitted from Studio's bundled providers directory
   * and for one the published library's build composed, false for one of the operator's providers directory. Stated by
   * whoever admitted the package, never derived from its directory; the sample service reads a declared sample only
   * from a bundled package (src/lib/provider-host/declared-samples.ts), and the server catalog's composer declares the
   * state directory a manifest states only for one (./server-catalog-compose).
   */
  readonly bundled: boolean;
  /** The manifest admission validated and froze. */
  readonly manifest: ProviderManifest;
  /** Studio's record of the package, the one registered in the loader's registry, whose `impl` its sessions open on. */
  readonly record: AdmittedProviderRecord;
}

/** The admitted package that serves an engine, with what a session of that engine is declared to answer. */
export interface ServedPackage extends ServingPackage {
  /**
   * What a session of the engine is declared to answer: the package's calls, its maintenance and monitoring panels,
   * and the curated readings its grant names (`DeclaredSession` in src/lib/provider-host/core/contract-session.ts).
   */
  readonly session: DeclaredSession;
}

/**
 * Who serves an engine: the name, version and digest it is served under, and the package; the digest and the package
 * are null for a legacy engine.
 */
export interface EngineSource {
  readonly name: string;
  readonly version: string;
  readonly digest: string | null;
  readonly package: ServedPackage | null;
}

/**
 * What an engine offers the server paths that tell a legacy engine from a package's engine today, one member per
 * difference, each true for a legacy engine, served by a legacy `DatabaseProvider`, and false for a package's engine,
 * served through the provider contract, except the ones a package's engine offers where its package, its declaration or
 * its grant states the fact: `readOnlyStatements`, `sshTunnel`, `hostFiles`, `keyScan`, `objectEdit`,
 * `editorStatements`, `testCautions`, `unboundedPage`, `explain`, `columnProfile` and `database` (`packageOffers` in
 * ./server-catalog-compose).
 */
export interface EngineOffers {
  /**
   * A legacy `DatabaseProvider` the provider factory builds (./factory): every request other than Test Connection, the
   * query route, its cancel and a transaction, a multi-statement script, the column profile, a disconnect, the object
   * tree's and the object source's reads, the monitoring, health and maintenance requests, the provider metadata read,
   * MCP's schema reads and its statement tools fenced by their language's own admission, agent mode and the requests
   * that refuse a package's engine by another offer before any open reads one, through `legacyProviderEngine`.
   */
  readonly legacyProvider: boolean;
  /**
   * A plan of a statement (`explain`), built by the strategy of the format its console target supports: a legacy
   * provider's capabilities, or, for a package's engine, the format its declaration states, offered where that format's
   * statement is one of the engine's own language, a register row reviewed the grammar it declares, Studio reads its
   * text as SQL and its execute serves the editor's session (`packagePlanOffer` in ./server-catalog-compose,
   * docs/providers/CONTRACT.md, clause M-48).
   */
  readonly explain: boolean;
  /**
   * A key-space `database` on a query, the numbered database a key tab's statement runs in, applied to the resolved
   * connection before the confirmation gate and the open: a legacy record's, read further from its provider's
   * declarations at the route, and a package engine's exactly where its package offers `objects.keyScan`, its walk
   * states `database: "numbered"` and its grant opens no local file (`packageDatabaseOffer` in ./server-catalog-compose).
   */
  readonly database: boolean;
  /**
   * A server-level `catalog` on a query, a transaction, a multi-statement script, a monitoring read or a maintenance
   * request, a legacy catalog session.
   */
  readonly catalog: boolean;
  /**
   * An unbounded page (`options.unlimited`), which Load All asks for: a page of `MAX_UNLIMITED_ROWS` a legacy provider's
   * prepare writes, and for a package's engine the page Studio writes where its record states `paging` and its execute
   * serves the editor's session; any other package engine's session is sent a bounded page.
   */
  readonly unboundedPage: boolean;
  /** An SSH tunnel core opens for the connection. */
  readonly sshTunnel: boolean;
  /**
   * Host files: the host path fields a connection may set, each file admitted by core before the open, which the open
   * check refuses where this is false (`assertHostFilesOffered` in ./open-check). A legacy provider's offer, and a
   * package engine's exactly where its declaration names a host path field and its register row names every one its
   * grant holds (`hostFilesGranted` in ./claim-grants). The local file a connection names is admitted by the record's
   * `grants.opensLocalFile` on either source, not by this offer (`admittedFile` in ./provider-files), and MCP's
   * connection list cuts that file to its name by the same grant (`databaseIsHostFile` in
   * src/lib/mcp/tools/list-connections.ts).
   */
  readonly hostFiles: boolean;
  /**
   * Test Connection's cautions: a legacy provider's connect warnings and test-only cautions, or, for a package's engine,
   * the cautions its declaration states, which its open names (docs/providers/CONTRACT.md, clause C-120), and the ones its
   * package's Test Connection check answers, where the package offers `testConnection.check`.
   */
  readonly testCautions: boolean;
  /**
   * A column profile (`POST /api/db/profile`), which runs on the engine's editor session and writes the names in its
   * statements with the SQL generator forms of the engine's catalog entry. Every legacy record offers it; a provider
   * package's record offers it exactly where its declaration's query language is SQL, its execute serves the editor's
   * session, its declaration states no SQL generator forms of its own and its editor facts state no
   * `withholdsColumnProfile` (`packageProfileOffer` in ./server-catalog-compose). The route refuses an engine whose record does not offer it by name before any open, and
   * provider-meta withholds the profiler from it (`recordCapabilities` in ./client-capabilities).
   */
  readonly columnProfile: boolean;
  /**
   * A provider the execution-profile acquisition opens (`acquireExecutionProfileProvider` in ./factory): the agent's and
   * MCP's profiles, with the seed's agent credential, its read roots and a read-only statement session. A package's
   * session is opened through its package, with neither the agent credential nor the read roots (C-109), and a
   * read-only statement session through its package only where it offers `readOnlyStatements`. MCP's statement tools
   * serve an engine whose record offers it, and a package's engine through its read-only statement session where it
   * offers `readOnlyStatements`, `run_read_query` only where its record holds read query forms
   * (src/lib/mcp/tools/served-engines.ts); agent mode reads `readOnlyStatements`.
   */
  readonly executionProfiles: boolean;
  /**
   * A read-only statement session (docs/providers/CONTRACT.md, clause C-78) statements are sent through: a legacy
   * record's through the execution-profile acquisition (`acquireExecutionProfileProvider` in ./factory), a provider
   * package's through its package, opened read-only (`getOrCreateReadOnlyStatementSession` in ./factory), offered
   * exactly where its manifest's console execute honours `readOnly`. A session whose open's refinement withdrew
   * `readOnly` is closed and refused by name before it is cached (`getOrCreateReadOnlyStatementSession`).
   */
  readonly readOnlyStatements: boolean;
  /**
   * An editor statement (docs/providers/CONTRACT.md, clauses C-118 and C-107): the query, the multi-statement script and
   * every transaction action on the connection's editor session. Every legacy record offers it; a provider package's
   * record offers it exactly where its manifest's console execute serves the editor's session, which an execute that
   * states no statement sessions does (`calls.console.execute.sessions`). An engine whose record does not offer it is
   * refused each editor statement by name before any open (`assertEditorFieldsOffered` in
   * src/lib/api/editor-provider.ts), while agent mode and MCP read it through its read-only statement session.
   */
  readonly editorStatements: boolean;
  /**
   * A provider built without connecting that answers its per-connection facts (`readProviderDeclarations` in
   * ./factory): fleet health reads whether a connection resumes billed compute from it before it reads the
   * connection's health, and the query route reads from it whether a key-space `database` names a database the
   * engine's walk has, where the record offers the field. A package's engine states no per-connection fact (M-63): its
   * billed compute is its record's `connection.billedCompute`, read without a provider, and its record's `database`
   * offer is the whole answer.
   */
  readonly connectionDeclarations: boolean;
  /**
   * The object edit plan and the edit apply (`POST /api/db/objects/edit-plan` and `/edit-apply`): a legacy provider's
   * edit builder and applier, and a package's `objects.edit`, offered exactly where its manifest offers the facet; an
   * engine whose record does not offer it is refused both requests by this offer before any open
   * (`handleObjectRequest` in src/lib/api/object-route.ts), and the source route withholds the Edit offer from its
   * documents (`offeredSourceEdits` there).
   */
  readonly objectEdit: boolean;
  /**
   * The key scan (`POST /api/db/keys/scan`): a legacy provider's key walk, which every legacy record offers, and a
   * package's `objects.keyScan` (clause C-117), offered exactly where its manifest offers the facet; an engine whose
   * record does not offer it is refused the request by this offer before any open (`handleObjectRequest` in
   * src/lib/api/object-route.ts).
   */
  readonly keyScan: boolean;
}

/**
 * Studio's record of one engine the server serves, legacy or package alike; see the module's docblock for each
 * member. It holds the connection form, the connection string, the SQL generator forms, the SQL writing's names and the
 * migration DDL only as declared data in `client`, the composed SQL writing row only as `sqlWriting` states, the
 * declared SQL text only as `sqlText` states, and no composed migration DDL row, which only the browser composes.
 */
export interface EngineRecord {
  readonly id: EngineId;
  readonly displayName: string;
  readonly source: EngineSource;
  readonly catalog: CatalogEntry;
  readonly connection: EngineConnectionTables;
  readonly fieldRules: FieldRuleSpec;
  readonly grants: EngineGrants;
  /**
   * The grammar the engine's statements are confirmed under: for a package, the grammar its declaration states
   * (`sqlText.grammar`), composed once by `grammarFromFacts` (./sql-grammar), which the confirmation gate reads with
   * the claims that loosen it its record grants for the grammar its register row reviewed, every statement asked where
   * no row reviewed it (`statementAsks` in src/lib/sql/dangerous-query.ts); null for a package whose
   * declaration states `sqlText` as null, which no register row can review, so the gate asks about every statement,
   * unless its grants grant `readsSqlText: false` and its statement language row decides alone, which its row alone
   * then answers, and the query event log keeps none of its text; for a legacy engine, its row of Studio's grammar
   * table (`sqlGrammarFor`), never null. The query event builder reads a statement and its error text under it too
   * (`buildQueryEvent` in src/lib/query-events/build.ts).
   */
  readonly statementGrammar: SqlGrammar | null;
  /**
   * The SQL text the engine's declaration states, without its redaction, which is a claim: a legacy engine's entry of
   * the generated SQL text (`BUNDLED_SQL_TEXT`) by reference, a package engine's four members picked from its admitted
   * declaration by reference and frozen, null where the declaration states none. It is declared data, no grant: the
   * client catalog serves it only where `grants.reviewedGrammar` holds, and the browser composes its grammar row from
   * it (`sqlTextOf` in ./sql-grammar), with the claims that loosen the gate counted only as `grants` grant them.
   */
  readonly sqlText: SqlTextEntry | null;
  /**
   * That Studio writes the engine's bounded pages (docs/providers/CONTRACT.md, clause S-25), composed once by
   * `composeHostPaging` (./host-paging): the clause its declaration's `sqlText.paging` states, `statementGrammar` by
   * reference and its unpaged endings compiled, where it states the member, a register row reviewed the grammar it
   * declares and `grants` read its text as SQL; null otherwise, and null for every legacy record, whose provider's own
   * prepare writes its pages. Every host reader of a page Studio writes reads this member: the editor's statement and
   * script (src/lib/api/session-target.ts), the read-only execute (src/lib/api/read-only-execute.ts), the published
   * library's session-backed provider's `prepareQuery` (src/lib/provider-host/session-backed-provider.ts),
   * `recordCapabilities` (./client-capabilities), which offers result pagination where it holds, and the composer's
   * unbounded page offer (`packageOffers` in ./server-catalog-compose). The browser is served none of it.
   */
  readonly paging: HostPaging | null;
  /**
   * What `run_read_query` tells a caller about the engine's SQL (docs/providers/CONTRACT.md, clause S-27): for a legacy
   * engine its row of Studio's hand table (`READ_QUERY_FORMS` in src/lib/sql/read-query-forms.ts), by reference, null
   * where the table holds none; for a package, composed once by `composeReadQueryForms` from the statements its
   * declaration's `sqlText.readQueryForms` states and either the paging words of `paging`'s clause or the session's own
   * the forms state (`sessionPaging`), null where it states none, where its grants review no grammar or read no SQL
   * text, or, for forms that state no session paging, where `paging` is null. Every reader of the tool's words reads it
   * through `readQueryFormsOf`
   * (src/lib/mcp/tools/read-query-limits.ts). The browser is served none of it.
   */
  readonly readQueryForms: ReadQueryForms | null;
  /**
   * The source of the pattern Studio re-reads the engine's object tree after a matching statement by, tested in any
   * case (docs/providers/CONTRACT.md, clause M-96): its declaration's `editor.schemaRefresh` source, composed once by the
   * composer, and null where it states none and for every legacy record, whose provider answers its own pattern.
   * `recordCapabilities` (./client-capabilities) answers it as `schemaRefreshPattern`.
   */
  readonly schemaRefreshPattern: string | null;
  /**
   * The statements that end the engine's open transaction implicitly and the sequences of them that do not, as upper-case
   * word sequences: its declaration's `editor.implicitCommit`, the admitted declaration's frozen object by reference, and
   * null where it states none and for every legacy record, whose provider answers its own lists. `recordCapabilities`
   * (./client-capabilities) answers them as `implicitCommitStatements` and `implicitCommitExceptions`, which SANDBOX
   * refuses by (`sandboxRefusal` in src/lib/editor/sandbox-refusal.ts).
   */
  readonly implicitCommit: ImplicitCommit | null;
  /**
   * The SQL statement facts the engine's declaration states (its `sqlStatements`): the quoting, terminator, preview
   * window and Generate Query row bound of the statements Studio writes for it and the words its statements are written
   * in, the admitted declaration's frozen object by reference, and null where it states none and for every legacy
   * record, whose provider answers its own capabilities and labels. `recordCapabilities` (./client-capabilities) answers
   * the quoting, terminator, window and row bound as `identifierQuoting`, `statementTerminator`, `previewTimeWindow` and
   * `selectRowBound`, and `agentEngineDeclarations`
   * (src/lib/agent/engine-view.ts) the words as the `statementLanguage` label, only under its grant of the engine's
   * statement language.
   */
  readonly sqlStatements: SqlStatements | null;
  /**
   * The engine's SQL writing row (docs/providers/CONTRACT.md, clause S-16): for a legacy engine, its row of Studio's
   * SQL writing (`sqlWritingFor` in ./sql-writing), by reference; for a package, composed once from its declaration's
   * `sqlWriting` by `composeSharedSqlWriting`, each function the shared one its vocabulary name names, so it equals a
   * legacy engine's composition of the same names; null for a package whose declaration states `sqlWriting` as null.
   * Agent mode's table profile quotes with its identifier writer, and a package dialect's composers are handed its
   * literal writer; the other readers that read SQL writing by type move to it with the engine catalog.
   */
  readonly sqlWriting: SqlWritingSpec | null;
  /**
   * The engine's statement language row, or null where its statements are SQL, or where it states no SQL text and no
   * statement language data: what the confirmation gate reads beside the statement grammar, through the reading of the
   * record (`readingOfRecord` in src/lib/sql/dangerous-query.ts), and what the console text bound and the editor's
   * refusal are read from (`rowTextByteLimit` and `rowRefusal` in ./statement-language-row). The row's claims count
   * only as `grants` grant them.
   */
  readonly statementLanguageRow: DestructiveVocabulary | null;
  /**
   * The statement language data the engine's declaration states, by reference, or null where it states none: a legacy
   * engine's from the projection Studio generates from its declaration, a package engine's from its admitted
   * declaration. It is no grant: the server's agent registries compose it only where `grants.statementLanguage` names
   * it (`servedLanguageData` in ./operations/served-language-data).
   */
  readonly statementLanguageData: StatementLanguageData;
  /** How the confirmation gate reads the statement grammar's explain claim (`StatementReading.explainReading`). */
  readonly explainReading: StatementReading["explainReading"];
  /**
   * The maintenance operations the engine offers before Studio connects, in its declaration's order: a legacy engine's
   * `ENGINE_FACETS` row (./engine-facets), which the facets census holds equal to its declaration, and a package
   * engine's declared `facets.maintenance`. The maintenance routes refuse any other operation by name before any open
   * (`assertMaintenanceOffered` in ./engine-facets/maintenance).
   */
  readonly maintenance: readonly MaintenanceOperation[];
  /**
   * The state directory the engine declares, frozen, or null where it declares none: a legacy engine's from its
   * `ENGINE_FACETS` row (./engine-facets), and a package engine's from its manifest's `runtime.stateDirectory`, shared
   * by every engine of the package, only where Studio's own distribution ships the package (`ServingPackage.bundled`);
   * any other package's engine declares none and is refused at every open by its grants (`ungrantedRefusals`). Core
   * resolves its root for the engine's open (`stateDirectoryRoot` and `packageStateDirectory` in ./provider-files), and
   * the database file admission refuses a path in the root of every served record that declares one (`admittedFile` in
   * ./provider-files).
   */
  readonly stateDirectory: StateDirectoryDeclaration | null;
  /**
   * The engine's client facts, frozen to its leaves and JSON-serialisable: a legacy engine's composed from Studio's
   * generated modules and its engine facets row's editor binding and monitoring panels, which
   * tests/unit/db/client-engine-facts.test.ts holds
   * equal to the projection of its committed declaration, and a package engine's projected from its declaration, both
   * by `clientFactsOf` (./engine-catalog/projection).
   */
  readonly client: ClientFactsEntry;
  /**
   * The compatible products the engine's package declares as its relatives (docs/providers/CONTRACT.md, clause M-14),
   * frozen: each entry of its manifest's `compatibility` for the engine whose product is not the engine's display name,
   * in manifest order, composed once by `composeServerCatalog`. A legacy engine's list is empty: a bundled engine's
   * relatives are Studio's rows (`WIRE_COMPATIBLE_ENGINES` in ./compatibility) until it moves into its package.
   */
  readonly relatives: readonly DeclaredRelative[];
  /**
   * How the engine's package declares Studio draws it (docs/providers/CONTRACT.md, clause M-92): its declaration's
   * `presentation` by reference, frozen with the admitted manifest, or null where it states none. A legacy engine's is
   * null: a bundled engine's icon and colour are its `DB_UI_CONFIG` row (src/lib/db-ui-config.ts) and its labels its
   * provider's, until it moves into its package.
   */
  readonly presentation: Presentation | null;
  readonly offers: EngineOffers;
}

/**
 * A compatible product an engine's package declares as its relative, as its manifest's compatibility entry states it:
 * the product's name, the versions its tests ran against in the entry's order, and its notes, empty where it states
 * none. Studio shows each as declared, beside the product.
 */
export interface DeclaredRelative {
  readonly product: string;
  readonly tested: readonly string[];
  readonly notes: readonly string[];
}

/** The composed catalog: every engine's record, and the codes of the refused packages naming the others. */
export interface ServerCatalog {
  readonly engines: ReadonlyMap<string, EngineRecord>;
  readonly unavailable: ReadonlyMap<string, readonly string[]>;
}

/** What the server knows of a connection's type. */
export type ServerEngine =
  | { readonly kind: "served"; readonly engine: EngineRecord }
  | { readonly kind: "unavailable"; readonly id: string; readonly codes: readonly string[] }
  | { readonly kind: "refused"; readonly refusal: TypeIdRefusal };

/** The refusal of an engine whose record offers no legacy provider, by the provider factory's legacy entry points. */
const PACKAGE_ENGINE_OPEN_SENTENCE =
  "LibreDB Studio's provider factory builds no provider for an engine of a provider package; that engine's session opens through its package, and this caller does not serve one.";

/** The installed catalog, or undefined: the process's slot (./server-catalog-slot). */
function installed(): ServerCatalog | undefined {
  return installedServerCatalog();
}

/**
 * Every record the server serves, in catalog order: the installed catalog's Map, or the legacy adapter's records with
 * nothing installed, each by reference, so its identity is the installed catalog's and keys a composition made once per
 * catalog.
 */
export function servedEngines(): ReadonlyMap<string, EngineRecord> {
  return installed()?.engines ?? LEGACY_ENGINES;
}

/** No engine is unavailable while nothing is installed: no package was refused. */
const NO_UNAVAILABLE_ENGINES: ReadonlyMap<string, readonly string[]> = new Map();

/**
 * The ids only refused packages name, each with the codes they were refused with, sorted, in catalog order: the
 * installed catalog's Map, or an empty Map with nothing installed.
 */
export function unavailableEngines(): ReadonlyMap<string, readonly string[]> {
  return installed()?.unavailable ?? NO_UNAVAILABLE_ENGINES;
}

/** What the server knows of `value`, a connection's type as a client or a store gave it. */
export function serverEngine(value: unknown): ServerEngine {
  const catalog = installed();
  if (typeof value === "string") {
    const engine = (catalog?.engines ?? LEGACY_ENGINES).get(value);
    if (engine !== undefined) return { kind: "served", engine };
    const codes = catalog?.unavailable.get(value);
    if (codes !== undefined) return { kind: "unavailable", id: value, codes };
  }
  // Every legacy id is in the Map, installed or not (`installServerCatalog`), so the value names no engine and the
  // type id check refuses it.
  return { kind: "refused", refusal: typeIdRefusal(value) as TypeIdRefusal };
}

/** What a legacy provider path reads of a connection's type: the served record that offers one, or its refusal. */
type LegacyProviderReading =
  | { readonly engine: EngineRecord; readonly refusal: null }
  | {
      readonly engine: null;
      readonly refusal: ProviderUnavailableError | PackageEngineUnsupportedError | UnknownProviderError;
    };

/**
 * The refusal of a type the catalog serves no record of: a refused package's engine as `ProviderUnavailableError`
 * naming its codes, every other value as `UnknownProviderError`, exactly as `assertDatabaseType` refuses it.
 */
function notServedRefusal(
  engine: Exclude<ServerEngine, { readonly kind: "served" }>,
): ProviderUnavailableError | UnknownProviderError {
  if (engine.kind === "unavailable") {
    return new ProviderUnavailableError(unavailableTypeSentence(engine.id, engine.codes), engine.id, engine.codes);
  }
  return new UnknownProviderError(engine.refusal);
}

/** `legacyProviderEngine`'s reading of `value`. */
function legacyProviderReading(value: unknown): LegacyProviderReading {
  const engine = serverEngine(value);
  if (engine.kind !== "served") return { engine: null, refusal: notServedRefusal(engine) };
  return engine.engine.offers.legacyProvider
    ? { engine: engine.engine, refusal: null }
    : { engine: null, refusal: new PackageEngineUnsupportedError(PACKAGE_ENGINE_OPEN_SENTENCE, engine.engine.id) };
}

/**
 * The record of the engine a connection's type names, legacy or package alike, for a path that serves every engine the
 * catalog serves (`resolveServedConnection` in src/lib/seed/resolve-connection.ts, MCP's open checks in
 * src/lib/mcp/context.ts). Every other value is refused with `servedEngineRefusal`'s answer.
 *
 * @throws {ProviderUnavailableError} When every package naming the engine was refused at boot.
 * @throws {UnknownProviderError} When the type is absent, not text, or names no engine the server knows.
 */
export function servedEngineRecord(value: unknown): EngineRecord {
  const engine = serverEngine(value);
  if (engine.kind !== "served") throw notServedRefusal(engine);
  return engine.engine;
}

/**
 * Whether `engine`'s record offers a legacy provider, so `connection`, of its engine, is a connection the legacy entry
 * points take: a record offers one exactly when the legacy adapter serves its id (`installServerCatalog`), whose type is
 * a `DatabaseType`.
 */
export function offersLegacyProvider(
  engine: EngineRecord,
  connection: EngineConnection,
): connection is DatabaseConnection {
  return engine.offers.legacyProvider;
}

/**
 * `connection`, of `engine`, as the connection the legacy entry points take, for a caller that read the record's
 * `legacyProvider` offer first.
 *
 * @throws {Error} A host defect: when `engine`'s record offers no legacy provider.
 */
export function legacyConnection(engine: EngineRecord, connection: EngineConnection): DatabaseConnection {
  if (!offersLegacyProvider(engine, connection)) {
    throw new Error(
      `The engine ${quoteTypeId(engine.id)} offers no legacy provider, and this caller reads its connection as a legacy provider's: a host defect.`,
    );
  }
  return connection;
}

/**
 * The refusal `servedEngineRecord` throws for `value`, answered rather than thrown, or null for a type the catalog serves a
 * record of: a refused package's engine as `ProviderUnavailableError` naming its codes, and every other value as
 * `UnknownProviderError`, exactly as `assertDatabaseType` refuses it. A surface that answers a refusal as text reads its
 * message: MCP's availability (src/lib/mcp/availability.ts) and `list_connections`.
 */
export function servedEngineRefusal(value: unknown): ProviderUnavailableError | UnknownProviderError | null {
  const engine = serverEngine(value);
  return engine.kind === "served" ? null : notServedRefusal(engine);
}

/**
 * The record of the engine a connection's type names, when that record offers a legacy provider: what the provider
 * factory (./factory) reads of a legacy engine, its grants and its connection tables, in place of Studio's tables keyed
 * by type. A type the catalog serves no record of is refused as `servedEngineRecord` refuses it, and an engine whose
 * record offers no legacy provider as `PackageEngineUnsupportedError`, whose sentence says its session opens through
 * its package.
 *
 * @throws {ProviderUnavailableError} When every package naming the engine was refused at boot.
 * @throws {PackageEngineUnsupportedError} When the engine's record offers no legacy provider.
 * @throws {UnknownProviderError} When the type is absent, not text, or names no engine the server knows.
 */
export function legacyProviderEngine(value: unknown): EngineRecord {
  const reading = legacyProviderReading(value);
  if (reading.refusal !== null) throw reading.refusal;
  return reading.engine;
}

/**
 * The id of `engine` as a `BundledEngineId`, an id of Studio's bundled catalog and so of the published `DatabaseType`,
 * the type a `DatabaseError` names its provider by, when its record offers a legacy provider, and undefined for every
 * other record. The assertion holds because `installServerCatalog` refuses a record whose `legacyProvider` offer
 * disagrees with its id, the same offer `legacyProviderEngine` reads: a record that offers a legacy provider has a
 * legacy engine's id, and every legacy engine is a bundled one.
 */
export function legacyProviderType(engine: EngineRecord): BundledEngineId | undefined {
  return engine.offers.legacyProvider ? (engine.id as string as BundledEngineId) : undefined;
}

/**
 * The admitted package that serves `engine`.
 *
 * @throws {Error} A host defect: when `engine` is a legacy engine's record, which no package serves; only the package
 * session path reads it, after the record's `legacyProvider` offer sent the request there.
 */
export function servedPackage(engine: EngineRecord): ServedPackage {
  if (engine.source.package === null) {
    throw new Error(
      `The engine ${quoteTypeId(engine.id)} is served by LibreDB Studio's legacy adapter, which serves no provider package: a caller that reads a package of it is a host defect.`,
    );
  }
  return engine.source.package;
}

/**
 * The object model a package engine's declaration states, by reference, as its declared session holds it, or null where
 * it states none: the model a session of the engine carries where its package offers `objects.tree` or `objects.source`
 * (`bindSession` in src/lib/provider-host/core/contract-session.ts), which a refinement never changes (C-10). Read
 * without opening a session; `POST /api/db/provider-meta` answers it for a package's engine.
 *
 * @throws {Error} A host defect, `servedPackage`'s: when `engine` is a legacy engine's record, whose model is its
 * provider's capabilities.
 */
export function declaredSessionModel(engine: EngineRecord): ObjectModel | null {
  return servedPackage(engine).session.objectModel ?? null;
}

/**
 * Installs `catalog` as the process's server catalog, once.
 *
 * @throws {Error} When a catalog is installed already: boot composes it once, and a second composition is a host defect;
 * when `catalog` lacks a record of a legacy engine, which every composed catalog holds; or when a record's
 * `legacyProvider` offer disagrees with its id, since `legacyProviderEngine` and `legacyProviderType` read a type as
 * `DatabaseType` from that offer: a record offers a legacy provider exactly when the legacy adapter serves its id.
 */
export function installServerCatalog(catalog: ServerCatalog): void {
  if (installed() !== undefined) {
    throw new Error("The server's engine catalog is already installed in this process: boot composes it once.");
  }
  for (const id of LEGACY_ENGINES.keys()) {
    if (!catalog.engines.has(id)) {
      throw new Error(
        `The server's engine catalog holds no record of the legacy engine ${quoteTypeId(id)}: every composed catalog holds every legacy record.`,
      );
    }
  }
  for (const [id, engine] of catalog.engines) {
    const legacy = LEGACY_ENGINES.has(id);
    if (engine.offers.legacyProvider === legacy) continue;
    throw new Error(
      legacy
        ? `The server's engine catalog's record of the legacy engine ${quoteTypeId(id)} offers no legacy provider: a record offers a legacy provider exactly when its engine is a legacy engine.`
        : `The server's engine catalog's record of ${quoteTypeId(id)} offers a legacy provider, and the legacy adapter serves no engine of that id: a record offers a legacy provider exactly when its engine is a legacy engine.`,
    );
  }
  setServerCatalogSlot(catalog);
  setServerCatalogBoot(undefined);
}

/** Whether a server catalog is installed in this process. */
export function serverCatalogInstalled(): boolean {
  return installed() !== undefined;
}

/**
 * Begins the boot that composes and installs the server's catalog: `serverCatalogBooting` answers true until the
 * install, or until `endServerCatalogBootUnfinished` records the boot as ended by an error. A boot that exits before it
 * installs leaves it begun, which no request observes.
 *
 * @throws {Error} When a catalog is installed already, a boot has begun already, or a boot ended unfinished: boot
 *   composes the catalog once.
 */
export function beginServerCatalogBoot(): void {
  if (installed() !== undefined) {
    throw new Error("The server's engine catalog is already installed in this process: boot composes it once.");
  }
  if (serverCatalogBoot() === "begun") {
    throw new Error(
      "The server's engine catalog's boot has begun in this process already: boot composes the catalog once.",
    );
  }
  if (serverCatalogBoot() === "unfinished") {
    throw new Error(
      "The server's engine catalog's boot began in this process and ended by an error before it installed the catalog: boot composes the catalog once.",
    );
  }
  setServerCatalogBoot("begun");
}

/**
 * Records the begun boot as ended by an error before it installed the catalog: `serverCatalogBooting` answers false and
 * `serverCatalogBootUnfinished` true from then on. Boot admission calls it before it throws the error on.
 *
 * @throws {Error} When no boot has begun: only a begun boot can end unfinished.
 */
export function endServerCatalogBootUnfinished(): void {
  if (serverCatalogBoot() !== "begun") {
    throw new Error("The server's engine catalog's boot was ended unfinished while no boot had begun in this process.");
  }
  setServerCatalogBoot("unfinished");
}

// The boot's state as its readers read it, from the process's slot, where a reader that loads no engine code reads it
// too (./server-catalog-slot).
export { serverCatalogBooting, serverCatalogBootUnfinished };

/**
 * Test seam: forgets the installed catalog and a begun or unfinished boot, as a new process would; a process never calls
 * it.
 */
export function forgetServerCatalog(): void {
  setServerCatalogSlot(undefined);
  setServerCatalogBoot(undefined);
}
