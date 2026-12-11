/**
 * The requests a provider package engine's own functions write for its query dialect: where an engine's dialect row
 * names request functions (`editor.dialect.requestFunctions` in its manifest) in place of request templates, a tree
 * click runs, and Generate Query writes into a tab, the text the function the row names answers for the object's path
 * and columns, and so does Generate Count Query where the row offers it and names its count function. Where an SQL
 * engine's statement facts name request functions (`sqlStatements.requestFunctions`), its tree click and its Generate
 * Query are written the same way by the functions they name, handed the same arguments and held to the same form; its
 * count stays Studio's.
 *
 * The function is called on Studio's server only, through Studio's one entry into the package's function table
 * (`callPackageFunction`, ./package-functions), synchronously, with a frozen copy of the object's path and of its
 * columns' names and types as the caller holds them, and a frozen scope saying whether the path names one key, the
 * object's readable pieces as the caller holds them, and whether the connection is in read-only mode (the SDK's
 * `dialectRequestArguments`), and nothing else: no connection is handed, and of the connection the function is told its
 * read-only mode alone, so the request is the package's composition from the path, the columns and the scope. Its answer
 * is held to the request form by the SDK's `checkFunctionAnswer`: a text of 1 to `DIALECT_REQUEST_MAX_BYTES` UTF-8 bytes
 * holding no control character but a line feed, no format character and no line or paragraph separator, or null where
 * the function writes no request for that object.
 *
 * Generate Test Data's whole request is written by the function the row names at `requestFunctions.insert`
 * (`writePackageTestData`): handed a frozen copy of the object's path and columns, a frozen scope of the row count, the
 * unique columns and the connection's read-only mode, and Studio's value writer (the SDK's `testDataRequestArguments`),
 * which answers the text Studio's own test data generator picks for a column (src/lib/test-data/values.ts) and only
 * during the call. Its answer is held to the same request form, and Studio runs it as written.
 *
 * A row action the engine's object model declares for an object's kind is written the same way, by the function the
 * row names at `requestFunctions.rowAction` (`writePackageRowAction`): handed a frozen copy of the object's path, the
 * action's id and a frozen scope of the object's kind and the connection's read-only mode alone (the SDK's
 * `dialectRowActionArguments`), and only for an action the model declares for that kind (`isDeclaredRowAction`), so
 * the package never sees an action or a kind a caller made up. Its answer is held to the same request form.
 *
 * The browser never calls a package's function: the standalone shell fetches the text from Studio's server
 * (`POST /api/db/objects/request`), the embedded workspace asks its host, whose server answers with the published
 * library's `writeObjectRequest` (./library-admission), and the VS Code extension's backend calls `writePackageRequest`
 * in its own process. Which engines are written here is
 * the engine's catalog entry, `requestWrittenOnServer` (src/lib/db/query-generators/index.ts), never a type.
 */
import {
  ANSWER_LIST_MAX,
  type DialectRequestColumn,
  type DialectRequestScope,
  type DialectRowActionScope,
  dialectRequestArguments,
  dialectRowActionArguments,
  type ObjectReadRange,
  TEST_DATA_ROWS_MAX,
  type TestDataRequestScope,
  type TestDataValueWriter,
  testDataRequestArguments,
} from "@libredb/provider-sdk/calls";
import { rowActionsForKind } from "@/lib/db/object-kinds";
import { GeneratorRefusedError, type ServerRequestForm } from "@/lib/db/query-generators";
import { objectSegment } from "@/lib/db/query-generators/shared";
import { declaredSessionModel, type EngineRecord } from "@/lib/db/server-catalog";
import { testDataValueWriter } from "@/lib/test-data/values";
import type { ColumnSchema } from "@/lib/types";
import { callPackageFunction } from "./package-functions";

/** The request a dialect writes: a tree click's (`table`), Generate Query's (`select`) or Generate Count Query's (`count`). */
export type DialectRequestForm = ServerRequestForm;

/** The three request forms, in the order the function table states their slots. */
export const DIALECT_REQUEST_FORMS: readonly DialectRequestForm[] = Object.freeze(["table", "select", "count"]);

/** The function table slot of each request form. */
const REQUEST_SLOTS = Object.freeze({
  table: "/editor/dialect/requestFunctions/table",
  select: "/editor/dialect/requestFunctions/select",
  count: "/editor/dialect/requestFunctions/count",
} as const satisfies Record<DialectRequestForm, string>);

/** The function table slot of each request form an SQL engine's statement facts may name a function for. */
const SQL_REQUEST_SLOTS = Object.freeze({
  table: "/sqlStatements/requestFunctions/table",
  select: "/sqlStatements/requestFunctions/select",
} as const);

