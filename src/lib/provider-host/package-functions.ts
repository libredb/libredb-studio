/**
 * Studio's one entry into a provider package's function table.
 *
 * `callPackageFunction(engine, slot, args)` takes a slot Studio binds (`BOUND_FUNCTION_SLOTS` in ./bound-function-slots),
 * never a name: it reads the name the admitted manifest states at that slot for the engine, and the function Studio's
 * own copy of the package's table holds under it (`AdmittedProviderRecord.functions`, built at admission's step 13 from
 * the descriptors it read, null-prototype and frozen, so a name an object inherits and a later write to the package's
 * table are never reached). It runs on Studio's server only, in process.
 *
 * The call is synchronous, with `this` undefined, and hands frozen copies: a plain record argument (a selector) as a
 * frozen shallow copy, a list argument (a statistics read's rows, or a catalog read's rows a row mapper is handed with
 * its kind) as a frozen list of frozen shallow copies of its plain
 * records, a map argument (a capture's rows by kind) as a new map of such lists, and anything else (a text, a number,
 * Studio's literal writer or its test data value writer) as it is. So a function that writes into what it was handed fails or writes into its own
 * copy, and the run's own values are left as they were. A map's copy is not frozen, so a write into it succeeds in the
 * function's own copy; the answer's bound is read from Studio's own arguments, which that write never reaches.
 *
 * The answer is held to its slot's form and bound by the SDK's `checkFunctionAnswer`, after a Proxy answer is refused
 * before anything reads it, and the value answered is the check's: a statistics read's estimates, a catalog
 * capture's tables and a row mapper's catalog rows are Studio's own copy. Every slot's call runs through one private step, `invokePackageFunction`, so
 * the call, the answer's check and the failure log are written once.
 *
 * A catalog capture's builder is called through `callCaptureBuilder`, which hands it a resolver of its own that answers
 * the run's resolver's answer only until the builder returns or throws and throws a `TypeError` from then on, and
 * refuses as `wrong-form` an answer holding a table whose kind that resolver did not answer during the call: a builder
 * keeps neither argument past its return, and names no kind the connection does not declare.
 * A promise is refused as `thenable`; a native one is first given a rejection handler that does nothing, so a rejected
 * answer never becomes an unhandled rejection of the process, which nothing here awaits.
 *
 * A function that throws a value whose own data property `reasonCode` is one of the composed SQL reason codes
 * (`AGENT_COMPOSED_SQL_DENY_CODES`) is answered with Studio's `AgentComposedSqlError` of that code, in Studio's words:
 * the package's refusal of a request, which the agent maps as it maps a bundled composer's. The value is read by its
 * descriptor, never by its class, since the package bundles its own copy of the SDK. Any other throw, and any refused
 * answer, is a `PackageFunctionError` naming the engine and the slot in Studio's words, logged once by engine, slot and
 * kind. The thrown value is never the error's cause or text and is not logged: no connection is at hand here to scrub
 * its words by (a function's text can echo a selector or a row it was handed), so it reaches no position a bundled
 * composer's text does not. A
 * `PackageFunctionError` is not a database error and a model cannot repair it: it ends the call that asked.
 *
 * A statement language's request reader is called through `readPackageRequest`, never `callPackageFunction`: its
 * failure ends no call but refuses the request. It is handed the request text alone, and answers an admitted request's
 * repair identity or the code of a refusal its language declares (`readerRefusals.answered`), answered with that
 * refusal's declared code and sentence; any failure, a throw of any value or an answer the check refuses or whose code
 * the language does not declare, is answered with the language's generic refusal (`readerRefusals.failed`) and logged
 * once by engine, slot and kind, nothing the package wrote among them. Every word the model reads is the language's
 * data, under the digest its engine's grant reviewed, so the reader is read only for an engine whose grant names its
 * language.
 *
 * A connection string's seed check is called through `checkPackageSeed`, never `callPackageFunction`: its failure ends
 * no call but refuses the seed entry it was handed (src/lib/seed/types.ts). It is handed what the seed load reads of
 * one entry (`SeedCheckEntry`, a deep-frozen copy), and answers its refusals, each of a field the engine's seed entry may
 * write; any failure, a throw of any value, an answer the check refuses or a refusal of any other field, is answered
 * as failed and logged once by engine, slot and kind, nothing the package wrote among them.
 *
 * A command redaction reader is called through `readPackageKeptStatement`, never `callPackageFunction`: its failure
 * ends no call but keeps nothing of the statement the query event log records. It is handed the statement's text alone,
 * and answers the text the log keeps (the SDK's `kept-statement` form, 1 to `KEPT_STATEMENT_MAX_BYTES` UTF-8 bytes); any
 * failure, a throw of any value, a composed SQL reason code among them, or an answer the check refuses, is answered as
 * failed and logged once by engine, slot and kind, nothing the package wrote or the statement held among them. It is
 * called only for an engine whose grant states a command redaction by the name its manifest states at the slot, a grant
 * a register row keyed by the package's name, version and digest gives under the grammar it reviewed, so the reader
 * called is the code that row reviewed.
 *
 * A statement language's confirmation reader is called through `readPackageConfirmation`, never `callPackageFunction`:
 * its failure ends no call but asks for a confirmation of the statement. It is handed the statement's text and, where
 * the caller supplies one, the sanitized connection context (`ConfirmationConnection`), and
 * answers a reading of the SDK's `confirmation-reading` form: the operations the statement runs, each one its language
 * declares, unreadable, or a refusal's sentence. Any failure, a throw of any value, a composed SQL reason code among
 * them, an answer the check refuses or an operation its language does not declare, reads as unreadable, so the gate
 * asks, logged once by engine, slot and kind, nothing the package wrote or the statement held among them; no failure is
 * read as a run or as a refusal. It is called only for an engine whose register row, keyed by the package's name,
 * version and digest, reviewed the statement language data that names the reader (`EngineGrants.reviewedLanguage`), so
 * the reader called is the code that row reviewed and is trusted as the package's provider code is: a reviewed reader
 * that names no operation for a statement that destroys data runs it with no prompt, as a reviewed `names-no-operation`
 * language that decides alone does, and only the grant of `decidesAlone` lets its reading stand without the SQL reading
 * in front of it. It runs on Studio's server only, through the engine record's statement language row
 * (src/lib/db/statement-language-row.ts), which hands it a text only within its bound; the browser never runs it.
 *
 * A connection import's reader is called through `readPackageConnectionImport`, never `callPackageFunction`: its
 * failure ends no call but answers that the pasted text could not be read. It is handed the pasted text alone, and
 * answers the entries of the SDK's `connection-import` form, each filling only fields and a TLS mode its engine's
 * connection dialog takes. Any failure, a throw of any value, a composed SQL reason code among them, an answer the
 * check refuses or an entry filling anything else, answers failed, logged once by engine, slot and kind, nothing the
 * package wrote or the text held among them. No register grant gates it: it is the package's provider code, admitted
 * under the operator's lock as its `open` is, which is handed the chosen entry's credential anyway. It runs on Studio's
 * server only, for the authenticated route the connection dialog posts the text to
 * (src/app/api/connections/import/route.ts), which hands it a text of at most `CONNECTION_IMPORT_TEXT_MAX_BYTES` UTF-8
 * bytes; the browser never runs it.
 *
 * A connection string's paste reader is called through `readPackagePaste`, never `callPackageFunction`: its failure
 * ends no call but answers that the pasted text could not be read. It is handed the pasted text alone, trimmed with its
 * scheme lower-cased, and answers a reading of the SDK's `paste-reading` form: unclaimed, the fields it read with its
 * notices and cautions, each field one its engine's connection takes and a TLS mode one it lists, or a refusal. Any
 * failure, a throw of any value, a composed SQL reason code among them, an answer the check refuses or a field of any
 * other name, answers failed, logged once by engine, slot and kind, nothing the package wrote or the text held among
 * them. No register grant gates it, as none gates a connection import's reader: it is the package's provider code,
 * admitted under the operator's lock as its `open` is, which is handed the same credential on Test Connection and
 * Save. It runs on Studio's server, for the authenticated route the connection dialog posts a claimed text to
 * (src/app/api/connections/paste/route.ts), and in the VS Code extension's backend child, each through
 * `readServedPaste` (src/lib/api/connection-paste.ts), which hands it a text of at most
 * `CONNECTION_PASTE_TEXT_MAX_BYTES` UTF-8 bytes that one of the engine's declared claims claims; the browser never runs
 * it.
 *
 * A statement language's recommendation card check is called through `readPackageCardCheck`, never
 * `callPackageFunction`: its failure ends no call but refuses the card with the card's generic refusal. It is handed
 * the card's values alone, Studio's deep-frozen copy of the fields the card states (`agentCardArguments`), and answers
 * accepted or refusals by codes its card declares (`checkRefusals.answered`), each at a leaf path the card states or at
 * none, answered with each code's declared sentence; any failure, a throw of any value, an answer the check refuses, or
 * a refusal by any other code or at any other path, is answered with the card's generic refusal
 * (`checkRefusals.failed`) and logged once by engine, slot and kind, nothing the package wrote among them. Every word
 * the model reads is the language's data, under the digest its engine's grant reviewed, so the check is read only for
 * an engine whose grant names its language. Agent mode's recommend_change calls it for a declared card, after the call's
 * evidence is verified against the run (src/lib/agent/languages/declared-card.ts).
 *
 * A container discovery's function is called through `readPackageDiscoveredConnection`, never `callPackageFunction`:
 * its failure ends no call but skips the service it was handed. It is handed one container recognised as one of its
 * engine's variants, with only the env keys its discovery declares, and answers the connection's fields, a missing key
 * or that the container is none of its engine's; any failure, a throw of any value, an answer the check refuses, a
 * field its engine's connection does not take or a missing key it does not declare, answers failed, logged once by
 * engine, slot and kind, nothing the package wrote or was handed among them. No register grant gates it: it is the
 * package's provider code, admitted under the operator's lock as its `open` is, which is handed the same credential
 * when the connection opens. It runs on Studio's server only, for CapRover service discovery
 * (src/lib/seed/discovery-fingerprint.ts).
 *
 * A statement language's inventory check is called through `readPackageInventoryCheck`, never `callPackageFunction`:
 * its failure ends no call but answers failed, and its caller refuses the request it was checking in Studio's own
 * sentence, or leaves the plan draft unchecked. It is handed the request's or the draft's text and Studio's deep-frozen
 * copy of the run's addressable inventory (`InventoryCheckInventory`), and answers the names the text reads that the
 * inventory does not list and the problem it can decide from the inventory, held to the slot's form; any failure, a
 * throw of any value, a composed SQL reason code among them, or an answer the check refuses, answers failed, logged
 * once by engine, slot and kind, nothing the package wrote, the text or the inventory held among them. Its problem is
 * the package's text, which its caller fences as the provider's. It is read only for an engine whose grant names its
 * language, as the request reader is: agent mode's run_read_query and plan drafts call it
 * (src/lib/agent/languages/declared-inventory-check.ts).
 *
 * A resource discovery's function is called through `readPackageResourceConnection`, never `callPackageFunction`:
 * its failure ends no call but skips the row it was handed. It is handed one row of a resource the cluster's discovery
 * export listed under one of its engine's kinds, with only that kind's declared fields and kept Secret keys, and
 * answers the connection's fields with an optional port and pod, a missing key, or one of its engine's declared
 * refusals; any failure, a throw of any value, an answer the check refuses, a field its engine's connection does not
 * take, a missing key its kind does not keep or a refusal its engine does not declare, answers failed, logged once by
 * engine, slot and kind, nothing the package wrote or was handed among them. No register grant gates it, as none gates
 * the container discovery's function: it is the package's provider code, handed the credential its `open` is handed
 * when the connection opens. It runs on Studio's server only.
 *
 * A plan's statement function (`editor.plan.statement`) is a slot `callPackageFunction` binds: it is handed the explain
 * format, the statement a person asked the plan of, the mode, and the engine record's statement grammar, a frozen copy
 * of a grammar frozen through every list it holds (the SDK's `grammarFromFacts`), so a function that writes into a
 * list the confirmation gate reads fails there. Its answer, a statement or a decline, is held to the SDK's
 * `plan-statement` form against the statement and the grammar Studio handed: a built statement is one statement that
 * leads with `EXPLAIN` and adds at most `PLAN_STATEMENT_SLACK_BYTES` UTF-8 bytes. A throw or a refused answer is a
 * `PackageFunctionError`, logged once, and the request that asked ends with nothing sent to the engine.
 *
 * A plan's renderer is called through `readPackagePlan`, never `callPackageFunction`: its failure ends no call but
 * answers no plan, so the response carries the rows and no drawn plan. It is handed the explain format and the rows
 * the plan request answered, frozen, and answers the plan held to the SDK's `plan` form and bounds, Studio's own frozen
 * copy; any failure, a throw of any value, a composed SQL reason code among them, or an answer the check refuses,
 * answers null, logged once by engine, slot and kind, nothing the package wrote or the rows held among them.
 *
 * An agent overlay's plan summary is called through `readPackagePlanSummary`, never `callPackageFunction`: its failure
 * ends no call but answers the access unknown. It is handed the rows the
 * engine's estimating plan answered, frozen, and answers the summary held to the SDK's `plan-summary` form, Studio's
 * own frozen copy; any failure, a throw of any value, a composed SQL reason code among them, or an answer the check
 * refuses, answers `{ access: "unknown" }`, logged once by engine, slot and kind, nothing the package wrote or the rows
 * held among them. No register grant gates the three by itself: a plan statement is built only where the engine's
 * record offers a built plan, and a summary is read only under the grant of its statement language.
 *
 * A slot the engine states no name at, an engine no package serves, or a function admission did not copy is a host
 * defect, thrown as a `TypeError` before anything is called. A synchronous function that never returns blocks the
 * process, as any in-process package code can: Studio runs no worker and sets no timeout around a call.
 */
