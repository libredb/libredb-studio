/**
 * Each legacy engine's census expectations, one module per engine: tests/helpers/engine-census/<type-id>.ts exports
 * `census`, an `EngineCensus`, and this loader answers `censusOf(id)` for every legacy engine.
 *
 * A census test iterates the legacy engines (`legacyEngineIds()`, tests/helpers/shipped-engines.ts) and reads each
 * engine's expectation here, so the per-engine tables that used to sit in the census test files, each a
 * `Record` over the bundled ids, live with their engine instead. An engine that moves into its provider package takes
 * its module with it (or the switch deletes it), and no census test file changes.
 *
 * Every key's value is the expectation its census test holds the provider or the record to, transcribed when the table
 * was written and never derived from the build; each value keeps the rationale comment its table row carried.
 * tests/unit/engine-census-modules.test.ts holds the module set equal to the legacy engines and every module to every
 * key (`ENGINE_CENSUS_KEYS`), the runtime half of the exhaustiveness the compiler held over the tables.
 *
 * The loader reads its directory once, at module load, with a top-level `await import()` of every module, so
 * `censusOf` answers synchronously and adding or deleting a module edits no list. A module imports only types from
 * this file and values from leaf modules outside this directory (tests/helpers/unconnected-connection.ts, or the
 * engine's own driver-free constant under src that a value names): a value import from a file that imports this loader
 * would be an import cycle through the top-level await, which fails at load with a ReferenceError.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { AgentEngineServerDialect } from "@/lib/agent/languages/pack";
import type { AgentToolName } from "@/lib/agent/tools";
import type { ConnectionField } from "@/lib/db/connection-fields";
import type { CredentialWarning } from "@/lib/db/credential-warnings";
import type { SharedSqlWritingFunction } from "@libredb/provider-sdk/sql";
import type { ExportSpec, InferredKind } from "@/lib/db/sql-writing/types";
import type {
  CreateTableSpec,
  DatabaseConnection,
  DatabaseProvider,
  DeclaredEntityOperation,
  ProviderCapabilities,
  ProviderExecutionContext,
} from "@/lib/db/types";
import { legacyEngineIds } from "../shipped-engines";

/** What every per-row maintenance surface offers, as tests/unit/db/maintenance-surface-census.test.ts reads it. */
export interface MaintenanceSurface {
  /** The per-row controls of the Operations tab and of the Tables tab, which ask the same candidates. */
  readonly tabs: string;
  /** The maintenance items of both row menus. */
  readonly tree: string;
  /** Declared operations outside `MaintenanceType` that a per-row control could offer. */
  readonly outsideMaintenanceType: string;
}

/**
 * A maintenance extension of spec 3.11 as its provider declares it, as tests/unit/db/maintenance-surface-census.test.ts
 * reads it: the per-row operations outside `MaintenanceType`, how many specs show a preview and how many ask for the
 * typed target, and whether the provider implements `previewMaintenance` and `engineUser`.
 */
export interface MaintenanceExtension {
  readonly entityOperations: readonly DeclaredEntityOperation[];
  readonly previews: number;
  readonly typedTargets: number;
  readonly previewMaintenance: "function" | "undefined";
  readonly engineUser: "function" | "undefined";
}

/** An export hook an engine's SQL writing row may define, as tests/unit/db/sql-writing/census.test.ts reads it. */
export type ExportHook = "columnWriters" | "createTableKey" | "declareFromSample" | "rewriteDeclared" | "typedLiteral";

/** A connection variant tests/unit/db/object-model-declarations.test.ts builds besides the census connection. */
export type ObjectModelVariant = "server level" | "agent profile";

/**
 * What a variant does to an engine's object model: the model the census connection answers, a model of its own, or a
 * refusal to build the variant's connection (a `DatabaseConfigError` naming the connection it does not open).
 */
export type ObjectModelVariantReach = "same" | "differs" | "refused";

