/**
 * The server's engine catalog: the process's one answer to which
 * engine a connection's `type` names and what serves it. One record shape for every engine, `EngineRecord`, in one Map:
 * the records of the engines the provider packages boot admitted, composed once at boot by `composeServerCatalog` (./server-catalog-compose, which only the boot, the
 * published library's admission and its build's stage step call) and installed here, read through `serverEngine` and
 * `servedEngineRecord`.
 *
 * `serverEngine(type)` answers, in this order:
 * - `served`, for an engine the catalog's Map holds a record of: what a caller may do with the engine is what its record
 *   offers (`offers`), and who serves it is its `source`;
 * - `unavailable`, for an engine only refused packages name in the providers lock, with the codes they were refused
 *   with, sorted, each once;
 * - `not-in-use`, for an engine on this server that is not in use, whether or not its package was imported, with its
 *   display name;
 * - `refused`, for anything else, with `typeIdRefusal`'s own answer, so an absent, malformed or unknown type gets
 *   exactly the refusal it got before any package existed.
 * The admitted packages' ids are disjoint, since the composer's `engine-id` rule refuses a package serving another
 * admitted package's id. Each lookup is a `Map` lookup, so a type
 * a client sends that names an `Object.prototype` member, such as `"constructor"`, is unknown and never an inherited
 * member. No lookup asks anything else of the type: the Map is the one answer.
 *
 * An engine record holds:
 * - `id`, an `EngineId`, a type brand with no value at run time: server code that holds an engine's id from the
 *   catalog holds one, never a plain string;
 * - `displayName`: the name the server's texts give the engine, its package's declared `displayName`;
 * - `source`: the name and version the engine is served under, the digest its lock entry pins and the admitted package
 *   (`ServedPackage`, its digest, directory, whether it is bundled, validated manifest, Studio's record of it and the
 *   session its declaration states), which `servedPackage` reads;
 * - `catalog`, `connection`, `fieldRules` and `statementGrammar`: the engine's catalog entry, its data-only connection
 *   tables, its field rules and the grammar its statements are confirmed under, composed for a package from its
 *   declaration with the projections of ./engine-catalog/projection, the grammar null where the declaration states no
 *   SQL text;
 * - `sqlText`: the SQL text the engine's declaration states without its redaction, which is a claim: its
 *   `readsSqlText`, `grammar`, `updateTarget` and `completion` as declared, picked from its admitted declaration by
 *   reference, null where it states none. The client catalog serves it to the browser only where the record's grant says a register row reviewed the
 *   grammar it declares (`clientCatalogOf` in src/lib/catalog/client-catalog-of.ts);
 * - `paging`: that Studio writes the engine's bounded pages, its clause, its statement grammar and its unpaged endings
 *   compiled, composed once (`composeHostPaging` in ./host-paging) where its declaration states `sqlText.paging`, a
 *   register row reviewed the grammar it declares and its grants read its text as SQL, null otherwise;
 * - `readQueryForms`: what `run_read_query` tells a caller about the engine's SQL, the statements it runs and its paging
 *   words (`ReadQueryForms` in src/lib/sql/read-query-forms.ts), composed once (`composeReadQueryForms`) from the statements its declaration's `sqlText.readQueryForms` states and either the
 *   clause of `paging` or the session's own paging words the forms state (`sessionPaging`), null where it states none,
 *   where its grants review no grammar or read no SQL text, or, for forms that state no session paging, where `paging`
 *   is null;
 * - `schemaRefreshPattern`: the source of the pattern its declaration's `editor.schemaRefresh` states, after which a
 *   statement re-reads the engine's object tree, null where it states none;
 * - `implicitCommit`: the statements its declaration's `editor.implicitCommit` states end an open transaction
 *   implicitly and their exceptions, by reference, null where it states none;
 * - `sqlStatements`: the SQL statement facts its declaration states, its generator quoting, terminator, preview window,
 *   written-in words and row bound, by reference, null where it states none;
 * - `sqlWriting`: the engine's SQL writing row, composed once from the shared SQL writing functions its
 *   declaration names (`composeSharedSqlWriting`), Studio's standard row where it takes that by name, null where it
 *   states none; no server reader reads it yet, and the
 *   readers move to it as the browser and the server read SQL writing from the engine catalog;
 * - `grants`: Studio's grant of each claim, the agent overlay's claim that its catalog read is a command among them,
 *   and of the four host facts it reads from no declaration, `grantEngineClaims` (./claim-grants) against the
 *   engine's row of the grant register: a package engine's row keyed by its
 *   package's name, version and digest, or, where the register holds none, each claim at its restrictive value; its
 *   SQL text claims only for the grammar the row reviewed, and whether it did, and its statement language,
 *   decides-alone and text-not-SQL claims also only for the statement language data the row reviewed, the last two
 *   under that data alone for an engine that states no SQL text;
 * - `statementLanguageRow`: the engine's statement language row, the one the confirmation gate, the console text bound
 *   and the editor's refusal read (`statementLanguageRow` in ./statement-language-row), composed for a package from
 *   the statement language data its declaration states, with its package's confirmation reader where that data names
 *   one and the register row reviewed it, once, when the
 *   record is composed; null where the engine's statements are SQL, or where it states no SQL text and no
 *   statement language data;
 * - `statementLanguageData`: the statement language data the engine's declaration states, composed, or null where it
 *   leaves it out, from its package's admitted declaration. It is no grant: the server's agent registries compose it only where
 *   `grants.statementLanguage` names
 *   it (`servedLanguageData` in ./operations/served-language-data);
 * - `explainReading`: how the gate reads the statement grammar's explain claim, `"declared"` where the engine's register
 *   row reviewed its grammar and the grammar declares that EXPLAIN ANALYZE executes, and `"either"` elsewhere
 *   (`StatementReading` in src/lib/sql/dangerous-query.ts);
 * - `maintenance`: the maintenance operations the engine offers before Studio connects, its package's declared list,
 *   which the maintenance routes read before any open;
 * - `client`: the engine's client facts, what the browser reads of it, every member declared data
 *   (`ClientFactsEntry` in ./engine-catalog/projection): its display name, location, connection form, connection
 *   tables, connection string, editor facts, explain format, its SQL writing, its migration DDL, its statement language's
 *   confirmation part, its monitoring panels and its object model, composed by one composer (`clientFactsOf`) from its
 *   declaration (`projectClientFacts`). It holds no grant, claim request, grammar, SQL text or language agent part;
 * - `relatives`: the compatible products the engine's package declares as its relatives (`DeclaredRelative`), the
 *   entries of its manifest's `compatibility` for the engine whose product is not its display name, in manifest order;
 * - `presentation`: how the engine's package declares Studio draws it, its labels, icon and colour,
 *   or null where it declares none;
 * - `offers`: what the engine offers each server path that reads an offer, one member per path (`EngineOffers`).
 *
 * Every server path reads a connection's record through `servedEngineRecord`, which refuses a refused package's engine
 * as `ProviderUnavailableError` and every other value as `UnknownProviderError` with `typeIdRefusal`'s answer (./type-id). Test Connection, the listing of a typed connection's names, the query route, its cancel and a
 * transaction, a multi-statement script, a disconnect, the object tree's and the object source's reads, the monitoring,
 * health and maintenance requests, the provider metadata read, MCP and agent mode each read the type through
 * `servedEngineRecord`, the routes when they resolve the connection with its record through `resolveServedConnection` (src/lib/seed/resolve-connection.ts); Test Connection
 * then runs one test for every record, which reads what differs from the record's offers and grants (`testConnection`
 * in src/lib/api/test-connection.ts), the query route opens every record's cached editor session and runs a statement
 * on it with one run (`editorTarget` in src/lib/api/editor-provider.ts, `runEditorQuery` in
 * src/lib/api/editor-query.ts), the transaction route opens the same editor session and runs its transaction calls,
 * its statements and the units of its scripts on it (`editorTarget`; src/lib/api/editor-transaction.ts,
 * `openTransactionScript` in src/lib/api/editor-script.ts), the multi-query route opens the same editor session and
 * runs each unit of its script on it (`editorTarget`; `openEditorScript` in src/lib/api/editor-script.ts), refusing an
 * engine that states no SQL text before any open, the cancel route cancels a run on that session, and on each
 * catalog session of a server-level connection the caller's requests opened (`editorCancelTargets`,
 * `cancelEditorRunOnEach`), a disconnect removes every cache entry the record's key names
 * (`editorCacheKey` in ./factory), the six tree routes read every record's metadata session through one tree facade
 * (`metadataTreeTarget` in src/lib/api/editor-provider.ts, `objectTree` in src/lib/api/object-tree.ts), the source
 * route reads every record's editor session through one source facade (`editorSourceTarget` in
 * src/lib/api/editor-provider.ts, `objectSource` in src/lib/api/object-source.ts), refusing a package that does not
 * offer `objects.source` before any open, the monitoring and health routes read every record's metadata session, and
 * the pool statistics route its editor session, through one monitoring facade (`metadataMonitoringTarget` and
 * `editorMonitoringTarget` in src/lib/api/editor-provider.ts, `providerMonitoring` in
 * src/lib/api/provider-monitoring.ts), fleet health reads each row's metadata session through the same facade, and the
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
 * Agent mode's runs route and an agent run's drive resolve through `resolveServedConnection`
 * too: a run grounds and takes its curated readings on the record's read-only metadata session
 * (`readOnlyMetadataSession`), and a run whose workflow sends statements is served through the record's read-only
 * statement session where it offers `readOnlyStatements`, and refused by availability otherwise.
 *
 * The installed catalog lives in a global under a registered symbol, as the host core does
 * (src/lib/provider-host/instance.ts), because Next.js loads instrumentation, which installs it, and each route
 * handler, which reads it, as separate module instances of one process. It is plain frozen data, Maps and the field
 * rules' compiled patterns and bound checks, which every bundle of one realm reads alike. It is installed once: a second
 * install is a host defect, refused by name.
 *
 * With nothing installed, no engine is served: the accessors answer `NO_SERVED_ENGINES`, one frozen empty Map, so every
 * type is refused by name as an unknown type. That is the documented state of
 * every process that runs no boot admission: the published library until its admission of the packages its build
 * carries (src/lib/provider-host/library-admission.ts), and a test that installs nothing. The VS Code backend child
 * runs one over Studio's bundled providers directory before it serves. It is not a fallback for a failed boot: a boot
 * whose admission cannot compose a catalog exits before it serves (src/lib/provider-host/boot.ts).
 *
 * A boot that has begun and not yet installed its catalog is a state of its own (`beginServerCatalogBoot`,
 * `serverCatalogBooting`), held under a second registered symbol beside the catalog: boot admission begins it before it
 * reads the providers directory, and the install ends it. A boot that ended by an error before its install is recorded
 * as unfinished (`endServerCatalogBootUnfinished`, `serverCatalogBootUnfinished`) under the same symbol, and stays so for
 * the life of the process. Every lookup above serves no engine while a boot is pending or unfinished, as
 * with nothing installed; a reader whose answer is composed once per installed catalog reads the state and refuses a
 * read made while it is pending as a defect of Studio's own composition order, and one made after an unfinished boot as
 * that boot's, since a composition made then would serve no engine (MCP's statement tools, `mcpStatementSurface` in
 * src/lib/mcp/tools/statement-arms.ts, and the client catalog `GET /api/engines` serves with the login page's engine
 * facts, `servedClientCatalog` and `loginCatalogFacts` in src/lib/catalog/served-client-catalog.ts).
 * `servedEngines` answers the Map of every served record, in catalog order, for such a composition, and
 * `unavailableEngines` the Map of the ids only refused packages name, with their codes. `notInUseEngines` answers the
 * Map of the engines that are on the server and not in use: no reader of served engines sees one, and a surface that
 * names it, or keeps what it holds from another engine, reads it there.
 */