import { types } from "node:util";
import {
  AGENT_COMPOSED_SQL_DENY_CODES,
  type AgentCatalogKind,
  type AgentCatalogSelector,
  type AgentComposedSqlDenyCode,
  type AgentPlanSummary,
  AgentComposedSqlError,
  type CapturedTable,
  type CatalogRows,
  type ComposedKindResolver,
} from "@libredb/provider-sdk/agent";
import {
  type AgentCardValues,
  agentCardArguments,
  type AnsweredFunctionSlot,
  checkFunctionAnswer,
  type ConfirmationConnection,
  type DeclaredCardCheck,
  declaredCardCheck,
  type ConfirmationReading,
  type ConnectionImportEntry,
  type DialectRequestColumn,
  type DialectRequestScope,
  type DialectRowActionScope,
  type DiscoveredConnection,
  type DiscoveredContainer,
  type DiscoveredResource,
  type FunctionAnswer,
  type FunctionAnswerRefusal,
  type InventoryCheckAnswer,
  type InventoryCheckInventory,
  type PasteReading,
  type ResourceConnection,
  readFunctionSlots,
  type SeedCheckEntry,
  type SeedRefusal,
  type TestDataRequestScope,
  type TestDataValueWriter,
} from "@libredb/provider-sdk/calls";
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import type { AgentRequestRefusal, EngineDiscovery } from "@libredb/provider-sdk/manifest";
import type { Plan, PlanMode } from "@libredb/provider-sdk/plan";
import type { MigrationColumn, MigrationIndex, SqlGrammar } from "@libredb/provider-sdk/sql";
import { admitted } from "@/lib/db/admitted";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import type { BoundFunctionSlot } from "./bound-function-slots";

/** The arguments Studio hands the function at each slot it binds. */
export interface PackageFunctionArguments {
  readonly "/agent/overlay/dialect/catalogRead/compose/columns": readonly [
    selector: AgentCatalogSelector,
    quoteLiteral: (value: string) => string,
  ];
  readonly "/agent/overlay/dialect/catalogRead/compose/relations": PackageFunctionArguments["/agent/overlay/dialect/catalogRead/compose/columns"];
  readonly "/agent/overlay/dialect/catalogRead/compose/indexes": PackageFunctionArguments["/agent/overlay/dialect/catalogRead/compose/columns"];
  readonly "/agent/overlay/dialect/catalogRead/compose/statistics": PackageFunctionArguments["/agent/overlay/dialect/catalogRead/compose/columns"];
  readonly "/agent/overlay/dialect/catalogRead/declaredSchema": readonly [schema: string];
  readonly "/agent/overlay/dialect/catalogRead/retry/matches": readonly [message: string];
  readonly "/agent/overlay/dialect/catalogRead/retry/rewrite": readonly [sql: string];
  readonly "/agent/overlay/dialect/catalogRead/mapRows": readonly [
    kind: AgentCatalogKind,
    rows: readonly Record<string, unknown>[],
  ];
  readonly "/agent/overlay/dialect/profileComposition/shapeTests/email": readonly [
    quotedColumn: string,
    likePattern: string,
  ];
  readonly "/agent/overlay/dialect/profileComposition/shapeTests/digitRun": readonly [
    quotedColumn: string,
    runLength: number,
  ];
  readonly "/agent/overlay/dialect/statistics/build": readonly [rows: readonly Record<string, unknown>[]];
  readonly "/agent/overlay/dialect/catalogCapture/build": readonly [rows: CatalogRows, kindOf: ComposedKindResolver];
  readonly "/agent/overlay/dialect/columnValues/compose": readonly [most: number];
  readonly "/agent/overlay/dialect/columnValues/build": readonly [
    rows: readonly Record<string, unknown>[],
    most: number,
  ];
  readonly "/statementLanguageData/agent/request/reader": readonly [text: string];
  readonly "/editor/dialect/requestFunctions/table": readonly [
    path: readonly string[],
    columns: readonly DialectRequestColumn[],
    scope: DialectRequestScope,
  ];
  readonly "/editor/dialect/requestFunctions/select": PackageFunctionArguments["/editor/dialect/requestFunctions/table"];
  readonly "/connection/connectionString/seedCheck": readonly [entry: SeedCheckEntry];
  readonly "/sqlText/redaction/reader": readonly [text: string];
  readonly "/statementLanguageData/confirmation/function":
    readonly [text: string] | readonly [text: string, connection: ConfirmationConnection];
  readonly "/connection/import/importer": readonly [text: string];
  readonly "/editor/dialect/requestFunctions/rowAction": readonly [
    path: readonly string[],
    actionId: string,
    scope: DialectRowActionScope,
  ];
  readonly "/statementLanguageData/agent/card/check": readonly [values: AgentCardValues];
  readonly "/connection/connectionString/paste/reader": readonly [text: string];
  readonly "/editor/dialect/requestFunctions/count": PackageFunctionArguments["/editor/dialect/requestFunctions/table"];
  readonly "/sqlStatements/requestFunctions/table": PackageFunctionArguments["/editor/dialect/requestFunctions/table"];
  readonly "/sqlStatements/requestFunctions/select": PackageFunctionArguments["/editor/dialect/requestFunctions/table"];
  readonly "/sqlWriting/export/typedLiteral": readonly [
    value: unknown,
    declared: string | null,
    scalar: (value: unknown) => string,
  ];
  readonly "/sqlWriting/export/declareFromSample": readonly [declared: string, sample: unknown];
  readonly "/sqlWriting/inlineEdit/boundEdit": readonly [
    text: string,
    declared: string | null,
    bind: (value: string) => string,
  ];
  readonly "/migrationDdl/columnDef": readonly [column: MigrationColumn, quotedName: string];
  readonly "/migrationDdl/dropIndex": readonly [index: MigrationIndex, table: string];
  readonly "/migrationDdl/dropForeignKey": readonly [constraint: string, table: string];
  readonly "/migrationDdl/addColumn": readonly [definition: string, table: string];
  readonly "/migrationDdl/dropColumn": readonly [column: MigrationColumn, quotedName: string, table: string];
  readonly "/migrationDdl/modifyColumn": PackageFunctionArguments["/migrationDdl/dropColumn"];
  readonly "/sqlWriting/export/createTableKey/clause": readonly [quotedColumns: readonly string[]];
  readonly "/discovery/connection": readonly [container: DiscoveredContainer];
  readonly "/statementLanguageData/agent/request/inventoryCheck": readonly [
    text: string,
    inventory: InventoryCheckInventory,
  ];
  readonly "/resourceDiscovery/connection": readonly [resource: DiscoveredResource];
  readonly "/editor/plan/statement": readonly [format: string, statement: string, mode: PlanMode, grammar: SqlGrammar];
  readonly "/editor/plan/render": readonly [format: string, rows: readonly Readonly<Record<string, unknown>>[]];
  readonly "/agent/overlay/dialect/planReading/summarise": readonly [
    rows: readonly Readonly<Record<string, unknown>>[],
  ];
  readonly "/editor/dialect/requestFunctions/insert": readonly [
    path: readonly string[],
    columns: readonly DialectRequestColumn[],
    scope: TestDataRequestScope,
    value: TestDataValueWriter,
  ];
}