/**
 * What one engine's agent server dialect supplies (`engineServerDialect`), as tests/unit/lib/agent/engine-overlays.test.ts
 * and tests/unit/lib/agent/agent-manifest.test.ts read it. Every SQL engine reads its catalog, so its presence is not a
 * member here.
 */
export interface AgentDialectCensus {
  /** `profileComposition`: not supplied, supplied, or supplied with a type its profile cannot count. */
  readonly profileComposition: "unsupported" | "supplied" | "supplied, with an uncountable type";
  /** `planEstimate`, the value the dialect supplies. */
  readonly planEstimate: AgentEngineServerDialect["planEstimate"];
  /**
   * Whether the editor's EXPLAIN strategy for the format the provider declares builds the very estimating statement
   * the agent composes; false where the provider declares no EXPLAIN format or the estimate is no prefix.
   */
  readonly planEstimateIsEditorStrategy: boolean;
  /** Whether the catalog read's relation read is its column read, the same function. */
  readonly relationReadIsColumnRead: boolean;
  /** The catalog read's optional members the dialect supplies; the census test reads which, not their order. */
  readonly catalogReadMembers: readonly ("declaredSchema" | "retry" | "mapRows" | "commandShaped")[];
  /** What the catalog read's `declaredSchema` returns for the schema name `MAIN`, null where it supplies none. */
  readonly declaredSchemaOfMain: string | null;
  /** `statistics`: not supplied, or its availability probe (null for none) and whether it notes a limit. */
  readonly statistics: "unsupported" | { readonly probe: string | null; readonly notesLimit: boolean };
  /** `catalogCapture`: not supplied, or the kinds it captures and its kind words. */
  readonly catalogCapture:
    | "unsupported"
    | { readonly kinds: readonly string[]; readonly kindWords: Readonly<Record<string, string>> };
}

/**
 * How an engine that reads the file-access posture is opened by tests/unit/db/refuses-denied-file-access.test.ts.
 *
 * Both functions import the modules they need when they are called, never at module load: the loader's rule (a module
 * imports values only from leaf modules) holds, and a census reader that never calls them loads no provider and no
 * driver binding.
 */
export interface FileAccessPosture {
  /** Writes a real database file of the engine at `path`, one a handle the posture does not refuse must open. */
  writeFile(path: string): Promise<void>;
  /**
   * The engine's refusal of a handle opened with file access denied, or null where it confines the handle instead:
   * the sentence its legacy row states, and its provider built without the factory on the connection the factory
   * admits, whose own `connect()` must raise the same sentence.
   */
  readonly refusal: null | {
    readonly sentence: string;
    buildWithoutFactory(connection: DatabaseConnection, context: ProviderExecutionContext): Promise<DatabaseProvider>;
  };
}

