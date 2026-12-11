/**
 * A package's function table: the slots of an engine declaration whose names
 * the table serves, the reader of the names an engine states there, and the check of what a function Studio calls
 * answers.
 *
 * A record's `functions` is a plain record keyed by engine id, each value a plain record keyed by function name, each
 * value a function. The table serves exactly the forty-two function slots of `FUNCTION_TABLE_SLOTS`: the thirteen of
 * an engine's agent overlay (its plan reading's summary among them), the reader of its statement language's request
 * form and the inventory check its text form may name, the five request functions of its
 * editor's dialect row (the tree click's, Generate Query's, a row action's, Generate Count Query's and Generate Test
 * Data's), the two request
 * functions of its SQL statement facts (the tree click's and Generate Query's), its connection string's seed check, the
 * reader of its SQL text's command redaction, the confirmation reader of its statement language, the reader of its
 * connection import, the check of its statement language's recommendation card, the reader of its connection string's
 * paste, the SQL writing and migration DDL functions of its own it may name besides Studio's shared ones (the SDK's
 * `PACKAGE_SQL_WRITING_SLOTS` and `PACKAGE_MIGRATION_DDL_SLOTS`), each read as a name of the table only where it is no
 * shared name at its slot, the function its container discovery names, the inventory check its statement language's
 * text request form names, the function its resource discovery names, and its plan's statement function and
 * renderer; every other function name a declaration
 * states (its shared SQL writing and migration DDL names among them) is decided elsewhere and is never looked up in the
 * table. `checkProviderModule` holds the table to the names both
 * ways.
 *
 * `checkFunctionAnswer` holds an answer to its slot's form and bound, for the slots whose answer form the SDK states,
 * `FUNCTION_ANSWER_FORMS`, and answers a copy Studio reads in place of the package's value where the form is a
 * container (a statistics read's estimates, a catalog capture's tables, a row mapper's catalog rows, a seed check's
 * refusals, a connection import's entries, a card check's refusals, a paste reading, a discovered connection, an
 * inventory check's answer, a resource connection, a plan statement, a drawn plan and a plan summary). It reads
 * every value by its own property descriptors, so a getter is never called but refused, and no refusal carries a value
 * of the answer.
 */
import type { CapturedTable } from "../agent/catalog-rows";
import type { AgentCatalogRows } from "../agent/composed-sql";
import { MAX_CATALOG_SELECTOR_LENGTH } from "../agent/composed-sql";
import type { AgentColumnEstimate, AgentTableEstimate } from "../agent/types";
import type { AgentPlanAccess, AgentPlanSummary } from "../agent/plan-reading";
import { ANSWER_LIST_MAX } from "./answers";
import type { TlsMode } from "../manifest/manifest-types.generated";
import type { Plan, PlanCosting, PlanFinding, PlanInsight, PlanMode, PlanNode, PlanNodeRole } from "../plan/types";
import type { SqlGrammar } from "../sql/grammar";
import { readLeadingKeyword } from "../sql/leading-keyword";
import { PACKAGE_MIGRATION_DDL_SLOTS, SHARED_MIGRATION_DDL_FUNCTIONS } from "../sql/migration-ddl";
import { PACKAGE_SQL_WRITING_SLOTS, SHARED_SQL_WRITING_FUNCTIONS } from "../sql/sql-writing";
import { countCodeStatements } from "../sql/statement-splitter";
import { fieldsOf, isPlainRecord, readOwn } from "./records";
import type { ColumnSchema, ForeignKeySchema, IndexSchema, ObjectReadRange } from "./types";

/**
 * The function slots of an engine declaration the table serves, each a JSON Pointer relative to the engine, in the
 * order the schema states them: the four catalog composers, the schema fold, the retry's two functions, the row mapper,
 * the two profile shape tests, the statistics builder and the capture builder of the agent overlay's dialect, the
 * reader of a request the statement language's declared form admits, the two functions a dialect row names for its
 * requests, the tree click's and Generate Query's, the seed check its connection string offer names, the
 * reader its SQL text's command redaction names, the confirmation reader its statement language names, the reader its
 * connection import names, then the function a dialect row names for a row action's request, then the check its
 * statement language's recommendation card names, then the reader its connection string's paste names, then the
 * function a dialect row names for Generate Count Query's request, then the two functions an SQL engine's statement
 * facts name for its requests, the tree click's and Generate Query's, then the SQL writing functions of its own a
 * package's engine may name, its result export's typed literal and type read from a sample and its inline edit's bound
 * edit, then the migration DDL functions of its own it may name, a column's definition, an index's and a foreign key's
 * drop and a column added, dropped or changed, then the key clause of its result export's CREATE TABLE, then the
 * function its container discovery names, then the inventory check its statement language's text request form names,
 * then the function its resource discovery names, then its plan's statement function and renderer and the summary its
 * agent overlay's plan reading names, then the function a dialect row names for Generate Test Data's request, which is
 * handed its own scope and Studio's value writer (`TestDataRequestFunction`). The list grows by capability, each new
 * slot appended.
 */
export const FUNCTION_TABLE_SLOTS = Object.freeze([
  "/agent/overlay/dialect/catalogRead/compose/columns",
  "/agent/overlay/dialect/catalogRead/compose/relations",
  "/agent/overlay/dialect/catalogRead/compose/indexes",
  "/agent/overlay/dialect/catalogRead/compose/statistics",
  "/agent/overlay/dialect/catalogRead/declaredSchema",
  "/agent/overlay/dialect/catalogRead/retry/matches",
  "/agent/overlay/dialect/catalogRead/retry/rewrite",
  "/agent/overlay/dialect/catalogRead/mapRows",
  "/agent/overlay/dialect/profileComposition/shapeTests/email",
  "/agent/overlay/dialect/profileComposition/shapeTests/digitRun",
  "/agent/overlay/dialect/statistics/build",
  "/agent/overlay/dialect/catalogCapture/build",
  "/statementLanguageData/agent/request/reader",
  "/editor/dialect/requestFunctions/table",
  "/editor/dialect/requestFunctions/select",
  "/connection/connectionString/seedCheck",
  "/sqlText/redaction/reader",
  "/statementLanguageData/confirmation/function",
  "/connection/import/importer",
  "/editor/dialect/requestFunctions/rowAction",
  "/statementLanguageData/agent/card/check",
  "/connection/connectionString/paste/reader",
  "/editor/dialect/requestFunctions/count",
  "/sqlStatements/requestFunctions/table",
  "/sqlStatements/requestFunctions/select",
  "/sqlWriting/export/typedLiteral",
  "/sqlWriting/export/declareFromSample",
  "/sqlWriting/inlineEdit/boundEdit",
  "/migrationDdl/columnDef",
  "/migrationDdl/dropIndex",
  "/migrationDdl/dropForeignKey",
  "/migrationDdl/addColumn",
  "/migrationDdl/dropColumn",
  "/migrationDdl/modifyColumn",
  "/sqlWriting/export/createTableKey/clause",
  "/discovery/connection",
  "/statementLanguageData/agent/request/inventoryCheck",
  "/resourceDiscovery/connection",
  "/editor/plan/statement",
  "/editor/plan/render",
  "/agent/overlay/dialect/planReading/summarise",
  "/editor/dialect/requestFunctions/insert",
] as const);

export type FunctionTableSlot = (typeof FUNCTION_TABLE_SLOTS)[number];

/** A function a package exports in its table. Studio calls it synchronously, with `this` undefined. */
export type ProviderFunction = (...args: never[]) => unknown;

/** A package's function table: by engine id, then by the name its manifest states. */
export type ProviderFunctions = Readonly<Record<string, Readonly<Record<string, ProviderFunction>>>>;

/** One slot's name as an engine states it. */
export interface StatedFunctionName {
  readonly slot: FunctionTableSlot;
  readonly name: string;
}

/**
 * Where reading the slots stopped short of a name: an accessor, whose getter was not called, or a value of another type
 * than the schema states there, each at its JSON Pointer relative to the engine.
 */
export interface UnreadSlot {
  readonly kind: "accessor" | "unreadable";
  readonly pointer: string;
}

/** The pointer of each SQL writing slot a package's engine may name a function of its own at. */
const PACKAGE_SQL_WRITING_POINTERS = Object.freeze({
  typedLiteral: "/sqlWriting/export/typedLiteral",
  declareFromSample: "/sqlWriting/export/declareFromSample",
  boundEdit: "/sqlWriting/inlineEdit/boundEdit",
  createTableKeyClause: "/sqlWriting/export/createTableKey/clause",
} as const satisfies Record<(typeof PACKAGE_SQL_WRITING_SLOTS)[number], FunctionTableSlot>);

/**
 * The shared names at each slot of the table that also admits a shared name, by its pointer: the SQL writing and
 * migration DDL slots a package's engine may name a function of its own at. A frozen record of the SDK's own frozen
 * lists.
 */
const SHARED_NAMES_AT: Readonly<Partial<Record<FunctionTableSlot, readonly string[]>>> = Object.freeze({
  ...Object.fromEntries(
    PACKAGE_SQL_WRITING_SLOTS.map((slot) => [PACKAGE_SQL_WRITING_POINTERS[slot], SHARED_SQL_WRITING_FUNCTIONS[slot]]),
  ),
  ...Object.fromEntries(
    PACKAGE_MIGRATION_DDL_SLOTS.map((slot) => [`/migrationDdl/${slot}`, SHARED_MIGRATION_DDL_FUNCTIONS[slot]]),
  ),
});

/**
 * Whether the value read at `slot` states no name of the table: at a slot that also admits a shared name, a text that
 * is a shared name at that slot, or a record, a declined change, a column statement's data or a restatement.
 */
function statesNoTableName(slot: FunctionTableSlot, value: unknown): boolean {
  const shared = SHARED_NAMES_AT[slot];
  if (shared === undefined) return false;
  return typeof value === "string" ? shared.includes(value) : fieldsOf(value) !== undefined;
}

/**
 * Each member an engine may state as one word in place of a record, by its pointer, with that word: `sqlWriting` as
 * `standard`, Studio's standard SQL writing, which names no function of the package, so no slot under it states a name.
 */
const NAMED_SEGMENTS: Readonly<Partial<Record<string, string>>> = Object.freeze({ "/sqlWriting": "standard" });

/**
 * The names `engine` states at the table's slots, in `FUNCTION_TABLE_SLOTS` order, a name stated at two slots once at
 * each, and where the read stopped short of one. A member that is absent or null on the way to a slot, a dialect of
 * null among them, states no name there, nor does a member stated as its word (`NAMED_SEGMENTS`), and at a slot that
 * also admits a shared name neither does a shared name at that slot nor a record stated there (`statesNoTableName`). Each member is read as an own data property; an accessor
 * or a value of another type is reported once, at its pointer, and nothing under it is read.
 */
export function readFunctionSlots(engine: unknown): {
  readonly names: readonly StatedFunctionName[];
  readonly unread: readonly UnreadSlot[];
} {
  const names: StatedFunctionName[] = [];
  const unread: UnreadSlot[] = [];
  const report = (kind: UnreadSlot["kind"], pointer: string): void => {
    if (!unread.some((item) => item.pointer === pointer)) unread.push({ kind, pointer });
  };
  for (const slot of FUNCTION_TABLE_SLOTS) {
    const tokens = slot.split("/").slice(1);
    let current: unknown = engine;
    for (let index = 0; index < tokens.length; index += 1) {
      const pointer = `/${tokens.slice(0, index + 1).join("/")}`;
      const read = readOwn(current, tokens[index] as string);
      if (read.kind === "accessor") {
        report("accessor", pointer);
        break;
      }
      if (read.kind === "absent" || read.value === null || read.value === NAMED_SEGMENTS[pointer]) break;
      if (index === tokens.length - 1) {
        if (statesNoTableName(slot, read.value)) break;
        if (typeof read.value === "string") names.push({ slot, name: read.value });
        else report("unreadable", pointer);
      } else if (fieldsOf(read.value) === undefined) {
        report("unreadable", pointer);
        break;
      }
      current = read.value;
    }
  }
  return { names, unread };
}

/**
 * The most UTF-8 bytes a composed catalog statement may hold: about ten times the longest composition of Studio's own
 * engines, 1,665 bytes, measured 2026-11-30 over the agent dialect golden.
 */
export const COMPOSED_STATEMENT_MAX_BYTES = 16_384;

/**
 * The most UTF-8 bytes a profile shape test may answer: a predicate over one column, a fragment of a profile statement
 * the statement fence then reads whole; the longest profile statement of Studio's own engines is 1,548 bytes.
 */
export const SHAPE_TEST_MAX_BYTES = 1_024;

/**
 * The most characters a table name or a column name a statistics builder answers may hold: four times the longest
 * identifier an engine Studio serves names, so a qualified name of two identifiers and its quoting fit.
 */
export const ESTIMATE_NAME_MAX_CHARACTERS = 512;

/**
 * The most characters a name a capture builder answers may hold: a table's name and its kind, a column's, an index's,
 * and a foreign key's three names. Equal to `ESTIMATE_NAME_MAX_CHARACTERS`, since a statistics read's estimates are
 * keyed by the names a capture's tables carry.
 */
export const CAPTURE_NAME_MAX_CHARACTERS = 512;

/**
 * The most characters any other text a capture builder answers may hold: a column's type, base type, declared type,
 * default value and default expression, and an index's column, which may be an expression. Each is at most a fragment
 * of a catalog's own definition, so it takes the bound of a whole composed statement, `COMPOSED_STATEMENT_MAX_BYTES`.
 */
export const CAPTURE_TEXT_MAX_CHARACTERS = 16_384;

/**
 * The most UTF-16 code units the identity a request reader answers may hold, as `String.length` counts them: the largest
 * bound a request form may declare, so a reader may answer a request's own text as its identity.
 */
export const REQUEST_IDENTITY_MAX_CHARACTERS = 65_536;

/** The pattern of a refusal code a request reader answers: the form of a declared refusal's code. */
const REFUSAL_CODE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/** The most characters a refusal code a request reader answers may hold, as a declared refusal's code may. */
const REFUSAL_CODE_MAX_CHARACTERS = 32;

/**
 * What a request reader answers for one request: admitted, with the request's repair identity, the text two requests
 * share exactly where they are one read; or refused, by the code of one of the refusals its language declares for it.
 */
export type RequestReading =
  | { readonly admitted: true; readonly identity: string }
  | { readonly admitted: false; readonly refusal: string };

/**
 * The most UTF-8 bytes a dialect's request function may answer: a request a tree click runs or Generate Query writes.
 * A Generate Query request written from a vector column carries a probe vector of the column's dimension, so its size
 * grows with it: the largest such request Studio's legacy vector generators wrote, over every dimension their engines
 * admit, is 1,507,505 bytes (one engine at 65,531 dimensions; the other two at most 1,507,384), measured 2026-12-02.
 * The bound is the next power of two above it, so every request those generators write is answered as it is
 * written.
 */
export const DIALECT_REQUEST_MAX_BYTES = 2_097_152;

/**
 * The most UTF-8 bytes a package's typed literal may answer for one cell: four times the 4 MiB body bound of the route
 * that hands Studio's server the rows of a result export (src/app/api/db/sql-writing/route.ts), so a cell of the
 * largest row that route reads is written whole whatever its literal doubles or escapes, as a binary literal's hex
 * doubles its bytes.
 */
export const SQL_LITERAL_MAX_BYTES = 16_777_216;

/**
 * The most UTF-16 code units the sentence of a cell a typed literal cannot write may hold, as `String.length` counts
 * them: the bound a seed refusal's sentence has, since Studio writes it into the comment that stands where the row's
 * INSERT would be.
 */
export const SQL_UNWRITABLE_MAX_CHARACTERS = 2_000;

/**
 * The most UTF-16 code units a type read from a sample may hold: a declared type of an engine's catalog is a short
 * name and its arguments, and the bound keeps a CREATE TABLE line written from one within a screen's reading.
 */
export const SQL_DECLARED_TYPE_MAX_CHARACTERS = 4_096;

/**
 * The most UTF-8 bytes a bound edit's right-hand side, a column definition or one migration statement may answer: the
 * bound of the text a command redaction reader keeps of a statement, far above any statement a migration writes for one
 * change.
 */
export const SQL_DDL_TEXT_MAX_BYTES = 65_536;

/** The most statements a column change may answer for one column. */
export const SQL_DDL_STATEMENTS_MAX = 64;

/**
 * What a package's typed literal answers for one cell: the cell's literal; null, where the generic writer writes the
 * cell; or the sentence of what the cell holds that the engine has no literal for, which Studio writes into the comment
 * that stands where the row's INSERT would be (`{ unwritable }`), so the row is skipped and named instead.
 */
export type TypedLiteralAnswer = string | null | { readonly unwritable: string };

/**
 * The form of a package's typed literal (`sqlWriting.export.typedLiteral`): handed a cell, its column's declared type
 * or null where the result declared none, and Studio's generic writer for a scalar inside a composite value, it
 * answers the cell's literal (`TypedLiteralAnswer`). Called on Studio's server only, once per cell that is not null.
 */
export type TypedLiteralFunction = (
  value: unknown,
  declared: string | null,
  scalar: (value: unknown) => string,
) => TypedLiteralAnswer;

/**
 * The form of a package's type read from a sample (`sqlWriting.export.declareFromSample`): handed a column's declared
 * type and its first value that is not null (undefined where no row holds one), it answers the column's type in the
 * CREATE TABLE, or null to leave the declared type to Studio's completion. Called on Studio's server only.
 */
export type DeclareFromSampleFunction = (declared: string, sample: unknown) => string | null;

/**
 * The form of a package's bound edit (`sqlWriting.inlineEdit.boundEdit`): handed the text an edit writes, its column's
 * declared type or null where the result declared none, and Studio's binder, which binds a value and answers the
 * placeholder or literal that stands for it, it answers the SET right-hand side, or null to bind the text unchanged.
 * Called on Studio's server only.
 */
export type BoundEditFunction = (
  text: string,
  declared: string | null,
  bind: (value: string) => string,
) => string | null;

/**
 * The form of a package's CREATE TABLE key clause (`sqlWriting.export.createTableKey.clause`): handed the result export's
 * column names, each quoted as the engine quotes a name, in their order, it answers the key's definition, which Studio
 * writes as the CREATE TABLE's last line under the note `createTableKey.note` states. Called on Studio's server only.
 */
