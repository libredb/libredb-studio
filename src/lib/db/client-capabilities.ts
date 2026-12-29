/**
 * The capabilities Studio hands the browser, from its one producer, `recordCapabilities`, which reads the masking
 * exemption from Studio's grant on the engine's record, so a client never reads the grant itself, and a client with no
 * answer yet exempts nothing. It composes them from an engine's record, its session's declared object model and its
 * session's declared calls and maintenance: `POST /api/db/provider-meta` answers it for a provider package's engine,
 * read without opening a session. A package states its capabilities as
 *   declarations Studio admits, never as a built provider's answer, so the composition reads only those and Studio's
 *   grants; where the connection's editor session is open, provider-meta spreads that session's own run controls
 *   (`sessionRunControls`) over it, as the published library's session-backed provider does over the session it holds.
 *
 * The held-name guard below is Studio's one for a declared query language read outside admission; an explain format is
 * the package's own name, answered as the text it states. The agent's view of a package engine (src/lib/agent/engine-view.ts) reads the query language's, and
 * takes its explain answer from `recordCapabilities` itself. A declared query
 * dialect is the engine's own name, answered as the text it states.
 */
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import type {
  ComposedObjectKind,
  ComposedObjectModel,
  ComposedRowAction,
  ComposedWalkScope,
  ContainerLevel,
  KeyScanShape as DeclaredKeyScanShape,
  SqlStatements,
  WritingForms,
} from "@libredb/provider-sdk/manifest";
import { admitted } from "@/lib/db/admitted";
import { servesSqlText } from "@/lib/catalog/client-catalog-of";
import { studioMaintenance } from "@/lib/db/engine-facets/maintenance";
import { QUERY_LANGUAGE_TAB_TYPES } from "@/lib/db/engine-catalog/projection";
import { readHostName } from "@/lib/db/connection-field-rules";
import { openedHostOf } from "@/lib/db/http/endpoint";
import { quoteTypeId } from "@/lib/db/type-id";
import type { EngineConnection, EngineRecord } from "./server-catalog";
import type {
  ContainerLevels,
  ContainerLevelSpec,
  KeyScanCapability,
  KeyScanLevels,
  KindRowAction,
  ObjectKindSpec,
  ProviderCapabilities,
} from "./types";
import type { ConsoleSession } from "@/lib/provider-host/core/console";
import type { DeclaredSession } from "@/lib/provider-host/core/contract-session";

/**
 * The schema refresh pattern of an engine whose record states no refresh pattern: a pattern that matches no text, so
 * Studio refreshes no tree on a statement of it (`shouldRefreshSchema` in src/lib/query-generators.ts).
 */
const NO_SCHEMA_REFRESH_PATTERN = "(?!)";

/**
 * The members `recordCapabilities` writes at the value under which their reader offers nothing, each one a record does
 * not state:
 *
 * - `supportsExternalQueryLimiting`: false, so Studio sends no external limit.
 * - `supportsConnectionString`: false, no connection string offered.
 * - `defaultPort`: null, no port stated.
 */
const NOT_OFFERED = Object.freeze({
  supportsExternalQueryLimiting: false,
  supportsConnectionString: false,
  defaultPort: null,
} as const);