/** One legacy engine's census expectations; each key names the census test that reads it. */
export interface EngineCensus {
  /**
   * The unconnected connection every census builds the engine's provider with (tests/helpers/census-connection.ts):
   * no field of it is ever dialled.
   */
  readonly connection: DatabaseConnection;
  /**
   * The kind ids whose spec declares columns, on an unconnected provider (the column census, gone with the last legacy engine, #3182).
   * Compared sorted; everything not named declares no columns.
   */
  readonly columnKinds: readonly string[];
  /**
   * The source-bearing kinds, each `<kind id>/<sourceLanguage>`, on an unconnected provider
   * (the source census, gone with the last legacy engine, #3182). An empty array is a declaration, not an omission.
   */
  readonly sourceDeclarations: readonly string[];
  /**
   * Whether the provider implements `readObjectSource` (the source census, gone with the last legacy engine, #3182), committed
   * beside `sourceDeclarations` rather than derived from it, so the pairing census compares two independent halves.
   */
  readonly implementsReadObjectSource: boolean;
  /** How many object kinds an unconnected provider declares, source-bearing or not (the source census, gone with the last legacy engine, #3182). */
  readonly declaredKindCount: number;
  /**
   * The one kind the Keys panel enumerates (`enumeratedBy: "key-browser"`), or null where no kind is
   * (the source census, gone with the last legacy engine, #3182; #1089 3.4).
   */
  readonly keyBrowserKind: string | null;
  /**
   * `containerPathShapes` as the provider declares it, read directly so an absent field is told from `exact`
   * (tests/unit/db/container-path-shapes-capability.test.ts).
   */
  readonly containerPathShapes: NonNullable<ProviderCapabilities["containerPathShapes"]> | "absent";
  /** What the per-row maintenance controls offer (tests/unit/db/maintenance-surface-census.test.ts, R46 C3). */
  readonly maintenanceSurface: MaintenanceSurface;
  /**
   * `supportsResultPagination` as the provider must declare it, measured against its own `prepareQuery` by the
   * pagination census, which left with LibreDB, the last legacy engine, when it moved into its provider package (#3182).
   */
  readonly resultPagination: boolean;
  /** Whether Generate Test Data is offered on any kind (tests/unit/db/test-data-generation-capability.test.ts). */
  readonly testDataOffered: boolean;
  /**
   * The read-only map Studio held before `readOnlyEnforced` was derived from the grant register
   * (tests/unit/db/write-reach-capability.test.ts), with the entries flipped since.
   */
  readonly readOnlyEnforcedBefore: boolean;
  /**
   * Why the register row gives no agent credential although the provider declares no form, or null where the row
   * follows the derivation (tests/unit/db/agent-credential-capability.test.ts).
   */
  readonly agentCredentialRefusal: string | null;
  /**
   * Whether the engine's statements are posted to the AI safety analysis: false exactly where its destructive
   * vocabulary row declares `safetyAnalysis: false` (tests/unit/db/destructive-commands.test.ts, #1089 E10).
   */
  readonly sendsStatementsToModel: boolean;
  /**
   * What `generateCountQuery` writes on the census path (`c0`, `c1`, ... then `Order"Items`) from the provider's own
   * capabilities, or null where the engine offers no count (tests/unit/lib/table-count.test.ts).
   */
  readonly tableCount: string | null;
  /**
   * The ADD COLUMN and DROP COLUMN fragments a migration writes, or null where the engine writes no table DDL
   * (tests/unit/schema-diff/migration-dialects.test.ts).
   */
  readonly migrationColumnGrammar: readonly [string, string] | null;
  /**
   * Where a created table's foreign key goes (tests/unit/schema-diff/migration-generator.test.ts): inside CREATE TABLE
   * as a table constraint, with the clause of the reason an existing table's key is declined that no other engine
   * shares; a trailing ALTER; or nowhere, for an engine with no foreign key.
   */
  readonly foreignKeyGrammar:
    | { readonly distinguishingClause: string }
    | "key-follows-in-an-alter"
    | "engine-has-no-foreign-key";
  /**
   * What a migration does with a modified column (tests/unit/schema-diff/migration-generator.test.ts): its own branch,
   * the PostgreSQL branch measured correct for the engine, or a comment with this reason, labelled with the
   * declaration's `displayName`.
   */
  readonly modifiedColumn: { readonly reason: string } | "has-own-branch" | "postgres-branch-measured";
  /**
   * The statement that opens a migration's transaction, or false for none
   * (tests/unit/schema-diff/migration-generator.test.ts). Where none is emitted the value applies an established fact
   * (the engine's migration DDL refusal, its `sqlText.readsSqlText: false`, or its provider doc) to the wrapper
   * fallback rather than asserting a fresh one, so none of them needs a live probe; what none of them means is "the
   * wrapper bracketed nothing".
   */
  readonly transactionWrapper: "BEGIN;" | "BEGIN TRANSACTION;" | false;
  /** Whether the engine's SQL grammar row is its own or the compatibility default (tests/unit/sql/grammar.test.ts). */
  readonly grammarCoverage: "established" | "default";
  /** Whether the engine's statements are SQL text (tests/unit/sql/grammar.test.ts, `readsSqlText`). */
  readonly sqlTextCoverage: boolean;
  /**
   * The kinds an unconnected provider declares editable (tests/helpers/object-edit-expectation.ts, #789 Phase 3); an
   * empty array commits the engine as an abstainer, and its comment says which absence it is.
   */
  readonly editableKinds: readonly string[];
  /** Whether the provider can cancel a running statement (`supportsQueryCancel`, tests/isolated/factory.test.ts). */
  readonly cancelsStatements: boolean;
  /**
   * Whether the provider's guard calls take core's egress decision as an argument
   * (tests/security/provider-egress-decision.test.ts, FND-2 slice 2b).
   */
  readonly egressGuarded: boolean;
  /**
   * The engine's own inputs to the pagination census, which left with LibreDB's move into its provider package: the
   * statement it pages where the SQL statement names no list it could page, the reason it declines a page its
   * `prepareQuery` would serve, and the path its tree click hands the generator where it is not the
   * container-and-object pair.
   */
  readonly resultPaginationCase: {
    readonly pagedStatement?: string;
    readonly declined?: string;
    readonly treeClickPath?: readonly string[];
  };
  /**
   * The provider file that reaches the shared container-path renderer, or null where none does
   * (tests/unit/db/container-path-renderer.test.ts).
   */
  readonly containerPathCaller: string | null;
  /**
   * The files that raise the provider's row or byte budget refusal with the shared constructor, empty where it has no
   * `queryReadOnly` (tests/unit/db/operations/budget-sentences.test.ts, D367).
   */
  readonly budgetSentenceFiles: readonly string[];
  /**
   * The Create Table grammar the provider declares (`createTable`), as the driver-free constant its own module exports,
   * imported here so the census compares objects; null where it declares none and offers no Create Table form
   * (the createTable census, gone with the last legacy engine, #3182; #1822).
   */
  readonly createTable: CreateTableSpec | null;
  /**
   * The class of readings the engine's row gives on the script corpus, or null where its statements are not SQL text
   * (tests/unit/sql/script-golden.test.ts, which defines each class). Written down, never derived from the grammar.
   */
  readonly scriptReadingClass: string | null;
  /**
   * Whether the provider declares a key-space walk (`keyScan`), which the providers with an unbounded keyspace do
   * (tests/unit/db/key-scan-capability.test.ts).
   */
  readonly keyScan: boolean;
  /**
   * Whether the provider's key-space walk lists one level at a time (`keyScan.levels`)
   * (the source census, gone with the last legacy engine, #3182).
   */
  readonly keyScanLevels: boolean;
  /**
   * Whether the engine's connection form withholds the shared SSL panel (`showSslPanel: false`, from a declaration
   * whose `tls` lists no mode), with the reason written above the value where it does
   * (tests/unit/lib/db-ui-config.test.ts).
   */
  readonly sslPanelWithheld: boolean;
  /**
   * What each connection variant does to the object model an unconnected provider projects
   * (tests/unit/db/object-model-declarations.test.ts), so a variant that drops out of reach fails by name.
   */
  readonly objectModelVariants: Readonly<Record<ObjectModelVariant, ObjectModelVariantReach>>;
  /**
   * What the engine's agent server dialect supplies, or null where the engine has no SQL overlay
   * (tests/unit/lib/agent/engine-overlays.test.ts, tests/unit/lib/agent/agent-manifest.test.ts).
   */
  readonly agentDialect: AgentDialectCensus | null;
  /**
   * Which type-name words the inline edit reads (tests/unit/db/sql-writing/census.test.ts): the shared instant, exact
   * decimal and float64 words, or none, with every key read as float64.
   */
  readonly inlineEditTypeNames: "shared words" | "none, every key float64";
  /**
   * Which declared type names an export keeps verbatim, standing alone (tests/unit/db/sql-writing/census.test.ts):
   * none, or some of the engine's own.
   */
  readonly exportStandsAlone: "none" | "some";
  /**
   * Each function name the engine's declaration names, mapped to the function Studio exports for it, imported from its
   * own module; empty where the declaration names none (tests/unit/db/engine-declarations.test.ts, the census's own
   * resolver).
   */
  readonly namedFunctions: Readonly<Record<string, unknown>>;
  /** Whether the connection dialog offers the connection string toggle (tests/unit/lib/db-ui-config.test.ts). */
  readonly connectionStringToggle: boolean;
  /**
   * The provider's own agent read and agent boundary files, the ones named `agent-read.ts`, `agent-readings.ts` or
   * `agent-boundary.ts`, which are not agent modules (tests/unit/agent-package-boundary.test.ts); empty where the
   * provider has none.
   */
  readonly agentBoundaryFiles: readonly string[];
  /**
   * The engine's row in the driver error classification (`DRIVER_ERROR_CLASSIFIERS`): the driver it names and its
   * place in the fixed order the shared mapping reads the rows in, 1 first; null where the engine declares no row
   * (tests/unit/db/driver-errors.test.ts).
   */
  readonly driverErrorRow: { readonly driver: string; readonly rank: number } | null;
  /**
   * Whether the engine's connection is a file on Studio's own host, `connection.opensLocalFile` of its legacy row
   * (tests/unit/db/compatibility.test.ts, tests/unit/lib/db-ui-config.test.ts, tests/unit/lib/governance/admission.test.ts).
   */
  readonly opensLocalFile: boolean;
  /**
   * Whether `CONNECTION_STRING_ACCEPTED` follows what the provider does with a connection string instead of its
   * `supportsConnectionString` flag, so the two disagree; the value's comment names the behaviour the record follows
   * (tests/unit/db/connection-string-records.test.ts).
   */
  readonly connectionStringFlagDisagrees: boolean;
  /**
   * The consent deadline the engine's execution UI row states, its chip and its sentence as users read them, or null
   * where it states none (tests/unit/db/execution-ui/census.test.ts).
   */
  readonly consentDeadline: { readonly chip: string; readonly sentence: string } | null;
  /**
   * How the engine is opened under the file-access posture it reads, or null where its provider does not read the
   * posture (tests/unit/db/reads-file-access-posture-capability.test.ts,
   * tests/unit/db/refuses-denied-file-access.test.ts).
   */
  readonly fileAccessPosture: FileAccessPosture | null;
  /**
   * Whether the provider implements `endOpenQueryTransaction`
   * (tests/unit/lib/db/end-open-query-transaction-enumeration.test.ts).
   */
  readonly endsOpenQueryTransaction: boolean;
  /**
   * The declared connection fields no module of the engine's provider layer reads, sorted; empty where it reads every
   * one (the provider field census, gone with the last legacy engine, #3182).
   */
  readonly declaredUnreadFields: readonly string[];
  /**
   * The sentence the engine's legacy row refuses an SSH tunnel with, written out as users read it, or null where the
   * engine runs through a tunnel (tests/unit/lib/db/tunnel-decision.test.ts, tests/unit/lib/db-ui-config.test.ts).
   */
  readonly sshTunnelRefusal: string | null;
  /**
   * The non-finite literals an export writes, or null where it writes the shared `NULL_NON_FINITE`
   * (tests/unit/db/sql-writing/census.test.ts).
   */
  readonly exportNonFinite: ExportSpec["nonFinite"] | null;
  /**
   * The dialect-bound tools a workflow offers on the engine whose server dialect member is unsupported, exactly; empty
   * where every one it offers is served (tests/unit/lib/agent/engine-pack-contract.test.ts). Held both ways, so an
   * entry goes when the engine's dialect gains the member.
   */
  readonly unservedAgentOffers: readonly AgentToolName[];
  /**
   * Whether the engine's provider declares `supportsInlineRowEdit: true` in its own file, the engines a listing may
   * claim data management on (tests/unit/marketplace-copy.test.ts).
   */
  readonly declaresInlineRowEdit: boolean;
  /**
   * The export hooks the engine's SQL writing row defines, sorted; empty where it defines none
   * (tests/unit/db/sql-writing/census.test.ts).
   */
  readonly exportHooks: readonly ExportHook[];
  /**
   * The DDL type spellings of the engine's export that differ from the shared `STANDARD_DDL_TYPES`, empty where none
   * does (tests/unit/db/sql-writing/census.test.ts). Copied as data from the table `src/lib/export/result-export.ts`
   * read before each engine stated its export facts, `DIALECT_TYPES`.
   */
  readonly exportDdlOverrides: Readonly<Partial<Record<InferredKind, string>>>;
  /**
   * The name, in Studio's shared SQL writing vocabulary, of the function the engine's export writes a binary literal
   * with (tests/unit/db/sql-writing/census.test.ts); `binaryStandardHex` where the table it was copied from,
   * `BINARY_LITERAL`, had no row.
   */
  readonly exportBinaryLiteral: SharedSqlWritingFunction<"binaryLiteral">;
  /**
   * The repository paths of the engine's own SQL writing function modules the SQL writing registry imports, sorted;
   * empty where it holds no function of its own (tests/unit/db/sql-writing/seam.test.ts).
   */
  readonly sqlWritingModules: readonly string[];
  /**
   * Each connection field the engine's declaration refuses, in the order core checks them, with the sentence it is
   * refused with, written out as users read it; null where it refuses none
   * (tests/security/provider-declared-fields.test.ts, tests/unit/db/connection-fields/census.test.ts).
   */
  readonly refusedConnectionFields: Readonly<Record<string, string>> | null;
  /**
   * The kinds of the engine's declared credential warnings, in their declared order; null where it declares none
   * (tests/unit/lib/db/credential-warnings.test.ts).
   */
  readonly credentialWarningKinds: readonly CredentialWarning["kind"][] | null;
  /**
   * What the engine's destructive vocabulary row declares of a statement refusal (`refuse`) and the console text bound
   * (`maxTextBytes`): both, the refusal alone, or neither (null) (tests/unit/db/destructive-commands.test.ts).
   */
  readonly consoleRefusal: "refusal and bound" | "refusal alone" | null;
  /**
   * The Monaco language the engine's provider contributes to the editor language registry, keyed by its Monaco id,
   * with its accent and whether it has a formatter and a console; null where it contributes none
   * (tests/unit/editor/editor-language-registry.test.ts, tests/components/QueryEditor.test.tsx).
   */
  readonly editorLanguage: {
    readonly id: string;
    readonly accent: string;
    readonly formats: boolean;
    readonly console: boolean;
  } | null;
  /**
   * The protected column names the masking exemption of the engine's legacy register row reaches, sorted, the reach
   * Studio's review accepted it for; null where the row exempts nothing (tests/unit/db/masking-exemption-guard.test.ts,
   * tests/unit/db/claim-grants.test.ts).
   */
  readonly maskingExemptReach: readonly string[] | null;
  /**
   * Each seed-only field the engine's declaration states, with the refusal sentence Studio renders for it, written out
   * whole as users read it; null where it states none (tests/unit/db/engine-declarations.test.ts,
   * tests/unit/db/connection-fields/census.test.ts).
   */
  readonly seedOnlyRefusals: Readonly<Record<string, string>> | null;
  /**
   * What the field rule corpus base adds to the engine's census connection so the base passes its own field rules and,
   * on loopback, its provider's checks, `{}` where it adds nothing; null where the engine's declaration states no field
   * rule (tests/helpers/field-rule-corpus.ts, tests/unit/db/connection-field-rules/provider-acceptance.test.ts,
   * tests/api/db/test-connection-field-rules.test.ts, tests/unit/db/engine-declarations.test.ts,
   * tests/unit/lib/db-ui-config.test.ts).
   */
  readonly fieldRuleBaseOverrides: Readonly<Partial<Record<ConnectionField, unknown>>> | null;
  /**
   * Whether the engine's provider declares a grounding walk scope (`agentWalkScope`), and if so whether it declares one
   * container level, so the walk lists no parent ("one level"), or a level above the deepest, whose mark of the
   * session's parent is proven on a connected session ("parent"); null where it declares none
   * (tests/unit/lib/agent/grounding-walk-scope-providers.test.ts).
   */
  readonly groundingWalkScope: "one level" | "parent" | null;
  /**
   * The maintenance extension of spec 3.11 the engine's provider declares, or null where it declares none
   * (tests/unit/db/maintenance-surface-census.test.ts).
   */
  readonly maintenanceExtension: MaintenanceExtension | null;
  /**
   * The one word the engine's execution UI row names as the keyword that keeps an open transaction
   * (tests/unit/db/execution-ui/census.test.ts, tests/unit/db/engine-declarations.test.ts).
   */
  readonly commitKeyword: string;
  /**
   * The engine's own function module the SQL grammar registry imports, or null where the registry imports none for it
   * (tests/unit/db/sql-grammar/seam.test.ts, tests/unit/db/engine-declarations.test.ts): the slot paths its declaration
   * or its legacy register row names a function at, the names the module exports, and the one import outside the
   * grammar contract the module may make, null where it makes none.
   */
  readonly grammarFunctionModule: {
    readonly slots: readonly string[];
    readonly exports: readonly string[];
    readonly leaf: string | null;
  } | null;
  /**
   * Each wire-compatible relative whose `via` is the engine, by its registry name, mapped to the service of the
   * container fixture's `compat` profile that reproduces it; empty where no relative names the engine
   * (tests/unit/db/compatibility.test.ts).
   */
  readonly wireCompatibleComposeServices: Readonly<Record<string, string>>;
  /**
   * Each field the engine's declaration declares for itself, in declaration order, with the class its register row
   * grants it and the dialog control it is drawn with, null where the dialog draws none and only an operator's seed file
   * sets it; empty where it declares none (tests/unit/db/grant-register-legacy-rows.test.ts,
   * tests/unit/lib/catalog/served-client-catalog.test.ts, tests/unit/lib/db/stored-field-classes.test.ts,
   * tests/unit/lib/db/connection-form-of.test.ts, tests/unit/agent-connection-eligibility.test.ts).
   */
  readonly declaredFields: readonly {
    readonly field: string;
    readonly class: "public" | "identity" | "secret";
    readonly control: "select" | "text" | null;
  }[];
  /**
   * Whether the engine's register row bounds agent and MCP reads by a seed's read roots (`readRootsRequired`)
   * (tests/unit/db/compatibility.test.ts).
   */
  readonly readsBeneathRoots: boolean;
  /**
   * The connection fields the engine's register row grants as naming a file on Studio's own host that its provider
   * reads (`hostPathFields`), empty where it grants none (tests/unit/db/compatibility.test.ts).
   */
  readonly hostPathFields: readonly string[];
  /**
   * How many arguments the engine's legacy build passes its class's constructor, and the position of the build context
   * among them, null where the class takes none: the legacy adapter's open read it until LibreDB, the last legacy
   * engine, moved into its provider package (#3182).
   */
  readonly legacyBuildArguments: { readonly count: number; readonly contextAt: number | null };
  /**
   * The ids of the object kinds whose names the engine's provider withholds from the agent, each declaring
   * `machineNames: "withheld"`, in their declared order, empty where it withholds none
   * (the source census, gone with the last legacy engine, #3182).
   */
  readonly withheldNameKinds: readonly string[];
}