export type CreateTableKeyClauseFunction = (quotedColumns: readonly string[]) => string;

/**
 * What a dialect's request function reads of one of the object's columns: its name and the type its column reader
 * answered (`ColumnSchema.name` and `ColumnSchema.type`), and nothing else, since a request is written from those two
 * alone.
 */
export interface DialectRequestColumn {
  readonly name: string;
  readonly type: string;
}

/**
 * What a dialect's request function is told about the object it is handed beside the path and the columns:
 * - `namesKey`, true where the path names one key the key browser opened and never a group of keys, so a key named like
 *   the group the tree draws for a prefix (`cache:*`) is read as that key, and false for a tree click and Generate
 *   Query, whose path names the object the tree drew;
 * - `readRanges`, the pieces of the object's range the connection may read, as the engine's own tree answer listed them
 *   for the object (`DatabaseObject.readRanges`): left out where that answer listed none, so every piece of the object
 *   is readable, and an empty list where it listed no readable piece. They are the caller's copy of that answer, used to
 *   write the request's text and never a grant: what the request may read is decided by the engine when it runs;
 * - `readOnly`, true where the connection the request is written for is in read-only mode, which Studio reads from the
 *   connection it serves and never from the request, so a function writes no form that writes for such a connection;
 * - `sampleSize`, stated only where Studio asks Generate Query's function for the documents a column profile reads, the
 *   most it profiles: a function that can write a read of that many documents drawn from the whole object writes it,
 *   over the columns it is handed, whose `type` is then empty since the profile holds their names alone, and one that
 *   cannot writes the request it always writes. Left out for every other request.
 */
export interface DialectRequestScope {
  readonly namesKey: boolean;
  readonly readRanges?: readonly ObjectReadRange[];
  readonly readOnly: boolean;
  readonly sampleSize?: number;
}

/**
 * The form of a function at a request slot of a dialect row (`editor.dialect.requestFunctions`), the tree click's,
 * Generate Query's or Generate Count Query's, or of an SQL engine's statement facts (`sqlStatements.requestFunctions`),
 * the tree click's or Generate Query's: handed the
 * object's path, its columns as the caller holds them (an empty list where it holds none) and the request's scope
 * (`DialectRequestScope`), it answers the request's text, or null where it writes no request for the object. A package
 * types its function table's request functions with it; a function that reads no scope is written with two parameters
 * and is still one.
 */
export type DialectRequestFunction = (
  path: readonly string[],
  columns: readonly DialectRequestColumn[],
  scope: DialectRequestScope,
) => string | null;

/**
 * What a dialect's row action function is told beside the object's path and the action's id: `kind`, the object kind
 * of the row the action was run on, a kind the engine's object model declares the action for; and `readOnly`, true
 * where the connection the request is written for is in read-only mode, which Studio reads from the connection it
 * serves and never from the request, as `DialectRequestScope.readOnly` is read.
 */
export interface DialectRowActionScope {
  readonly kind: string;
  readonly readOnly: boolean;
}

/**
 * The form of a function at a dialect row's row action slot (`editor.dialect.requestFunctions.rowAction`): handed the
 * object's path, the id of one row action the engine's object model declares for the object's kind, and the scope
 * (`DialectRowActionScope`), it answers the request the action runs, or null where it writes none for the object. It
 * answers as a dialect's request function does, held to the same form and bound (`DIALECT_REQUEST_MAX_BYTES`); Studio
 * calls it only for an action the model declares for the kind it is handed.
 */
export type DialectRowActionFunction = (
  path: readonly string[],
  actionId: string,
  scope: DialectRowActionScope,
) => string | null;

/**
 * The arguments Studio hands a dialect's row action function: a frozen copy of `path`, `actionId`, and a frozen scope
 * built from `scope.kind` and `scope.readOnly` alone, so no other member of the caller's record reaches the package.
 * Studio calls it for every row action function call; a package's own test calls it to hand its function what Studio
 * hands.
 */
export function dialectRowActionArguments(
  path: readonly string[],
  actionId: string,
  scope: DialectRowActionScope,
): readonly [path: readonly string[], actionId: string, scope: DialectRowActionScope] {
  const handedScope: DialectRowActionScope = Object.freeze({ kind: scope.kind, readOnly: scope.readOnly });
  return Object.freeze([Object.freeze([...path]), actionId, handedScope] as const);
}

/**
 * Studio's own frozen copy of one readable piece, built from its arm's members alone and read by member value: a text
 * `key` is one key, else a text `prefix` is every key under it, else a text `start` and a text `end` are a range.
 *
 * @throws {TypeError} Where the piece is none of the three arms: a host defect, since every caller outside Studio's
 * process is held to the three forms before its pieces reach here.
 */
function handedReadRange(piece: ObjectReadRange): ObjectReadRange {
  const { key, prefix, start, end } = piece as { key?: unknown; prefix?: unknown; start?: unknown; end?: unknown };
  if (typeof key === "string") return Object.freeze({ key });
  if (typeof prefix === "string") return Object.freeze({ prefix });
  if (typeof start === "string" && typeof end === "string") return Object.freeze({ start, end });
  throw new TypeError(
    "A readable piece handed to a request function is one key, one prefix, or a start and an end, all texts.",
  );
}

/**
 * The arguments Studio hands a dialect's request function: a frozen copy of `path`, a frozen list of a frozen
 * `{ name, type }` record per column, each built from those two members alone, so no other member of a column row
 * reaches the package, and a frozen scope built from `scope.namesKey`, `scope.readRanges`, `scope.readOnly` and
 * `scope.sampleSize` alone, its pieces a frozen list of frozen records each holding its arm's members alone, and no
 * `readRanges` or `sampleSize` member where the caller states none. Studio calls it for every request function call and always states the scope; a package's own
 * test calls it to hand its functions what Studio hands, and one that leaves `scope` out is handed the scope of a tree
 * click on a connection that is not read-only, whose path names no single key and whose pieces cover the object.
 *
 * @throws {TypeError} Where a piece of `scope.readRanges` is none of the three arms (`handedReadRange`).
 */
export function dialectRequestArguments(
  path: readonly string[],
  columns: readonly Pick<ColumnSchema, "name" | "type">[],
  scope: DialectRequestScope = { namesKey: false, readOnly: false },
): readonly [path: readonly string[], columns: readonly DialectRequestColumn[], scope: DialectRequestScope] {
  const handedColumns = Object.freeze(columns.map(({ name, type }) => Object.freeze({ name, type })));
  const handedScope: DialectRequestScope = Object.freeze({
    namesKey: scope.namesKey,
    ...(scope.readRanges === undefined ? {} : { readRanges: Object.freeze(scope.readRanges.map(handedReadRange)) }),
    readOnly: scope.readOnly,
    ...(scope.sampleSize === undefined ? {} : { sampleSize: scope.sampleSize }),
  });
  return Object.freeze([Object.freeze([...path]), handedColumns, handedScope] as const);
}

/** The most rows Generate Test Data asks a package to write: the dialog's largest offer. */
export const TEST_DATA_ROWS_MAX = 100;

/**
 * What Generate Test Data's function is told beside the object's path and its columns:
 * - `rows`, how many documents or rows the request writes, a whole number from 1 to `TEST_DATA_ROWS_MAX`, the dialog's
 *   choice;
 * - `unique`, the names of the columns under a unique constraint as the caller holds them (a primary key, each column of
 *   a unique index), each one of the columns handed, which Studio's value writer keeps distinct within the call;
 * - `readOnly`, true where the connection the request is written for is in read-only mode, read as
 *   `DialectRequestScope.readOnly` is read: from the connection Studio serves, never from the request.
 */
export interface TestDataRequestScope {
  readonly rows: number;
  readonly unique: readonly string[];
  readonly readOnly: boolean;
}

/**
 * Studio's value writer, handed to Generate Test Data's function: the text Studio's own test data generator picks for a
 * value, by the rules its SQL INSERT uses. `column` is the column whose values are kept distinct within the call where
 * it is one of the scope's `unique` columns; `name` is the name the rules read, which a package may shorten (a field's
 * last segment, say), an empty name being one no name rule reads; `type` is the type the rules read; `row` is the row
 * being written, 0 to `rows` - 1. Where the rules pick a column an INSERT leaves out (an auto-increment key) it answers
 * free text, since the package decides what to leave out. It answers only during the call it was handed to, and throws
 * a `TypeError` from then on.
 */
export type TestDataValueWriter = (column: string, name: string, type: string, row: number) => string;

/**
 * The form of the function at a dialect row's Generate Test Data slot (`editor.dialect.requestFunctions.insert`):
 * handed the object's path, its columns as the caller holds them (an empty list where it holds none), the scope
 * (`TestDataRequestScope`) and Studio's value writer (`TestDataValueWriter`), it answers the whole request the test
 * data dialog shows to copy or run, its values written in the engine's own form, or null where it writes none for the
 * object. It answers as a dialect's request function does, held to the same form and bound
 * (`DIALECT_REQUEST_MAX_BYTES`), and Studio runs the text as written.
 */
export type TestDataRequestFunction = (
  path: readonly string[],
  columns: readonly DialectRequestColumn[],
  scope: TestDataRequestScope,
  value: TestDataValueWriter,
) => string | null;

/**
 * The arguments Studio hands Generate Test Data's function: a frozen copy of `path`, a frozen list of a frozen
 * `{ name, type }` record per column, each built from those two members alone, a frozen scope built from
 * `scope.rows`, a frozen copy of `scope.unique` and `scope.readOnly` alone, and `value` as it is. Studio calls it for
 * every such call; a package's own test calls it to hand its function what Studio hands.
 *
 * @throws {TypeError} Where `scope.rows` is not a whole number from 1 to `TEST_DATA_ROWS_MAX`: a host defect, since
 * every caller outside Studio's process is held to that bound before its scope reaches here.
 */
export function testDataRequestArguments(
  path: readonly string[],
  columns: readonly Pick<ColumnSchema, "name" | "type">[],
  scope: TestDataRequestScope,
  value: TestDataValueWriter,
): readonly [
  path: readonly string[],
  columns: readonly DialectRequestColumn[],
  scope: TestDataRequestScope,
  value: TestDataValueWriter,
] {
  if (!Number.isInteger(scope.rows) || scope.rows < 1 || scope.rows > TEST_DATA_ROWS_MAX) {
    throw new TypeError(`A Generate Test Data request is handed 1 to ${TEST_DATA_ROWS_MAX} rows, a whole number.`);
  }
  const handedColumns = Object.freeze(columns.map(({ name, type }) => Object.freeze({ name, type })));
  const handedScope: TestDataRequestScope = Object.freeze({
    rows: scope.rows,
    unique: Object.freeze([...scope.unique]),
    readOnly: scope.readOnly,
  });
  return Object.freeze([Object.freeze([...path]), handedColumns, handedScope, value] as const);
}

/** The most refusals a seed check may answer for one seed entry. */
export const SEED_REFUSALS_MAX = 64;

/**
 * The most UTF-16 code units a seed check's refusal sentence may hold, as `String.length` counts them: the bound the
 * manifest schema gives a seed-only refusal sentence, which a load refusal shows as a seed check's sentence is shown.
 */
export const SEED_REFUSAL_SENTENCE_MAX_CHARACTERS = 2_000;

/** The pattern of a field a seed check refuses or a connection import fills: a connection field's name. */
const SEED_REFUSAL_FIELD = /^[a-z][A-Za-z0-9]{0,63}$/;

/**
 * What a seed check is handed, once per seed entry of its engine at each seed load, as Studio's own deep-frozen copy.
 * The members it reads are its engine's seed members: its declared connection fields, its declared seed-only names, its
 * connection string where its grant reads one, then `mcp`, `agentUser` and `agentPassword`, then `agentReadRoots`
 * where Studio's grant of the engine holds agent mode and MCP to read roots and the list passed Studio's form rule
 * (`READ_ROOTS_MAX` and `READ_ROOT_MAX_CHARACTERS`); each list below is in that order.
 * - `fields`: each of those members the entry writes whose value the file holds and that is not of the secret class,
 *   as the file writes it;
 * - `unjudged`: the names of those members the entry writes whose value the file does not hold, a credential reference
 *   Studio resolves after the load; a reference's text is never handed;
 * - `nonBlankSecrets`: the names of those members of the secret class (a password, a private key, a connection string,
 *   an agent password, a declared field Studio grants the secret class) the entry writes as a text that is not blank,
 *   absent or only white space being blank, a reference among them; a secret's value is never handed.
 */
export interface SeedCheckEntry {
  readonly fields: Readonly<Record<string, unknown>>;
  readonly unjudged: readonly string[];
  readonly nonBlankSecrets: readonly string[];
}

/**
 * One refusal a seed check answers: the field it refuses, one of the members its engine's seed entry may write,
 * whether or not the entry writes it, and a sentence of one line that never quotes a value of the entry.
 */
export interface SeedRefusal {
  readonly field: string;
  readonly sentence: string;
}

/**
 * The most UTF-8 bytes of the text a command redaction reader answers, the text the query event log keeps of a
 * statement: the limit of the log's `statement` column in every capture mode, so an answer past it is one the log
 * could never store.
 */
export const KEPT_STATEMENT_MAX_BYTES = 65_536;

/**
 * The most UTF-8 bytes of a statement Studio hands a confirmation reader: past it Studio calls no reader and asks for a
 * confirmation of the statement. A reader runs in Studio's process with no worker and no timeout, so its cost is held
 * by the size of what it reads and, at author time, by the SDK's confirmation reader check (`checkConfirmationReader`
 * of `@libredb/provider-sdk/testing`), which holds it to a budget linear in the text up to this size: the slowest
 * reader Studio's own engines hold read a text of this size in about 0.53 seconds under Node and 0.23 under Bun
 * (measured 2026-12-03), the cost the statement analysis route already allows its own readers, and a console's largest
 * declared bound is this size.
 */
export const CONFIRMATION_TEXT_MAX_BYTES = 1_048_576;

/**
 * The most UTF-16 code units of the text a confirmation reader asks the person to type, as `String.length` counts
 * them: the largest bound a request form may declare, so a reader may ask for a key or a prefix of a statement as it is
 * written.
 */
export const CONFIRMATION_TYPED_TEXT_MAX_CHARACTERS = 65_536;

/** The most targets a confirmation reader lists beside an ask for the connection's name. */
export const CONFIRMATION_TARGETS_MAX = 256;

/**
 * The most UTF-16 code units of one target a confirmation reader lists, as `String.length` counts them: a key, a
 * prefix or a lease the statement reaches, as the dialog lists it.
 */
export const CONFIRMATION_TARGET_MAX_CHARACTERS = 4_096;

/**
 * The most UTF-16 code units of a confirmation reader's refusal sentence, as `String.length` counts them: the bound of
 * a seed check's refusal sentence, `SEED_REFUSAL_SENTENCE_MAX_CHARACTERS`, since both are shown as one line Studio did
 * not write.
 */
export const CONFIRMATION_REFUSAL_MAX_CHARACTERS = 2_000;

/** The most operations one confirmation reading names: the most operations a statement language may declare. */
const CONFIRMATION_OPERATIONS_MAX = 256;

/**
 * The form of an operation a confirmation reader names: the manifest schema's `operationName`, words separated by
 * single spaces, each a letter, then letters, digits, underscores, dots, colons or hyphens, at most 64 characters.
 */
const OPERATION_NAME = /^[A-Za-z][A-Za-z0-9_.:-]*( [A-Za-z][A-Za-z0-9_.:-]*)*$/;

/** The most characters of an operation a confirmation reader names, as the schema's `operationName` bounds it. */
const OPERATION_NAME_MAX_CHARACTERS = 64;

/**
 * What a confirmation reader asks the person to type before a statement it names an operation of runs: the text
 * itself, or the connection's name with each target the statement reaches listed.
 */
export type ConfirmationTypedAsk =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "connection-name"; readonly targets: readonly string[] };

/**
 * What a statement language's confirmation reader answers for one statement:
 * - `operations`: the operations of its language's declared `confirmation.operations` the statement runs, none where
 *   it runs none of them, and, only where it names one, what the person types before it runs (`typed`);
 * - `unreadable`: the reader cannot tell what the statement runs, so Studio asks for a confirmation;
 * - `refusal`: the statement is refused before anything is sent, with the reader's sentence.
 */
export type ConfirmationReading =
  | {
      readonly kind: "operations";
      readonly operations: readonly string[];
      readonly typed?: ConfirmationTypedAsk;
    }
  | { readonly kind: "unreadable" }
  | { readonly kind: "refusal"; readonly sentence: string };

/** The form of a function at a statement language's confirmation slot: handed the statement's text alone. */
export type ConfirmationReader = (text: string) => ConfirmationReading;

/**
 * The most UTF-8 bytes of the pasted text Studio hands a connection import's reader: the cap the connection dialog's
 * browser import has always read, and `CONFIRMATION_TEXT_MAX_BYTES`, the most of a text Studio hands any reader. A
 * reader runs in Studio's process with no worker and no timeout, so its cost is held by this size.
 */
export const CONNECTION_IMPORT_TEXT_MAX_BYTES = 1_048_576;

/** The most entries a connection import's reader may answer for one text. */
export const CONNECTION_IMPORT_ENTRIES_MAX = 1_024;

/** The most refusal sentences a connection import's reader may answer for one text. */
export const CONNECTION_IMPORT_REFUSALS_MAX = 1_024;

/** The most notice sentences one entry of a connection import may carry. */
export const CONNECTION_IMPORT_NOTICES_MAX = 16;

/** The most connection fields one entry of a connection import may fill. */
export const CONNECTION_IMPORT_FIELDS_MAX = 32;

/**
 * The most UTF-16 code units of an entry's name, as `String.length` counts them: the name is drawn on the entry's
 * button and becomes the connection's name where the person typed none.
 */
export const CONNECTION_IMPORT_NAME_MAX_CHARACTERS = 512;

/**
 * The most UTF-16 code units of one value an entry fills, a field's or an SSL setting's, as `String.length` counts
 * them: a certificate chain or a private key in PEM form fits many times over.
 */
export const CONNECTION_IMPORT_VALUE_MAX_CHARACTERS = 262_144;

/**
 * The most UTF-16 code units of a notice or a refusal sentence, as `String.length` counts them: the bound of a seed
 * check's refusal sentence, `SEED_REFUSAL_SENTENCE_MAX_CHARACTERS`, since each is shown as one line Studio did not
 * write.
 */