/**
 * The slot of the function that writes `engine`'s request of `form`: its dialect row's where the row names request
 * functions, else its SQL statement facts'.
 *
 * @throws {TypeError} A host defect: a count asked of an engine whose SQL statement facts write its requests, whose
 * count Studio writes, which every caller refuses first (`requestFunctionNamed`).
 */
function requestSlot(engine: EngineRecord, form: DialectRequestForm) {
  if (engine.client.editor.dialect?.requestFunctions !== undefined) return REQUEST_SLOTS[form];
  if (form === "count") {
    throw new TypeError(
      `writePackageRequest: the engine ${engine.id} names no count function in its SQL statement facts`,
    );
  }
  return SQL_REQUEST_SLOTS[form];
}

/** The function table slot of Generate Test Data's request. */
const TEST_DATA_SLOT = "/editor/dialect/requestFunctions/insert";

/** The function table slot of a row action's request. */
const ROW_ACTION_SLOT = "/editor/dialect/requestFunctions/rowAction";

/**
 * The sentence a request is refused with where the package's function answered null for the object: a fixed sentence,
 * quoting nothing of the object or the package.
 */
export const PACKAGE_REQUEST_DECLINED_SENTENCE =
  "Studio writes no request for this object: its provider package writes none for it.";

/**
 * The sentence a request for an engine whose dialect row and SQL statement facts name no request functions is refused
 * with, before any call: Studio writes that engine's requests in the browser. The route and the library's writer both
 * refuse with it.
 */
export const NOT_WRITTEN_ON_SERVER_SENTENCE =
  "Studio writes this engine's requests in the browser: its provider names no request functions.";

/**
 * The sentence a request of a form is refused with where the engine's requests are written on Studio's server but its
 * package names no function for that form (`requestFunctionNamed`, `testDataFunctionNamed`), before any call: a count
 * asked of a row that offers none, or Generate Test Data's request of a row that names no such function. The route and
 * the library's writer both refuse with it.
 */
export const REQUEST_FORM_UNNAMED_SENTENCE =
  "Studio writes no such request for this engine: its provider package names no function that writes it.";

/**
 * The sentence a row action is refused with where the engine's object model declares no action of that id for the
 * object's kind, before any call: a fixed sentence, quoting nothing of the action or the kind.
 */
export const UNDECLARED_ROW_ACTION_SENTENCE =
  "Studio writes no request for this row action: the engine declares no such action for the object's kind.";

/**
 * The sentence a request's columns are refused with where they are not a list of at most `ANSWER_LIST_MAX.columns`
 * records, each holding a name and a type, both texts, and nothing else. The route and the library's writer both
 * refuse with it, each as its own error.
 */
export const REQUEST_COLUMNS_SENTENCE = `"columns" must be a list of at most ${ANSWER_LIST_MAX.columns} columns, each a record of a name and a type, both texts`;

/**
 * The sentence a request's `readRanges` are refused with where they are not a list of at most
 * `ANSWER_LIST_MAX.readRanges` pieces, each a record of one key, one prefix, or a start and an end, all texts, and
 * nothing else. The route and the library's writer both refuse with it, each as its own error.
 */
export const REQUEST_READ_RANGES_SENTENCE = `"readRanges" must be a list of at most ${ANSWER_LIST_MAX.readRanges} pieces, each one key, one prefix, or a start and an end, all texts`;

/**
 * The sentence a request's `namesKey` is refused with where it is anything but the literal true: a caller states it
 * only where the path names one key, and leaves it out otherwise. The route and the library's writer both refuse with
 * it, each as its own error.
 */
export const NAMES_KEY_SENTENCE = '"namesKey" must be true, where the path names one key, or left out';

/**
 * The sentence Generate Test Data's row count is refused with where it is not a whole number from 1 to
 * `TEST_DATA_ROWS_MAX`. The route and the library's writer both refuse with it, each as its own error.
 */
export const TEST_DATA_ROWS_SENTENCE = `"rows" must be a whole number from 1 to ${TEST_DATA_ROWS_MAX}`;

/**
 * The sentence Generate Test Data's unique columns are refused with where they are not a list of texts each naming one
 * of the request's columns. The route and the library's writer both refuse with it, each as its own error.
 */
export const TEST_DATA_UNIQUE_SENTENCE = '"unique" must be a list of column names, each one of the request\'s columns';

/** Whether `value` is Generate Test Data's row count: a whole number from 1 to `TEST_DATA_ROWS_MAX`. */
export function isTestDataRows(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= TEST_DATA_ROWS_MAX;
}