/** Every `EngineCensus` key, held equal to the interface by the compiler. */
const KEYS = {
  connection: true,
  columnKinds: true,
  sourceDeclarations: true,
  implementsReadObjectSource: true,
  declaredKindCount: true,
  keyBrowserKind: true,
  containerPathShapes: true,
  maintenanceSurface: true,
  resultPagination: true,
  testDataOffered: true,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: true,
  sendsStatementsToModel: true,
  tableCount: true,
  migrationColumnGrammar: true,
  foreignKeyGrammar: true,
  modifiedColumn: true,
  transactionWrapper: true,
  grammarCoverage: true,
  sqlTextCoverage: true,
  editableKinds: true,
  cancelsStatements: true,
  egressGuarded: true,
  resultPaginationCase: true,
  containerPathCaller: true,
  budgetSentenceFiles: true,
  createTable: true,
  scriptReadingClass: true,
  keyScan: true,
  keyScanLevels: true,
  sslPanelWithheld: true,
  objectModelVariants: true,
  agentDialect: true,
  inlineEditTypeNames: true,
  exportStandsAlone: true,
  namedFunctions: true,
  connectionStringToggle: true,
  agentBoundaryFiles: true,
  driverErrorRow: true,
  opensLocalFile: true,
  connectionStringFlagDisagrees: true,
  consentDeadline: true,
  fileAccessPosture: true,
  endsOpenQueryTransaction: true,
  declaredUnreadFields: true,
  sshTunnelRefusal: true,
  exportNonFinite: true,
  unservedAgentOffers: true,
  declaresInlineRowEdit: true,
  exportHooks: true,
  exportDdlOverrides: true,
  exportBinaryLiteral: true,
  sqlWritingModules: true,
  refusedConnectionFields: true,
  credentialWarningKinds: true,
  consoleRefusal: true,
  editorLanguage: true,
  maskingExemptReach: true,
  seedOnlyRefusals: true,
  fieldRuleBaseOverrides: true,
  groundingWalkScope: true,
  maintenanceExtension: true,
  commitKeyword: true,
  grammarFunctionModule: true,
  wireCompatibleComposeServices: true,
  declaredFields: true,
  readsBeneathRoots: true,
  hostPathFields: true,
  legacyBuildArguments: true,
  withheldNameKinds: true,
} as const satisfies Record<keyof EngineCensus, true>;