export const CONNECTION_IMPORT_SENTENCE_MAX_CHARACTERS = 2_000;

/**
 * The most UTF-16 code units of every text a connection import's answer holds, summed: each entry's name, field names
 * and values, SSL values and notices, and every refusal. Four times `CONNECTION_IMPORT_TEXT_MAX_BYTES`, since an entry
 * may repeat what several entries of the text share (a cluster's certificate named by many contexts): a bound on each
 * item alone would let a text of 105 kB answer 3.5 million characters, as a kubeconfig of 2,000 contexts sharing one
 * certificate authority does (measured 2026-12-04).
 */
export const CONNECTION_IMPORT_ANSWER_MAX_CHARACTERS = 4_194_304;

/**
 * The SSL settings one entry of a connection import may fill: the mode, one of the schema's `tlsMode` values, and the
 * three PEM texts. Whether the engine takes the mode is its caller's to read, since the reader's engine is not handed
 * to the check.
 */
export interface ConnectionImportSsl {
  readonly mode?: TlsMode;
  readonly caCert?: string;
  readonly clientCert?: string;
  readonly clientKey?: string;
}

/**
 * One entry a connection import's reader found in the pasted text: its name, the connection fields it fills by the
 * connection field name, the SSL settings it fills, and sentences about it, such as a setting that was not imported and
 * why, none of which quotes a value of the text.
 */
export interface ConnectionImportEntry {
  readonly name: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly ssl?: ConnectionImportSsl;
  readonly notices: readonly string[];
}

/**
 * What a connection import's reader answers for one pasted text: the entries it found, and sentences about the text as
 * a whole or about an entry it could not read, none of which quotes a value of the text.
 */
export interface ConnectionImportAnswer {
  readonly entries: readonly ConnectionImportEntry[];
  readonly refusals: readonly string[];
}

/**
 * The form of a function at a connection import's slot (`connection.import.importer`): handed the pasted text alone, a
 * text of at most `CONNECTION_IMPORT_TEXT_MAX_BYTES` UTF-8 bytes, it answers the entries it found.
 */
export type ConnectionImportReader = (text: string) => ConnectionImportAnswer;

/**
 * The most UTF-8 bytes of a pasted text Studio hands a paste reader: a connection string, a URL or a keyword list,
 * which the connection dialog's Paste URL box holds on one line. A reader runs in Studio's process with no worker and
 * no timeout, so its cost is held by this size.
 */
export const CONNECTION_PASTE_TEXT_MAX_BYTES = 16_384;

/** The most connection fields one paste reading may fill, the bound of a connection import's entry. */
export const CONNECTION_PASTE_FIELDS_MAX = 32;

/**
 * The most UTF-16 code units of one value a paste reading fills, as `String.length` counts them: no value read out of
 * a text is longer than the text, whose bound, `CONNECTION_PASTE_TEXT_MAX_BYTES`, this equals.
 */
export const CONNECTION_PASTE_VALUE_MAX_CHARACTERS = 16_384;

/** The most notices, and apart from them the most cautions, one paste reading may carry. */
export const CONNECTION_PASTE_SENTENCES_MAX = 8;

/**
 * The most UTF-16 code units of a paste reading's notice, caution or refusal sentence, as `String.length` counts them:
 * the bound of a connection import's sentence, since each is drawn as one line Studio did not write.
 */
export const CONNECTION_PASTE_SENTENCE_MAX_CHARACTERS = 2_000;

/**
 * What a paste reader answers for one pasted text:
 *
 * - `unclaimed`: the text is none it reads, although it starts with one of its declared claims; Studio then offers the
 *   text to the next reader that claims it.
 * - `read`: `fields`, the connection fields it filled by the connection field name, `sslMode` among them for a TLS
 *   mode, one of the schema's; `notices`, sentences the dialog shows beside a paste that was read, such as a parameter
 *   applied with a meaning its field does not show; and `cautions`, sentences about what it did not apply and why,
 *   which the dialog shows as a warning. No sentence quotes a value of the text.
 * - `refused`: the text is one it recognises and does not read, with the sentence the dialog shows; `discardPaste`
 *   where the text may hold a secret, so the dialog clears the paste box rather than keep the text to be corrected.
 */
export type PasteReading =
  | { readonly outcome: "unclaimed" }
  | {
      readonly outcome: "read";
      readonly fields: Readonly<Record<string, string>>;
      readonly notices: readonly string[];
      readonly cautions: readonly string[];
    }
  | { readonly outcome: "refused"; readonly sentence: string; readonly discardPaste: boolean };

/**
 * The form of a function at a connection string's paste slot (`connection.connectionString.paste.reader`): handed the
 * pasted text alone, trimmed, with its scheme lower-cased, a text of at most `CONNECTION_PASTE_TEXT_MAX_BYTES` UTF-8
 * bytes that starts with one of its paste's claims, it answers what it read. It is called synchronously on Studio's
 * server with `this` undefined, never in a browser.
 */
export type ConnectionPasteReader = (text: string) => PasteReading;

/**
 * What a recommendation card's check is handed: Studio's deep-frozen copy of the fields the card states, as the model
 * wrote them and the SDK's reader of a card's values read them (`readAgentCardValues`), each leaf a text by its name
 * and each group a record of its own stated fields, an optional leaf not written left out. Never the card's change, its
 * rationale, its evidence, the run or the connection.
 */
export interface AgentCardValues {
  readonly [name: string]: string | AgentCardValues;
}

/**
 * One refusal a card check answers: `code`, one of the codes its card declares it answers
 * (`checkRefusals.answered`), and `field`, where the refusal is of one value, the path of a leaf the card states, its
 * names from the top joined by dots. Studio answers the declared sentence of the code; nothing the check writes reaches
 * the model.
 */
export interface AgentCardCheckRefusal {
  readonly code: string;
  readonly field?: string;
}

/** What a card check answers: the card is accepted, or refused by 1 to `CARD_CHECK_REFUSALS_MAX` refusals. */
export type AgentCardCheck =
  | { readonly accepted: true }
  | { readonly accepted: false; readonly refusals: readonly AgentCardCheckRefusal[] };

/**
 * The form of a function at a statement language's card check slot (`statementLanguageData.agent.card.check`): handed
 * the card's values alone, it answers whether the card is one the engine reads. It is called synchronously in Studio's
 * process with `this` undefined, so it reads nothing but its argument and answers one card one way.
 */
export type AgentCardChecker = (values: AgentCardValues) => AgentCardCheck;

/** The most refusals a card check may answer for one card: one for each leaf a card may state. */
export const CARD_CHECK_REFUSALS_MAX = 16;

/**
 * The form of a field a card check names: the path of a card's field, one to three names joined by dots, each a
 * lower-case letter then up to 31 letters or digits, the manifest schema's `agentCardFill` path.
 */
const CARD_FIELD_PATH = /^[a-z][A-Za-z0-9]{0,31}(\.[a-z][A-Za-z0-9]{0,31}){0,2}$/;

/**
 * What Studio hands an engine's discovery function (`discovery.connection`) for one container it recognised as one of
 * the engine's variants:
 *
 * - `variant`: the label of the variant it was recognised as.
 * - `matchedBy`: `image` where its image repository is one the variant lists, `env` where the variant's env match is
 *   present on an image CapRover built itself.
 * - `env`: of the engine's declared `envKeys`, each the container's environment holds with a value that is not empty,
 *   and no other key; a frozen record.
 * - `commandPasswordVariable`: the env key the container's command line reads its password from, as Studio's exporter
 *   read it after a `commandPasswordFlag` a bundled package declares (`<flag> $NAME`), where that key is one of the
 *   engine's declared `envKeys`; null otherwise.
 */
export interface DiscoveredContainer {
  readonly variant: string;
  readonly matchedBy: "image" | "env";
  readonly env: Readonly<Record<string, string>>;
  readonly commandPasswordVariable: string | null;
}

/**
 * What a discovery function answers for one container:
 *
 * - `connection`: the connection's fields by the connection field name, 1 to `DISCOVERED_FIELDS_MAX`, each a text of 1
 *   to `DISCOVERED_VALUE_MAX_CHARACTERS` code units; never `host`, `port` or `connectionString`, since Studio connects
 *   the discovered host on the engine's default port. Whether each is a field its engine's connection takes is Studio's
 *   to read, since the engine is not handed here.
 * - `missing`: the env key whose value the connection needs and the container lacks, which Studio names as the reason
 *   it skipped the service; one of the engine's declared `envKeys`.
 * - `not-matched`: the container is none of the engine's after all, so Studio ignores it as an unknown image.
 */
export type DiscoveredConnection =
  | { readonly kind: "connection"; readonly fields: Readonly<Record<string, string>> }
  | { readonly kind: "missing"; readonly key: string }
  | { readonly kind: "not-matched" };

/**
 * The form of a function at a container discovery's slot (`discovery.connection`): handed the container alone, it
 * answers its connection. It is called synchronously on Studio's server with `this` undefined.
 */
export type DiscoveredConnectionFunction = (container: DiscoveredContainer) => DiscoveredConnection;

/** The most fields a discovered connection may fill: a user, a password, a database and a few an engine adds. */
export const DISCOVERED_FIELDS_MAX = 8;

/** The most UTF-16 code units of one value a discovered connection fills, as `String.length` counts them. */
export const DISCOVERED_VALUE_MAX_CHARACTERS = 1_024;

/** The fields a discovered connection never fills: Studio connects the discovered host on the engine's default port. */
const DISCOVERED_RESERVED_FIELDS: readonly string[] = Object.freeze(["host", "port", "connectionString"]);

/** The form of an env key a discovered connection names as missing, the manifest schema's `discoveryEnvKey`. */
const DISCOVERED_ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/**
 * What Studio hands an engine's resource discovery function (`resourceDiscovery.connection`) for one row of a resource
 * the cluster's discovery export listed under one of the engine's kinds, frozen with every list it holds:
 *
 * - `kind`: the slug of the kind the resource was listed under.
 * - `namespace`, `name`: the resource's.
 * - `user`: the row's user, for a kind that states `users`; null otherwise.
 * - `values`: the kind's declared fields the export kept, by field id, and no other: a `boolean` field as a boolean, a
 *   list field (`each`) as the list of its members' texts, any other field as its text; a user field that states
 *   `absent` always holds a value, its own or that text.
 * - `supplied`: whether the row's Secret is the one the resource's author named (`secret.supplied`) rather than the
 *   operator's.
 * - `secret`: of the kind's `secret.kept` keys, each the exported Secret holds with a value that is not empty, and no
 *   other key.
 * - `service`: `<service name>.<namespace>.svc`, the Service the exporter checked for the row.
 * - `clusterDomain`: the cluster's DNS domain, which a name the Secret holds may end with.
 */
export interface DiscoveredResource {
  readonly kind: string;
  readonly namespace: string;
  readonly name: string;
  readonly user: string | null;
  readonly values: Readonly<Record<string, string | boolean | readonly string[]>>;
  readonly supplied: boolean;
  readonly secret: Readonly<Record<string, string>>;
  readonly service: string;
  readonly clusterDomain: string;
}

/**
 * What a resource discovery function answers for one row:
 *
 * - `connection`: the connection's fields, held as a discovered container's are (1 to `DISCOVERED_FIELDS_MAX` texts,
 *   never `host`, `port` or `connectionString`); `port`, an integer of 1 to 65535, left out for the engine's default
 *   port (`connection.defaults.port`); and `member`, the name of the pod of the Service the connection dials, an RFC
 *   1123 subdomain of at most 253 characters, left out to dial the Service itself. Studio writes the host from the
 *   Service it checked, `<member>.<service>`, so no answer names a host, and refuses a host that is no DNS name by its
 *   own rule, naming the label or the length at fault. Whether each field is one its engine's connection takes is Studio's to read.
 * - `missing`: a key of the kind's `secret.kept` the Secret lacks, which Studio names as the reason it skipped the row.
 * - `refused`: the id of one of the engine's declared `resourceDiscovery.refusals`, whose sentence Studio shows with
 *   its slots filled from names, never from a Secret value.
 */
export type ResourceConnection =
  | {
      readonly kind: "connection";
      readonly fields: Readonly<Record<string, string>>;
      readonly port?: number;
      readonly member?: string;
    }
  | { readonly kind: "missing"; readonly key: string }
  | { readonly kind: "refused"; readonly id: string };

/**
 * The form of a function at a resource discovery's slot (`resourceDiscovery.connection`): handed one row alone, it
 * answers its connection. It is called synchronously on Studio's server with `this` undefined.
 */
export type ResourceConnectionFunction = (resource: DiscoveredResource) => ResourceConnection;

/** The form of a Secret key a resource connection names as missing, the manifest schema's `resourceSecretKey`. */
const RESOURCE_SECRET_KEY = /^[A-Za-z0-9._-]{1,253}$/;

/**
 * The form of the pod a resource connection dials, an RFC 1123 subdomain, as a pod's name is: the label and length
 * rules of the host built on it are Studio's host rule's, so a refusal names the label or the length at fault.
 */
const RESOURCE_MEMBER = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/;

/** The longest pod name a resource connection may name, an object name's bound. */
const RESOURCE_MEMBER_MAX_CHARACTERS = 253;

/** The highest port a resource connection may name. */
const RESOURCE_PORT_MAX = 65_535;

/**
 * One object of the inventory an inventory check is handed: an object the run's captured inventory lists that a request
 * can name, by its `name`, its `path` where the capture states one (a nested object's names from the top, the object's
 * own name last), its `kind` where the capture states one, and its `columns`, each by its name and type, empty where
 * the capture lists none.
 */
export interface InventoryCheckObject {
  readonly name: string;
  readonly path: readonly string[] | null;
  readonly kind: string | null;
  readonly columns: readonly { readonly name: string; readonly type: string }[];
}

/**
 * What an inventory check is handed beside the request's text: Studio's deep-frozen copy of the objects the run's
 * captured inventory lists that a request can name, and whether that inventory claims to be complete.
 */
export interface InventoryCheckInventory {
  /** False where the capture says a bound bit or a container went unread: an absence is then no evidence. */
  readonly complete: boolean;
  readonly objects: readonly InventoryCheckObject[];
}

/**
 * What an inventory check answers for one text:
 *
 * - `unread`: the text names nothing the check can read; a plan draft is then not one the check applies to, and a
 *   request passes.
 * - `checked`: `notListed`, every name the text reads that the inventory does not list, whether or not the inventory is
 *   complete, each as the text writes it, of any character; and `problem`, a sentence in the package's words where it
 *   can decide from the inventory that the read would answer nothing, null otherwise. A package states a problem only
 *   where it honours `complete`, since an absence from an incomplete inventory is no evidence. Studio refuses the
 *   request with the sentence, shown as the provider's text, before anything is sent.
 */
export type InventoryCheckAnswer =
  | { readonly kind: "unread" }
  | { readonly kind: "checked"; readonly notListed: readonly string[]; readonly problem: string | null };

/**
 * The form of a function at a statement language's inventory check slot
 * (`statementLanguageData.agent.request.inventoryCheck`): handed a request or a plan draft's text and the run's
 * inventory, it answers the names the text reads that the inventory does not list and whether the read would answer
 * nothing. It is called synchronously in Studio's process with `this` undefined, so it reads nothing but its arguments.
 */
export type InventoryCheckFunction = (text: string, inventory: InventoryCheckInventory) => InventoryCheckAnswer;

/** The most names an inventory check may answer as not listed for one text. */
export const INVENTORY_CHECK_NAMES_MAX = 256;

/** The most UTF-16 code units of one name an inventory check answers as not listed, as `String.length` counts them. */
export const INVENTORY_CHECK_NAME_MAX_CHARACTERS = 512;

/** The most UTF-16 code units of the problem an inventory check answers, as `String.length` counts them. */
export const INVENTORY_CHECK_PROBLEM_MAX_CHARACTERS = 4_096;

/**
 * What a plan's statement function answers: the statement that asks the engine's plan of the statement it was handed,
 * or a decline with the sentence a person reads, null where it has none.
 */
export type PlanStatementAnswer = { readonly statement: string } | { readonly declined: string | null };

/**
 * A plan's statement function (`editor.plan.statement`): handed the explain format Studio asks the plan in, the
 * statement a person asked the plan of, which Studio hands only where it leads with SELECT or WITH under the engine's
 * grammar, the mode, and a frozen copy of the engine record's statement grammar, it answers the statement that asks the
 * plan or a decline. Studio sends a built statement on the engine's session as the run does.
 */
export type PlanStatementFunction = (
  format: string,
  statement: string,
  mode: PlanMode,
  grammar: SqlGrammar,
) => PlanStatementAnswer;

/**
 * A plan's renderer (`editor.plan.render`): handed the explain format and the rows its plan request answered, frozen, as
 * their JSON text reads, it answers the plan the view draws, or null for rows it cannot read.
 */
export type PlanRenderFunction = (format: string, rows: readonly Readonly<Record<string, unknown>>[]) => Plan | null;

/**
 * An agent overlay's plan summary (`agent.overlay.dialect.planReading.summarise`): handed the rows the engine's
 * estimating plan answered, frozen, it answers the access the agent weighs.
 */
export type PlanSummaryFunction = (rows: readonly Readonly<Record<string, unknown>>[]) => AgentPlanSummary;

/**
 * How many UTF-8 bytes a built plan statement may add to the statement it plans: the longest prefix a builder adds is
 * 40 bytes (measured 2026-12-07 over 1,824 built statements of every built format Studio held, both modes), so 256
 * leaves room for any prefix and refuses a statement that carries more than one.
 */
export const PLAN_STATEMENT_SLACK_BYTES = 256;

/**
 * The most UTF-16 code units of a plan statement's decline sentence: the longest Studio held was 255 (measured
 * 2026-12-07 over the explain goldens of every format), about eight times less.
 */
export const PLAN_DECLINE_MAX_CHARACTERS = 2_000;

/** The most steps a drawn plan holds: the largest golden plan held 66 (measured 2026-12-07), about 300 times less. */
export const PLAN_STEPS_MAX = 20_000;

/**
 * The most steps deep a drawn plan is, its root one deep: the deepest golden plan was 66 (measured 2026-12-07, a case
 * of one reader's own depth cut at 64), about four times less, and no reader that cuts its own depth reaches it.
 */
export const PLAN_DEPTH_MAX = 256;