/**
 * Whether `value` is Generate Test Data's unique columns for `columns`: a list, holes refused, of texts each the name
 * of one of `columns`.
 */
export function isTestDataUnique(value: unknown, columns: readonly DialectRequestColumn[]): value is readonly string[] {
  if (!Array.isArray(value)) return false;
  const names = new Set(columns.map(({ name }) => name));
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index) || typeof value[index] !== "string" || !names.has(value[index])) return false;
  }
  return true;
}

/**
 * Whether `value` is the columns a request is written from, as a caller outside Studio's process sends them: a list of
 * at most `ANSWER_LIST_MAX.columns` (the bound a tree answer's columns are read to) plain records whose own members
 * are exactly `name` and `type`, both texts. A record holding any other member is not one: it is refused, never
 * trimmed.
 */
export function isRequestColumnList(value: unknown): value is readonly DialectRequestColumn[] {
  if (!Array.isArray(value) || value.length > ANSWER_LIST_MAX.columns) return false;
  return value.every((column: unknown) => {
    if (typeof column !== "object" || column === null) return false;
    const prototype: unknown = Object.getPrototypeOf(column);
    if (prototype !== Object.prototype && prototype !== null) return false;
    const keys = Reflect.ownKeys(column);
    if (keys.length !== 2 || !keys.includes("name") || !keys.includes("type")) return false;
    const { name, type } = column as Record<string, unknown>;
    return typeof name === "string" && typeof type === "string";
  });
}

/** The own members of each form of a readable piece, as `ObjectReadRange` states them. */
const READ_RANGE_ARMS: readonly (readonly string[])[] = Object.freeze([["key"], ["prefix"], ["end", "start"]]);

/**
 * Whether `value` is the readable pieces a request is written from, as a caller outside Studio's process sends them: a
 * list of at most `ANSWER_LIST_MAX.readRanges` (the bound a tree answer's pieces are read to) plain records whose own
 * members are exactly `key`, or exactly `prefix`, or exactly `start` and `end`, every value a text. A record holding any
 * other member is not one: it is refused, never trimmed. An empty list is one: the tree listed no readable piece.
 */
export function isRequestReadRangeList(value: unknown): value is readonly ObjectReadRange[] {
  if (!Array.isArray(value) || value.length > ANSWER_LIST_MAX.readRanges) return false;
  // Every index is read, a hole included: a list with a hole is refused, never handed on with an undefined piece.
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index) || !isRequestReadRange(value[index])) return false;
  }
  return true;
}

/** Whether `piece` is one readable piece of `isRequestReadRangeList`: a plain record of exactly one form's text members. */
function isRequestReadRange(piece: unknown): boolean {
  if (typeof piece !== "object" || piece === null) return false;
  const prototype: unknown = Object.getPrototypeOf(piece);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const keys = Reflect.ownKeys(piece);
  if (keys.some((key) => typeof key !== "string")) return false;
  const names = (keys as string[]).toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (!READ_RANGE_ARMS.some((arm) => arm.length === names.length && arm.every((name, i) => name === names[i]))) {
    return false;
  }
  return names.every((name) => typeof (piece as Record<string, unknown>)[name] === "string");
}

/**
 * The request the package serving `engine` writes for the object at `path`, in `form`: the text the function its
 * dialect row, or else its SQL statement facts, names for that form answered (`requestSlot`), called with a frozen copy of `path` and of `columns`' names and types
 * alone, the columns the caller holds for the object (an empty list where it holds none), and a frozen copy of
 * `scope`: whether the path names one key the key browser opened, the object's readable pieces where the caller holds
 * some, and the read-only mode of the connection the caller serves, which each caller reads from that connection and
 * never from a request.
 *
 * @throws {Error} `objectSegment`'s sentence, for a path of no segments, before the package is called.
 * @throws {GeneratorRefusedError} With `PACKAGE_REQUEST_DECLINED_SENTENCE`, where the function answered null.
 * @throws {PackageFunctionError} Where the function threw or its answer was refused, logged once by
 * `callPackageFunction`, its text quoting nothing the function wrote.
 * @throws {TypeError} A host defect, as `callPackageFunction`'s: its row names no function
 * for `form`, which every caller asks first (`requestFunctionNamed`).
 */
export function writePackageRequest(
  engine: EngineRecord,
  form: DialectRequestForm,
  path: readonly string[],
  columns: readonly Pick<ColumnSchema, "name" | "type">[],
  scope: DialectRequestScope,
): string {
  objectSegment(path);
  const request = callPackageFunction(engine, requestSlot(engine, form), dialectRequestArguments(path, columns, scope));
  if (request === null) throw new GeneratorRefusedError(PACKAGE_REQUEST_DECLINED_SENTENCE);
  return request;
}