/**
 * The capabilities of `engine`, a served record, composed from the record, `model`, the object model a session of the
 * engine declares, composed with each member the declaration may leave out at its absent reading (`composeObjectModel`
 * in @libredb/provider-sdk/manifest; null where it declares none), and `session`, the calls and the maintenance a session of the engine
 * is declared to answer: provider-meta passes `declaredSessionModel(engine)`, the model its body's `objectModel`
 * answers, so the body states one model in two forms, and `servedPackage(engine).session`, the declared session the
 * host core checks each call against.
 *
 * - `queryLanguage`, `queryDialect` and `explainFormat`: the record's editor facts (`client.editor`), the query
 *   language held to Studio's table and the dialect and the explain format the record's own names, absent where the
 *   record states none; the explain format present, with `supportsExplain` true, exactly where the record offers an
 *   explain (`offers.explain`) and states a format.
 * - `maskingExemptColumns`: Studio's grant on the record (`grants.maskingExemptColumns`), absent where it grants none.
 * - The model members (`containerLevels` through `machineRedaction`, from `maskedNameKinds`): `model`, composed, in
 *   the capability form, each member written where the model
 *   states a value other than the one its absence reads as (an empty list, false, null, `exact`), and left out
 *   otherwise; within a level, a kind, a row action and the walk scope the same, member by member, so the projection
 *   back into the declaration's form reads it as `model`.
 * - `keyScan`: the model's key scan shape (`capabilityKeyScan`), absent where the model leaves it out.
 * - `declaresForeignKeys`: the model's claim, absent where it states none, which keeps the weaker claim
 *   that no foreign key could be read.
 * - The session's declared calls: `supportsQueryCancel` and `supportsTransactions` as booleans, true exactly where
 *   `console.cancel` and `console.transaction` are offered, and `supportsObjectTree` false where `objects.tree` is not
 *   offered, absent where it is. Each is the pre-connect answer, as provider-meta answers every engine before an open;
 *   a refinement that narrows a call once the session opens is answered by the route that refuses the call,
 *   and its cancel offer also by `sessionRunControls` once the editor's session is open. The model
 *   members are composed whatever the tree offer, since the body states one model.
 * - `supportsMaintenance`, `maintenanceOperations` and `maintenanceOperationSpecs`: the session's declared maintenance
 *   in Studio's form (`studioMaintenance` in src/lib/db/engine-facets/maintenance.ts), the form the maintenance routes
 *   check an opened session's against, so the controls offered before an open and the operations accepted after it
 *   are one reading: the declared operations where the session offers `maintenance.run`, none where it does not, and
 *   the specifications left out where none is stated. A refinement that narrows them once the session opens is
 *   answered by the monitoring payload and the route that refuses the operation.
 * - `supportsSqlFormat`: false exactly where the record's query language is SQL and the browser is served none of its
 *   SQL text (`servesSqlText` in src/lib/catalog/client-catalog-of.ts), since the editor names the formatter's
 *   language from that text, and absent otherwise, so the tab's language decides: a reviewed SQL engine formats with
 *   its grammar's formatter language, and a JSON engine with the JSON formatter.
 * - `createTable`, `maxIdentifierBytes`, `supportsInlineRowEdit` and `supportsTestDataGeneration`: the forms the
 *   record's SQL writing states (`client.sqlWriting.forms`), the Create Table
 *   form in Studio's form, the identifier byte bound that form states, and the two offers as booleans
 *   (`writingFormMembers`); absent where the record states no forms, no SQL writing or the standard word, which their readers read as no
 *   Create action, no identifier limit, no inline edit and no test data, and the bound absent too where the form
 *   leaves it out. `supportsTestDataGeneration` is true too where the record's dialect row names a Generate Test Data
 *   function (`requestFunctions.insert`), whose package writes the request the generated documents are added to,
 *   whatever its SQL writing states.
 * - `identifierQuoting`, `statementTerminator`, `previewTimeWindow`, `selectRowBound`, `supportsConstantPredicate`,
 *   `supportsMultiRowInsert` and `countExpression`: the SQL statement facts the record states
 *   (`EngineRecord.sqlStatements`, `sqlStatementMembers`), the quoting where it states one, `"none"` where its
 *   terminator is none, the window by reference where it states one, the row bound where it states `"top"` or
 *   `"fetch-first"`, `false` where its grammar takes no constant predicate or no multi-row INSERT, and the count where
 *   it states one other than `COUNT(*)`; each absent otherwise, which the generators, the import, the test data
 *   generator and the run target read as Studio's default quoting, a statement ending with `;`, an unwindowed
 *   preview, a `LIMIT` row bound, a `WHERE 1=1`, an INSERT carrying several rows and a `COUNT(*)` count. The
 *   written-in words are no
 *   capability: the agent reads them as a label (`agentEngineDeclarations` in src/lib/agent/engine-view.ts).
 * - `schemaRefreshPattern`: the record's declared pattern (`EngineRecord.schemaRefreshPattern`), or
 *   `NO_SCHEMA_REFRESH_PATTERN` where it states none, so no tree is refreshed on a statement.
 * - `implicitCommitStatements` and `implicitCommitExceptions`: the word sequences the record states end an open
 *   transaction implicitly and the ones of them that do not (`EngineRecord.implicitCommit`), by reference, both absent
 *   where it states none, which SANDBOX reads as no statement beyond COMMIT, ROLLBACK and ABORT ending its
 *   transaction (`sandboxRefusal` in src/lib/editor/sandbox-refusal.ts).
 * - `supportsResultPagination`: true where the record states the paging Studio writes by the `limit-offset` clause
 *   (`EngineRecord.paging`), so the grid offers Load More for a page Studio
 *   bounded, absent under the `limit` clause, which writes no page past offset 0, and, where the record states no
 *   paging, true where a package's console execute honours `offset`, so the grid offers it for a page the session applied, which is where
 *   the query route offers the next one (`sessionPagedStatement` in src/lib/api/session-target.ts); absent otherwise.
 * - `supportsColumnProfiling`: absent exactly where the record offers the column profile (`offers.columnProfile`), so
 *   the menus' gate keeps the language's rule (`offersColumnProfiling` in ./types), and false otherwise, which
 *   withholds the profiler, so the menus and the route's refusal are one reading for an engine of any language.
 * - `NOT_OFFERED`'s members at its values.
 * - Every other member absent, which its reader reads as not offered: no blocking claim (an opened session's own is
 *   `sessionRunControls`'), metadata-only reading, agent reading or catalog session. The record's grants, not this answer, are read for its write reach, file access posture, single writer, agent credential and billed compute,
 *   and none of an engine's SQL writing facts is stated here: the browser reads them from its catalog entry
 *   (`sqlWritingOf` in src/lib/db/sql-writing/index.ts).
 *
 * Of `engine.source` it reads only whether a provider package serves the record, for the next page offer, and it
 * branches on no engine id. A member a provider answers per connection or refines once it connects is not composed. It
 * answers a new frozen object holding no `undefined` member, so the answer equals its own JSON round trip.
 *
 * @throws {Error} A host defect, naming the engine and the value: when its query language is one Studio holds no tab
 * type for, when its Create Table form lists no column type, or when `model` states more
 * container levels than the tree draws, each of which admission refuses.
 */