/**
 * The most UTF-16 code units of a step's label, target or index, and of a costed plan's finding title or insight label
 * and value, the bound of a step's detail: a reader writes what distinguishes a step into its label, so a step that
 * reads a wide table names each column there. The longest label a shipped reader drew of a real plan held 24,414, a
 * scan of 500 columns with a filter and an order (measured 2026-12-08), and the longest golden one 97.
 */
export const PLAN_LABEL_MAX_CHARACTERS = 65_536;

/**
 * The most UTF-16 code units of a step's detail or filter, and of a costed plan's finding description: the longest
 * golden one held 245 (measured 2026-12-07), about 270 times less.
 */
export const PLAN_DETAIL_MAX_CHARACTERS = 65_536;

/**
 * The most UTF-8 bytes of a drawn plan's raw value as its JSON text: the largest golden one was 3,625 (measured
 * 2026-12-07), and the bound is a connection import's answer's.
 */
export const PLAN_RAW_MAX_BYTES = 4_194_304;

/** The most findings a costed plan holds: the most a golden plan held was 1 (measured 2026-12-07). */
export const PLAN_FINDINGS_MAX = 256;

/** The most insights a costed plan holds: the most a golden plan held was 3 (measured 2026-12-07). */
export const PLAN_INSIGHTS_MAX = 16;

/** The most UTF-16 code units of a plan's processed amount: the longest golden one held 4 (measured 2026-12-07). */
export const PLAN_PROCESSED_MAX_CHARACTERS = 64;

/**
 * The answer form of each slot whose answer the SDK states: a composed statement, a retry's match (whether a database
 * error is the one the retry answers, a boolean) and its rewrite (the statement to send instead, a composed
 * statement), a shape test's fragment, a schema name, the catalog rows a row mapper turns a catalog read's rows into, the estimates of a statistics read, the tables
 * of a catalog capture, a request reading, a dialect's request
 * (a tree click's, Generate Query's, a row action's, Generate Count Query's or Generate Test Data's, the last handed
 * Studio's value writer beside its scope) or an SQL engine's (a tree click's or
 * Generate Query's), a text or null where the function writes no request for the
 * object it was handed, a seed check's refusals, the text the query event log keeps of a statement, a confirmation
 * reading, a connection import's entries, a card check, a paste reading, a typed literal, a type read from a sample, a
 * bound edit's right-hand side, a column definition, one migration statement, the statements of a column change, a
 * CREATE TABLE's key clause, a discovered connection, an inventory check's answer, a resource connection, a plan
 * statement or its decline, a drawn plan, or a plan summary.
 */
export const FUNCTION_ANSWER_FORMS = Object.freeze({
  "/agent/overlay/dialect/catalogRead/compose/columns": "statement",
  "/agent/overlay/dialect/catalogRead/compose/relations": "statement",
  "/agent/overlay/dialect/catalogRead/compose/indexes": "statement",
  "/agent/overlay/dialect/catalogRead/compose/statistics": "statement",
  "/agent/overlay/dialect/catalogRead/declaredSchema": "schema",
  "/agent/overlay/dialect/catalogRead/retry/matches": "match",
  "/agent/overlay/dialect/catalogRead/retry/rewrite": "statement",
  "/agent/overlay/dialect/catalogRead/mapRows": "catalog-rows",
  "/agent/overlay/dialect/profileComposition/shapeTests/email": "fragment",
  "/agent/overlay/dialect/profileComposition/shapeTests/digitRun": "fragment",
  "/agent/overlay/dialect/statistics/build": "estimates",
  "/agent/overlay/dialect/catalogCapture/build": "tables",
  "/statementLanguageData/agent/request/reader": "request-reading",
  "/editor/dialect/requestFunctions/table": "request",
  "/editor/dialect/requestFunctions/select": "request",
  "/connection/connectionString/seedCheck": "seed-refusals",
  "/sqlText/redaction/reader": "kept-statement",
  "/statementLanguageData/confirmation/function": "confirmation-reading",
  "/connection/import/importer": "connection-import",
  "/editor/dialect/requestFunctions/rowAction": "request",
  "/statementLanguageData/agent/card/check": "card-check",
  "/connection/connectionString/paste/reader": "paste-reading",
  "/editor/dialect/requestFunctions/count": "request",
  "/sqlStatements/requestFunctions/table": "request",
  "/sqlStatements/requestFunctions/select": "request",
  "/sqlWriting/export/typedLiteral": "typed-literal",
  "/sqlWriting/export/declareFromSample": "declared-type",
  "/sqlWriting/inlineEdit/boundEdit": "bound-edit",
  "/migrationDdl/columnDef": "ddl-fragment",
  "/migrationDdl/dropIndex": "ddl-statement",
  "/migrationDdl/dropForeignKey": "ddl-statement",
  "/migrationDdl/addColumn": "ddl-statement",
  "/migrationDdl/dropColumn": "ddl-statement",
  "/migrationDdl/modifyColumn": "ddl-statements",
  "/sqlWriting/export/createTableKey/clause": "ddl-fragment",
  "/discovery/connection": "discovered-connection",
  "/statementLanguageData/agent/request/inventoryCheck": "inventory-check",
  "/resourceDiscovery/connection": "resource-connection",
  "/editor/plan/statement": "plan-statement",
  "/editor/plan/render": "plan",
  "/agent/overlay/dialect/planReading/summarise": "plan-summary",
  "/editor/dialect/requestFunctions/insert": "request",
} as const satisfies Partial<Record<FunctionTableSlot, string>>);

/** A slot whose answer form the SDK states. */
export type AnsweredFunctionSlot = keyof typeof FUNCTION_ANSWER_FORMS;

/** What each answer form reads as, once held to it. */
interface AnswerForms {
  readonly statement: string;
  readonly match: boolean;
  readonly fragment: string;
  readonly schema: string;
  readonly "catalog-rows": AgentCatalogRows;
  readonly estimates: ReadonlyMap<string, AgentTableEstimate>;
  readonly tables: ReadonlyMap<string, CapturedTable>;
  readonly "request-reading": RequestReading;
  readonly request: string | null;
  readonly "seed-refusals": readonly SeedRefusal[];
  readonly "kept-statement": string;
  readonly "confirmation-reading": ConfirmationReading;
  readonly "connection-import": ConnectionImportAnswer;
  readonly "card-check": AgentCardCheck;
  readonly "paste-reading": PasteReading;
  readonly "typed-literal": TypedLiteralAnswer;
  readonly "declared-type": string | null;
  readonly "bound-edit": string | null;
  readonly "ddl-fragment": string;
  readonly "ddl-statement": string;
  readonly "ddl-statements": readonly string[];
  readonly "discovered-connection": DiscoveredConnection;
  readonly "inventory-check": InventoryCheckAnswer;
  readonly "resource-connection": ResourceConnection;
  readonly "plan-statement": PlanStatementAnswer;
  readonly plan: Plan | null;
  readonly "plan-summary": AgentPlanSummary;
}

/** The answer of a function at `Slot`, once held to its form. */
export type FunctionAnswer<Slot extends AnsweredFunctionSlot> = AnswerForms[(typeof FUNCTION_ANSWER_FORMS)[Slot]];

/**
 * Why an answer is refused: a promise, where every slot answers synchronously; a value of another form; an empty text;
 * a text, a list or a map past its bound; a request holding a control character other than a line feed, or a seed
 * refusal's sentence, a confirmation refusal or a connection import's name or sentence holding any control character;
 * or either holding a format character or a line or paragraph separator.
 */
export type FunctionAnswerRefusal =
  | "thenable"
  | "wrong-form"
  | "empty"
  | "over-bound"
  | "control-character"
  | "format-character";

/** An answer held to its slot's form: the value Studio reads, or why it is refused. */
export type FunctionAnswerCheck<Slot extends AnsweredFunctionSlot> =
  | { readonly kind: "read"; readonly answer: FunctionAnswer<Slot> }
  | { readonly kind: "refused"; readonly refusal: FunctionAnswerRefusal };

/** The UTF-8 length of `value`, or more than `max` without encoding it where its UTF-16 length already is. */
function utf8Bytes(value: string, max: number): number {
  // Every UTF-16 code unit encodes to at least one byte, so a longer text is over the bound unread.
  if (value.length > max) return value.length;
  return new TextEncoder().encode(value).length;
}

/** A text answer held to a byte bound, or, with `characters`, to a character bound. */
function textRefusal(answer: unknown, max: number, characters = false): FunctionAnswerRefusal | undefined {
  if (typeof answer !== "string") return "wrong-form";
  if (answer.length === 0) return "empty";
  return (characters ? answer.length : utf8Bytes(answer, max)) > max ? "over-bound" : undefined;
}

/**
 * A control character of Unicode category Cc other than the line feed: U+0000 to U+0009, U+000B to U+001F and U+007F
 * to U+009F. A request is run or shown as it is written, so a carriage return, a tab or an escape could make the text
 * a reader sees differ from the text that runs.
 */
const REQUEST_CONTROL_CHARACTER = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;

/**
 * A format character of Unicode category Cf (a soft hyphen, a zero width character, a byte order mark, a bidirectional
 * mark, embedding, override or isolate, among others), or the line separator U+2028 or the paragraph separator U+2029.
 * Each is drawn as nothing or as a break where a reader looks for none, so the text a reader sees could differ from the
 * text that runs; a request's one line break is the line feed.
 */
const REQUEST_FORMAT_CHARACTER = /[\p{Cf}\u2028\u2029]/u;

/**
 * A request answer held to its form: null, a decline, is read; otherwise a text of at least one and at most
 * `DIALECT_REQUEST_MAX_BYTES` UTF-8 bytes holding no control character but a line feed, no format character and no
 * line or paragraph separator.
 */
function requestRefusal(answer: unknown): FunctionAnswerRefusal | undefined {
  if (answer === null) return undefined;
  const refusal = textRefusal(answer, DIALECT_REQUEST_MAX_BYTES);
  if (refusal !== undefined) return refusal;
  if (REQUEST_CONTROL_CHARACTER.test(answer as string)) return "control-character";
  return REQUEST_FORMAT_CHARACTER.test(answer as string) ? "format-character" : undefined;
}

/**
 * A text of the request form held to `max` UTF-8 bytes in place of the request's bound: a text of at least one byte
 * holding no control character but a line feed, no format character and no line or paragraph separator. A bound edit,
 * a column definition and a migration statement are written into a statement a reader sees before it runs, as a
 * request is.
 */
function sqlTextRefusal(answer: unknown, max: number): FunctionAnswerRefusal | undefined {
  const refusal = textRefusal(answer, max);
  if (refusal !== undefined) return refusal;
  if (REQUEST_CONTROL_CHARACTER.test(answer as string)) return "control-character";
  return REQUEST_FORMAT_CHARACTER.test(answer as string) ? "format-character" : undefined;
}

/**
 * A typed literal's answer held to its form (`TypedLiteralAnswer`): null; a literal of 1 to `SQL_LITERAL_MAX_BYTES`
 * UTF-8 bytes, any character allowed, since a literal quotes the cell's own data; or a plain record of exactly an own
 * data `unwritable`, a sentence of 1 to `SQL_UNWRITABLE_MAX_CHARACTERS` code units holding no control character, no
 * format character and no line or paragraph separator, answered as Studio's own frozen record. Read as `{ value }`,
 * since a literal is a text as a refusal is.
 */
function typedLiteralOf(answer: unknown): CaptureRead<TypedLiteralAnswer> {
  if (answer === null) return { value: null };
  if (typeof answer === "string") return textRefusal(answer, SQL_LITERAL_MAX_BYTES) ?? { value: answer };
  if (!isPlainRecord(answer) || !hasExactKeys(answer, ["unwritable"])) return "wrong-form";
  const stated = readOwn(answer, "unwritable");
  if (stated.kind !== "data") return "wrong-form";
  const refusal = textRefusal(stated.value, SQL_UNWRITABLE_MAX_CHARACTERS, true);
  if (refusal !== undefined) return refusal;
  const sentence = stated.value as string;
  if (SENTENCE_CONTROL_CHARACTER.test(sentence)) return "control-character";
  if (REQUEST_FORMAT_CHARACTER.test(sentence)) return "format-character";
  return { value: Object.freeze({ unwritable: sentence }) };
}

/**
 * A type read from a sample held to its form: null, or one line of 1 to `SQL_DECLARED_TYPE_MAX_CHARACTERS` code units
 * holding no control character, no format character and no line or paragraph separator, since it is written into a
 * line of a CREATE TABLE.
 */
function declaredTypeRefusal(answer: unknown): FunctionAnswerRefusal | undefined {
  if (answer === null) return undefined;
  const refusal = textRefusal(answer, SQL_DECLARED_TYPE_MAX_CHARACTERS, true);
  if (refusal !== undefined) return refusal;
  if (SENTENCE_CONTROL_CHARACTER.test(answer as string)) return "control-character";
  return REQUEST_FORMAT_CHARACTER.test(answer as string) ? "format-character" : undefined;
}

/**
 * A column change's statements held to their form: a plain list of 1 to `SQL_DDL_STATEMENTS_MAX` statements, its
 * length read before any item, each an own data item and a text `sqlTextRefusal` reads under `SQL_DDL_TEXT_MAX_BYTES`,
 * answered as Studio's own frozen copy.
 */
function ddlStatementsOf(answer: unknown): readonly string[] | FunctionAnswerRefusal {
  if (!isPlainList(answer)) return "wrong-form";
  const list: unknown[] = answer;
  if (list.length === 0) return "wrong-form";
  if (list.length > SQL_DDL_STATEMENTS_MAX) return "over-bound";
  const copy: string[] = [];
  for (let index = 0; index < list.length; index += 1) {
    const item = readOwn(list, String(index));
    if (item.kind !== "data") return "wrong-form";
    const refusal = sqlTextRefusal(item.value, SQL_DDL_TEXT_MAX_BYTES);
    if (refusal !== undefined) return refusal;
    copy.push(item.value as string);
  }
  return Object.freeze(copy);
}

/**
 * The size of `value` when it is a `Map` whose prototype is `Map.prototype`, read by that prototype's own size getter,
 * so neither an own `size` member nor a subclass's is read.
 */
function mapSize(value: unknown): number | undefined {
  if (typeof value !== "object" || value === null || Object.getPrototypeOf(value) !== Map.prototype) return undefined;
  const size = Object.getOwnPropertyDescriptor(Map.prototype, "size")?.get;
  return size === undefined ? undefined : (Reflect.apply(size, value, []) as number);
}

/** An own data member that is a finite number or null, or undefined where it is not. */
function estimateNumber(record: object, key: string): { readonly value: number | null } | undefined {
  const read = readOwn(record, key);
  if (read.kind !== "data") return undefined;
  const { value } = read;
  return value === null || (typeof value === "number" && Number.isFinite(value)) ? { value } : undefined;
}

/** A name a builder answers: a text of at most `ESTIMATE_NAME_MAX_CHARACTERS` characters. */
function isEstimateName(value: unknown): value is string {
  return typeof value === "string" && value.length <= ESTIMATE_NAME_MAX_CHARACTERS;
}

/** One column estimate as Studio's own frozen object, or undefined where it is not of the form. */
function columnEstimate(value: unknown): AgentColumnEstimate | undefined {
  if (!isPlainRecord(value)) return undefined;
  const column = readOwn(value, "column");
  const distinct = estimateNumber(value, "distinct");
  const nullFraction = estimateNumber(value, "nullFraction");
  if (column.kind !== "data" || !isEstimateName(column.value) || distinct === undefined || nullFraction === undefined) {
    return undefined;
  }
  return Object.freeze({ column: column.value, distinct: distinct.value, nullFraction: nullFraction.value });
}

/**
 * The estimates a statistics builder answered for `rows` rows, copied into Studio's own map of frozen plain objects:
 * a `Map` of at most `rows` entries, each keyed by a name of at most `ESTIMATE_NAME_MAX_CHARACTERS` characters, each
 * value a plain record of `estimatedRows`, a finite number or null, and `columns`, a list of plain records of `column`,
 * `distinct` and `nullFraction`, at most `rows` column estimates in all, since a builder keeps no row it was not given.
 * Members besides these are not copied.
 */
function estimatesOf(
  answer: unknown,
  rows: number,
): { readonly map: ReadonlyMap<string, AgentTableEstimate> } | FunctionAnswerRefusal {
  const size = mapSize(answer);
  if (size === undefined) return "wrong-form";
  if (size > rows) return "over-bound";
  const copy = new Map<string, AgentTableEstimate>();
  let columnCount = 0;
  for (const [name, value] of Reflect.apply(Map.prototype.entries, answer, []) as Iterable<[unknown, unknown]>) {
    if (!isEstimateName(name) || !isPlainRecord(value)) return "wrong-form";
    const estimatedRows = estimateNumber(value, "estimatedRows");
    const columns = readOwn(value, "columns");
    if (estimatedRows === undefined || columns.kind !== "data" || !Array.isArray(columns.value)) return "wrong-form";
    const list: unknown[] = columns.value;
    columnCount += list.length;
    if (columnCount > rows) return "over-bound";
    const read: AgentColumnEstimate[] = [];
    for (let index = 0; index < list.length; index += 1) {
      const item = readOwn(list, String(index));
      const estimate = item.kind === "data" ? columnEstimate(item.value) : undefined;
      if (estimate === undefined) return "wrong-form";
      read.push(estimate);
    }
    copy.set(name, Object.freeze({ estimatedRows: estimatedRows.value, columns: Object.freeze(read) }));
  }
  return { map: copy };
}

/** A catalog row's cell a row mapper answers: a text, a finite number, a boolean or null. */
function isCatalogCell(value: unknown): boolean {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

/** One catalog row as Studio's own frozen plain object, or undefined where it is not of the form. */
function catalogRow(value: unknown, fields: ReadonlySet<string>): Readonly<Record<string, unknown>> | undefined {
  if (!isPlainRecord(value)) return undefined;
  const copy: Record<string, unknown> = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !fields.has(key)) return undefined;
    const cell = readOwn(value, key);
    if (cell.kind !== "data" || !isCatalogCell(cell.value)) return undefined;
    copy[key] = cell.value;
  }
  return Object.freeze(copy);
}