/** The census keys every module states, the runtime list tests/unit/engine-census-modules.test.ts reads. */
export const ENGINE_CENSUS_KEYS: readonly (keyof EngineCensus)[] = Object.freeze(
  Object.keys(KEYS) as (keyof EngineCensus)[],
);

/**
 * Every census module under `directory`, keyed by the engine id its file name states.
 *
 * Every file's id is checked before any module is imported.
 *
 * @throws {Error} Naming the file, for a module whose id is not one of `legacyIds` or that exports no `census`.
 */
export async function loadEngineCensus(
  directory: string,
  legacyIds: readonly string[],
): Promise<ReadonlyMap<string, EngineCensus>> {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith(".ts") && name !== "index.ts")
    .map((name) => ({ id: name.slice(0, -".ts".length), file: path.join(directory, name) }));
  for (const { id, file } of files) {
    if (!legacyIds.includes(id)) {
      throw new Error(`${file} is a census module for ${id}, which is not a legacy engine: delete it with its engine`);
    }
  }
  const census = new Map<string, EngineCensus>();
  for (const { id, file } of files) {
    const loaded = (await import(pathToFileURL(file).href)) as { census?: EngineCensus };
    if (loaded.census === undefined) throw new Error(`${file} exports no census`);
    census.set(id, loaded.census);
  }
  return census;
}

const CENSUS = await loadEngineCensus(import.meta.dir, legacyEngineIds());

/**
 * The census expectations of the legacy engine `id`.
 *
 * @throws {Error} Naming `id`, where no module under tests/helpers/engine-census/ states it.
 */
export function censusOf(id: string): EngineCensus {
  const census = CENSUS.get(id);
  if (census === undefined) {
    throw new Error(`${id} has no census module: tests/helpers/engine-census/${id}.ts states a legacy engine's census`);
  }
  return census;
}