export function recordCapabilities(
  engine: EngineRecord,
  model: ComposedObjectModel | null,
  session: Pick<DeclaredSession, "calls" | "maintenance">,
): ProviderCapabilities {
  const { calls } = session;
  const { editor } = engine.client;
  const exemption = engine.grants.maskingExemptColumns;
  const queryLanguage = heldQueryLanguage(engine, editor.queryLanguage);
  return Object.freeze({
    queryLanguage,
    ...dialectMember(editor.queryDialect),
    ...recordExplainSupport(engine),
    ...(exemption === null ? {} : { maskingExemptColumns: exemption }),
    ...(offersNextPage(engine, calls) ? { supportsResultPagination: true } : {}),
    ...NOT_OFFERED,
    ...(engine.offers.columnProfile ? {} : { supportsColumnProfiling: false as const }),
    schemaRefreshPattern: engine.schemaRefreshPattern ?? NO_SCHEMA_REFRESH_PATTERN,
    ...implicitCommitMembers(engine.implicitCommit),
    ...writingFormMembers(engine, writingFormsOf(engine.client.sqlWriting)),
    ...(editor.dialect?.requestFunctions?.insert === undefined ? {} : { supportsTestDataGeneration: true as const }),
    ...sqlStatementMembers(engine.sqlStatements),
    ...(queryLanguage === "sql" && !servesSqlText(engine) ? { supportsSqlFormat: false } : {}),
    ...maintenanceMembers(session),
    supportsQueryCancel: calls.console.cancel === "offered",
    supportsTransactions: calls.console.transaction === "offered",
    ...(calls.objects.tree === "offered" ? {} : { supportsObjectTree: false as const }),
    ...(model === null ? {} : capabilityModel(engine, model)),
  });
}