/**
 * Generate Test Data's whole request the package serving `engine` writes for the object at `path`: the text the
 * function its dialect row names at `requestFunctions.insert` answered, called with the SDK's
 * `testDataRequestArguments`: a frozen copy of `path` and of `columns`' names and types alone, a frozen copy of
 * `scope` (the row count, the unique columns, and the read-only mode of the connection the caller serves, which each
 * caller reads from that connection and never from a request), and Studio's value writer for `scope.unique`
 * (`testDataValueWriter`), which answers only until the function returns or throws and throws a `TypeError` from then
 * on, so a function keeps no writer past its call.
 *
 * @throws {Error} `objectSegment`'s sentence, for a path of no segments, before the package is called.
 * @throws {TypeError} A host defect, before the package is called, where `scope.rows` is out of its bound
 * (`testDataRequestArguments`); and, as `callPackageFunction`'s, where its row names no such function, which every
 * caller asks first (`testDataFunctionNamed`).
 * @throws {GeneratorRefusedError} With `PACKAGE_REQUEST_DECLINED_SENTENCE`, where the function answered null.
 * @throws {PackageFunctionError} Where the function threw or its answer was refused, logged once by
 * `callPackageFunction`, its text quoting nothing the function wrote.
 */
export function writePackageTestData(
  engine: EngineRecord,
  path: readonly string[],
  columns: readonly Pick<ColumnSchema, "name" | "type">[],
  scope: TestDataRequestScope,
): string {
  objectSegment(path);
  const write = testDataValueWriter(new Set(scope.unique));
  let open = true;
  const value: TestDataValueWriter = (column, name, type, row) => {
    if (!open) throw new TypeError("Studio's test data value writer answers only during the call it was handed to.");
    return write(column, name, type, row);
  };
  let request: string | null;
  try {
    request = callPackageFunction(engine, TEST_DATA_SLOT, testDataRequestArguments(path, columns, scope, value));
  } finally {
    open = false;
  }
  if (request === null) throw new GeneratorRefusedError(PACKAGE_REQUEST_DECLINED_SENTENCE);
  return request;
}

/**
 * Whether the object model the package serving `engine` declares, as its declared session holds it composed
 * (`declaredSessionModel`), holds a row action of id `actionId` for the object kind `kind`, as the row menu reads it
 * (`rowActionsForKind`); false where the engine states no object model or its model leaves its row actions out, each
 * of which declares no row action. The model is composed rather than read through `rowActionsForKind`'s tolerance of
 * a missing list, which is there for an embedded host's unchecked capabilities, not for an admitted declaration.
 *
 * @throws {Error} A host defect, `declaredSessionModel`'s: `engine` is a record no provider package serves.
 */
export function isDeclaredRowAction(engine: EngineRecord, kind: string, actionId: string): boolean {
  const model = declaredSessionModel(engine);
  return model !== null && rowActionsForKind(model, kind).some(({ id }) => id === actionId);
}

/**
 * The request the package serving `engine` writes for the row action `actionId` on the object at `path`: the text the
 * function its dialect row names at `requestFunctions.rowAction` answered, called with a frozen copy of `path`, the
 * action's id and a frozen copy of `scope`'s two members, the object's kind and the read-only mode of the connection
 * the caller serves, which each caller reads from that connection and never from a request.
 *
 * @throws {Error} `objectSegment`'s sentence, for a path of no segments, before anything else is read.
 * @throws {TypeError} A host defect, before the package is called, where the engine's object model declares no action
 * `actionId` for `scope.kind` (`isDeclaredRowAction`): every caller checks the action first and refuses it in its own
 * words; and, as `callPackageFunction`'s, where its row names no row action function.
 * @throws {GeneratorRefusedError} With `PACKAGE_REQUEST_DECLINED_SENTENCE`, where the function answered null.
 * @throws {PackageFunctionError} Where the function threw or its answer was refused, logged once by
 * `callPackageFunction`, its text quoting nothing the function wrote.
 */
export function writePackageRowAction(
  engine: EngineRecord,
  path: readonly string[],
  actionId: string,
  scope: DialectRowActionScope,
): string {
  objectSegment(path);
  if (!isDeclaredRowAction(engine, scope.kind, actionId)) {
    throw new TypeError(
      `writePackageRowAction: the engine ${engine.id} declares no such row action for the object's kind`,
    );
  }
  const request = callPackageFunction(engine, ROW_ACTION_SLOT, dialectRowActionArguments(path, actionId, scope));
  if (request === null) throw new GeneratorRefusedError(PACKAGE_REQUEST_DECLINED_SENTENCE);
  return request;
}