/**
 * The catalog rows a row mapper answered for `rows` rows, copied into Studio's own frozen plain object: a plain record
 * of `fields`, a list of at most `ANSWER_LIST_MAX.columns` distinct non-empty texts, and `rows`, a list of at most
 * `rows` plain records, since a mapper keeps no row it was not given, each keyed only by names of `fields` and each cell
 * a text, a finite number, a boolean or null. A field a row leaves out is absent from its copy, and members besides
 * these two are not copied.
 */
function catalogRowsOf(answer: unknown, rows: number): AgentCatalogRows | FunctionAnswerRefusal {
  if (!isPlainRecord(answer)) return "wrong-form";
  const fields = captureList(answer, "fields", ANSWER_LIST_MAX.columns, (value) =>
    typeof value === "string" && value.length > 0 ? { value } : "wrong-form",
  );
  if (typeof fields === "string") return fields;
  const named = new Set(fields.value);
  if (named.size !== fields.value.length) return "wrong-form";
  const read = captureList(answer, "rows", rows, (value) => {
    const row = catalogRow(value, named);
    return row === undefined ? "wrong-form" : { value: row };
  });
  if (typeof read === "string") return read;
  return Object.freeze({ fields: fields.value, rows: read.value });
}

/** A value read where a capture answers a member, or why it is refused. */
type CaptureRead<T> = { readonly value: T } | FunctionAnswerRefusal;

/** A text of at most `max` characters, at an own data member that is required unless `optional`. */
function captureText(record: object, key: string, max: number, optional = false): CaptureRead<string | undefined> {
  const read = readOwn(record, key);
  if (read.kind === "accessor") return "wrong-form";
  if (read.kind === "absent" || read.value === undefined) return optional ? { value: undefined } : "wrong-form";
  if (typeof read.value !== "string") return "wrong-form";
  return read.value.length > max ? "over-bound" : { value: read.value };
}

/** A boolean at an own data member that is required unless `optional`. */
function captureBoolean(record: object, key: string, optional = false): CaptureRead<boolean | undefined> {
  const read = readOwn(record, key);
  if (read.kind === "accessor") return "wrong-form";
  if (read.kind === "absent" || read.value === undefined) return optional ? { value: undefined } : "wrong-form";
  return typeof read.value === "boolean" ? { value: read.value } : "wrong-form";
}

/**
 * The list at the own data member `key` of `record`, at most `max` items, each read by its own index descriptor and
 * held by `item`, as a frozen list of what `item` answered; a hole is refused.
 */
function captureList<T>(
  record: object,
  key: string,
  max: number,
  item: (value: unknown) => CaptureRead<T>,
): CaptureRead<readonly T[]> {
  const read = readOwn(record, key);
  if (read.kind !== "data" || !Array.isArray(read.value)) return "wrong-form";
  const list: unknown[] = read.value;
  if (list.length > max) return "over-bound";
  const copy: T[] = [];
  for (let index = 0; index < list.length; index += 1) {
    const at = readOwn(list, String(index));
    if (at.kind !== "data") return "wrong-form";
    const held = item(at.value);
    if (typeof held === "string") return held;
    copy.push(held.value);
  }
  return { value: Object.freeze(copy) };
}

/** The members of `entries` whose value is defined, as one frozen record. */
function definedRecord<T>(entries: readonly (readonly [string, unknown])[]): T {
  return Object.freeze(Object.fromEntries(entries.filter(([, value]) => value !== undefined))) as T;
}

/** One column a capture answered, as Studio's own frozen record of `ColumnSchema`'s members. */
function capturedColumn(value: unknown): CaptureRead<ColumnSchema> {
  if (!isPlainRecord(value)) return "wrong-form";
  const name = captureText(value, "name", CAPTURE_NAME_MAX_CHARACTERS);
  const type = captureText(value, "type", CAPTURE_TEXT_MAX_CHARACTERS);
  const baseType = captureText(value, "baseType", CAPTURE_TEXT_MAX_CHARACTERS, true);
  const declaredType = captureText(value, "declaredType", CAPTURE_TEXT_MAX_CHARACTERS, true);
  const nullable = captureBoolean(value, "nullable");
  const isPrimary = captureBoolean(value, "isPrimary");
  const defaultValue = captureText(value, "defaultValue", CAPTURE_TEXT_MAX_CHARACTERS, true);
  const defaultExpression = captureText(value, "defaultExpression", CAPTURE_TEXT_MAX_CHARACTERS, true);
  const provenance = captureText(value, "provenance", CAPTURE_NAME_MAX_CHARACTERS, true);
  const projectable = captureBoolean(value, "projectable", true);
  const reads = {
    name,
    type,
    baseType,
    declaredType,
    nullable,
    isPrimary,
    defaultValue,
    defaultExpression,
    provenance,
    projectable,
  };
  const entries: [string, unknown][] = [];
  for (const [key, read] of Object.entries(reads)) {
    if (typeof read === "string") return read;
    entries.push([key, read.value]);
  }
  if (typeof provenance !== "string" && provenance.value !== undefined && provenance.value !== "sampled") {
    return "wrong-form";
  }
  return { value: definedRecord<ColumnSchema>(entries) };
}

/** One index a capture answered, as Studio's own frozen record of `IndexSchema`'s members. */
function capturedIndex(value: unknown): CaptureRead<IndexSchema> {
  if (!isPlainRecord(value)) return "wrong-form";
  const name = captureText(value, "name", CAPTURE_NAME_MAX_CHARACTERS);
  if (typeof name === "string") return name;
  const columns = captureList(value, "columns", ANSWER_LIST_MAX.columns, (column) =>
    typeof column !== "string"
      ? "wrong-form"
      : column.length > CAPTURE_TEXT_MAX_CHARACTERS
        ? "over-bound"
        : { value: column },
  );
  if (typeof columns === "string") return columns;
  const unique = captureBoolean(value, "unique");
  if (typeof unique === "string") return unique;
  // The SDK's `IndexSchema` types its columns as a mutable list, as Studio's own type has them; the copy is frozen.
  return {
    value: Object.freeze({ name: name.value, columns: columns.value as string[], unique: unique.value }) as IndexSchema,
  };
}

/** One foreign key a capture answered, as Studio's own frozen record of `ForeignKeySchema`'s members. */
function capturedForeignKey(value: unknown): CaptureRead<ForeignKeySchema> {
  if (!isPlainRecord(value)) return "wrong-form";
  const entries: [string, unknown][] = [];
  for (const key of ["columnName", "referencedTable", "referencedColumn"]) {
    const read = captureText(value, key, CAPTURE_NAME_MAX_CHARACTERS);
    if (typeof read === "string") return read;
    entries.push([key, read.value]);
  }
  return { value: definedRecord<ForeignKeySchema>(entries) };
}

/** The count of rows over every kind in the map of lists a capture builder was called with, the caller's own map. */
function rowCount(rows: unknown): number {
  if (mapSize(rows) === undefined) return 0;
  let count = 0;
  for (const list of Reflect.apply(Map.prototype.values, rows, []) as Iterable<unknown>) {
    if (Array.isArray(list)) count += list.length;
  }
  return count;
}

/**
 * The tables a capture builder answered for `rows` rows in all, copied into Studio's own map of frozen plain objects:
 * a `Map` whose prototype is `Map.prototype` and that holds no own member, of at most `rows` entries, since a builder
 * names no table it read no row of; each keyed by a text of at most `CAPTURE_NAME_MAX_CHARACTERS` characters, each
 * value a plain record whose `name` equals its key, whose `kind` is absent or such a text, and whose `columns`,
 * `indexes` and `foreignKeys` are lists of the members of `ColumnSchema`, `IndexSchema` and `ForeignKeySchema`, each list
 * at most its bound in an object detail (`ANSWER_LIST_MAX`). A name is at most `CAPTURE_NAME_MAX_CHARACTERS`
 * characters and any other text at most `CAPTURE_TEXT_MAX_CHARACTERS`. An optional member present as undefined is read
 * as absent, and members besides these are not copied.
 */
function tablesOf(
  answer: unknown,
  rows: number,
): { readonly map: ReadonlyMap<string, CapturedTable> } | FunctionAnswerRefusal {
  const size = mapSize(answer);
  if (size === undefined || Reflect.ownKeys(answer as object).length !== 0) return "wrong-form";
  if (size > rows) return "over-bound";
  const copy = new Map<string, CapturedTable>();
  for (const [key, value] of Reflect.apply(Map.prototype.entries, answer, []) as Iterable<[unknown, unknown]>) {
    if (typeof key !== "string" || !isPlainRecord(value)) return "wrong-form";
    if (key.length > CAPTURE_NAME_MAX_CHARACTERS) return "over-bound";
    const name = captureText(value, "name", CAPTURE_NAME_MAX_CHARACTERS);
    if (typeof name === "string") return name;
    if (name.value !== key) return "wrong-form";
    const kind = captureText(value, "kind", CAPTURE_NAME_MAX_CHARACTERS, true);
    if (typeof kind === "string") return kind;
    const columns = captureList(value, "columns", ANSWER_LIST_MAX.columns, capturedColumn);
    if (typeof columns === "string") return columns;
    const indexes = captureList(value, "indexes", ANSWER_LIST_MAX.indexes, capturedIndex);
    if (typeof indexes === "string") return indexes;
    const foreignKeys = captureList(value, "foreignKeys", ANSWER_LIST_MAX.foreignKeys, capturedForeignKey);
    if (typeof foreignKeys === "string") return foreignKeys;
    copy.set(
      key,
      Object.freeze({
        name: key,
        ...(kind.value !== undefined && { kind: kind.value }),
        columns: columns.value,
        indexes: indexes.value,
        foreignKeys: foreignKeys.value,
      }),
    );
  }
  return { map: copy };
}

/**
 * A request reading, held to its form and copied into Studio's own frozen record: a plain record whose own keys are
 * exactly `admitted`, a boolean, and, where it is true, `identity`, a text of 1 to `REQUEST_IDENTITY_MAX_CHARACTERS`
 * code units, or, where it is false, `refusal`, a text of the refusal code form. Each is read by its own data
 * descriptor, so a getter is refused and never called. Whether the code is one the language declares is its caller's to
 * read, since the reader is handed the request alone.
 */
function readingOf(answer: unknown): RequestReading | FunctionAnswerRefusal {
  if (!isPlainRecord(answer)) return "wrong-form";
  const admitted = readOwn(answer, "admitted");
  if (admitted.kind !== "data" || typeof admitted.value !== "boolean") return "wrong-form";
  const member = admitted.value ? "identity" : "refusal";
  const keys = Reflect.ownKeys(answer);
  if (keys.length !== 2 || !keys.includes(member)) return "wrong-form";
  const read = readOwn(answer, member);
  if (read.kind !== "data" || typeof read.value !== "string") return "wrong-form";
  if (admitted.value) {
    const refusal = textRefusal(read.value, REQUEST_IDENTITY_MAX_CHARACTERS, true);
    return refusal ?? Object.freeze({ admitted: true, identity: read.value });
  }
  return read.value.length <= REFUSAL_CODE_MAX_CHARACTERS && REFUSAL_CODE.test(read.value)
    ? Object.freeze({ admitted: false, refusal: read.value })
    : "wrong-form";
}

/**
 * A control character of Unicode category Cc, the line feed included: a seed refusal's sentence is shown as one line of
 * a load refusal, which the server log and the admin seed report show as written.
 */
const SENTENCE_CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * A seed check's refusals, held to their form and copied into Studio's own frozen list of frozen records: an `Array`
 * whose prototype is `Array.prototype`, of at most `SEED_REFUSALS_MAX` items, each index an own data property, no hole;
 * each item a plain record whose own keys are exactly `field` and `sentence`, each an own data property: `field` a text
 * of the connection field name form, and `sentence` a text of 1 to `SEED_REFUSAL_SENTENCE_MAX_CHARACTERS` code units
 * holding no control character, no format character and no line or paragraph separator. Whether the field is one the
 * engine's seed entry may write is its caller's to read, since the check's engine is not handed here.
 */
function seedRefusalsOf(answer: unknown): readonly SeedRefusal[] | FunctionAnswerRefusal {
  if (!Array.isArray(answer) || Object.getPrototypeOf(answer) !== Array.prototype) return "wrong-form";
  const list: unknown[] = answer;
  if (list.length > SEED_REFUSALS_MAX) return "over-bound";
  const copy: SeedRefusal[] = [];
  for (let index = 0; index < list.length; index += 1) {
    const item = readOwn(list, String(index));
    if (item.kind !== "data" || !isPlainRecord(item.value)) return "wrong-form";
    const keys = Reflect.ownKeys(item.value);
    if (keys.length !== 2 || !keys.includes("field") || !keys.includes("sentence")) return "wrong-form";
    const field = readOwn(item.value, "field");
    const sentence = readOwn(item.value, "sentence");
    if (field.kind !== "data" || typeof field.value !== "string" || !SEED_REFUSAL_FIELD.test(field.value)) {
      return "wrong-form";
    }
    if (sentence.kind !== "data") return "wrong-form";
    const refusal = textRefusal(sentence.value, SEED_REFUSAL_SENTENCE_MAX_CHARACTERS, true);
    if (refusal !== undefined) return refusal;
    const text = sentence.value as string;
    if (SENTENCE_CONTROL_CHARACTER.test(text)) return "control-character";
    if (REQUEST_FORMAT_CHARACTER.test(text)) return "format-character";
    copy.push(Object.freeze({ field: field.value, sentence: text }));
  }
  return Object.freeze(copy);
}

/** Whether `value` is an `Array` whose prototype is `Array.prototype`, so no subclass's member is ever read. */
function isPlainList(value: unknown): value is unknown[] {
  return Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype;
}

/** Whether the own keys of `record` are exactly `keys`, in any order. */
function hasExactKeys(record: object, keys: readonly string[]): boolean {
  const own = Reflect.ownKeys(record);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}

/**
 * The texts of a plain list, each an own data property of at most `max` code units and at least one, as Studio's own
 * frozen copy, or why it is refused: a list of another kind, a hole, an accessor or an item that is no text is of
 * another form, an empty item `empty`, and a list past `most` items or an item past `max` code units `over-bound`.
 */
function textListOf(value: unknown, most: number, max: number): readonly string[] | FunctionAnswerRefusal {
  if (!isPlainList(value)) return "wrong-form";
  if (value.length > most) return "over-bound";
  const copy: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const item = readOwn(value, String(index));
    if (item.kind !== "data") return "wrong-form";
    const refusal = textRefusal(item.value, max, true);
    if (refusal !== undefined) return refusal;
    copy.push(item.value as string);
  }
  return Object.freeze(copy);
}

/**
 * A confirmation reader's typed ask, held to its form and copied into Studio's own frozen record: a plain record whose
 * own keys are exactly `type` and, for `text`, `text`, a text of 1 to `CONFIRMATION_TYPED_TEXT_MAX_CHARACTERS` code
 * units, or, for `connection-name`, `targets`, a plain list of at most `CONFIRMATION_TARGETS_MAX` texts of 1 to
 * `CONFIRMATION_TARGET_MAX_CHARACTERS` code units, empty allowed. Neither text is held to a character rule: the person
 * types the text exactly, and a target is listed as the statement writes it.
 */
function typedAskOf(value: unknown): ConfirmationTypedAsk | FunctionAnswerRefusal {
  if (!isPlainRecord(value)) return "wrong-form";
  const type = readOwn(value, "type");
  if (type.kind !== "data") return "wrong-form";
  if (type.value === "text") {
    if (!hasExactKeys(value, ["type", "text"])) return "wrong-form";
    const text = readOwn(value, "text");
    if (text.kind !== "data") return "wrong-form";
    const refusal = textRefusal(text.value, CONFIRMATION_TYPED_TEXT_MAX_CHARACTERS, true);
    return refusal ?? Object.freeze({ type: "text", text: text.value as string });
  }
  if (type.value === "connection-name") {
    if (!hasExactKeys(value, ["type", "targets"])) return "wrong-form";
    const targets = readOwn(value, "targets");
    if (targets.kind !== "data") return "wrong-form";
    const list = textListOf(targets.value, CONFIRMATION_TARGETS_MAX, CONFIRMATION_TARGET_MAX_CHARACTERS);
    return typeof list === "string" ? list : Object.freeze({ type: "connection-name", targets: list });
  }
  return "wrong-form";
}

/**
 * The operations of a confirmation reading, held to their form and copied into Studio's own frozen list: a plain list
 * of at most 256 texts of the schema's `operationName` form, no name twice. Whether each is one its language declares
 * is its caller's to read, since the reader is handed the statement alone.
 */
function operationsOf(value: unknown): readonly string[] | FunctionAnswerRefusal {
  const list = textListOf(value, CONFIRMATION_OPERATIONS_MAX, OPERATION_NAME_MAX_CHARACTERS);
  if (typeof list === "string") return list;
  if (!list.every((name) => OPERATION_NAME.test(name))) return "wrong-form";
  return new Set(list).size === list.length ? list : "wrong-form";
}

/**
 * A confirmation reading, held to its form and copied into Studio's own frozen record: a plain record whose own `kind`
 * is one of three, each with exactly its own keys, every member read by its own data descriptor, so a getter is
 * refused and never called:
 * - `operations`: `operations` as `operationsOf` reads it, and `typed` only where the list is not empty, as
 *   `typedAskOf` reads it, since a statement that runs no operation that asks has nothing to type;
 * - `unreadable`: no other key;
 * - `refusal`: `sentence`, a text of 1 to `CONFIRMATION_REFUSAL_MAX_CHARACTERS` code units holding no control
 *   character, no format character and no line or paragraph separator, as a seed refusal's sentence.
 */