/**
 * Whether a request on `connection` resumes compute `engine`'s service bills for, from the record's
 * `connection.billedCompute` alone, so it is answered without a provider, a session or a socket: true where the record
 * states `always`; in the named form, true where one of its fields holds a non-empty text on the connection, or where
 * the host the open connects to (`openedHostOf`, so a bare host with one `/` at its end is read without it; where the
 * record states a host reading, the host that reading names, `readHostName`, and none for a text no form reads),
 * lower-cased and with one trailing dot dropped, ends in one of its host domains (each written with its leading dot, so
 * a match falls on a label boundary); false where the record states none. The host read is the connection's own, the
 * server's address before any tunnel opens. `POST /api/db/provider-meta` spreads `{ resumesBilledCompute: true }` over
 * a package engine's capabilities where this answers true, and fleet health answers such a row `not-checked` before any
 * open. It branches on no engine id.
 */
export function recordResumesBilledCompute(engine: EngineRecord, connection: EngineConnection): boolean {
  const billed = engine.connection.billedCompute;
  if (billed === null) return false;
  if (billed.resumedWhen === "always") return true;
  const record = connection as unknown as Readonly<Record<string, unknown>>;
  const named = billed.fields.some((field) => {
    const value = Object.hasOwn(record, field) ? record[field] : undefined;
    return typeof value === "string" && value !== "";
  });
  if (named) return true;
  const reading = engine.connection.hostReading;
  const host =
    reading !== null && typeof record.host === "string"
      ? readHostName(reading, record.host)
      : openedHostOf(engine.connection, record.host);
  if (typeof host !== "string") return false;
  const name = host.toLowerCase().replace(/\.$/, "");
  return billed.hostDomains.some((domain) => name.endsWith(domain));
}

/**
 * The implicit commit members of a record's stated `implicitCommit`, the two lists by reference, the exceptions an
 * empty list where it leaves them out (`absentReading`), and none where it states no implicit commit; see
 * `recordCapabilities`.
 */
function implicitCommitMembers(
  implicitCommit: EngineRecord["implicitCommit"],
): Pick<ProviderCapabilities, "implicitCommitStatements" | "implicitCommitExceptions"> {
  if (implicitCommit === null) return {};
  return {
    implicitCommitStatements: implicitCommit.statements,
    implicitCommitExceptions: implicitCommit.exceptions ?? absentReading("engines[].editor.implicitCommit.exceptions"),
  };
}

/**
 * Whether the grid offers Load More for `engine`'s pages: where the record states the paging Studio writes by the
 * `limit-offset` clause, never by `limit`, which writes no page past offset 0; or, where it states none, where a
 * provider package's console execute honours `offset`, so a page its session answered it applied is followed by the
 * next one the query route offers (`sessionPagedStatement` in src/lib/api/session-target.ts).
 */
function offersNextPage(engine: EngineRecord, calls: DeclaredSession["calls"]): boolean {
  if (engine.paging !== null) return engine.paging.clause === "limit-offset";
  return calls.console.execute.honours.includes("offset");
}

/** What an opened session's run controls answer: its cancel offer, its blocking claim and the plan its open stated. */
export type SessionRunControls = Pick<ProviderCapabilities, "supportsQueryCancel" | "blocksServerWhileRunning"> &
  Partial<Pick<ProviderCapabilities, "supportsExplain" | "explainFormat">>;

/**
 * The run controls of `session`, an opened session of `engine`: `supportsQueryCancel` true exactly where its calls
 * offer `console.cancel`, `blocksServerWhileRunning` true where its open stated that its statements run on the host's
 * own thread (`runsStatementsOnHostThread`), left out otherwise, which reads as no blocking claim, and, where its open
 * stated an explain format or withdrew Explain (`explainFormat`), the plan `sessionExplainSupport` answers for it, left
 * out otherwise, so the record's declared plan stands. The first two are the members the editor's Cancel control reads
 * (`cancelControlMode` in src/components/studio/QueryToolbar.tsx), the last two the members its Explain reads; its
 * callers lay them over `recordCapabilities`, which answers the declared calls before any open, with
 * `withSessionRunControls`. It branches on no engine, and its answer equals its own JSON round trip.
 */
export function sessionRunControls(
  session: Pick<ConsoleSession, "calls" | "runsStatementsOnHostThread" | "explainFormat">,
  engine: EngineRecord,
): SessionRunControls {
  return Object.freeze({
    supportsQueryCancel: session.calls.console.cancel === "offered",
    ...(session.runsStatementsOnHostThread === true && { blocksServerWhileRunning: true }),
    ...(session.explainFormat === undefined ? {} : sessionExplainSupport(engine, session)),
  });
}