import type {
  BilledComputeAlways,
  BilledComputeNamed,
  ComposedObjectModel,
  ComposedStatementLanguageData,
  CredentialWarning,
  EngineDeclaration,
  EngineLocation,
  ImplicitCommit,
  KeyScanShape,
  Presentation,
  ProviderManifest,
  RefusedField,
  SqlStatements,
  TlsMode,
} from "@libredb/provider-sdk/manifest";
import type { HostEndpointScheme } from "@libredb/provider-sdk/net";
import type { HostReading } from "./connection-field-rules";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import type { SqlWritingSpec } from "@/lib/db/sql-writing/types";
import type { EngineGrants, GrantedFieldClass } from "@/lib/db/claim-grants";
import type { HostPaging } from "@/lib/db/host-paging";
import type { ReadQueryForms } from "@/lib/sql/read-query-forms";
import type { DestructiveVocabulary } from "@/lib/db/destructive-vocabulary";
import type { StatementReading } from "@/lib/sql/dangerous-query";
import type { AdmittedProviderRecord } from "@/lib/provider-host/admission-record";
import type { DeclaredSession } from "@/lib/provider-host/core/contract-session";
import type { FieldRuleSpec } from "@/lib/db/connection-form";
import type {
  CatalogEntry,
  ClientFactsEntry,
  PlanOffer,
  SeedOnlyTemplate,
  SqlTextEntry,
} from "@/lib/db/engine-catalog/projection";
import type { MaintenanceOperation, StateDirectoryDeclaration } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";
import { admitted } from "./admitted";
import { readEnabledProviders } from "./enabled-providers";
import {
  type DatabaseConfigError,
  EngineNotInUseError,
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
import { typeIdRefusal } from "./type-id";
import { quoteTypeId, unavailableTypeSentence } from "./type-id-sentences";

declare const ENGINE: unique symbol;

/** The id of an engine the server's catalog serves: a type brand, with no value at run time. */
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
  readonly refused: Readonly<Partial<Record<RefusedField["field"], string>>>;
  readonly credentialWarnings: readonly CredentialWarning[];
  /** The TLS modes the engine takes, the declaration's `connection.tls.modes`, which its open context reads. */
  readonly tlsModes: readonly TlsMode[];
  readonly readsTrustMaterial: boolean;
  readonly connectionStringAccepted: boolean;
  readonly dialogOffersUri: boolean;
  /**
   * That the engine's host holds one endpoint URL of these schemes rather than a bare host name: the declaration's
   * `connection.hostEndpoint`, copied and frozen, which core reads only through ./host-endpoint (the open check's host
   * step, the tunnel decision's far end and the tunnel's local rewrite). Null where the declaration states none.
   */
  readonly hostEndpoint: { readonly schemes: readonly HostEndpointScheme[] } | null;
  /**
   * That the engine's host holds a name of its own, such as an account identifier or its URL, which names the one host
   * Studio connects to: the declaration's `connection.hostReading`, each pattern compiled once (`compileHostReading`
   * in ./connection-field-rules), which the open check's host step reads. Null where the declaration states none.
   */
  readonly hostReading: HostReading | null;
  /**
   * When a request on a connection of the engine resumes compute its service bills for: the declaration's
   * `connection.billedCompute`, copied and frozen, which core reads only through `recordResumesBilledCompute`
   * (./client-capabilities), so provider-meta answers `resumesBilledCompute` and fleet health answers `not-checked`
   * without an open. Null where the declaration states none.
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

/** Who serves an engine: the name, version and digest its provider package is served under, and the package. */
export interface EngineSource {
  readonly name: string;
  readonly version: string;
  readonly digest: string;
  readonly package: ServedPackage;
}

/**
 * What an engine offers the server paths that read an offer, one member per path, each offered where the engine's
 * package, its declaration or its grant states the fact: `readOnlyStatements`, `sshTunnel`, `hostFiles`, `keyScan`,
 * `objectEdit`,
 * `editorStatements`, `testCautions`, `unboundedPage`, `explain`, `columnProfile` and `database` (`packageOffers` in
 * ./server-catalog-compose).
 */
export interface EngineOffers {
  /**
   * A plan of a statement (`explain`), built or asked by request as its declared plan states, in the format its console
   * target supports: the format its declaration states, offered where that format's
   * statement is one of the engine's own language, a register row reviewed the grammar it declares, Studio reads its
   * text as SQL and its execute serves the editor's session (`packagePlanOffer` in ./server-catalog-compose).
   */
  readonly explain: boolean;
  /**
   * A key-space `database` on a query, the numbered database a key tab's statement runs in, applied to the resolved
   * connection before the confirmation gate and the open: a package engine's exactly where its package offers
   * `objects.keyScan`, its walk
   * states `database: "numbered"` and its grant opens no local file (`packageDatabaseOffer` in ./server-catalog-compose).
   */
  readonly database: boolean;
  /**
   * An unbounded page (`options.unlimited` of the query, multi-query and transaction routes): the page Studio writes
   * where its record states `paging` and its execute serves the editor's session; any other package engine's session is
   * sent a bounded page.
   */
  readonly unboundedPage: boolean;
  /** An SSH tunnel core opens for the connection. */
  readonly sshTunnel: boolean;
  /**
   * Host files: the host path fields a connection may set, each file admitted by core before the open, which the open
   * check refuses where this is false (`assertHostFilesOffered` in ./open-check). A
   * package engine's exactly where its declaration names a host path field and its register row names every one its
   * grant holds (`hostFilesGranted` in ./claim-grants). The local file a connection names is admitted by the record's
   * `grants.opensLocalFile` on either source, not by this offer (`admittedFile` in ./provider-files), and MCP's
   * connection list cuts that file to its name by the same grant (`databaseIsHostFile` in
   * src/lib/mcp/tools/list-connections.ts).
   */
  readonly hostFiles: boolean;
  /**
   * Test Connection's cautions: the cautions its declaration states, which its open names,
   * and the ones its
   * package's Test Connection check answers, where the package offers `testConnection.check`.
   */
  readonly testCautions: boolean;
  /**
   * A column profile (`POST /api/db/profile`), which runs on the engine's editor session and writes the names in its
   * statements with Studio's shared SQL forms. A provider
   * package's record offers it exactly where its declaration's query language is SQL, its execute serves the editor's
   * session and its editor facts state no
   * `withholdsColumnProfile` (`packageProfileOffer` in ./server-catalog-compose). The route refuses an engine whose record does not offer it by name before any open, and
   * provider-meta withholds the profiler from it (`recordCapabilities` in ./client-capabilities).
   */
  readonly columnProfile: boolean;
  /**
   * A read-only statement session statements are sent through: a provider
   * package's through its package, opened read-only (`getOrCreateReadOnlyStatementSession` in ./factory), offered
   * exactly where its manifest's console execute honours `readOnly`. A session whose open's refinement withdrew
   * `readOnly` is closed and refused by name before it is cached (`getOrCreateReadOnlyStatementSession`).
   */
  readonly readOnlyStatements: boolean;
  /**
   * An editor statement: the query, the multi-statement script and
   * every transaction action on the connection's editor session. A provider package's
   * record offers it exactly where its manifest's console execute serves the editor's session, which an execute that
   * states no statement sessions does (`calls.console.execute.sessions`). An engine whose record does not offer it is
   * refused each editor statement by name before any open (`assertEditorFieldsOffered` in
   * src/lib/api/editor-provider.ts), while agent mode and MCP read it through its read-only statement session.
   */
  readonly editorStatements: boolean;
  /**
   * The object edit plan and the edit apply (`POST /api/db/objects/edit-plan` and `/edit-apply`): a package's
   * `objects.edit`, offered exactly where its manifest offers the facet; an
   * engine whose record does not offer it is refused both requests by this offer before any open
   * (`handleObjectRequest` in src/lib/api/object-route.ts), and the source route withholds the Edit offer from its
   * documents (`offeredSourceEdits` there).
   */
  readonly objectEdit: boolean;
  /**
   * The key scan (`POST /api/db/keys/scan`): a
   * package's `objects.keyScan`, offered exactly where its manifest offers the facet; an engine whose
   * record does not offer it is refused the request by this offer before any open (`handleObjectRequest` in
   * src/lib/api/object-route.ts).
   */
  readonly keyScan: boolean;
}

/**
 * Studio's record of one engine the server serves; see the module's docblock for each
 * member. It holds the connection form, the connection string, the SQL writing's names and the
 * migration DDL only as declared data in `client`, the composed SQL writing row only as `sqlWriting` states, the
 * declared SQL text only as `sqlText` states, and no composed migration DDL row, which only the browser composes.
 */
export interface EngineRecord {
  readonly id: EngineId;
  readonly displayName: string;
  readonly source: EngineSource;
  /**
   * The engine's own declaration in its package's admitted manifest (`source.package.manifest`), by reference: what a
   * reader of a declared fact reads, never a lookup of the manifest by the record's id.
   */
  readonly declaration: EngineDeclaration;
  readonly catalog: CatalogEntry;
  readonly connection: EngineConnectionTables;
  readonly fieldRules: FieldRuleSpec;
  readonly grants: EngineGrants;
  /**
   * The grammar the engine's statements are confirmed under: for a package, the grammar its declaration states
   * (`sqlText.grammar`), composed once by `grammarFromFacts` (./sql-grammar), which the confirmation gate reads with
   * the claims that loosen it its record grants for the grammar its register row reviewed, every statement asked where
   * no row reviewed it (`statementAsks` in src/lib/sql/dangerous-query.ts); null for a package whose
   * declaration leaves `sqlText` out, which no register row can review, so the gate asks about every statement,
   * unless its grants grant `readsSqlText: false` and its statement language row decides alone, which its row alone
   * then answers, and the query event log keeps none of its text. The query event builder reads a statement and its
   * error text under it too
   * (`buildQueryEvent` in src/lib/query-events/build.ts).
   */
  readonly statementGrammar: SqlGrammar | null;
  /**
   * The SQL text the engine's declaration states, without its redaction, which is a claim: its four members picked
   * from its admitted declaration by reference and frozen, null where the declaration states none. It is declared data, no grant: the
   * client catalog serves it only where `grants.reviewedGrammar` holds, and the browser composes its grammar row from
   * it (`sqlTextOf` in ./sql-grammar), with the claims that loosen the gate counted only as `grants` grant them.
   */
  readonly sqlText: SqlTextEntry | null;
  /**
   * That Studio writes the engine's bounded pages, composed once by
   * `composeHostPaging` (./host-paging): the clause its declaration's `sqlText.paging` states, `statementGrammar` by
   * reference and its unpaged endings compiled, where it states the member, a register row reviewed the grammar it
   * declares and `grants` read its text as SQL; null otherwise. Every host reader of a page Studio writes reads this
   * member: the editor's statement and
   * script (src/lib/api/session-target.ts), the read-only execute (src/lib/api/read-only-execute.ts), the published
   * library's session-backed provider's `prepareQuery` (src/lib/provider-host/session-backed-provider.ts),
   * `recordCapabilities` (./client-capabilities), which offers result pagination where it holds, and the composer's
   * unbounded page offer (`packageOffers` in ./server-catalog-compose). The browser is served none of it.
   */
  readonly paging: HostPaging | null;
  /**
   * What `run_read_query` tells a caller about the engine's SQL: for a
   * package, composed once by `composeReadQueryForms` from the statements its
   * declaration's `sqlText.readQueryForms` states and either the paging words of `paging`'s clause or the session's own
   * the forms state (`sessionPaging`), null where it states none, where its grants review no grammar or read no SQL
   * text, or, for forms that state no session paging, where `paging` is null. Every reader of the tool's words reads it
   * through `readQueryFormsOf`
   * (src/lib/mcp/tools/read-query-limits.ts). The browser is served none of it.
   */
  readonly readQueryForms: ReadQueryForms | null;
  /**
   * The source of the pattern Studio re-reads the engine's object tree after a matching statement by, tested in any
   * case: its declaration's `editor.schemaRefresh` source, composed once by the
   * composer, and null where it states none.
   * `recordCapabilities` (./client-capabilities) answers it as `schemaRefreshPattern`.
   */
  readonly schemaRefreshPattern: string | null;
  /**
   * The statements that end the engine's open transaction implicitly and the sequences of them that do not, as upper-case
   * word sequences: its declaration's `editor.implicitCommit`, the admitted declaration's frozen object by reference, and
   * null where it states none. `recordCapabilities`
   * (./client-capabilities) answers them as `implicitCommitStatements` and `implicitCommitExceptions`, which SANDBOX
   * refuses by (`sandboxRefusal` in src/lib/editor/sandbox-refusal.ts).
   */
  readonly implicitCommit: ImplicitCommit | null;
  /**
   * The SQL statement facts the engine's declaration states (its `sqlStatements`): the quoting, terminator, preview
   * window and Generate Query row bound of the statements Studio writes for it and the words its statements are written
   * in, the admitted declaration's frozen object by reference, and null where it states none. `recordCapabilities`
   * (./client-capabilities) answers
   * the quoting, terminator, window and row bound as `identifierQuoting`, `statementTerminator`, `previewTimeWindow` and
   * `selectRowBound`, and `agentEngineDeclarations`
   * (src/lib/agent/engine-view.ts) the words as the `statementLanguage` label, only under its grant of the engine's
   * statement language.
   */
  readonly sqlStatements: SqlStatements | null;
  /**
   * The engine's SQL writing row: composed once from its declaration's
   * `sqlWriting` by `composeSharedSqlWriting`, each function the shared one its vocabulary name names, or Studio's
   * standard row where it states the word `standard`; null for a package whose declaration leaves `sqlWriting` out.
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
   * The statement language data the engine's declaration states, composed by the SDK (`composeStatementLanguageData`),
   * or null where it leaves it out, from its package's admitted declaration. It is no grant: the server's agent
   * registries compose it only where `grants.statementLanguage` names it (`servedLanguageData` in
   * ./operations/served-language-data).
   */
  readonly statementLanguageData: ComposedStatementLanguageData | null;
  /** How the confirmation gate reads the statement grammar's explain claim (`StatementReading.explainReading`). */
  readonly explainReading: StatementReading["explainReading"];
  /**
   * The maintenance operations the engine offers before Studio connects, in its declaration's order: its declared
   * `facets.maintenance`, composed (`composeMaintenance`), so none where the declaration leaves the list out. The
   * maintenance routes refuse any other operation by name before any open
   * (`assertMaintenanceOffered` in ./engine-facets/maintenance).
   */
  readonly maintenance: readonly MaintenanceOperation[];
  /**
   * The state directory the engine declares, frozen, or null where it declares none: its manifest's
   * `runtime.stateDirectory`, shared
   * by every engine of the package, only where Studio's own distribution ships the package (`ServingPackage.bundled`);
   * any other package's engine declares none and is refused at every open by its grants (`ungrantedRefusals`). Core
   * resolves its root for the engine's open (`stateDirectoryRoot` and `packageStateDirectory` in ./provider-files), and
   * the database file admission refuses a path in the root of every served record that declares one (`admittedFile` in
   * ./provider-files).
   */
  readonly stateDirectory: StateDirectoryDeclaration | null;
  /**
   * The engine's client facts, frozen to its leaves and JSON-serialisable: projected from its declaration by
   * `clientFactsOf` (./engine-catalog/projection).
   */
  readonly client: ClientFactsEntry;
  /**
   * The compatible products the engine's package declares as its relatives,
   * frozen: each entry of its manifest's `compatibility` for the engine whose product is not the engine's display name,
   * in manifest order, composed once by `composeServerCatalog`.
   */
  readonly relatives: readonly DeclaredRelative[];
  /**
   * How the engine's package declares Studio draws it: its declaration's
   * `presentation` by reference, frozen with the admitted manifest, or null where it states none.
   */
  readonly presentation: Presentation | null;
  readonly offers: EngineOffers;
  /**
   * How the server asks the engine's plan, composed once with its offer (`packagePlanOffer` in
   * ./server-catalog-compose): as the editor's offer reads it (`declaredPlanOffer`), and for a plan asked by a statement
   * the server builds, the statement grammar it is built and read under; null exactly where `offers.explain` is false.
   * The editor field check hands it to the query route for an explain (`assertEditorFieldsOffered` in
   * src/lib/api/editor-provider.ts).
   */
  readonly plan: ServerPlanOffer | null;
}

/**
 * A plan offer as the server reads it: a plan built by a statement carries the grammar its statement is built and read
 * under, and a plan asked by request carries none.
 */
export type ServerPlanOffer =
  | (PlanOffer & { readonly asked: "statement"; readonly grammar: SqlGrammar })
  | (PlanOffer & { readonly asked: "request" });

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

/**
 * An engine on this server that is not in use: what its manifest states and a surface reads to name it, or to keep what
 * it holds. Parts of its declaration by reference, never the declaration.
 */
export interface UnusedEngine {
  readonly id: string;
  /** Its declared display name. */
  readonly name: string;
  readonly location: EngineLocation;
  /** The compatible products its package declares, in manifest order (`EngineRecord.relatives`). */
  readonly products: readonly string[];
  /**
   * The starts of an address that are its own, never `http://` nor `https://`, which say nothing of an engine. In lower
   * case, the only form the manifest's schema takes.
   */
  readonly pastePrefixes: readonly string[];
  /** As a served engine's record holds it (`EngineRecord.stateDirectory`). */
  readonly stateDirectory: StateDirectoryDeclaration | null;
  /** The container discovery it declares, or null. */
  readonly discovery: NonNullable<EngineDeclaration["discovery"]> | null;
  /** The resource discovery it declares; null too for a package Studio does not ship, whose kinds are never served. */
  readonly resourceDiscovery: NonNullable<EngineDeclaration["resourceDiscovery"]> | null;
}

/** The composed catalog: every engine's record, and what the server knows of the engines it does not serve. */
export interface ServerCatalog {
  readonly engines: ReadonlyMap<string, EngineRecord>;
  /** The codes of the refused packages naming each engine no admitted package serves. */
  readonly unavailable: ReadonlyMap<string, readonly string[]>;
  /**
   * The engines that are not in use, by id: those of admitted packages, then those of the packages boot left out of the
   * import, since none of their engines is in use.
   */
  readonly notInUse: ReadonlyMap<string, UnusedEngine>;
  /**
   * How the connection fields of an engine are stored whose package is on the server and was not loaded, or that is not
   * in use, as the engine's
   * record would grant them (`EngineGrants.connectionFieldClasses`), so its connections are saved and read back.
   */
  readonly unloadedFieldClasses: ReadonlyMap<string, readonly GrantedFieldClass[]>;
}

/** What the server knows of a connection's type. */
export type ServerEngine =
  | { readonly kind: "served"; readonly engine: EngineRecord }
  | { readonly kind: "unavailable"; readonly id: string; readonly codes: readonly string[] }
  | { readonly kind: "not-in-use"; readonly id: string; readonly name: string }
  | { readonly kind: "refused"; readonly refusal: TypeIdRefusal };

/** The installed catalog, or undefined: the process's slot (./server-catalog-slot). */
function installed(): ServerCatalog | undefined {
  return installedServerCatalog();
}

/**
 * The engines served while no catalog is installed: none. Boot installs the catalog of the provider packages it
 * admitted, so before it, after a boot that ended unfinished, and in a process that runs no boot, every type is refused
 * by name. One frozen Map, so its identity keys a composition made once per served set as the installed catalog's does.
 */
const NO_SERVED_ENGINES: ReadonlyMap<string, EngineRecord> = Object.freeze(new Map<string, EngineRecord>());

/**
 * Every record the server serves, in catalog order: the installed catalog's Map, or `NO_SERVED_ENGINES` with nothing
 * installed, by reference, so its identity is the installed catalog's and keys a composition made once per catalog.
 */
export function servedEngines(): ReadonlyMap<string, EngineRecord> {
  return installed()?.engines ?? NO_SERVED_ENGINES;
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

/** No engine is known and not in use while nothing is installed. */
const NO_UNUSED_ENGINES: ReadonlyMap<string, UnusedEngine> = Object.freeze(new Map<string, UnusedEngine>());

/**
 * The engines on this server that are not in use, by id, in catalog order: the installed catalog's Map, or an empty Map
 * with nothing installed.
 */
export function notInUseEngines(): ReadonlyMap<string, UnusedEngine> {
  return installed()?.notInUse ?? NO_UNUSED_ENGINES;
}

/**
 * The classes of the connection fields of engine `id`, whose package is on the server and was not loaded or which is not
 * in use, or undefined
 * for any other engine, a served one among them, and with nothing installed.
 */
export function unloadedFieldClasses(id: string): readonly GrantedFieldClass[] | undefined {
  return installed()?.unloadedFieldClasses.get(id);
}

/** What the server knows of an engine its catalog serves no record of. */
type UnservedEngine = Exclude<ServerEngine, { readonly kind: "served" }>;

/** What the server knows of `value`, a connection's type the catalog serves no record of. */
function unservedEngine(value: unknown): UnservedEngine {
  const catalog = installed();
  if (typeof value === "string") {
    const codes = catalog?.unavailable.get(value);
    if (codes !== undefined) return { kind: "unavailable", id: value, codes };
    const unused = catalog?.notInUse.get(value);
    if (unused !== undefined) return { kind: "not-in-use", id: value, name: unused.name };
  }
  // The value names no engine the catalog serves, so the type id check refuses it.
  return { kind: "refused", refusal: typeIdRefusal(value) };
}

/** What the server knows of `value`, a connection's type as a client or a store gave it. */
export function serverEngine(value: unknown): ServerEngine {
  const engine = typeof value === "string" ? servedEngines().get(value) : undefined;
  return engine === undefined ? unservedEngine(value) : { kind: "served", engine };
}

/**
 * The refusal of a type the catalog serves no record of: a refused package's engine as `ProviderUnavailableError`
 * naming its codes, an engine not in use as `EngineNotInUseError`, or, where the enabled list names no engine this
 * server knows, as that list's own refusal (`readEnabledProviders`), and every other value as `UnknownProviderError`
 * with `typeIdRefusal`'s answer. A kind without an answer here does not compile.
 */
function notServedRefusal(engine: UnservedEngine): DatabaseConfigError {
  switch (engine.kind) {
    case "unavailable":
      return new ProviderUnavailableError(unavailableTypeSentence(engine.id, engine.codes), engine.id, engine.codes);
    case "not-in-use": {
      const enabled = readEnabledProviders();
      return enabled.kind === "refused" ? enabled.error : new EngineNotInUseError(engine.name, engine.id);
    }
    case "refused":
      return new UnknownProviderError(engine.refusal);
  }
}

/**
 * The record of the engine a connection's type names, for a path that serves every engine the
 * catalog serves (`resolveServedConnection` in src/lib/seed/resolve-connection.ts, MCP's open checks in
 * src/lib/mcp/context.ts). Every other value is refused with `servedEngineRefusal`'s answer.
 *
 * @throws {ProviderUnavailableError} When every package naming the engine was refused at boot.
 * @throws {EngineNotInUseError} When the engine is on this server and not in use.
 * @throws {DatabaseConfigError} When the engine is not in use and the enabled list names no engine this server knows.
 * @throws {UnknownProviderError} When the type is absent, not text, or names no engine the server knows.
 */
export function servedEngineRecord(value: unknown): EngineRecord {
  const engine = serverEngine(value);
  if (engine.kind !== "served") throw notServedRefusal(engine);
  return engine.engine;
}

/**
 * The refusal `servedEngineRecord` throws for `value`, answered rather than thrown, or null for a type the catalog serves a
 * record of (`notServedRefusal`). A surface that answers a refusal as text reads its
 * message: MCP's availability (src/lib/mcp/availability.ts) and `list_connections`.
 */
export function servedEngineRefusal(value: unknown): DatabaseConfigError | null {
  const engine = serverEngine(value);
  return engine.kind === "served" ? null : notServedRefusal(engine);
}

/**
 * The refusal of `value` for a caller that already found the catalog serves no record of it, as the operator seed report
 * did of each entry it lists as unavailable: `servedEngineRefusal`'s answer without the case it has answered.
 */
export function unservedEngineRefusal(value: unknown): DatabaseConfigError {
  return notServedRefusal(unservedEngine(value));
}

/** The admitted package that serves `engine`. */
export function servedPackage(engine: EngineRecord): ServedPackage {
  return engine.source.package;
}

/**
 * The object model a package engine's declaration states, as its declared session holds it, composed with each member
 * the declaration may leave out at its absent reading (`composeObjectModel`), or null where it states none: the model a
 * session of the engine carries where its package offers `objects.tree` or `objects.source` (`bindSession` in
 * src/lib/provider-host/core/contract-session.ts), which a refinement never changes. Read without opening a
 * session; `POST /api/db/provider-meta` answers it for a package's engine.
 */
export function declaredSessionModel(engine: EngineRecord): ComposedObjectModel | null {
  return servedPackage(engine).session.objectModel ?? null;
}

/**
 * The key scan shape `engine`'s declaration states, for an engine whose package offers `objects.keyScan`: admission
 * requires an object model of every engine of such a package (`object-model-missing`), and a key scan shape in it
 * (`object-key-scan-missing`).
 *
 * @throws {Error} A host defect naming the rule and the engine, when the declaration states no model, or a model with
 * no shape.
 */
export function declaredKeyScan(engine: EngineRecord): KeyScanShape {
  const engineName = `The engine ${quoteTypeId(engine.id)}`;
  return admitted(
    admitted(declaredSessionModel(engine), "object-model-missing", engineName).keyScan,
    "object-key-scan-missing",
    engineName,
  );
}

/**
 * Installs `catalog` as the process's server catalog, once.
 *
 * @throws {Error} When a catalog is installed already: boot composes it once, and a second composition is a host defect.
 */
export function installServerCatalog(catalog: ServerCatalog): void {
  if (installed() !== undefined) {
    throw new Error("The server's engine catalog is already installed in this process: boot composes it once.");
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