function confirmationReadingOf(answer: unknown): ConfirmationReading | FunctionAnswerRefusal {
  if (!isPlainRecord(answer)) return "wrong-form";
  const kind = readOwn(answer, "kind");
  if (kind.kind !== "data") return "wrong-form";
  if (kind.value === "unreadable") {
    return hasExactKeys(answer, ["kind"]) ? Object.freeze({ kind: "unreadable" }) : "wrong-form";
  }
  if (kind.value === "refusal") {
    if (!hasExactKeys(answer, ["kind", "sentence"])) return "wrong-form";
    const sentence = readOwn(answer, "sentence");
    if (sentence.kind !== "data") return "wrong-form";
    const refusal = textRefusal(sentence.value, CONFIRMATION_REFUSAL_MAX_CHARACTERS, true);
    if (refusal !== undefined) return refusal;
    const text = sentence.value as string;
    if (SENTENCE_CONTROL_CHARACTER.test(text)) return "control-character";
    if (REQUEST_FORMAT_CHARACTER.test(text)) return "format-character";
    return Object.freeze({ kind: "refusal", sentence: text });
  }
  if (kind.value !== "operations") return "wrong-form";
  const typedStated = Reflect.ownKeys(answer).includes("typed");
  if (!hasExactKeys(answer, typedStated ? ["kind", "operations", "typed"] : ["kind", "operations"])) {
    return "wrong-form";
  }
  const listed = readOwn(answer, "operations");
  if (listed.kind !== "data") return "wrong-form";
  const operations = operationsOf(listed.value);
  if (typeof operations === "string") return operations;
  if (!typedStated) return Object.freeze({ kind: "operations", operations });
  if (operations.length === 0) return "wrong-form";
  const stated = readOwn(answer, "typed");
  if (stated.kind !== "data") return "wrong-form";
  const typed = typedAskOf(stated.value);
  return typeof typed === "string" ? typed : Object.freeze({ kind: "operations", operations, typed });
}

/** The schema's TLS modes, keyed so a mode the schema adds fails the typecheck until an import may name it. */
const IMPORT_TLS_MODES: Readonly<Record<TlsMode, true>> = Object.freeze({
  disable: true,
  require: true,
  "verify-system": true,
  "verify-ca": true,
  "verify-full": true,
});

/** The SSL settings an entry may fill, the keys of `ConnectionImportSsl`. */
const IMPORT_SSL_KEYS: readonly string[] = Object.freeze(["mode", "caCert", "clientCert", "clientKey"]);

/** What reading a connection import's answer has counted so far: the code units of every text it holds. */
interface ImportCount {
  characters: number;
}

/**
 * A one-line name or sentence of a connection import, held to its form: a text of 1 to `max` code units holding no
 * control character, no format character and no line or paragraph separator, counted into `count`.
 */
function importLine(value: unknown, max: number, count: ImportCount): CaptureRead<string> {
  const refusal = textRefusal(value, max, true);
  if (refusal !== undefined) return refusal;
  const text = value as string;
  if (SENTENCE_CONTROL_CHARACTER.test(text)) return "control-character";
  if (REQUEST_FORMAT_CHARACTER.test(text)) return "format-character";
  count.characters += text.length;
  return { value: text };
}

/**
 * A value an entry fills, a field's or an SSL setting's, held to form and length alone: a text of 0 to
 * `CONNECTION_IMPORT_VALUE_MAX_CHARACTERS` code units, counted into `count`. Its content is the dialog's to judge, as
 * it judges a typed value.
 */
function importValue(value: unknown, count: ImportCount): CaptureRead<string> {
  if (typeof value !== "string") return "wrong-form";
  if (value.length > CONNECTION_IMPORT_VALUE_MAX_CHARACTERS) return "over-bound";
  count.characters += value.length;
  return { value };
}

/** The one-line sentences of a plain list of at most `most`, as Studio's own frozen copy, counted into `count`. */
function importLines(value: unknown, most: number, count: ImportCount): CaptureRead<readonly string[]> {
  if (!isPlainList(value)) return "wrong-form";
  if (value.length > most) return "over-bound";
  const copy: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const item = readOwn(value, String(index));
    if (item.kind !== "data") return "wrong-form";
    const line = importLine(item.value, CONNECTION_IMPORT_SENTENCE_MAX_CHARACTERS, count);
    if (typeof line === "string") return line;
    copy.push(line.value);
  }
  return { value: Object.freeze(copy) };
}

/**
 * An entry's fields: a plain record of at most `CONNECTION_IMPORT_FIELDS_MAX` own data members, each keyed by a name of
 * the connection field name form and holding a value `importValue` reads, as Studio's own frozen copy. Whether each is
 * a field its engine takes is its caller's to read, since the reader's engine is not handed here.
 */
function importFields(value: unknown, count: ImportCount): CaptureRead<Readonly<Record<string, string>>> {
  if (!isPlainRecord(value)) return "wrong-form";
  const keys = Reflect.ownKeys(value);
  if (keys.length > CONNECTION_IMPORT_FIELDS_MAX) return "over-bound";
  const copy: [string, string][] = [];
  for (const key of keys) {
    if (typeof key !== "string" || !SEED_REFUSAL_FIELD.test(key)) return "wrong-form";
    const member = readOwn(value, key);
    if (member.kind !== "data") return "wrong-form";
    const read = importValue(member.value, count);
    if (typeof read === "string") return read;
    count.characters += key.length;
    copy.push([key, read.value]);
  }
  return { value: Object.freeze(Object.fromEntries(copy)) };
}

/**
 * An entry's SSL settings: a plain record whose own keys are among `mode`, `caCert`, `clientCert` and `clientKey`, each
 * an own data member, `mode` one of the schema's TLS modes and each other a value `importValue` reads, as Studio's own
 * frozen copy.
 */
function importSsl(value: unknown, count: ImportCount): CaptureRead<ConnectionImportSsl> {
  if (!isPlainRecord(value)) return "wrong-form";
  const copy: [string, string][] = [];
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !IMPORT_SSL_KEYS.includes(key)) return "wrong-form";
    const member = readOwn(value, key);
    if (member.kind !== "data") return "wrong-form";
    if (key === "mode" && !(typeof member.value === "string" && Object.hasOwn(IMPORT_TLS_MODES, member.value))) {
      return "wrong-form";
    }
    const read = importValue(member.value, count);
    if (typeof read === "string") return read;
    copy.push([key, read.value]);
  }
  return { value: Object.freeze(Object.fromEntries(copy)) as ConnectionImportSsl };
}

/**
 * One entry of a connection import: a plain record whose own keys are exactly `name`, `fields` and `notices`, and
 * `ssl` where the entry fills any SSL setting, every member an own data property: `name` a one-line text of 1 to
 * `CONNECTION_IMPORT_NAME_MAX_CHARACTERS` code units, `fields` as `importFields` reads them, `ssl` as `importSsl` reads
 * it, and `notices` a plain list of at most `CONNECTION_IMPORT_NOTICES_MAX` one-line sentences.
 */
function importEntry(value: unknown, count: ImportCount): CaptureRead<ConnectionImportEntry> {
  if (!isPlainRecord(value)) return "wrong-form";
  const sslStated = Reflect.ownKeys(value).includes("ssl");
  if (!hasExactKeys(value, sslStated ? ["name", "fields", "ssl", "notices"] : ["name", "fields", "notices"])) {
    return "wrong-form";
  }
  const statedName = readOwn(value, "name");
  const statedFields = readOwn(value, "fields");
  const statedNotices = readOwn(value, "notices");
  const statedSsl = sslStated ? readOwn(value, "ssl") : undefined;
  if (statedName.kind !== "data" || statedFields.kind !== "data" || statedNotices.kind !== "data") return "wrong-form";
  if (statedSsl !== undefined && statedSsl.kind !== "data") return "wrong-form";
  const name = importLine(statedName.value, CONNECTION_IMPORT_NAME_MAX_CHARACTERS, count);
  if (typeof name === "string") return name;
  const fields = importFields(statedFields.value, count);
  if (typeof fields === "string") return fields;
  const ssl = statedSsl === undefined ? undefined : importSsl(statedSsl.value, count);
  if (typeof ssl === "string") return ssl;
  const notices = importLines(statedNotices.value, CONNECTION_IMPORT_NOTICES_MAX, count);
  if (typeof notices === "string") return notices;
  return {
    value: Object.freeze({
      name: name.value,
      fields: fields.value,
      ...(ssl === undefined ? {} : { ssl: ssl.value }),
      notices: notices.value,
    }),
  };
}

/**
 * A connection import's answer, held to its form and bounds and copied into Studio's own frozen record: a plain record
 * whose own keys are exactly `entries`, a plain list of at most `CONNECTION_IMPORT_ENTRIES_MAX` entries each as
 * `importEntry` reads it, and `refusals`, a plain list of at most `CONNECTION_IMPORT_REFUSALS_MAX` one-line sentences;
 * every list item an own data property, no hole, and every text it holds at most
 * `CONNECTION_IMPORT_ANSWER_MAX_CHARACTERS` code units in all. A name, a notice and a refusal are one line with no
 * control or format character, since each is drawn as written; a value is held to form and length only.
 */
function connectionImportOf(answer: unknown): ConnectionImportAnswer | FunctionAnswerRefusal {
  if (!isPlainRecord(answer) || !hasExactKeys(answer, ["entries", "refusals"])) return "wrong-form";
  const listed = readOwn(answer, "entries");
  const refused = readOwn(answer, "refusals");
  if (listed.kind !== "data" || refused.kind !== "data" || !isPlainList(listed.value)) return "wrong-form";
  const list: unknown[] = listed.value;
  if (list.length > CONNECTION_IMPORT_ENTRIES_MAX) return "over-bound";
  const count: ImportCount = { characters: 0 };
  const entries: ConnectionImportEntry[] = [];
  for (let index = 0; index < list.length; index += 1) {
    const item = readOwn(list, String(index));
    if (item.kind !== "data") return "wrong-form";
    const entry = importEntry(item.value, count);
    if (typeof entry === "string") return entry;
    if (count.characters > CONNECTION_IMPORT_ANSWER_MAX_CHARACTERS) return "over-bound";
    entries.push(entry.value);
  }
  const refusals = importLines(refused.value, CONNECTION_IMPORT_REFUSALS_MAX, count);
  if (typeof refusals === "string") return refusals;
  if (count.characters > CONNECTION_IMPORT_ANSWER_MAX_CHARACTERS) return "over-bound";
  return Object.freeze({ entries: Object.freeze(entries), refusals: refusals.value });
}

/**
 * A paste reading's fields: a plain record of at most `CONNECTION_PASTE_FIELDS_MAX` own data members, each keyed by a
 * name of the connection field name form and holding a text of at most `CONNECTION_PASTE_VALUE_MAX_CHARACTERS` code
 * units, `sslMode` one of the schema's TLS modes, as Studio's own frozen copy. Whether each is a field its engine takes
 * is its caller's to read, since the reader's engine is not handed here.
 */
function pasteFields(value: unknown): CaptureRead<Readonly<Record<string, string>>> {
  if (!isPlainRecord(value)) return "wrong-form";
  const keys = Reflect.ownKeys(value);
  if (keys.length > CONNECTION_PASTE_FIELDS_MAX) return "over-bound";
  const copy: [string, string][] = [];
  for (const key of keys) {
    if (typeof key !== "string" || !SEED_REFUSAL_FIELD.test(key)) return "wrong-form";
    const member = readOwn(value, key);
    if (member.kind !== "data" || typeof member.value !== "string") return "wrong-form";
    if (member.value.length > CONNECTION_PASTE_VALUE_MAX_CHARACTERS) return "over-bound";
    if (key === "sslMode" && !Object.hasOwn(IMPORT_TLS_MODES, member.value)) return "wrong-form";
    copy.push([key, member.value]);
  }
  return { value: Object.freeze(Object.fromEntries(copy)) };
}

/** The one-line sentences of a plain list of at most `CONNECTION_PASTE_SENTENCES_MAX`, as Studio's own frozen copy. */
function pasteLines(value: unknown): CaptureRead<readonly string[]> {
  return importLines(value, CONNECTION_PASTE_SENTENCES_MAX, { characters: 0 });
}

/** The reading of a paste reader that does not read the text, one frozen value. */
const UNCLAIMED_PASTE: PasteReading = Object.freeze({ outcome: "unclaimed" });

/**
 * A paste reading, held to its form and bounds and copied into Studio's own frozen record: a plain record whose own
 * `outcome` member is `unclaimed` alone; `read` beside exactly `fields` as `pasteFields` reads them and `notices` and
 * `cautions`, each a plain list of at most `CONNECTION_PASTE_SENTENCES_MAX` one-line sentences; or `refused` beside
 * exactly `sentence`, one line, and `discardPaste`, a boolean. Every member is an own data property, and a sentence
 * holds no control or format character, since each is drawn as written.
 */
function pasteReadingOf(answer: unknown): PasteReading | FunctionAnswerRefusal {
  if (!isPlainRecord(answer)) return "wrong-form";
  const outcome = readOwn(answer, "outcome");
  if (outcome.kind !== "data") return "wrong-form";
  if (outcome.value === "unclaimed") return hasExactKeys(answer, ["outcome"]) ? UNCLAIMED_PASTE : "wrong-form";
  if (outcome.value === "refused") {
    if (!hasExactKeys(answer, ["outcome", "sentence", "discardPaste"])) return "wrong-form";
    const stated = readOwn(answer, "sentence");
    const discard = readOwn(answer, "discardPaste");
    if (stated.kind !== "data" || discard.kind !== "data" || typeof discard.value !== "boolean") return "wrong-form";
    const sentence = importLine(stated.value, CONNECTION_PASTE_SENTENCE_MAX_CHARACTERS, { characters: 0 });
    if (typeof sentence === "string") return sentence;
    return Object.freeze({ outcome: "refused", sentence: sentence.value, discardPaste: discard.value });
  }
  if (outcome.value !== "read" || !hasExactKeys(answer, ["outcome", "fields", "notices", "cautions"])) {
    return "wrong-form";
  }
  const statedFields = readOwn(answer, "fields");
  const statedNotices = readOwn(answer, "notices");
  const statedCautions = readOwn(answer, "cautions");
  if (statedFields.kind !== "data" || statedNotices.kind !== "data" || statedCautions.kind !== "data") {
    return "wrong-form";
  }
  const fields = pasteFields(statedFields.value);
  if (typeof fields === "string") return fields;
  const notices = pasteLines(statedNotices.value);
  if (typeof notices === "string") return notices;
  const cautions = pasteLines(statedCautions.value);
  if (typeof cautions === "string") return cautions;
  return Object.freeze({ outcome: "read", fields: fields.value, notices: notices.value, cautions: cautions.value });
}

/**
 * One refusal of a card check, held to its form and copied into Studio's own frozen record: a plain record whose own
 * keys are exactly `code` and, where stated, `field`, each an own data property: `code` a text of the refusal code
 * form of at most 32 characters, `field` a text of the card path form (`CARD_FIELD_PATH`). Whether the code is one the
 * card declares and the path a leaf it states is its caller's to read, since the check is handed the values alone.
 */
function cardCheckRefusalOf(value: unknown): AgentCardCheckRefusal | FunctionAnswerRefusal {
  if (!isPlainRecord(value)) return "wrong-form";
  const stated = Reflect.ownKeys(value).includes("field");
  if (!hasExactKeys(value, stated ? ["code", "field"] : ["code"])) return "wrong-form";
  const code = readOwn(value, "code");
  if (code.kind !== "data" || typeof code.value !== "string") return "wrong-form";
  if (code.value.length > REFUSAL_CODE_MAX_CHARACTERS || !REFUSAL_CODE.test(code.value)) return "wrong-form";
  if (!stated) return Object.freeze({ code: code.value });
  const field = readOwn(value, "field");
  if (field.kind !== "data" || typeof field.value !== "string" || !CARD_FIELD_PATH.test(field.value)) {
    return "wrong-form";
  }
  return Object.freeze({ code: code.value, field: field.value });
}

/**
 * A card check, held to its form and copied into Studio's own frozen record: a plain record whose own `accepted` is a
 * boolean, with no other key where it is true, and exactly `refusals` beside it where it is false, a plain list of 1 to
 * `CARD_CHECK_REFUSALS_MAX` refusals as `cardCheckRefusalOf` reads them, its length read before any item, each item an
 * own data property and no hole. Every member is read by its own data descriptor, so a getter is refused and never
 * called.
 */
function cardCheckOf(answer: unknown): AgentCardCheck | FunctionAnswerRefusal {
  if (!isPlainRecord(answer)) return "wrong-form";
  const accepted = readOwn(answer, "accepted");
  if (accepted.kind !== "data" || typeof accepted.value !== "boolean") return "wrong-form";
  if (accepted.value) return hasExactKeys(answer, ["accepted"]) ? Object.freeze({ accepted: true }) : "wrong-form";
  if (!hasExactKeys(answer, ["accepted", "refusals"])) return "wrong-form";
  const listed = readOwn(answer, "refusals");
  if (listed.kind !== "data" || !isPlainList(listed.value)) return "wrong-form";
  const list: unknown[] = listed.value;
  if (list.length === 0) return "wrong-form";
  if (list.length > CARD_CHECK_REFUSALS_MAX) return "over-bound";
  const refusals: AgentCardCheckRefusal[] = [];
  for (let index = 0; index < list.length; index += 1) {
    const item = readOwn(list, String(index));
    if (item.kind !== "data") return "wrong-form";
    const refusal = cardCheckRefusalOf(item.value);
    if (typeof refusal === "string") return refusal;
    refusals.push(refusal);
  }
  return Object.freeze({ accepted: false, refusals: Object.freeze(refusals) });
}

/** The answer of a discovery function that recognises nothing, one frozen value. */
const NOT_MATCHED: DiscoveredConnection = Object.freeze({ kind: "not-matched" });

/**
 * A discovered connection, held to its form and bounds and copied into Studio's own frozen record: a plain record whose
 * own `kind` is `not-matched` alone; `missing` beside exactly `key`, a text of the env key form; or `connection` beside
 * exactly `fields`, a plain record of 1 to `DISCOVERED_FIELDS_MAX` own data members, each keyed by a name of the
 * connection field name form other than `host`, `port` and `connectionString`, and holding a text of 1 to
 * `DISCOVERED_VALUE_MAX_CHARACTERS` code units. Every member is read by its own data descriptor, so a getter is refused
 * and never called. A value is held to form and length only: it is a credential the container's environment holds.
 */
function discoveredConnectionOf(answer: unknown): DiscoveredConnection | FunctionAnswerRefusal {
  if (!isPlainRecord(answer)) return "wrong-form";
  const kind = readOwn(answer, "kind");
  if (kind.kind !== "data") return "wrong-form";
  if (kind.value === "not-matched") return hasExactKeys(answer, ["kind"]) ? NOT_MATCHED : "wrong-form";
  if (kind.value === "missing") {
    if (!hasExactKeys(answer, ["kind", "key"])) return "wrong-form";
    const key = readOwn(answer, "key");
    if (key.kind !== "data" || typeof key.value !== "string" || !DISCOVERED_ENV_KEY.test(key.value)) {
      return "wrong-form";
    }
    return Object.freeze({ kind: "missing", key: key.value });
  }
  if (kind.value !== "connection" || !hasExactKeys(answer, ["kind", "fields"])) return "wrong-form";
  const fields = discoveredFieldsOf(answer);
  if (typeof fields === "string") return fields;
  return Object.freeze({ kind: "connection", fields });
}