/**
 * `capabilities`, the record's (`recordCapabilities`), with `controls`, an opened session's (`sessionRunControls`), laid
 * over them: each member `controls` states replaces the record's, and the record's explain format is left out where
 * `controls` withdraw Explain (`supportsExplain` false), so no format of a plan the session does not offer is answered.
 * Frozen; its answer equals its own JSON round trip where `capabilities` does.
 */
export function withSessionRunControls(
  capabilities: ProviderCapabilities,
  controls: SessionRunControls,
): ProviderCapabilities {
  const laid = { ...capabilities, ...controls };
  if (controls.supportsExplain !== false) return Object.freeze(laid);
  const { explainFormat: _withdrawn, ...offered } = laid;
  return Object.freeze(offered);
}

/**
 * The maintenance members of `session`'s declared maintenance in Studio's form (`studioMaintenance`), the
 * specifications left out where it states none; see `recordCapabilities`.
 */
function maintenanceMembers(
  session: Pick<DeclaredSession, "calls" | "maintenance">,
): Pick<ProviderCapabilities, "supportsMaintenance" | "maintenanceOperations" | "maintenanceOperationSpecs"> {
  const { supportsMaintenance, maintenanceOperations, maintenanceOperationSpecs } = studioMaintenance(session);
  return {
    supportsMaintenance,
    maintenanceOperations,
    ...(Object.keys(maintenanceOperationSpecs ?? {}).length === 0 ? {} : { maintenanceOperationSpecs }),
  };
}

/**
 * The members `facts`, the SQL statement facts a record states, answers, each under the capability member of
 * `ProviderCapabilities` that carries it; none where the record states none. A preview window is composed frozen, its
 * example lines an empty list where it leaves them out (`absentReading`). See `recordCapabilities`.
 */
function sqlStatementMembers(
  facts: SqlStatements | null,
): Pick<
  ProviderCapabilities,
  | "identifierQuoting"
  | "statementTerminator"
  | "previewTimeWindow"
  | "selectRowBound"
  | "supportsConstantPredicate"
  | "supportsMultiRowInsert"
  | "countExpression"
> {
  if (facts === null) return {};
  const {
    identifierQuoting,
    terminator,
    previewTimeWindow,
    selectRowBound,
    constantPredicate,
    multiRowInsert,
    countExpression,
  } = facts;
  return {
    ...(identifierQuoting === null ? {} : { identifierQuoting }),
    ...(terminator === "none" ? { statementTerminator: "none" as const } : {}),
    ...(previewTimeWindow === null
      ? {}
      : {
          previewTimeWindow: Object.freeze({
            ...previewTimeWindow,
            examples: previewTimeWindow.examples ?? absentReading("engines[].sqlStatements.previewTimeWindow.examples"),
          }),
        }),
    ...(selectRowBound === "limit" ? {} : { selectRowBound }),
    ...(constantPredicate ? {} : { supportsConstantPredicate: false }),
    ...(multiRowInsert ? {} : { supportsMultiRowInsert: false }),
    ...(countExpression === "COUNT(*)" ? {} : { countExpression }),
  };
}

/**
 * The forms an engine's SQL writing states (`EngineRecord.client.sqlWriting`): none where it states no SQL writing or
 * takes Studio's standard SQL writing by name, which states no forms, and otherwise the forms its facts state, none
 * where they leave them out.
 */
function writingFormsOf(writing: EngineRecord["client"]["sqlWriting"]): WritingForms | undefined {
  return writing === null || writing === "standard" ? undefined : writing.forms;
}

/**
 * The members `forms`, the forms an engine's SQL writing states, answers: the Create Table form in Studio's form
 * (`CreateTableSpec`), none where the forms leave it out (`absentReading`), its auto-increment key left out where the
 * form states none and `sequence` written only where true, the form's identifier byte bound as `maxIdentifierBytes`
 * where it states one, and the inline row edit and test data offers as booleans; none where the engine states no
 * forms, or no SQL writing; see `recordCapabilities`.
 *
 * @throws {Error} A host defect, naming the engine, when a stated Create Table form lists no column type, which
 * admission refuses.
 */