/** The slot of a statement language's request reader, read through `readPackageRequest` alone. */
const READER_SLOT = "/statementLanguageData/agent/request/reader";

/** The slot of a connection string's seed check, read through `checkPackageSeed` alone. */
const SEED_CHECK_SLOT = "/connection/connectionString/seedCheck";

/** The slot of a command redaction reader, read through `readPackageKeptStatement` alone. */
const REDACTION_SLOT = "/sqlText/redaction/reader";

/** The slot of a statement language's confirmation reader, read through `readPackageConfirmation` alone. */
const CONFIRMATION_SLOT = "/statementLanguageData/confirmation/function";

/** The slot of a connection import's reader, read through `readPackageConnectionImport` alone. */
const IMPORT_SLOT = "/connection/import/importer";

/** The slot of a recommendation card's check, read through `readPackageCardCheck` alone. */
const CARD_CHECK_SLOT = "/statementLanguageData/agent/card/check";

/** The slot of a connection string's paste reader, read through `readPackagePaste` alone. */
const PASTE_SLOT = "/connection/connectionString/paste/reader";

/** The slot of a container discovery's function, read through `readPackageDiscoveredConnection` alone. */
const DISCOVERY_SLOT = "/discovery/connection";

/** The slot of a statement language's inventory check, read through `readPackageInventoryCheck` alone. */
const INVENTORY_CHECK_SLOT = "/statementLanguageData/agent/request/inventoryCheck";

/** The slot of a resource discovery's function, read through `readPackageResourceConnection` alone. */
const RESOURCE_DISCOVERY_SLOT = "/resourceDiscovery/connection";

/** The slot of a plan's renderer, read through `readPackagePlan` alone. */
const PLAN_RENDER_SLOT = "/editor/plan/render";

/** The slot of an agent overlay's plan summary, read through `readPackagePlanSummary` alone. */
const PLAN_SUMMARY_SLOT = "/agent/overlay/dialect/planReading/summarise";

/**
 * A slot `callPackageFunction` binds: every bound slot but the request reader's, the seed check's, the command
 * redaction reader's, the confirmation reader's, the connection import reader's, the card check's, the paste reader's,
 * the container discovery's, the inventory check's, the resource discovery's, the plan renderer's and the plan
 * summary's.
 */
export type ComposingFunctionSlot = Exclude<
  AnsweredFunctionSlot,
  | typeof READER_SLOT
  | typeof SEED_CHECK_SLOT
  | typeof REDACTION_SLOT
  | typeof CONFIRMATION_SLOT
  | typeof IMPORT_SLOT
  | typeof CARD_CHECK_SLOT
  | typeof PASTE_SLOT
  | typeof DISCOVERY_SLOT
  | typeof INVENTORY_CHECK_SLOT
  | typeof RESOURCE_DISCOVERY_SLOT
  | typeof PLAN_RENDER_SLOT
  | typeof PLAN_SUMMARY_SLOT
>;

/** How a package's function failed: it threw, or its answer was refused. */
export type PackageFunctionFailure = "threw" | FunctionAnswerRefusal;

/**
 * How a request reading failed: as a function fails, or, read by Studio past the answer's form, a refusal by a code its
 * language does not declare.
 */
export type PackageReadingFailure = PackageFunctionFailure | "undeclared-refusal";

/**
 * How a seed check failed: as a function fails, or, read by Studio past the answer's form, a refusal of a field the
 * engine's seed entry may not write.
 */
export type PackageSeedFailure = PackageFunctionFailure | "undeclared-field";

/**
 * How a confirmation reading failed: as a function fails, or, read by Studio past the answer's form, an operation its
 * language does not declare.
 */
export type PackageConfirmationFailure = PackageFunctionFailure | "undeclared-operation";

/**
 * How a connection import's or a paste reader's reading failed: as a function fails, or, read by Studio past the
 * answer's form, an entry or a reading filling a field or a TLS mode its engine's connection dialog does not take.
 */
export type PackageImportFailure = PackageFunctionFailure | "undeclared-field";

/**
 * How a recommendation card check failed: as a function fails, or, read by Studio past the answer's form, a refusal by
 * a code its card does not declare or at a path that is no leaf its card states.
 */
export type PackageCardCheckFailure = PackageFunctionFailure | "undeclared-refusal" | "undeclared-field";

/**
 * How a container discovery's function failed: as a function fails, or, read by Studio past the answer's form, a field
 * its engine's connection does not take, or a missing key its engine's discovery does not declare.
 */
export type PackageDiscoveryFailure = PackageFunctionFailure | "undeclared-field" | "undeclared-key";

/**
 * How a resource discovery's function failed: as a container discovery's function fails, or, read by Studio past the
 * answer's form, a refusal by an id its engine does not declare.
 */
export type PackageResourceFailure = PackageDiscoveryFailure | "undeclared-refusal";

/** The line an agent overlay function's failure is logged under. */
const AGENT_FAILURE_LINE = "[agent] A provider package's function failed, so Studio composed nothing from it.";

/** The line a request reader's failure is logged under. */
const READER_FAILURE_LINE =
  "[agent] A provider package's request reader failed, so Studio refused the request with its language's generic refusal.";

/** The line a dialect request function's failure is logged under. */
const EDITOR_FAILURE_LINE =
  "[editor] A provider package's request function failed, so Studio wrote no request from it.";

/** The line an SQL writing or migration DDL function's failure is logged under. */
const SQL_WRITING_FAILURE_LINE =
  "[sql-writing] A provider package's SQL writing function failed, so Studio wrote no SQL from it.";

/** The line a seed check's failure is logged under. */
const SEED_FAILURE_LINE = "[seed] A provider package's seed check failed, so Studio did not load the connection.";

/** The line a command redaction reader's failure is logged under. */
const REDACTION_FAILURE_LINE =
  "[query-events] A provider package's command redaction reader failed, so the query event log kept nothing of the statement.";

/** The line a confirmation reader's failure is logged under. */
const CONFIRMATION_FAILURE_LINE =
  "[confirmation] A provider package's confirmation reader failed, so Studio asks for a confirmation of the statement.";

/** The line a connection import reader's failure is logged under. */
const IMPORT_FAILURE_LINE =
  "[connection-import] A provider package's connection importer failed, so Studio answered that the text could not be read.";

/** The line a paste reader's failure is logged under. */
const PASTE_FAILURE_LINE =
  "[connection-paste] A provider package's paste reader failed, so Studio answered that the text could not be read.";

/** The line a recommendation card check's failure is logged under. */
const CARD_CHECK_FAILURE_LINE =
  "[agent] A provider package's recommendation card check failed, so Studio refused the card with its language's generic refusal.";

/** The line a container discovery function's failure is logged under. */
const DISCOVERY_FAILURE_LINE =
  "[discovery] A provider package's discovery function failed, so Studio skipped the service.";

/** The line a resource discovery function's failure is logged under. */
const RESOURCE_DISCOVERY_FAILURE_LINE =
  "[discovery] A provider package's resource discovery function failed, so Studio skipped the resource.";

/** The line a plan statement function's failure is logged under. */
const PLAN_STATEMENT_FAILURE_LINE =
  "[explain] A provider package's plan statement function failed, so Studio sent nothing to the engine.";

/** The line a plan renderer's failure is logged under. */
const PLAN_RENDER_FAILURE_LINE =
  "[explain] A provider package's plan renderer failed, so Studio answered the rows and no plan.";

/** The line a plan summary's failure is logged under. */
const PLAN_SUMMARY_FAILURE_LINE =
  "[agent] A provider package's plan summary failed, so Studio read the plan's access as unknown.";

/** The line an inventory check's failure is logged under. */
const INVENTORY_CHECK_FAILURE_LINE =
  "[agent] A provider package's inventory check failed, so Studio refused the request it was checking, or left the plan draft unchecked.";