/**
 * The `fields` of a discovered connection's answer, held to their form and bounds and copied into Studio's own frozen
 * record: a plain record of 1 to `DISCOVERED_FIELDS_MAX` own data members, each keyed by a name of the connection field
 * name form other than `host`, `port` and `connectionString`, and holding a text of 1 to
 * `DISCOVERED_VALUE_MAX_CHARACTERS` code units. A container's and a resource's connection read them alike.
 */
function discoveredFieldsOf(answer: Record<string, unknown>): Readonly<Record<string, string>> | FunctionAnswerRefusal {
  const stated = readOwn(answer, "fields");
  if (stated.kind !== "data" || !isPlainRecord(stated.value)) return "wrong-form";
  const keys = Reflect.ownKeys(stated.value);
  if (keys.length === 0) return "wrong-form";
  if (keys.length > DISCOVERED_FIELDS_MAX) return "over-bound";
  const copy: [string, string][] = [];
  for (const key of keys) {
    if (typeof key !== "string" || !SEED_REFUSAL_FIELD.test(key) || DISCOVERED_RESERVED_FIELDS.includes(key)) {
      return "wrong-form";
    }
    const member = readOwn(stated.value, key);
    if (member.kind !== "data") return "wrong-form";
    const refusal = textRefusal(member.value, DISCOVERED_VALUE_MAX_CHARACTERS, true);
    if (refusal !== undefined) return refusal;
    copy.push([key, member.value as string]);
  }
  return Object.freeze(Object.fromEntries(copy));
}

/**
 * A resource connection, held to its form and bounds and copied into Studio's own frozen record: a plain record whose
 * own `kind` is `missing` beside exactly `key`, a text of the Secret key form; `refused` beside exactly `id`, a text of
 * the refusal code form of at most 32 characters; or `connection` beside `fields`, read as a discovered connection's
 * are, and, each only where stated, `port`, an integer of 1 to 65535, and `member`, an RFC 1123 subdomain of at most
 * 253 characters. Every member is read by its own data descriptor, so a getter is refused and never called. Whether
 * the key is one the kind keeps, the id one the engine declares and each field one its connection takes is Studio's to
 * read, since the engine is not handed here, and so is whether the host Studio builds on the member is a DNS name.
 */
function resourceConnectionOf(answer: unknown): ResourceConnection | FunctionAnswerRefusal {
  if (!isPlainRecord(answer)) return "wrong-form";
  const kind = readOwn(answer, "kind");
  if (kind.kind !== "data") return "wrong-form";
  if (kind.value === "missing") {
    if (!hasExactKeys(answer, ["kind", "key"])) return "wrong-form";
    const key = readOwn(answer, "key");
    if (key.kind !== "data" || typeof key.value !== "string" || !RESOURCE_SECRET_KEY.test(key.value)) {
      return "wrong-form";
    }
    return Object.freeze({ kind: "missing", key: key.value });
  }
  if (kind.value === "refused") {
    if (!hasExactKeys(answer, ["kind", "id"])) return "wrong-form";
    const id = readOwn(answer, "id");
    if (id.kind !== "data" || typeof id.value !== "string") return "wrong-form";
    if (id.value.length > REFUSAL_CODE_MAX_CHARACTERS || !REFUSAL_CODE.test(id.value)) return "wrong-form";
    return Object.freeze({ kind: "refused", id: id.value });
  }
  if (kind.value !== "connection") return "wrong-form";
  const own = Reflect.ownKeys(answer);
  const statesPort = own.includes("port");
  const statesMember = own.includes("member");
  const keys = ["kind", "fields", ...(statesPort ? ["port"] : []), ...(statesMember ? ["member"] : [])];
  if (!hasExactKeys(answer, keys)) return "wrong-form";
  const fields = discoveredFieldsOf(answer);
  if (typeof fields === "string") return fields;
  const connection: { kind: "connection"; fields: Readonly<Record<string, string>>; port?: number; member?: string } = {
    kind: "connection",
    fields,
  };
  if (statesPort) {
    const port = readOwn(answer, "port");
    if (port.kind !== "data" || !Number.isInteger(port.value)) return "wrong-form";
    const value = port.value as number;
    if (value < 1 || value > RESOURCE_PORT_MAX) return "wrong-form";
    connection.port = value;
  }
  if (statesMember) {
    const member = readOwn(answer, "member");
    if (
      member.kind !== "data" ||
      typeof member.value !== "string" ||
      member.value.length > RESOURCE_MEMBER_MAX_CHARACTERS ||
      !RESOURCE_MEMBER.test(member.value)
    ) {
      return "wrong-form";
    }
    connection.member = member.value;
  }
  return Object.freeze(connection);
}

/** The answer of an inventory check that reads nothing of the text, one frozen value. */
const UNREAD_INVENTORY: InventoryCheckAnswer = Object.freeze({ kind: "unread" });

/**
 * An inventory check's problem held to its rules: a text of 1 to `INVENTORY_CHECK_PROBLEM_MAX_CHARACTERS` code units
 * holding no control character, no format character and no line or paragraph separator, since Studio shows it on one
 * line as the package wrote it. A name not listed is held to its length alone (`inventoryCheckOf`).
 */
function inventoryProblemRefusal(value: unknown): FunctionAnswerRefusal | undefined {
  const refusal = textRefusal(value, INVENTORY_CHECK_PROBLEM_MAX_CHARACTERS, true);
  if (refusal !== undefined) return refusal;
  if (SENTENCE_CONTROL_CHARACTER.test(value as string)) return "control-character";
  return REQUEST_FORMAT_CHARACTER.test(value as string) ? "format-character" : undefined;
}

/**
 * An inventory check's answer, held to its form and bounds and copied into Studio's own frozen record: a plain record
 * whose own `kind` is `unread` alone, or `checked` beside exactly `notListed`, a plain list of at most
 * `INVENTORY_CHECK_NAMES_MAX` names of 1 to `INVENTORY_CHECK_NAME_MAX_CHARACTERS` code units, its length read before
 * any item, and `problem`, null or a text of 1 to `INVENTORY_CHECK_PROBLEM_MAX_CHARACTERS` code units holding no
 * control character, no format character and no line or paragraph separator. A name is data and may hold any
 * character, as a catalog capture's table name may: a name a request writes with a zero width non-joiner, ordinary in
 * Persian, is one the database can hold, and Studio quotes every name it shows. Every member is read by its own data
 * descriptor, so a getter is refused and never called.
 */
function inventoryCheckOf(answer: unknown): InventoryCheckAnswer | FunctionAnswerRefusal {
  if (!isPlainRecord(answer)) return "wrong-form";
  const kind = readOwn(answer, "kind");
  if (kind.kind !== "data") return "wrong-form";
  if (kind.value === "unread") return hasExactKeys(answer, ["kind"]) ? UNREAD_INVENTORY : "wrong-form";
  if (kind.value !== "checked" || !hasExactKeys(answer, ["kind", "notListed", "problem"])) return "wrong-form";
  const listed = readOwn(answer, "notListed");
  const stated = readOwn(answer, "problem");
  if (listed.kind !== "data" || stated.kind !== "data" || !isPlainList(listed.value)) return "wrong-form";
  const list: unknown[] = listed.value;
  if (list.length > INVENTORY_CHECK_NAMES_MAX) return "over-bound";
  const notListed: string[] = [];
  for (let index = 0; index < list.length; index += 1) {
    const item = readOwn(list, String(index));
    if (item.kind !== "data") return "wrong-form";
    const refusal = textRefusal(item.value, INVENTORY_CHECK_NAME_MAX_CHARACTERS, true);
    if (refusal !== undefined) return refusal;
    notListed.push(item.value as string);
  }
  if (stated.value !== null) {
    const refusal = inventoryProblemRefusal(stated.value);
    if (refusal !== undefined) return refusal;
  }
  return Object.freeze({
    kind: "checked",
    notListed: Object.freeze(notListed),
    problem: stated.value as string | null,
  });
}

/** A plan statement's decline with no sentence, one frozen value. */
const DECLINED_WITHOUT_SENTENCE: PlanStatementAnswer = Object.freeze({ declined: null });

/**
 * A plan statement's answer, held to its form and copied into Studio's own frozen record: a plain record of exactly an
 * own data `statement` or exactly an own data `declined`. A statement is a text of at least one UTF-8 byte and at most
 * the bytes of `statement`, the one Studio handed the function, plus `PLAN_STATEMENT_SLACK_BYTES`, refused as
 * `over-bound` past it before it is read further; it must read as exactly one statement under `grammar`, the grammar
 * Studio handed (`countCodeStatements`), and lead with `EXPLAIN` under it (`readLeadingKeyword`), each failure
 * `wrong-form`. So a statement that is not a plan of the one statement asked is never sent. A decline is null or a
 * sentence of 1 to `PLAN_DECLINE_MAX_CHARACTERS` code units holding no control character, no format character and no
 * line or paragraph separator, since a person reads it on one line as the package wrote it.
 */
function planStatementOf(
  answer: unknown,
  statement: string,
  grammar: SqlGrammar,
): PlanStatementAnswer | FunctionAnswerRefusal {
  if (!isPlainRecord(answer)) return "wrong-form";
  if (hasExactKeys(answer, ["declined"])) {
    const declined = readOwn(answer, "declined");
    if (declined.kind !== "data") return "wrong-form";
    if (declined.value === null) return DECLINED_WITHOUT_SENTENCE;
    const refusal = textRefusal(declined.value, PLAN_DECLINE_MAX_CHARACTERS, true);
    if (refusal !== undefined) return refusal;
    const sentence = declined.value as string;
    if (SENTENCE_CONTROL_CHARACTER.test(sentence)) return "control-character";
    if (REQUEST_FORMAT_CHARACTER.test(sentence)) return "format-character";
    return Object.freeze({ declined: sentence });
  }
  if (!hasExactKeys(answer, ["statement"])) return "wrong-form";
  const built = readOwn(answer, "statement");
  if (built.kind !== "data") return "wrong-form";
  const bound = new TextEncoder().encode(statement).length + PLAN_STATEMENT_SLACK_BYTES;
  const refusal = textRefusal(built.value, bound);
  if (refusal !== undefined) return refusal;
  const text = built.value as string;
  if (countCodeStatements(text, grammar) !== 1) return "wrong-form";
  if (readLeadingKeyword(text, grammar)?.keyword !== "EXPLAIN") return "wrong-form";
  return Object.freeze({ statement: text });
}

/** The roles a plan step may state, `PlanNodeRole`'s words. */
const PLAN_ROLES: readonly PlanNodeRole[] = Object.freeze([
  "full-scan",
  "index-scan",
  "scan",
  "join",
  "sort",
  "limit",
  "aggregate",
  "hash",
]);

/** The members a plan step may state, `PlanNode`'s. */
const PLAN_STEP_MEMBERS: readonly string[] = Object.freeze([
  "label",
  "target",
  "detail",
  "role",
  "metrics",
  "filter",
  "index",
  "cacheHits",
  "diskReads",
  "children",
]);

/** The figures a plan step's metrics may state, `PlanNodeMetrics`'s. */
const PLAN_METRICS: readonly string[] = Object.freeze(["estRows", "estCost", "actualRows", "actualTimeMs"]);

/** Whether every own key of `record` is a text `allowed` lists, so a symbol key or an unknown member is refused. */
function hasOnlyKeys(record: object, allowed: readonly string[]): boolean {
  return Reflect.ownKeys(record).every((key) => typeof key === "string" && allowed.includes(key));
}

/** A finite number at an own data member that is required unless `optional`, undefined read as absent. */
function captureNumber(record: object, key: string, optional = false): CaptureRead<number | undefined> {
  const read = readOwn(record, key);
  if (read.kind === "accessor") return "wrong-form";
  if (read.kind === "absent" || read.value === undefined) return optional ? { value: undefined } : "wrong-form";
  return typeof read.value === "number" && Number.isFinite(read.value) ? { value: read.value } : "wrong-form";
}

/** One of `words` at an own data member that is required unless `optional`, undefined read as absent. */
function captureWord<T extends string>(
  record: object,
  key: string,
  words: readonly T[],
  optional = false,
): CaptureRead<T | undefined> {
  const read = readOwn(record, key);
  if (read.kind === "accessor") return "wrong-form";
  if (read.kind === "absent" || read.value === undefined) return optional ? { value: undefined } : "wrong-form";
  return (words as readonly unknown[]).includes(read.value) ? { value: read.value as T } : "wrong-form";
}

/**
 * The metrics a plan step states, as Studio's own frozen record: a plain record of only the four figures of
 * `PlanNodeMetrics`, each a finite number or left out.
 */
function planMetricsOf(value: unknown): CaptureRead<PlanNode["metrics"]> {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, PLAN_METRICS)) return "wrong-form";
  const entries: [string, unknown][] = [];
  for (const name of PLAN_METRICS) {
    const read = captureNumber(value, name, true);
    if (typeof read === "string") return read;
    entries.push([name, read.value]);
  }
  return { value: definedRecord<NonNullable<PlanNode["metrics"]>>(entries) };
}

/** One plan step's own members but its children, and the children it lists, still to be read. */
interface PlanStepRead {
  readonly members: readonly (readonly [string, unknown])[];
  readonly children: readonly unknown[];
}

/**
 * One plan step held to `PlanNode`'s form, its children listed but not read: a plain record of only `PlanNode`'s
 * members, a `label` and a `children` list required; a `label`, `target` or `index` of at most
 * `PLAN_LABEL_MAX_CHARACTERS` code units, a `detail` or `filter` of at most `PLAN_DETAIL_MAX_CHARACTERS`, the same
 * bound, a `role` of `PlanNodeRole`'s words, `metrics` as `planMetricsOf` reads them, and `cacheHits` and `diskReads`
 * finite numbers; an optional member stated as undefined is read as absent. The children are a plain list, each index
 * an own data property, no hole.
 */
function planStepOf(value: unknown): PlanStepRead | FunctionAnswerRefusal {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, PLAN_STEP_MEMBERS)) return "wrong-form";
  const label = captureText(value, "label", PLAN_LABEL_MAX_CHARACTERS);
  if (typeof label === "string") return label;
  const members: [string, unknown][] = [["label", label.value]];
  for (const [key, max] of [
    ["target", PLAN_LABEL_MAX_CHARACTERS],
    ["detail", PLAN_DETAIL_MAX_CHARACTERS],
  ] as const) {
    const read = captureText(value, key, max, true);
    if (typeof read === "string") return read;
    members.push([key, read.value]);
  }
  const role = captureWord(value, "role", PLAN_ROLES, true);
  if (typeof role === "string") return role;
  members.push(["role", role.value]);
  const metrics = readOwn(value, "metrics");
  if (metrics.kind === "accessor") return "wrong-form";
  if (metrics.kind === "data" && metrics.value !== undefined) {
    const read = planMetricsOf(metrics.value);
    if (typeof read === "string") return read;
    members.push(["metrics", read.value]);
  }
  for (const [key, max] of [
    ["filter", PLAN_DETAIL_MAX_CHARACTERS],
    ["index", PLAN_LABEL_MAX_CHARACTERS],
  ] as const) {
    const read = captureText(value, key, max, true);
    if (typeof read === "string") return read;
    members.push([key, read.value]);
  }
  for (const key of ["cacheHits", "diskReads"]) {
    const read = captureNumber(value, key, true);
    if (typeof read === "string") return read;
    members.push([key, read.value]);
  }
  const listed = readOwn(value, "children");
  if (listed.kind !== "data" || !isPlainList(listed.value)) return "wrong-form";
  const list: unknown[] = listed.value;
  const children: unknown[] = [];
  for (let index = 0; index < list.length; index += 1) {
    const child = readOwn(list, String(index));
    if (child.kind !== "data") return "wrong-form";
    children.push(child.value);
  }
  return { members: members.filter(([, member]) => member !== undefined), children };
}

/**
 * A plan's root step and every step under it, held to `planStepOf`'s form and copied into Studio's own frozen steps:
 * walked depth first with a list in place of the call stack, at most `PLAN_STEPS_MAX` steps in all, counted before a
 * step's children are listed for the walk, so a step that is its own child, or a list of children past the bound, is
 * refused as `over-bound` without being walked; and at most `PLAN_DEPTH_MAX` steps deep, the root one deep.
 */
function planRootOf(value: unknown): CaptureRead<PlanNode> {
  const roots: PlanNode[] = [];
  const copies: { readonly step: PlanNode; readonly children: PlanNode[] }[] = [];
  const pending: { readonly value: unknown; readonly depth: number; readonly into: PlanNode[] }[] = [
    { value, depth: 1, into: roots },
  ];
  let read = 0;
  while (pending.length > 0) {
    const next = pending.pop() as (typeof pending)[number];
    if (next.depth > PLAN_DEPTH_MAX) return "over-bound";
    read += 1;
    const step = planStepOf(next.value);
    if (typeof step === "string") return step;
    if (read + pending.length + step.children.length > PLAN_STEPS_MAX) return "over-bound";
    const children: PlanNode[] = [];
    const copy = Object.fromEntries([...step.members, ["children", children]]) as unknown as PlanNode;
    next.into.push(copy);
    copies.push({ step: copy, children });
    // Pushed last to first, so each step's children are read, and copied, in their order.
    for (let index = step.children.length - 1; index >= 0; index -= 1) {
      pending.push({ value: step.children[index], depth: next.depth + 1, into: children });
    }
  }
  for (const { step, children } of copies) {
    Object.freeze(children);
    Object.freeze(step);
  }
  return { value: roots[0] as PlanNode };
}

/** One finding of a costed plan, as Studio's own frozen record of `PlanFinding`'s three members. */
function planFindingOf(value: unknown): CaptureRead<PlanFinding> {
  if (!isPlainRecord(value) || !hasExactKeys(value, ["severity", "title", "description"])) return "wrong-form";
  const severity = captureWord(value, "severity", ["critical", "warning", "info"] as const);
  if (typeof severity === "string") return severity;
  const title = captureText(value, "title", PLAN_LABEL_MAX_CHARACTERS);
  if (typeof title === "string") return title;
  const description = captureText(value, "description", PLAN_DETAIL_MAX_CHARACTERS);
  if (typeof description === "string") return description;
  return {
    value: Object.freeze({
      severity: severity.value as PlanFinding["severity"],
      title: title.value as string,
      description: description.value as string,
    }),
  };
}