function writingFormMembers(
  engine: EngineRecord,
  forms: WritingForms | undefined,
): Pick<
  ProviderCapabilities,
  "createTable" | "maxIdentifierBytes" | "supportsInlineRowEdit" | "supportsTestDataGeneration"
> {
  if (forms === undefined) return {};
  const createTable = forms.createTable ?? absentReading("engines[].sqlWriting.forms.createTable");
  return {
    ...(createTable === null ? {} : { createTable: createTableSpec(engine, createTable) }),
    ...(createTable?.maxIdentifierBytes === undefined ? {} : { maxIdentifierBytes: createTable.maxIdentifierBytes }),
    supportsInlineRowEdit: forms.inlineRowEdit === "offered",
    supportsTestDataGeneration: forms.testData === "offered",
  };
}

/**
 * `form`, a Create Table form `engine` states, in Studio's form, its auto-increment key and column constraints a form
 * leaves out composed as none (`absentReading`); see `writingFormMembers`.
 *
 * @throws {Error} A host defect, naming the engine, when `form` lists no column type, which admission refuses.
 */
function createTableSpec(
  engine: EngineRecord,
  form: NonNullable<WritingForms["createTable"]>,
): NonNullable<ProviderCapabilities["createTable"]> {
  const [listed, ...rest] = form.types;
  const first = admitted(listed, "too-few", `The engine ${quoteTypeId(engine.id)}'s Create Table form's column types`);
  const autoIncrement = form.autoIncrement ?? absentReading("engines[].sqlWriting.forms.createTable.autoIncrement");
  return Object.freeze({
    ...(autoIncrement === null
      ? {}
      : {
          autoIncrement: Object.freeze({
            clause: autoIncrement.clause,
            ...(autoIncrement.sequence ? { sequence: true as const } : {}),
          }),
        }),
    columnConstraints:
      form.columnConstraints ?? absentReading("engines[].sqlWriting.forms.createTable.columnConstraints"),
    keyType: form.keyType,
    types: Object.freeze([first, ...rest] as const),
  });
}

/**
 * The plan `engine`'s record supports: `supportsExplain` true, with the explain format its editor facts state, exactly
 * where the record offers a plan (`offers.explain`) and states a format; `supportsExplain` false and no format
 * otherwise. `recordCapabilities` answers it to provider-meta before any open, and `sessionExplainSupport` answers it
 * for a session whose open stated no format of its own, to the query route and to provider-meta once the session is
 * open, so the format the route builds a plan in is the one provider-meta named for the same session. The format is
 * the text the record states: how Studio's server builds and draws a plan in it is the query route's concern
 * (src/lib/plan/server-plan.ts), which reads it by the engine's declaration.
 */
export function recordExplainSupport(
  engine: EngineRecord,
): Pick<ProviderCapabilities, "supportsExplain" | "explainFormat"> {
  const explainFormat = engine.client.editor.explainFormat;
  return engine.offers.explain && explainFormat !== null
    ? { supportsExplain: true, explainFormat }
    : { supportsExplain: false };
}

/**
 * The plan an opened session of `engine` supports: where its open stated an explain format (`explainFormat`, one the
 * engine declares, as the host core admitted it), `supportsExplain` true with that format exactly where the record
 * offers a plan (`offers.explain`), and false otherwise; where its open withdrew Explain (null), `supportsExplain`
 * false; and where it stated neither, the record's (`recordExplainSupport`). A format is never answered without
 * `supportsExplain` true. A provider package's console target answers it to the query route
 * (`entryConsoleTarget` in src/lib/api/session-target.ts), so the route builds the session's plan in the format it
 * stated, and `sessionRunControls` answers it to provider-meta once the session is open. The format is the text the
 * session stated.
 */
export function sessionExplainSupport(
  engine: EngineRecord,
  session: Pick<ConsoleSession, "explainFormat">,
): Pick<ProviderCapabilities, "supportsExplain" | "explainFormat"> {
  if (session.explainFormat === undefined) return recordExplainSupport(engine);
  if (session.explainFormat === null || !engine.offers.explain) return { supportsExplain: false };
  return { supportsExplain: true, explainFormat: session.explainFormat };
}