/** What each bound slot is for, in Studio's words. */
const SLOT_WORDS: Readonly<Record<AnsweredFunctionSlot, string>> = Object.freeze({
  "/agent/overlay/dialect/catalogRead/compose/columns": "its catalog read of columns",
  "/agent/overlay/dialect/catalogRead/compose/relations": "its catalog read of relations",
  "/agent/overlay/dialect/catalogRead/compose/indexes": "its catalog read of indexes",
  "/agent/overlay/dialect/catalogRead/compose/statistics": "its catalog read of statistics",
  "/agent/overlay/dialect/catalogRead/declaredSchema": "its schema fold",
  "/agent/overlay/dialect/catalogRead/retry/matches": "its catalog read retry's match",
  "/agent/overlay/dialect/catalogRead/retry/rewrite": "its catalog read retry's rewrite",
  "/agent/overlay/dialect/catalogRead/mapRows": "its catalog row mapper",
  "/agent/overlay/dialect/profileComposition/shapeTests/email": "its email shape test",
  "/agent/overlay/dialect/profileComposition/shapeTests/digitRun": "its digit run shape test",
  "/agent/overlay/dialect/statistics/build": "its statistics builder",
  "/agent/overlay/dialect/catalogCapture/build": "its catalog capture",
  "/agent/overlay/dialect/columnValues/compose": "its read of column values",
  "/agent/overlay/dialect/columnValues/build": "its builder of column values",
  "/statementLanguageData/agent/request/reader": "its request reader",
  "/editor/dialect/requestFunctions/table": "its tree click request",
  "/editor/dialect/requestFunctions/select": "its Generate Query request",
  "/connection/connectionString/seedCheck": "its seed check",
  "/sqlText/redaction/reader": "its command redaction reader",
  "/statementLanguageData/confirmation/function": "its confirmation reader",
  "/connection/import/importer": "its connection importer",
  "/editor/dialect/requestFunctions/rowAction": "its row action request",
  "/statementLanguageData/agent/card/check": "its recommendation card check",
  "/connection/connectionString/paste/reader": "its paste reader",
  "/editor/dialect/requestFunctions/count": "its Generate Count Query request",
  "/sqlStatements/requestFunctions/table": "its SQL tree click request",
  "/sqlStatements/requestFunctions/select": "its SQL Generate Query request",
  "/sqlWriting/export/typedLiteral": "its result export's typed literal",
  "/sqlWriting/export/declareFromSample": "its result export's type read from a sample",
  "/sqlWriting/inlineEdit/boundEdit": "its inline edit's bound edit",
  "/migrationDdl/columnDef": "its migration's column definition",
  "/migrationDdl/dropIndex": "its migration's index drop",
  "/migrationDdl/dropForeignKey": "its migration's foreign key drop",
  "/migrationDdl/addColumn": "its migration's added column",
  "/migrationDdl/dropColumn": "its migration's dropped column",
  "/migrationDdl/modifyColumn": "its migration's changed column",
  "/sqlWriting/export/createTableKey/clause": "its result export's CREATE TABLE key clause",
  "/discovery/connection": "its container discovery's connection",
  "/statementLanguageData/agent/request/inventoryCheck": "its inventory check",
  "/resourceDiscovery/connection": "its resource discovery's connection",
  "/editor/plan/statement": "its plan statement",
  "/editor/plan/render": "its plan renderer",
  "/agent/overlay/dialect/planReading/summarise": "its plan reading's summary",
  "/editor/dialect/requestFunctions/insert": "its Generate Test Data request",
});

/** How a function failed, in Studio's words. */
const FAILURE_WORDS: Readonly<Record<PackageFunctionFailure, string>> = Object.freeze({
  threw: "threw",
  thenable: "answered a promise where it answers at once",
  "wrong-form": "answered a value of another form than its slot's",
  empty: "answered an empty text",
  "over-bound": "answered past its slot's bound",
  "control-character": "answered a text holding a control character other than a line feed",
  "format-character": "answered a text holding a format character or a line or paragraph separator",
});

/**
 * The line a failure is logged under, by slot: an editor's request functions are not the agent's, so they are logged
 * under their own prefix, as are the SQL writing and migration DDL functions of a package's own, every slot of the agent overlay under the agent's, the request reader under the agent's
 * with the refusal Studio answered in its place, the seed check under the seed load's, the command redaction reader
 * under the query event log's, the confirmation reader under the confirmation gate's, the connection import's reader
 * under the connection import's, the recommendation card check under the agent's with the refusal Studio answered
 * in its place, the paste reader under the connection paste's, the container discovery's and the resource discovery's
 * functions under discovery's, the inventory check under the agent's with what Studio did in its place, a plan's
 * statement function and renderer under the explain path's, and the plan summary under the agent's.
 */
const FAILURE_LINES: Readonly<Record<AnsweredFunctionSlot, string>> = Object.freeze({
  "/agent/overlay/dialect/catalogRead/compose/columns": AGENT_FAILURE_LINE,
  "/agent/overlay/dialect/catalogRead/compose/relations": AGENT_FAILURE_LINE,
  "/agent/overlay/dialect/catalogRead/compose/indexes": AGENT_FAILURE_LINE,
  "/agent/overlay/dialect/catalogRead/compose/statistics": AGENT_FAILURE_LINE,
  "/agent/overlay/dialect/catalogRead/declaredSchema": AGENT_FAILURE_LINE,
  "/agent/overlay/dialect/catalogRead/retry/matches": AGENT_FAILURE_LINE,
  "/agent/overlay/dialect/catalogRead/retry/rewrite": AGENT_FAILURE_LINE,
  "/agent/overlay/dialect/catalogRead/mapRows": AGENT_FAILURE_LINE,
  "/agent/overlay/dialect/profileComposition/shapeTests/email": AGENT_FAILURE_LINE,
  "/agent/overlay/dialect/profileComposition/shapeTests/digitRun": AGENT_FAILURE_LINE,
  "/agent/overlay/dialect/statistics/build": AGENT_FAILURE_LINE,
  "/agent/overlay/dialect/catalogCapture/build": AGENT_FAILURE_LINE,
  "/agent/overlay/dialect/columnValues/compose": AGENT_FAILURE_LINE,
  "/agent/overlay/dialect/columnValues/build": AGENT_FAILURE_LINE,
  "/statementLanguageData/agent/request/reader": READER_FAILURE_LINE,
  "/editor/dialect/requestFunctions/table": EDITOR_FAILURE_LINE,
  "/editor/dialect/requestFunctions/select": EDITOR_FAILURE_LINE,
  "/connection/connectionString/seedCheck": SEED_FAILURE_LINE,
  "/sqlText/redaction/reader": REDACTION_FAILURE_LINE,
  "/statementLanguageData/confirmation/function": CONFIRMATION_FAILURE_LINE,
  "/connection/import/importer": IMPORT_FAILURE_LINE,
  "/editor/dialect/requestFunctions/rowAction": EDITOR_FAILURE_LINE,
  "/statementLanguageData/agent/card/check": CARD_CHECK_FAILURE_LINE,
  "/connection/connectionString/paste/reader": PASTE_FAILURE_LINE,
  "/editor/dialect/requestFunctions/count": EDITOR_FAILURE_LINE,
  "/sqlStatements/requestFunctions/table": EDITOR_FAILURE_LINE,
  "/sqlStatements/requestFunctions/select": EDITOR_FAILURE_LINE,
  "/sqlWriting/export/typedLiteral": SQL_WRITING_FAILURE_LINE,
  "/sqlWriting/export/declareFromSample": SQL_WRITING_FAILURE_LINE,
  "/sqlWriting/inlineEdit/boundEdit": SQL_WRITING_FAILURE_LINE,
  "/migrationDdl/columnDef": SQL_WRITING_FAILURE_LINE,
  "/migrationDdl/dropIndex": SQL_WRITING_FAILURE_LINE,
  "/migrationDdl/dropForeignKey": SQL_WRITING_FAILURE_LINE,
  "/migrationDdl/addColumn": SQL_WRITING_FAILURE_LINE,
  "/migrationDdl/dropColumn": SQL_WRITING_FAILURE_LINE,
  "/migrationDdl/modifyColumn": SQL_WRITING_FAILURE_LINE,
  "/sqlWriting/export/createTableKey/clause": SQL_WRITING_FAILURE_LINE,
  "/discovery/connection": DISCOVERY_FAILURE_LINE,
  "/statementLanguageData/agent/request/inventoryCheck": INVENTORY_CHECK_FAILURE_LINE,
  "/resourceDiscovery/connection": RESOURCE_DISCOVERY_FAILURE_LINE,
  "/editor/plan/statement": PLAN_STATEMENT_FAILURE_LINE,
  "/editor/plan/render": PLAN_RENDER_FAILURE_LINE,
  "/agent/overlay/dialect/planReading/summarise": PLAN_SUMMARY_FAILURE_LINE,
  "/editor/dialect/requestFunctions/insert": EDITOR_FAILURE_LINE,
});

/** A composed SQL refusal a package's function raised, in Studio's words. */
const REFUSAL_WORDS: Readonly<Record<AgentComposedSqlDenyCode, string>> = Object.freeze({
  UNSUPPORTED_DIALECT: "composes no statement for this request",
  INVALID_SELECTOR: "refused the selector as a name it cannot quote",
  SELECTOR_UNSUPPORTED_BY_DIALECT: "refused a selector that has no meaning on this engine",
  INVALID_STATEMENT: "found nothing to compose",
});

/** A package's function at a slot Studio binds failed; Studio composed nothing from it. */
export class PackageFunctionError extends Error {
  constructor(
    readonly engine: string,
    readonly slot: ComposingFunctionSlot,
    readonly kind: PackageFunctionFailure,
  ) {
    super(
      `The function the provider package engine "${engine}" names for ${SLOT_WORDS[slot]} ${FAILURE_WORDS[kind]}, so Studio composed nothing from it.`,
    );
    this.name = "PackageFunctionError";
  }
}