/** One insight of a costed plan, as Studio's own frozen record of `PlanInsight`'s three members. */
function planInsightOf(value: unknown): CaptureRead<PlanInsight> {
  if (!isPlainRecord(value) || !hasExactKeys(value, ["label", "value", "status"])) return "wrong-form";
  const label = captureText(value, "label", PLAN_LABEL_MAX_CHARACTERS);
  if (typeof label === "string") return label;
  const stated = captureText(value, "value", PLAN_LABEL_MAX_CHARACTERS);
  if (typeof stated === "string") return stated;
  const status = captureWord(value, "status", ["good", "warning", "critical"] as const);
  if (typeof status === "string") return status;
  return {
    value: Object.freeze({
      label: label.value as string,
      value: stated.value as string,
      status: status.value as PlanInsight["status"],
    }),
  };
}

/** The members of a costed plan's costing, `PlanCosting`'s, each required. */
const PLAN_COSTING_MEMBERS: readonly string[] = Object.freeze([
  "executed",
  "plannedRows",
  "executionTimeMs",
  "totalRows",
  "totalCost",
  "findings",
  "insights",
]);

/**
 * A costed plan's costing, as Studio's own frozen record: a plain record of exactly `PlanCosting`'s members, `executed`
 * a boolean, the four figures finite numbers, at most `PLAN_FINDINGS_MAX` findings and `PLAN_INSIGHTS_MAX` insights,
 * each held to its form.
 */
function planCostingOf(value: unknown): CaptureRead<PlanCosting> {
  if (!isPlainRecord(value) || !hasExactKeys(value, PLAN_COSTING_MEMBERS)) return "wrong-form";
  const executed = captureBoolean(value, "executed");
  if (typeof executed === "string") return executed;
  const figures: number[] = [];
  for (const key of ["plannedRows", "executionTimeMs", "totalRows", "totalCost"]) {
    const read = captureNumber(value, key);
    if (typeof read === "string") return read;
    figures.push(read.value as number);
  }
  const findings = captureList(value, "findings", PLAN_FINDINGS_MAX, planFindingOf);
  if (typeof findings === "string") return findings;
  const insights = captureList(value, "insights", PLAN_INSIGHTS_MAX, planInsightOf);
  if (typeof insights === "string") return insights;
  const [plannedRows, executionTimeMs, totalRows, totalCost] = figures as [number, number, number, number];
  return {
    value: Object.freeze({
      executed: executed.value as boolean,
      plannedRows,
      executionTimeMs,
      totalRows,
      totalCost,
      findings: findings.value,
      insights: insights.value,
    }),
  };
}

/** The UTF-8 bytes of `text` written as a JSON string, its quotes and escapes included. */
function jsonTextBytes(text: string): number {
  // A text longer than the bound is past it unread: every code unit is at least one byte of its JSON text.
  if (text.length > PLAN_RAW_MAX_BYTES) return text.length;
  // `JSON.stringify` of a primitive text runs no code of the answer.
  return new TextEncoder().encode(JSON.stringify(text)).length;
}

/**
 * A plan's raw value, held to the JSON value form and copied into Studio's own frozen value: null, a boolean, a finite
 * number, a text, a plain list or a plain record of such, each member and index read by its own data descriptor, never
 * through `JSON.stringify`, which would call a getter or a `toJSON` of the answer; anything else, a hole, a symbol key
 * or an accessor is `wrong-form`. Walked with a list in place of the call stack, counting the UTF-8 bytes of its JSON
 * text as it goes, and refused as `over-bound` once they pass `PLAN_RAW_MAX_BYTES`, before a list or a record is
 * listed for the walk whose items alone would pass it; so a value that holds itself is refused, not walked forever.
 */
function planRawOf(value: unknown): CaptureRead<unknown> {
  const root: { value?: unknown } = {};
  const containers: object[] = [];
  const pending: { readonly value: unknown; readonly into: object; readonly key: string }[] = [
    { value, into: root, key: "value" },
  ];
  let bytes = 0;
  while (pending.length > 0) {
    const next = pending.pop() as (typeof pending)[number];
    const item = next.value;
    let copy: unknown;
    if (item === null || typeof item === "boolean") {
      bytes += item === false ? 5 : 4;
      copy = item;
    } else if (typeof item === "number") {
      if (!Number.isFinite(item)) return "wrong-form";
      // The JSON text of a finite number is its `String` text.
      bytes += String(item).length;
      copy = item;
    } else if (typeof item === "string") {
      bytes += jsonTextBytes(item);
      copy = item;
    } else if (isPlainList(item)) {
      const list: unknown[] = item;
      // Its brackets, its commas, and at least one byte for each item still to be read.
      bytes += 2 + Math.max(0, list.length - 1);
      if (bytes + list.length > PLAN_RAW_MAX_BYTES) return "over-bound";
      const listCopy: unknown[] = [];
      for (let index = 0; index < list.length; index += 1) {
        const at = readOwn(list, String(index));
        if (at.kind !== "data") return "wrong-form";
        listCopy.push(undefined);
        pending.push({ value: at.value, into: listCopy, key: String(index) });
      }
      containers.push(listCopy);
      copy = listCopy;
    } else if (isPlainRecord(item)) {
      const keys = Reflect.ownKeys(item);
      bytes += 2 + Math.max(0, keys.length - 1);
      const recordCopy: Record<string, unknown> = {};
      for (const key of keys) {
        if (typeof key !== "string") return "wrong-form";
        const at = readOwn(item, key);
        if (at.kind !== "data") return "wrong-form";
        // Its name, its colon, and at least one byte for its value still to be read.
        bytes += jsonTextBytes(key) + 1;
        if (bytes + 1 > PLAN_RAW_MAX_BYTES) return "over-bound";
        pending.push({ value: at.value, into: recordCopy, key });
      }
      containers.push(recordCopy);
      copy = recordCopy;
    } else {
      return "wrong-form";
    }
    if (bytes > PLAN_RAW_MAX_BYTES) return "over-bound";
    // Defined as an own data property, so a member named `__proto__` is a member and sets no prototype.
    Object.defineProperty(next.into, next.key, { value: copy, enumerable: true, writable: true, configurable: true });
  }
  for (const container of containers) Object.freeze(container);
  return { value: root.value };
}

/** The members a drawn plan may state, `Plan`'s. */
const PLAN_MEMBERS: readonly string[] = Object.freeze(["root", "raw", "costing", "processed"]);

/**
 * A drawn plan, held to `Plan`'s form and bounds and copied into Studio's own frozen value, every step, record and list
 * it holds included: null, a renderer's answer for rows it cannot read; or a plain record of only `Plan`'s members:
 * `root` and `raw` required, `root` a step tree as `planRootOf` reads it, or null only beside `costing`; `raw` as
 * `planRawOf` reads it; `costing`, where stated, as `planCostingOf` reads it; and `processed`, where stated, a text of
 * 1 to `PLAN_PROCESSED_MAX_CHARACTERS` code units. An optional member stated as undefined is read as absent.
 */
function drawnPlanOf(answer: unknown): CaptureRead<Plan | null> {
  if (answer === null) return { value: null };
  if (!isPlainRecord(answer) || !hasOnlyKeys(answer, PLAN_MEMBERS)) return "wrong-form";
  const rootRead = readOwn(answer, "root");
  const rawRead = readOwn(answer, "raw");
  if (rootRead.kind !== "data" || rawRead.kind !== "data") return "wrong-form";
  const costingRead = readOwn(answer, "costing");
  if (costingRead.kind === "accessor") return "wrong-form";
  let costing: PlanCosting | undefined;
  if (costingRead.kind === "data" && costingRead.value !== undefined) {
    const read = planCostingOf(costingRead.value);
    if (typeof read === "string") return read;
    costing = read.value;
  }
  const processed = captureText(answer, "processed", PLAN_PROCESSED_MAX_CHARACTERS, true);
  if (typeof processed === "string") return processed;
  if (processed.value === "") return "empty";
  let root: PlanNode | null = null;
  if (rootRead.value === null) {
    if (costing === undefined) return "wrong-form";
  } else {
    const read = planRootOf(rootRead.value);
    if (typeof read === "string") return read;
    root = read.value;
  }
  const raw = planRawOf(rawRead.value);
  if (typeof raw === "string") return raw;
  return {
    value: Object.freeze({
      root,
      raw: raw.value,
      ...(costing !== undefined && { costing }),
      ...(processed.value !== undefined && { processed: processed.value }),
    }),
  };
}

/** The words a plan summary's access may state, `AgentPlanAccess`'s. */
const PLAN_ACCESSES: readonly AgentPlanAccess[] = Object.freeze(["full-scan", "index", "mixed", "unknown"]);

/**
 * A plan summary, held to `AgentPlanSummary`'s form and copied into Studio's own frozen record: a plain record of only
 * its members, `access` one of its four words, `estimatedRows` and `estimatedCost` finite numbers and
 * `uninterpretedStep` a boolean, each of these three only where stated; one stated as undefined is read as absent.
 */
function planSummaryOf(answer: unknown): AgentPlanSummary | FunctionAnswerRefusal {
  if (!isPlainRecord(answer)) return "wrong-form";
  if (!hasOnlyKeys(answer, ["access", "estimatedRows", "estimatedCost", "uninterpretedStep"])) return "wrong-form";
  const access = captureWord(answer, "access", PLAN_ACCESSES);
  if (typeof access === "string") return access;
  const estimatedRows = captureNumber(answer, "estimatedRows", true);
  if (typeof estimatedRows === "string") return estimatedRows;
  const estimatedCost = captureNumber(answer, "estimatedCost", true);
  if (typeof estimatedCost === "string") return estimatedCost;
  const uninterpretedStep = captureBoolean(answer, "uninterpretedStep", true);
  if (typeof uninterpretedStep === "string") return uninterpretedStep;
  return definedRecord<AgentPlanSummary>([
    ["access", access.value],
    ["estimatedRows", estimatedRows.value],
    ["estimatedCost", estimatedCost.value],
    ["uninterpretedStep", uninterpretedStep.value],
  ]);
}

/**
 * `answer`, what the function at `slot` answered when it was called with copies of `args`, held to the slot's form and
 * bound: a composed statement, a retry's rewrite among them, a text of at least one and at most
 * `COMPOSED_STATEMENT_MAX_BYTES` UTF-8 bytes; a retry's match, a boolean; a shape test, a text of at least one and at most `SHAPE_TEST_MAX_BYTES` bytes; a schema name, a text of at least one and at
 * most `MAX_CATALOG_SELECTOR_LENGTH` characters; a statistics read's estimates as `estimatesOf` reads them, against the
 * rows the builder was called with, `args[0]`; a catalog capture's tables as `tablesOf` reads them, against the
 * rows of every kind the builder was called with, `args[0]`, a map of lists; a request reading as `readingOf` reads it;
 * a dialect's request as `requestRefusal` reads it, null read as the function's decline; a seed check's refusals
 * as `seedRefusalsOf` reads them; the text a command redaction reader keeps of a statement, a text of at least one
 * and at most `KEPT_STATEMENT_MAX_BYTES` UTF-8 bytes; a confirmation reading as `confirmationReadingOf` reads it; a
 * connection import's entries as `connectionImportOf` reads them; a card check as `cardCheckOf` reads it; a paste
 * reading as `pasteReadingOf` reads it; a discovered connection as `discoveredConnectionOf` reads it; an inventory
 * check's answer as `inventoryCheckOf` reads it; a resource connection as `resourceConnectionOf` reads it; a plan
 * statement as `planStatementOf` reads it, against the statement and the grammar the function was handed, `args[1]` and
 * `args[3]`; a drawn plan as `drawnPlanOf` reads it; and a plan summary as `planSummaryOf` reads it.
 * `args` are the caller's own arguments,
 * never the copies the function held: a function can write into a map it was handed, so a bound read from that map
 * would be the function's to move. A promise is refused as `thenable`, whatever the slot. Calls no function of the
 * answer, and never throws for an answer that holds no Proxy, whose traps are the package's own code.
 *
 * @throws {TypeError} For a plan statement checked with `args` that hold no statement text and grammar record where the
 * function was handed them, a defect of the caller's.
 */
export function checkFunctionAnswer<Slot extends AnsweredFunctionSlot>(
  slot: Slot,
  answer: unknown,
  args: readonly unknown[],
): FunctionAnswerCheck<Slot> {
  if (answer instanceof Promise) return { kind: "refused", refusal: "thenable" };
  const form = FUNCTION_ANSWER_FORMS[slot];
  if (form === "plan-statement") {
    const [, statement, , grammar] = args;
    if (typeof statement !== "string" || typeof grammar !== "object" || grammar === null) {
      throw new TypeError(
        "checkFunctionAnswer: a plan statement is checked against the statement and the grammar its function was handed",
      );
    }
    const read = planStatementOf(answer, statement, grammar as SqlGrammar);
    if (typeof read === "string") return { kind: "refused", refusal: read };
    return { kind: "read", answer: read as FunctionAnswer<Slot> };
  }
  if (form === "plan") {
    const read = drawnPlanOf(answer);
    if (typeof read === "string") return { kind: "refused", refusal: read };
    return { kind: "read", answer: read.value as FunctionAnswer<Slot> };
  }
  if (form === "plan-summary") {
    const read = planSummaryOf(answer);
    if (typeof read === "string") return { kind: "refused", refusal: read };
    return { kind: "read", answer: read as FunctionAnswer<Slot> };
  }
  if (form === "estimates") {
    const [rows] = args;
    const estimates = estimatesOf(answer, Array.isArray(rows) ? rows.length : 0);
    if (typeof estimates === "string") return { kind: "refused", refusal: estimates };
    return { kind: "read", answer: estimates.map as FunctionAnswer<Slot> };
  }
  if (form === "catalog-rows") {
    const [, rows] = args;
    const read = catalogRowsOf(answer, Array.isArray(rows) ? rows.length : 0);
    if (typeof read === "string") return { kind: "refused", refusal: read };
    return { kind: "read", answer: read as FunctionAnswer<Slot> };
  }
  if (form === "tables") {
    const tables = tablesOf(answer, rowCount(args[0]));
    if (typeof tables === "string") return { kind: "refused", refusal: tables };
    return { kind: "read", answer: tables.map as FunctionAnswer<Slot> };
  }
  if (form === "request-reading") {
    const reading = readingOf(answer);
    if (typeof reading === "string") return { kind: "refused", refusal: reading };
    return { kind: "read", answer: reading as FunctionAnswer<Slot> };
  }
  if (form === "confirmation-reading") {
    const reading = confirmationReadingOf(answer);
    if (typeof reading === "string") return { kind: "refused", refusal: reading };
    return { kind: "read", answer: reading as FunctionAnswer<Slot> };
  }
  if (form === "connection-import") {
    const read = connectionImportOf(answer);
    if (typeof read === "string") return { kind: "refused", refusal: read };
    return { kind: "read", answer: read as FunctionAnswer<Slot> };
  }
  if (form === "paste-reading") {
    const reading = pasteReadingOf(answer);
    if (typeof reading === "string") return { kind: "refused", refusal: reading };
    return { kind: "read", answer: reading as FunctionAnswer<Slot> };
  }
  if (form === "discovered-connection") {
    const connection = discoveredConnectionOf(answer);
    if (typeof connection === "string") return { kind: "refused", refusal: connection };
    return { kind: "read", answer: connection as FunctionAnswer<Slot> };
  }
  if (form === "resource-connection") {
    const connection = resourceConnectionOf(answer);
    if (typeof connection === "string") return { kind: "refused", refusal: connection };
    return { kind: "read", answer: connection as FunctionAnswer<Slot> };
  }
  if (form === "inventory-check") {
    const check = inventoryCheckOf(answer);
    if (typeof check === "string") return { kind: "refused", refusal: check };
    return { kind: "read", answer: check as FunctionAnswer<Slot> };
  }
  if (form === "card-check") {
    const check = cardCheckOf(answer);
    if (typeof check === "string") return { kind: "refused", refusal: check };
    return { kind: "read", answer: check as FunctionAnswer<Slot> };
  }
  if (form === "match") {
    return typeof answer === "boolean"
      ? { kind: "read", answer: answer as FunctionAnswer<Slot> }
      : { kind: "refused", refusal: "wrong-form" };
  }
  if (form === "seed-refusals") {
    const refusals = seedRefusalsOf(answer);
    if (typeof refusals === "string") return { kind: "refused", refusal: refusals };
    return { kind: "read", answer: refusals as FunctionAnswer<Slot> };
  }
  if (form === "typed-literal") {
    const literal = typedLiteralOf(answer);
    if (typeof literal === "string") return { kind: "refused", refusal: literal };
    return { kind: "read", answer: literal.value as FunctionAnswer<Slot> };
  }
  if (form === "ddl-statements") {
    const statements = ddlStatementsOf(answer);
    if (typeof statements === "string") return { kind: "refused", refusal: statements };
    return { kind: "read", answer: statements as FunctionAnswer<Slot> };
  }
  const refusal =
    form === "statement"
      ? textRefusal(answer, COMPOSED_STATEMENT_MAX_BYTES)
      : form === "fragment"
        ? textRefusal(answer, SHAPE_TEST_MAX_BYTES)
        : form === "request"
          ? requestRefusal(answer)
          : form === "kept-statement"
            ? textRefusal(answer, KEPT_STATEMENT_MAX_BYTES)
            : form === "declared-type"
              ? declaredTypeRefusal(answer)
              : form === "bound-edit"
                ? answer === null
                  ? undefined
                  : sqlTextRefusal(answer, SQL_DDL_TEXT_MAX_BYTES)
                : form === "ddl-fragment" || form === "ddl-statement"
                  ? sqlTextRefusal(answer, SQL_DDL_TEXT_MAX_BYTES)
                  : textRefusal(answer, MAX_CATALOG_SELECTOR_LENGTH, true);
  // The text reader that refused nothing read a string, the form of every text slot, or a request's null.
  return refusal === undefined
    ? { kind: "read", answer: answer as FunctionAnswer<Slot> }
    : { kind: "refused", refusal };
}