/** The model members of `model` in the capability form; see `recordCapabilities`. */
function capabilityModel(engine: EngineRecord, model: ComposedObjectModel): Partial<ProviderCapabilities> {
  const { containerPathShapes } = model;
  const keyScan = model.keyScan ?? absentReading("engines[].objects.keyScan");
  return {
    ...(model.containerLevels.length === 0 ? {} : { containerLevels: capabilityLevels(engine, model.containerLevels) }),
    ...(containerPathShapes === "exact" ? {} : { containerPathShapes }),
    ...(model.containerNameSpelling === null ? {} : { containerNameSpelling: model.containerNameSpelling }),
    ...(model.objectKinds.length === 0
      ? {}
      : { objectKinds: Object.freeze(model.objectKinds.map((kind) => capabilityKind(kind))) }),
    ...(model.rowActions.length === 0
      ? {}
      : { rowActions: Object.freeze(model.rowActions.map((action) => capabilityRowAction(action))) }),
    ...(model.containersNameKinds ? { containersNameKinds: true } : {}),
    ...(model.tablesNeedContainer ? { tablesNeedContainer: true } : {}),
    ...(model.tablesAreDerivedGroupings ? { tablesAreDerivedGroupings: true } : {}),
    ...(model.agentWalkScope === null ? {} : { agentWalkScope: capabilityWalkScope(model.agentWalkScope) }),
    ...(model.schemaDiffScope === null ? {} : { schemaDiffScope: model.schemaDiffScope }),
    ...(model.maskedNameKinds.length === 0
      ? {}
      : { machineRedaction: Object.freeze({ maskedNameKinds: Object.freeze([...model.maskedNameKinds]) }) }),
    ...(keyScan === null ? {} : { keyScan: capabilityKeyScan(keyScan) }),
    ...(model.declaresForeignKeys === undefined ? {} : { declaresForeignKeys: model.declaresForeignKeys }),
  };
}

/**
 * `levels`, a key scan shape's declared level walk, as a new frozen `KeyScanLevels`: `true`, a walk with no root kind,
 * is the empty declaration, and an object naming its root kind is the declaration naming the same kind.
 */
function capabilityLevelWalk(levels: NonNullable<DeclaredKeyScanShape["levels"]>): KeyScanLevels {
  return Object.freeze(levels === true ? {} : { rootKind: levels.rootKind });
}

/**
 * `shape`, an engine's declared key scan shape, in Studio's form: a new frozen `KeyScanCapability` with
 * every member the shape states, so `keyScanShape` (./types) reads no default for it, and, where the shape states
 * `levels`, a frozen `levels` declaration (`capabilityLevelWalk`), so the Keys panel asks it for levels
 * and the row actions offer Browse Keys on its root kind's rows; no `levels` member
 * otherwise; and, where the shape states `database: "numbered"`, that member, from which alone the Keys panel draws its
 * database picker. The key scan route reads a package's walk through it too, so the browser's shape and the route's
 * checks are one reading.
 */
export function capabilityKeyScan(shape: DeclaredKeyScanShape): KeyScanCapability {
  const levels = shape.levels ?? absentReading("engines[].objects.keyScan.levels");
  return Object.freeze({
    defaultCount: shape.defaultCount,
    maxCount: shape.maxCount,
    separator: shape.separator,
    cursor: shape.cursor,
    pattern: shape.pattern,
    totalScope: shape.totalScope,
    ...(levels === null ? {} : { levels: capabilityLevelWalk(levels) }),
    ...(shape.database === "numbered" ? { database: "numbered" as const } : {}),
  });
}

/**
 * `levels` as Studio's container levels, the tuple of none to two the tree draws.
 *
 * @throws {Error} A host defect, naming the engine and the count, when `levels` states more than two.
 */