/** Whether `value` is a plain record: an object, no Proxy, whose prototype is `Object.prototype` or none. */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || types.isProxy(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * `value` as a function is handed it: a plain record or a list of them as frozen copies, a map as a new map of such
 * copies of its values, anything else as it is.
 */
function handedCopy(value: unknown): unknown {
  if (Array.isArray(value)) {
    return Object.freeze(value.map((item: unknown) => (isPlainRecord(item) ? Object.freeze({ ...item }) : item)));
  }
  if (types.isMap(value)) {
    return new Map([...value].map(([key, item]: [unknown, unknown]) => [key, handedCopy(item)]));
  }
  return isPlainRecord(value) ? Object.freeze({ ...value }) : value;
}

/** The composed SQL reason code a thrown value carries as its own data property, or undefined. */
function thrownReasonCode(thrown: unknown): AgentComposedSqlDenyCode | undefined {
  if (typeof thrown !== "object" || thrown === null || types.isProxy(thrown)) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(thrown, "reasonCode");
  const code: unknown = descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
  const codes: readonly unknown[] = AGENT_COMPOSED_SQL_DENY_CODES;
  return codes.includes(code) ? (code as AgentComposedSqlDenyCode) : undefined;
}

/**
 * Logs the failure of the function at `slot` of `engine` once, by engine, slot and kind and nothing it wrote: the one
 * log line of every failed package function.
 */
function logFailure(
  engine: string,
  slot: AnsweredFunctionSlot,
  kind:
    | PackageReadingFailure
    | PackageSeedFailure
    | PackageConfirmationFailure
    | PackageImportFailure
    | PackageCardCheckFailure
    | PackageResourceFailure,
): void {
  const named = { engine, slot, kind };
  logger.error(FAILURE_LINES[slot], named);
}

/** The failure of the function at `slot` of `engine`, logged once by engine, slot and kind and nothing it wrote. */
function failure(engine: string, slot: ComposingFunctionSlot, kind: PackageFunctionFailure): Error {
  logFailure(engine, slot, kind);
  return new PackageFunctionError(engine, slot, kind);
}

/**
 * Gives a native promise a rejection handler that does nothing, so its rejection is never an unhandled one; Studio
 * refuses the promise as an answer and never awaits it. A promise of another kind is left as it is, since attaching a
 * handler would run its own code. The promise `then` returns is marked with `void`: its handler returns, so it never
 * rejects.
 */
function settleIgnored(answer: unknown): void {
  if (!(answer instanceof Promise)) return;
  if (Object.getPrototypeOf(answer) !== Promise.prototype || Object.hasOwn(answer, "constructor")) return;
  void Reflect.apply(Promise.prototype.then, answer, [undefined, () => undefined]);
}

/** What one call of a package's function came to: its answer held to its slot's form, a throw, or a refused answer. */
type Invocation<Slot extends AnsweredFunctionSlot> =
  | { readonly kind: "read"; readonly answer: FunctionAnswer<Slot> }
  | { readonly kind: "threw"; readonly thrown: unknown }
  | { readonly kind: "refused"; readonly refusal: FunctionAnswerRefusal };

/**
 * Calls the function the package serving `engine` exports for `slot`, by the name its admitted manifest states there,
 * with frozen copies of `args`, and answers what the call came to, logging nothing: its answer held to the slot's form
 * and bound, what it threw, or why its answer is refused, a Proxy answer refused before anything reads it and a throw
 * inside the check read as a throw.
 *
 * @throws {TypeError} A host defect: the engine states no name at `slot`, a slot Studio binds (`BoundFunctionSlot`).
 * @throws {Error} A host defect, where admission copied no function under that name, which the SDK's definition check
 * refuses (`function-missing`).
 */
function invokePackageFunction<Slot extends BoundFunctionSlot>(
  engine: Pick<EngineRecord, "id" | "source" | "declaration">,
  slot: Slot,
  args: PackageFunctionArguments[Slot],
): Invocation<Slot> {
  const served = engine.source.package;
  const name = readFunctionSlots(engine.declaration).names.find((item) => item.slot === slot)?.name;
  if (name === undefined) {
    throw new TypeError(`callPackageFunction: the engine ${engine.id} states no function at ${slot}`);
  }
  const fn = admitted(
    served.record.functions[engine.id]?.[name],
    "function-missing",
    `The function ${name} the engine ${engine.id} states at ${slot}`,
  );
  const handed = Object.freeze(args.map((arg) => handedCopy(arg)));
  let answer: unknown;
  try {
    answer = Reflect.apply(fn, undefined, handed);
  } catch (thrown) {
    return { kind: "threw", thrown };
  }
  if (typeof answer === "object" && answer !== null && types.isProxy(answer)) {
    return { kind: "refused", refusal: "wrong-form" };
  }
  settleIgnored(answer);
  try {
    // The bound is read from Studio's own arguments, never from the copies handed: a function can write into a map.
    return checkFunctionAnswer(slot, answer, args);
  } catch (thrown) {
    // The check throws only where a Proxy inside the answer runs the package's own trap.
    return { kind: "threw", thrown };
  }
}

/**
 * Calls the function the package serving `engine` exports for `slot`, by the name its admitted manifest states there,
 * with frozen copies of `args`, and answers its answer held to the slot's form and bound.
 *
 * @throws {AgentComposedSqlError} Of the code a function threw as its own `reasonCode`, in Studio's words.
 * @throws {PackageFunctionError} For any other throw, and for an answer the check refuses.
 * @throws {TypeError} A host defect: the engine states no name at `slot`.
 * @throws {Error} A host defect, where admission copied no function under that name (`function-missing`).
 */
export function callPackageFunction<Slot extends ComposingFunctionSlot>(
  engine: EngineRecord,
  slot: Slot,
  args: PackageFunctionArguments[Slot],
): FunctionAnswer<Slot> {
  const invoked = invokePackageFunction(engine, slot, args);
  if (invoked.kind === "read") return invoked.answer;
  if (invoked.kind === "refused") throw failure(engine.id, slot, invoked.refusal);
  const code = thrownReasonCode(invoked.thrown);
  if (code === undefined) throw failure(engine.id, slot, "threw");
  throw new AgentComposedSqlError(`The engine "${engine.id}" ${REFUSAL_WORDS[code]} (${SLOT_WORDS[slot]}).`, code);
}

/** What Studio answers for one request a package's reader read: admitted with its identity, or a declared refusal. */
export type PackageRequestReading =
  | { readonly admitted: true; readonly identity: string }
  | { readonly admitted: false; readonly refusal: AgentRequestRefusal };

/**
 * Reads the request `text` of `engine`'s statement language with the reader its package exports, the function its
 * granted language's request form names (`statementLanguageData.agent.request.reader`), through the same entry as
 * `callPackageFunction`: the reader is called synchronously in Studio's process, with `this` undefined and the text as
 * its one argument, and its answer is held to the slot's form. An admitted reading answers the reader's identity; a
 * refusal whose code the language declares (`readerRefusals.answered`) answers that refusal, its declared code and
 * sentence; and every failure, a throw of any value, a composed SQL reason code among them, an answer the check
 * refuses, or a refusal by any other code, the generic one's included, answers the generic refusal
 * (`readerRefusals.failed`), logged once by engine, slot and kind and nothing the reader wrote.
 *
 * No worker runs it and no timeout bounds it: a reader that never returns blocks the process, as any in-process package
 * code can, and its cost is held at author time by the SDK's request reader check (`checkRequestReader` of
 * `@libredb/provider-sdk/testing`).
 *
 * @throws {TypeError} A host defect: its grant names no statement language its data states.
 * @throws {Error} A host defect, where its granted form states its reader without the reader's refusals, which the
 * manifest validator refuses (`request-reader-unpaired`), or, as `callPackageFunction`'s, where admission copied no
 * function by that name (`function-missing`). Its one caller asks only where the form names a reader.
 */
export function readPackageRequest(engine: EngineRecord, text: string): PackageRequestReading {
  const data = engine.statementLanguageData;
  if (data === null || data.agent === null || engine.grants.statementLanguage !== data.name) {
    throw new TypeError(`readPackageRequest: the engine ${engine.id} is granted no statement language it declares`);
  }
  const readerRefusals = admitted(
    data.agent.request.readerRefusals,
    "request-reader-unpaired",
    `The engine ${engine.id}'s request form`,
  );
  const invoked = invokePackageFunction(engine, READER_SLOT, [text]);
  let kind: PackageReadingFailure;
  if (invoked.kind === "read") {
    const reading = invoked.answer;
    if (reading.admitted) return { admitted: true, identity: reading.identity };
    const declared = readerRefusals.answered.find(({ code }) => code === reading.refusal);
    if (declared !== undefined) return { admitted: false, refusal: declared };
    kind = "undeclared-refusal";
  } else {
    kind = invoked.kind === "threw" ? "threw" : invoked.refusal;
  }
  logFailure(engine.id, READER_SLOT, kind);
  return { admitted: false, refusal: readerRefusals.failed };
}

/**
 * What Studio answers for one recommendation card a package's check read: accepted, or refused by declared refusals,
 * each the declared code and sentence and, where the check named one, the leaf path it refused at.
 */
export type PackageCardCheck = DeclaredCardCheck;

/**
 * Checks `values`, the values the model wrote for the fields of `engine`'s statement language's recommendation card as
 * the SDK's reader of a card's values read them (`readAgentCardValues`), with the check its package exports, the
 * function its granted language's card names (`statementLanguageData.agent.card.check`), through the same entry as
 * `callPackageFunction`: the check is called synchronously in Studio's process, with `this` undefined and one argument,
 * Studio's deep-frozen copy of the values (`agentCardArguments`), and its answer is held to the slot's form. An
 * accepted check is answered as it is; a refusal whose every code the card declares (`checkRefusals.answered`) and
 * whose every field is a leaf path the card states answers each declared refusal with that path (`declaredCardCheck`);
 * and every failure, a throw of any value, an answer the check refuses, or a refusal by any other code, the generic
 * one's included, or at any other path, answers the generic refusal (`checkRefusals.failed`), logged once by engine,
 * slot and kind and nothing the check wrote.
 *
 * No worker runs it and no timeout bounds it: a check that never returns blocks the process, as any in-process package
 * code can; it is handed at most sixteen leaves of at most 1,024 code units, and the SDK's card check
 * (`checkAgentCard` of `@libredb/provider-sdk/testing`) holds it at author time.
 *
 * @throws {TypeError} A host defect: its grant names no statement language its data
 * states, or that language states no recommendation card.
 * @throws {Error} A host defect, as `callPackageFunction`'s: admission copied no function by that name
 * (`function-missing`).
 */
export function readPackageCardCheck(engine: EngineRecord, values: AgentCardValues): PackageCardCheck {
  const data = engine.statementLanguageData;
  if (data === null || data.agent === null || engine.grants.statementLanguage !== data.name) {
    throw new TypeError(`readPackageCardCheck: the engine ${engine.id} is granted no statement language it declares`);
  }
  const { card } = data.agent;
  if (card === undefined) {
    throw new TypeError(
      `readPackageCardCheck: the engine ${engine.id}'s statement language states no recommendation card`,
    );
  }
  const invoked = invokePackageFunction(engine, CARD_CHECK_SLOT, agentCardArguments(values));
  let kind: PackageCardCheckFailure;
  if (invoked.kind === "read") {
    const declared = declaredCardCheck(card, invoked.answer);
    if (typeof declared !== "string") return declared;
    kind = declared;
  } else {
    kind = invoked.kind === "threw" ? "threw" : invoked.refusal;
  }
  logFailure(engine.id, CARD_CHECK_SLOT, kind);
  return Object.freeze({
    accepted: false,
    refusals: Object.freeze([Object.freeze({ refusal: card.checkRefusals.failed })]),
  });
}

/** What a seed check came to: the refusals it answered, none where it admits the entry, or its failure. */
export type PackageSeedCheck =
  { readonly kind: "read"; readonly refusals: readonly SeedRefusal[] } | { readonly kind: "failed" };

/**
 * Runs the seed check the package serving `engine` exports for its connection string
 * (`connection.connectionString.seedCheck`) on `entry`, through the same entry as `callPackageFunction`: the check is
 * called synchronously in Studio's process, with `this` undefined and `entry` as its one argument, and its answer is
 * held to the slot's form. Its refusals are answered, as Studio's frozen copy, where each names one of `members`, the
 * members the engine's seed entry may write, whether or not the entry writes it; every failure, a throw of any value,
 * an answer the check refuses, or a refusal of any other field, answers failed, logged once by engine, slot and kind
 * and nothing the check wrote.
 *
 * No worker runs it and no timeout bounds it: a check that never returns blocks the process, as any in-process package
 * code can.
 *
 * @throws {TypeError} A host defect, as `callPackageFunction`'s: it states no seed check.
 * @throws {Error} A host defect, as `callPackageFunction`'s: admission copied no function by that name
 * (`function-missing`).
 */
export function checkPackageSeed(
  engine: EngineRecord,
  entry: SeedCheckEntry,
  members: readonly string[],
): PackageSeedCheck {
  const invoked = invokePackageFunction(engine, SEED_CHECK_SLOT, [entry]);
  let kind: PackageSeedFailure;
  if (invoked.kind === "read") {
    const refusals = invoked.answer;
    if (refusals.every(({ field }) => members.includes(field))) return { kind: "read", refusals };
    kind = "undeclared-field";
  } else {
    kind = invoked.kind === "threw" ? "threw" : invoked.refusal;
  }
  logFailure(engine.id, SEED_CHECK_SLOT, kind);
  return { kind: "failed" };
}

/** What a command redaction reader's call came to: the text the query event log keeps, or its failure. */
export type PackageKeptStatement = { readonly kind: "read"; readonly statement: string } | { readonly kind: "failed" };

/**
 * Reads, from the statement `text` of `engine`, the text the query event log keeps of it with the command redaction
 * reader its package exports, the function its granted redaction names (`sqlText.redaction.reader`), through the same
 * entry as `callPackageFunction`: the reader is called synchronously in Studio's process, with `this` undefined and the
 * text as its one argument, and its answer is held to the slot's form, a text of 1 to `KEPT_STATEMENT_MAX_BYTES` UTF-8
 * bytes. Every failure, a throw of any value, a composed SQL reason code among them, or an answer the check refuses,
 * answers failed, logged once by engine, slot and kind and nothing the reader wrote or the statement held; its caller
 * then keeps nothing of the statement. An answer that keeps the statement as it is, is read: a reader may keep a
 * command whole, and the reader called is the one the engine's register row reviewed.
 *
 * No worker runs it and no timeout bounds it: a reader that never returns blocks the process, as any in-process package
 * code can, and a slow one delays the one query event it serves; it is called once per recorded statement, only under
 * the `redacted` capture.
 *
 * @throws {TypeError} A host defect: its grant states no command redaction, the
 * reader its grant names is not the name its manifest states at the slot, or, as `callPackageFunction`'s, admission
 * copied no function by that name.
 */
export function readPackageKeptStatement(engine: EngineRecord, text: string): PackageKeptStatement {
  const granted = engine.grants.redaction;
  if (granted.kind !== "command") {
    throw new TypeError(`readPackageKeptStatement: the engine ${engine.id} is granted no command redaction`);
  }
  const stated = readFunctionSlots(engine.declaration).names.find((item) => item.slot === REDACTION_SLOT)?.name;
  if (stated !== granted.reader) {
    throw new TypeError(
      `readPackageKeptStatement: the engine ${engine.id} is granted a command redaction reader its manifest does not name at ${REDACTION_SLOT}`,
    );
  }
  const invoked = invokePackageFunction(engine, REDACTION_SLOT, [text]);
  if (invoked.kind === "read") return { kind: "read", statement: invoked.answer };
  logFailure(engine.id, REDACTION_SLOT, invoked.kind === "threw" ? "threw" : invoked.refusal);
  return { kind: "failed" };
}

/** The reading of a statement a confirmation reader failed to read: Studio asks for a confirmation of it. */
const UNREADABLE: ConfirmationReading = Object.freeze({ kind: "unreadable" });

/**
 * Reads the statement `text` of `engine`'s statement language with the confirmation reader its package exports, the
 * function its language data names (`statementLanguageData.confirmation.function`, under the `package-function`
 * reader), through the same entry as `callPackageFunction`: the reader is called synchronously in Studio's process,
 * with `this` undefined and the text (plus `connection`, deep-frozen by `confirmationConnection`, when supplied) as its
 * arguments, and its answer is held to the slot's form. A reading whose
 * operations are each one its language declares (`confirmation.operations`), an unreadable reading and a refusal are
 * answered as Studio's frozen copy; every failure, a throw of any value, a composed SQL reason code among them, an
 * answer the check refuses, or an operation the language does not declare, answers unreadable, logged once by engine,
 * slot and kind and nothing the reader wrote or the statement held, so the gate asks and never runs or refuses on it.
 *
 * `engine` is the record's identity, source, grants and language data, so the server's composer binds the reader before
 * it freezes the record. It is called only where the engine's register row reviewed the language data that names the
 * reader (`grants.reviewedLanguage`), and only through the record's statement language row, which hands it a text of at
 * most `CONFIRMATION_TEXT_MAX_BYTES` UTF-8 bytes and within its language's own bound.
 *
 * No worker runs it and no timeout bounds it: a reader that never returns blocks the process, as any in-process package
 * code can; its cost is held by the text bound above and at author time by the SDK's confirmation reader check
 * (`checkConfirmationReader` of `@libredb/provider-sdk/testing`), and it is called once per statement a run or an
 * analysis reads.
 *
 * @throws {TypeError} A host defect: its language data names another reader or none,
 * its register row did not review that data, or, as `callPackageFunction`'s, it states no name at the slot or admission
 * copied no function by that name.
 */
export function readPackageConfirmation(
  engine: Pick<EngineRecord, "id" | "source" | "declaration" | "grants" | "statementLanguageData">,
  text: string,
  connection?: ConfirmationConnection,
): ConfirmationReading {
  const data = engine.statementLanguageData;
  if (data === null || data.confirmation.reader !== "package-function") {
    throw new TypeError(`readPackageConfirmation: the engine ${engine.id} names no package confirmation reader`);
  }
  if (!engine.grants.reviewedLanguage) {
    throw new TypeError(
      `readPackageConfirmation: the engine ${engine.id}'s register row did not review the language data that names its reader`,
    );
  }
  const invoked = invokePackageFunction(
    engine,
    CONFIRMATION_SLOT,
    connection === undefined ? [text] : [text, connection],
  );
  let kind: PackageConfirmationFailure;
  if (invoked.kind === "read") {
    const reading = invoked.answer;
    const declared: readonly string[] = data.confirmation.operations;
    if (reading.kind !== "operations" || reading.operations.every((name) => declared.includes(name))) return reading;
    kind = "undeclared-operation";
  } else {
    kind = invoked.kind === "threw" ? "threw" : invoked.refusal;
  }
  logFailure(engine.id, CONFIRMATION_SLOT, kind);
  return UNREADABLE;
}

/** What a connection import's reading came to: the entries and refusals its reader answered, or its failure. */
export type PackageConnectionImport =
  | {
      readonly kind: "read";
      readonly entries: readonly ConnectionImportEntry[];
      readonly refusals: readonly string[];
    }
  | { readonly kind: "failed" };

/** The field an import may never fill: the consent to send a password without TLS, which only the person gives. */
const CONSENT_FIELD = "allowInsecureAuth";

/**
 * Whether `entry` fills only what `engine`'s connection dialog takes: each field one of its connection fields
 * (`connection.fields`), never the consent to send a password without TLS and never a field it declares for itself,
 * which an import does not fill; and SSL settings only where it takes a TLS mode, their mode one it lists.
 */
function fillsDeclared(engine: EngineRecord, entry: ConnectionImportEntry): boolean {
  const taken: readonly string[] = engine.connection.fields;
  const declared = engine.client.connection.declaredFields.map(({ name }) => name);
  const fields = Object.keys(entry.fields).every(
    (field) => taken.includes(field) && field !== CONSENT_FIELD && !declared.includes(field),
  );
  if (!fields) return false;
  if (entry.ssl === undefined) return true;
  const modes = engine.connection.tlsModes;
  return modes.length > 0 && (entry.ssl.mode === undefined || modes.includes(entry.ssl.mode));
}

/**
 * Reads the pasted `text` with the connection import's reader the package serving `engine` exports, the function its
 * declaration names (`connection.import.importer`), through the same entry as `callPackageFunction`: the reader is
 * called synchronously in Studio's process, with `this` undefined and the text as its one argument, and its answer is
 * held to the slot's form and bounds. Its entries and refusals are answered as Studio's frozen copy where every entry
 * fills only what the engine's connection dialog takes (`fillsDeclared`); every failure, a throw of any value, a
 * composed SQL reason code among them, an answer the check refuses, or an entry filling anything else, answers failed,
 * logged once by engine, slot and kind and nothing the reader wrote or the text held. The thrown value is never read.
 *
 * No worker runs it and no timeout bounds it: a reader that never returns blocks the process, as any in-process package
 * code can; its cost is held by the text bound its one caller enforces, `CONNECTION_IMPORT_TEXT_MAX_BYTES`, by the
 * answer's bounds, and by the rate limit of the route that calls it.
 *
 * @throws {TypeError} A host defect, as `callPackageFunction`'s: it states no import.
 * @throws {Error} A host defect, as `callPackageFunction`'s: admission copied no function by that name
 * (`function-missing`).
 */
export function readPackageConnectionImport(engine: EngineRecord, text: string): PackageConnectionImport {
  const invoked = invokePackageFunction(engine, IMPORT_SLOT, [text]);
  let kind: PackageImportFailure;
  if (invoked.kind === "read") {
    const { entries, refusals } = invoked.answer;
    if (entries.every((entry) => fillsDeclared(engine, entry))) return { kind: "read", entries, refusals };
    kind = "undeclared-field";
  } else {
    kind = invoked.kind === "threw" ? "threw" : invoked.refusal;
  }
  logFailure(engine.id, IMPORT_SLOT, kind);
  return { kind: "failed" };
}

/** What a paste reader's call came to: its reading, every field one its engine takes, or its failure. */
export type PackagePasteReading =
  { readonly kind: "read"; readonly reading: PasteReading } | { readonly kind: "failed" };

/** The field of a paste reading that fills the TLS mode, which the dialog holds apart from the connection fields. */
const PASTE_TLS_FIELD = "sslMode";

/**
 * Whether `fields`, what a paste reader read, fill only what `engine`'s connection takes: each one of its connection
 * fields (`connection.fields`, the fields it declares for itself among them), never the consent to send a password
 * without TLS, which only the person gives; and `sslMode` only as a TLS mode the engine lists.
 */
function pasteFillsDeclared(engine: EngineRecord, fields: Readonly<Record<string, string>>): boolean {
  const taken: readonly string[] = engine.connection.fields;
  const modes: readonly string[] = engine.connection.tlsModes;
  return Object.entries(fields).every(([field, value]) =>
    field === PASTE_TLS_FIELD ? modes.includes(value) : taken.includes(field) && field !== CONSENT_FIELD,
  );
}

/**
 * Reads the pasted `text` with the paste reader the package serving `engine` exports, the function its declaration
 * names (`connection.connectionString.paste.reader`), through the same entry as `callPackageFunction`: the reader is
 * called synchronously in Studio's process, with `this` undefined and the text as its one argument, and its answer is
 * held to the slot's form and bounds. An unclaimed reading and a refusal are answered as Studio's frozen copy, and a
 * read one where its fields fill only what the engine's connection takes (`pasteFillsDeclared`); every failure, a
 * throw of any value, a composed SQL reason code among them, an answer the check refuses, or a field of any other name,
 * answers failed, logged once by engine, slot and kind and nothing the reader wrote or the text held. The thrown value
 * is never read.
 *
 * No worker runs it and no timeout bounds it: a reader that never returns blocks the process, as any in-process package
 * code can; its cost is held by the text bound its one caller enforces, `CONNECTION_PASTE_TEXT_MAX_BYTES`, by the
 * answer's bounds, and by the rate limit of the route that calls it.
 *
 * @throws {TypeError} A host defect, as `callPackageFunction`'s: its paste names no reader.
 * @throws {Error} A host defect, as `callPackageFunction`'s: admission copied no function by that name
 * (`function-missing`).
 */
export function readPackagePaste(engine: EngineRecord, text: string): PackagePasteReading {
  const invoked = invokePackageFunction(engine, PASTE_SLOT, [text]);
  let kind: PackageImportFailure;
  if (invoked.kind === "read") {
    const reading = invoked.answer;
    if (reading.outcome !== "read" || pasteFillsDeclared(engine, reading.fields)) return { kind: "read", reading };
    kind = "undeclared-field";
  } else {
    kind = invoked.kind === "threw" ? "threw" : invoked.refusal;
  }
  logFailure(engine.id, PASTE_SLOT, kind);
  return { kind: "failed" };
}

/** What a container discovery's function came to: its answer, as Studio's frozen copy, or its failure. */
export type PackageDiscoveredConnection = DiscoveredConnection | { readonly kind: "failed" };

/**
 * Reads the connection of one discovered container with the function the package serving `engine` exports for its
 * container discovery `discovery`, the one its declaration states, which the caller has read (`discovery.connection`), through the same entry as `callPackageFunction`: the function is
 * called synchronously in Studio's process, with `this` undefined and one frozen container as its one argument, and its
 * answer is held to the slot's form and bounds. Of `container`, what discovery read of the service, the function is
 * handed the variant and how it was recognised, the env keys the engine's discovery declares (`discovery.envKeys`)
 * that hold a value that is not empty, and the command line's password variable only where it is one of those keys:
 * a package is never handed a key it did not declare. A connection whose fields its engine's connection takes
 * (`connection.fields`, never the consent to send a password without TLS), a missing key the engine declares, and a
 * container that is none of the engine's are answered; every failure, a throw of any value, an answer the check
 * refuses, a field of any other name or a missing key the engine does not declare, answers failed, logged once by
 * engine, slot and kind and nothing the function wrote or was handed. The thrown value is never read.
 *
 * No worker runs it and no timeout bounds it: a function that never returns blocks the process, as any in-process
 * package code can.
 *
 * @throws {Error} A host defect, as `callPackageFunction`'s: admission copied no function by that name
 * (`function-missing`).
 */
export function readPackageDiscoveredConnection(
  engine: EngineRecord,
  discovery: EngineDiscovery,
  container: DiscoveredContainer,
): PackageDiscoveredConnection {
  const keys: readonly string[] = discovery.envKeys;
  const env = Object.freeze(
    Object.fromEntries(
      keys.flatMap((key) => {
        const value = Object.hasOwn(container.env, key) ? container.env[key] : undefined;
        return value === undefined || value === "" ? [] : [[key, value]];
      }),
    ),
  );
  const variable = container.commandPasswordVariable;
  const handed: DiscoveredContainer = Object.freeze({
    variant: container.variant,
    matchedBy: container.matchedBy,
    env,
    commandPasswordVariable: variable !== null && keys.includes(variable) ? variable : null,
  });
  const invoked = invokePackageFunction(engine, DISCOVERY_SLOT, [handed]);
  let kind: PackageDiscoveryFailure;
  if (invoked.kind === "read") {
    const answer = invoked.answer;
    if (answer.kind === "not-matched") return answer;
    if (answer.kind === "missing") {
      if (keys.includes(answer.key)) return answer;
      kind = "undeclared-key";
    } else {
      const taken: readonly string[] = engine.connection.fields;
      if (Object.keys(answer.fields).every((field) => taken.includes(field) && field !== CONSENT_FIELD)) return answer;
      kind = "undeclared-field";
    }
  } else {
    kind = invoked.kind === "threw" ? "threw" : invoked.refusal;
  }
  logFailure(engine.id, DISCOVERY_SLOT, kind);
  return { kind: "failed" };
}

/** What a resource discovery's function came to: its answer, as Studio's frozen copy, or its failure. */
export type PackageResourceConnection = ResourceConnection | { readonly kind: "failed" };

/**
 * Reads the connection of one row of a discovered resource with the function the package serving `engine` exports for
 * its resource discovery (`resourceDiscovery.connection`), through the same entry as `callPackageFunction`: the
 * function is called synchronously in Studio's process, with `this` undefined and one frozen resource as its one
 * argument, and its answer is held to the slot's form and bounds. Of `resource`, what Studio read of the export's
 * entry, the function is handed the kind's slug, the names, the user, the values of the fields its kind declares
 * (`fields` and `users.fields`), whether the Secret is the supplied one, the Secret's values of the keys its kind keeps
 * (`secret.kept`) that are not empty, the Service and the cluster domain: a package is never handed a field or a key
 * its kind did not declare. A connection whose fields its engine's connection takes (`connection.fields`, never the
 * consent to send a password without TLS), a missing key its kind keeps and a refusal its engine declares
 * (`resourceDiscovery.refusals`) are answered; every failure, a throw of any value, an answer the check refuses, a
 * field of any other name, a missing key the kind does not keep or a refusal the engine does not declare, answers
 * failed, logged once by engine, slot and kind and nothing the function wrote or was handed. The thrown value is never
 * read.
 *
 * No worker runs it and no timeout bounds it: a function that never returns blocks the process, as any in-process
 * package code can.
 *
 * @throws {TypeError} A host defect: it states no resource discovery, or it declares no kind of the resource's slug.
 * @throws {Error} A host defect, as `callPackageFunction`'s: admission copied no function by that name
 * (`function-missing`).
 */
export function readPackageResourceConnection(
  engine: EngineRecord,
  resource: DiscoveredResource,
): PackageResourceConnection {
  const declared = engine.declaration.resourceDiscovery;
  if (declared === undefined) {
    throw new TypeError(`readPackageResourceConnection: the engine ${engine.id} states no resource discovery`);
  }
  const kind = declared.kinds.find((candidate) => candidate.slug === resource.kind);
  if (kind === undefined) {
    throw new TypeError(
      `readPackageResourceConnection: the engine ${engine.id} declares no resource kind ${resource.kind}`,
    );
  }
  const users = kind.users ?? absentReading("engines[].resourceDiscovery.kinds[].users");
  const fieldIds = [
    ...(kind.fields ?? absentReading("engines[].resourceDiscovery.kinds[].fields")),
    ...((users === null ? null : users.fields) ?? absentReading("engines[].resourceDiscovery.kinds[].users.fields")),
  ].map(({ id }) => id);
  const values = Object.freeze(
    Object.fromEntries(
      fieldIds.flatMap((id) => {
        if (!Object.hasOwn(resource.values, id)) return [];
        const value = resource.values[id] as string | boolean | readonly string[];
        return [[id, Array.isArray(value) ? Object.freeze([...value]) : value]];
      }),
    ),
  );
  const kept: readonly string[] = kind.secret.kept;
  const secret = Object.freeze(
    Object.fromEntries(
      kept.flatMap((key) => {
        const value = Object.hasOwn(resource.secret, key) ? resource.secret[key] : undefined;
        return value === undefined || value === "" ? [] : [[key, value]];
      }),
    ),
  );
  const handed: DiscoveredResource = Object.freeze({
    kind: resource.kind,
    namespace: resource.namespace,
    name: resource.name,
    user: resource.user,
    values,
    supplied: resource.supplied,
    secret,
    service: resource.service,
    clusterDomain: resource.clusterDomain,
  });
  const invoked = invokePackageFunction(engine, RESOURCE_DISCOVERY_SLOT, [handed]);
  let failed: PackageResourceFailure;
  if (invoked.kind === "read") {
    const answer = invoked.answer;
    if (answer.kind === "missing") {
      if (kept.includes(answer.key)) return answer;
      failed = "undeclared-key";
    } else if (answer.kind === "refused") {
      const refusals = declared.refusals ?? absentReading("engines[].resourceDiscovery.refusals");
      if (refusals.some(({ id }) => id === answer.id)) return answer;
      failed = "undeclared-refusal";
    } else {
      const taken: readonly string[] = engine.connection.fields;
      if (Object.keys(answer.fields).every((field) => taken.includes(field) && field !== CONSENT_FIELD)) return answer;
      failed = "undeclared-field";
    }
  } else {
    failed = invoked.kind === "threw" ? "threw" : invoked.refusal;
  }
  logFailure(engine.id, RESOURCE_DISCOVERY_SLOT, failed);
  return { kind: "failed" };
}

/** What an inventory check came to: its answer, as Studio's frozen copy, or its failure. */
export type PackageInventoryCheck =
  { readonly kind: "answered"; readonly answer: InventoryCheckAnswer } | { readonly kind: "failed" };

/**
 * Checks `text`, a request the run's language admitted or a plan draft, against `inventory`, Studio's deep-frozen copy
 * of the run's addressable inventory, with the inventory check the package serving `engine` exports, the function its
 * granted language's text request form names (`statementLanguageData.agent.request.inventoryCheck`), through the same
 * entry as `callPackageFunction`: the check is called synchronously in Studio's process, with `this` undefined and the
 * text and the inventory as its two arguments, and its answer is held to the slot's form and bounds. An answer the
 * check holds is answered as Studio's frozen copy; every failure, a throw of any value, a composed SQL reason code
 * among them, or an answer the check refuses, answers failed, logged once by engine, slot and kind and nothing the
 * check wrote, the text or the inventory held. The thrown value is never read.
 *
 * No worker runs it and no timeout bounds it: a check that never returns blocks the process, as any in-process package
 * code can.
 *
 * @throws {TypeError} A host defect: its grant names no statement language its data
 * states, its granted request form states no inventory check, or, as `callPackageFunction`'s, admission copied no
 * function by that name.
 */
export function readPackageInventoryCheck(
  engine: EngineRecord,
  text: string,
  inventory: InventoryCheckInventory,
): PackageInventoryCheck {
  const data = engine.statementLanguageData;
  if (data === null || data.agent === null || engine.grants.statementLanguage !== data.name) {
    throw new TypeError(
      `readPackageInventoryCheck: the engine ${engine.id} is granted no statement language it declares`,
    );
  }
  const form = data.agent.request;
  if (form.kind !== "text" || form.inventoryCheck === undefined) {
    throw new TypeError(`readPackageInventoryCheck: the engine ${engine.id}'s request form states no inventory check`);
  }
  const invoked = invokePackageFunction(engine, INVENTORY_CHECK_SLOT, [text, inventory]);
  if (invoked.kind === "read") return { kind: "answered", answer: invoked.answer };
  logFailure(engine.id, INVENTORY_CHECK_SLOT, invoked.kind === "threw" ? "threw" : invoked.refusal);
  return { kind: "failed" };
}

/**
 * Draws the plan of `rows`, the rows `engine`'s plan request in `format` answered, with the renderer its package
 * exports, the function its declaration names (`editor.plan.render`), through the same entry as `callPackageFunction`:
 * the renderer is called synchronously in Studio's process, with `this` undefined, the format and a frozen copy of the
 * rows, and its answer is held to the SDK's `plan` form and bounds. A plan is answered as Studio's own frozen copy, and
 * the renderer's null, for rows it cannot read, as null; every failure, a throw of any value, a composed SQL reason code
 * among them, or an answer the check refuses, answers null, logged once by engine, slot and kind and nothing the
 * renderer wrote or the rows held.
 *
 * No worker runs it and no timeout bounds it: a renderer that never returns blocks the process, as any in-process
 * package code can.
 *
 * @throws {TypeError} A host defect, as `callPackageFunction`'s: the engine states no renderer, or admission copied no
 * function by that name.
 */
export function readPackagePlan(
  engine: EngineRecord,
  format: string,
  rows: readonly Readonly<Record<string, unknown>>[],
): Plan | null {
  const invoked = invokePackageFunction(engine, PLAN_RENDER_SLOT, [format, rows]);
  if (invoked.kind === "read") return invoked.answer;
  logFailure(engine.id, PLAN_RENDER_SLOT, invoked.kind === "threw" ? "threw" : invoked.refusal);
  return null;
}

/** The summary of a plan Studio could not read: its access unknown, one frozen value. */
const UNKNOWN_PLAN_SUMMARY: AgentPlanSummary = Object.freeze({ access: "unknown" });

/**
 * Reads the access of `rows`, the rows `engine`'s estimating plan answered, with the plan summary its package exports,
 * the function its agent overlay's plan reading names (`agent.overlay.dialect.planReading.summarise`), through the same
 * entry as `callPackageFunction`: the summary is called synchronously in Studio's process, with `this` undefined and a
 * frozen copy of the rows, and its answer is held to the SDK's `plan-summary` form. A summary is answered as Studio's
 * own frozen copy; every failure, a throw of any value, a composed SQL reason code among them, or an answer the check
 * refuses, answers `{ access: "unknown" }`, logged once by engine, slot and
 * kind and nothing the summary wrote or the rows held.
 *
 * No worker runs it and no timeout bounds it: a summary that never returns blocks the process, as any in-process
 * package code can.
 *
 * @throws {TypeError} A host defect, as `callPackageFunction`'s: the engine states no plan reading, or admission copied
 * no function by that name.
 */
export function readPackagePlanSummary(
  engine: EngineRecord,
  rows: readonly Readonly<Record<string, unknown>>[],
): AgentPlanSummary {
  const invoked = invokePackageFunction(engine, PLAN_SUMMARY_SLOT, [rows]);
  if (invoked.kind === "read") return invoked.answer;
  logFailure(engine.id, PLAN_SUMMARY_SLOT, invoked.kind === "threw" ? "threw" : invoked.refusal);
  return UNKNOWN_PLAN_SUMMARY;
}

/** The slot of a catalog capture's builder. */
const CAPTURE_SLOT = "/agent/overlay/dialect/catalogCapture/build";

/**
 * Calls the catalog capture builder the package serving `engine` exports, through `callPackageFunction`, with `rows`
 * and a resolver of its own: it answers what `kindOf` answers until the builder returns or throws, and throws a
 * `TypeError` from then on, so a builder that keeps it, for a later call included, fails there. Answers the tables the
 * check copied, once every table's kind is absent or one that resolver answered during the call.
 *
 * @throws {PackageFunctionError} For a throw, for an answer the check refuses, and, as `wrong-form`, for a table whose
 * kind the resolver did not answer during the call.
 * @throws {AgentComposedSqlError} Of the code a builder threw as its own `reasonCode`, as `callPackageFunction` does.
 * @throws {TypeError} A host defect, as `callPackageFunction`'s.
 */
export function callCaptureBuilder(
  engine: EngineRecord,
  rows: CatalogRows,
  kindOf: ComposedKindResolver,
): ReadonlyMap<string, CapturedTable> {
  const answered = new Set<string>();
  let open = true;
  const resolver: ComposedKindResolver = (word) => {
    if (!open) {
      throw new TypeError("A catalog capture's kind resolver answers only during the call it was handed to.");
    }
    const kind = kindOf(word);
    if (kind !== undefined) answered.add(kind);
    return kind;
  };
  let tables: ReadonlyMap<string, CapturedTable>;
  try {
    tables = callPackageFunction(engine, CAPTURE_SLOT, [rows, resolver]);
  } finally {
    open = false;
  }
  for (const table of tables.values()) {
    if (table.kind !== undefined && !answered.has(table.kind)) throw failure(engine.id, CAPTURE_SLOT, "wrong-form");
  }
  return tables;
}