function capabilityLevels(engine: EngineRecord, levels: readonly ContainerLevel[]): ContainerLevels {
  const specs = levels.map((level): ContainerLevelSpec =>
    Object.freeze({ id: level.id, label: level.label, labelPlural: level.labelPlural }),
  );
  const [outer, inner, ...beyond] = specs;
  if (beyond.length > 0) {
    throw new Error(
      `The engine ${quoteTypeId(engine.id)} declares ${specs.length} container levels, more than the 2 LibreDB Studio's object tree draws, which admission refuses: a host defect.`,
    );
  }
  if (outer === undefined) return Object.freeze([] as const);
  return inner === undefined ? Object.freeze([outer] as const) : Object.freeze([outer, inner] as const);
}

/** `kind` as Studio's object kind, each member written where it states other than its absence reads as. */
function capabilityKind(kind: ComposedObjectKind): ObjectKindSpec {
  return Object.freeze({
    id: kind.id,
    role: kind.role,
    label: kind.label,
    labelPlural: kind.labelPlural,
    ...(kind.hasSource ? { hasSource: true } : {}),
    ...(kind.sourceLanguage === null ? {} : { sourceLanguage: kind.sourceLanguage }),
    ...(kind.hasContent ? { hasContent: true } : {}),
    ...(kind.takesUpload === null ? {} : { takesUpload: Object.freeze({ maxBytes: kind.takesUpload.maxBytes }) }),
    ...(kind.hasColumns ? { hasColumns: true } : {}),
    ...(kind.acceptsSourceEdits ? { acceptsSourceEdits: true } : {}),
    ...(kind.childKinds.length === 0 ? {} : { childKinds: Object.freeze([...kind.childKinds]) }),
    ...(kind.attachedTo === null ? {} : { attachedTo: kind.attachedTo }),
    ...(kind.acceptsRowWrites ? { acceptsRowWrites: true } : {}),
    ...(kind.enumeratedBy === null ? {} : { enumeratedBy: kind.enumeratedBy }),
    ...(kind.countIsListing ? { countIsListing: true as const } : {}),
    ...(kind.machineNames === null ? {} : { machineNames: kind.machineNames }),
    ...(kind.group === null ? {} : { group: Object.freeze({ id: kind.group.id, label: kind.group.label }) }),
  });
}

/** `action` as Studio's row action, `activates` written only where it is true. */
function capabilityRowAction(action: ComposedRowAction): KindRowAction {
  return Object.freeze({
    id: action.id,
    label: action.label,
    kinds: Object.freeze([...action.kinds]),
    ...(action.activates ? { activates: true as const } : {}),
  });
}

/** `scope` as Studio's walk scope, `alsoWalk`, `whenNoDefault` and its `skip` written only where they state any. */
function capabilityWalkScope(scope: ComposedWalkScope): NonNullable<ProviderCapabilities["agentWalkScope"]> {
  const { whenNoDefault } = scope;
  return Object.freeze({
    mode: scope.mode,
    ...(scope.alsoWalk.length === 0
      ? {}
      : { alsoWalk: Object.freeze(scope.alsoWalk.map((path) => Object.freeze([...path]))) }),
    ...(whenNoDefault === null
      ? {}
      : {
          whenNoDefault: Object.freeze({
            walk: whenNoDefault.walk,
            ...(whenNoDefault.skip.length === 0 ? {} : { skip: Object.freeze([...whenNoDefault.skip]) }),
          }),
        }),
  });
}

/** Whether `language` is a query language Studio holds a tab type for. */
function isHeldQueryLanguage(language: string): language is ProviderCapabilities["queryLanguage"] {
  return Object.hasOwn(QUERY_LANGUAGE_TAB_TYPES, language);
}

/**
 * `language` as Studio's query language.
 *
 * @throws {Error} A host defect, naming the engine and the language, when Studio holds no tab type for it.
 */
export function heldQueryLanguage(engine: EngineRecord, language: string): ProviderCapabilities["queryLanguage"] {
  if (isHeldQueryLanguage(language)) return language;
  throw new Error(
    `The engine ${quoteTypeId(engine.id)} declares the query language ${JSON.stringify(language)}, which LibreDB Studio holds no tab type for and admission refuses: a host defect.`,
  );
}

/** The `queryDialect` member for `dialect`, the engine's own dialect name: none where the engine declares no dialect. */
function dialectMember(dialect: string | null): Pick<ProviderCapabilities, "queryDialect"> {
  if (dialect === null) return {};
  return { queryDialect: dialect };
}
