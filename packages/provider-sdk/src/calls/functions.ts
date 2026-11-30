/**
 * A package's function table (docs/providers/CONTRACT.md, clause M-32): the slots of an engine declaration whose names
 * the table serves, the reader of the names an engine states there, and the check of what a function Studio calls
 * answers.
 *
 * A record's `functions` is a plain record keyed by engine id, each value a plain record keyed by function name, each
 * value a function. The table serves exactly the thirteen function slots of an engine's agent overlay,
 * `FUNCTION_TABLE_SLOTS`; every other function name a declaration states (its connection string readers, seed check,
 * hints, field rule checks, import, SQL writing and migration DDL, among them) is decided elsewhere and is never looked
 * up in the table. `checkProviderModule` holds the table to the names both ways.
 *
 * `checkFunctionAnswer` holds an answer to its slot's form and bound, for the slots whose answer form the SDK states,
 * `FUNCTION_ANSWER_FORMS`, and answers a copy Studio reads in place of the package's value where the form is a
 * container. It reads every value by its own property descriptors, so a getter is never called but refused, and no
 * refusal carries a value of the answer.
 */
import { MAX_CATALOG_SELECTOR_LENGTH } from "../agent/composed-sql";
import type { AgentColumnEstimate, AgentTableEstimate } from "../agent/types";
import { fieldsOf, isPlainRecord, readOwn } from "./records";

/**
 * The function slots of an engine declaration the table serves, each a JSON Pointer relative to the engine, in the
 * order the schema states them: the four catalog composers, the schema fold, the retry's two functions, the row mapper,
 * the two profile shape tests, the statistics builder, the capture builder and the grounding derivation.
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
  "/agent/overlay/grounding",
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

/**
 * The names `engine` states at the table's slots, in `FUNCTION_TABLE_SLOTS` order, a name stated at two slots once at
 * each, and where the read stopped short of one. A member that is absent or null on the way to a slot, a dialect of
 * null among them, states no name there. Each member is read as an own data property; an accessor or a value of another
 * type is reported once, at its pointer, and nothing under it is read.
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
      if (read.kind === "absent" || read.value === null) break;
      if (index === tokens.length - 1) {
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
 * The answer form of each slot whose answer the SDK states: a composed statement, a shape test's fragment, a schema
 * name, or the estimates of a statistics read.
 */
export const FUNCTION_ANSWER_FORMS = Object.freeze({
  "/agent/overlay/dialect/catalogRead/compose/columns": "statement",
  "/agent/overlay/dialect/catalogRead/compose/relations": "statement",
  "/agent/overlay/dialect/catalogRead/compose/indexes": "statement",
  "/agent/overlay/dialect/catalogRead/compose/statistics": "statement",
  "/agent/overlay/dialect/catalogRead/declaredSchema": "schema",
  "/agent/overlay/dialect/profileComposition/shapeTests/email": "fragment",
  "/agent/overlay/dialect/profileComposition/shapeTests/digitRun": "fragment",
  "/agent/overlay/dialect/statistics/build": "estimates",
} as const satisfies Partial<Record<FunctionTableSlot, string>>);

/** A slot whose answer form the SDK states. */
export type AnsweredFunctionSlot = keyof typeof FUNCTION_ANSWER_FORMS;

/** What each answer form reads as, once held to it. */
interface AnswerForms {
  readonly statement: string;
  readonly fragment: string;
  readonly schema: string;
  readonly estimates: ReadonlyMap<string, AgentTableEstimate>;
}

/** The answer of a function at `Slot`, once held to its form. */
export type FunctionAnswer<Slot extends AnsweredFunctionSlot> = AnswerForms[(typeof FUNCTION_ANSWER_FORMS)[Slot]];

/**
 * Why an answer is refused: a promise, where every slot answers synchronously; a value of another form; an empty text;
 * or a text or a map past its bound.
 */
export type FunctionAnswerRefusal = "thenable" | "wrong-form" | "empty" | "over-bound";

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

/**
 * `answer`, what the function at `slot` answered when it was handed `handed`, held to the slot's form and bound: a
 * composed statement, a text of at least one and at most `COMPOSED_STATEMENT_MAX_BYTES` UTF-8 bytes; a shape test, a
 * text of at least one and at most `SHAPE_TEST_MAX_BYTES` bytes; a schema name, a text of at least one and at most
 * `MAX_CATALOG_SELECTOR_LENGTH` characters; and a statistics read's estimates as `estimatesOf` reads them, against the
 * rows the builder was handed, `handed[0]`. A promise is refused as `thenable`, whatever the slot. Calls no function
 * of the answer, and never throws for an answer that holds no Proxy, whose traps are the package's own code.
 */
export function checkFunctionAnswer<Slot extends AnsweredFunctionSlot>(
  slot: Slot,
  answer: unknown,
  handed: readonly unknown[],
): FunctionAnswerCheck<Slot> {
  if (answer instanceof Promise) return { kind: "refused", refusal: "thenable" };
  const form = FUNCTION_ANSWER_FORMS[slot];
  if (form === "estimates") {
    const [rows] = handed;
    const estimates = estimatesOf(answer, Array.isArray(rows) ? rows.length : 0);
    if (typeof estimates === "string") return { kind: "refused", refusal: estimates };
    return { kind: "read", answer: estimates.map as FunctionAnswer<Slot> };
  }
  const refusal =
    form === "statement"
      ? textRefusal(answer, COMPOSED_STATEMENT_MAX_BYTES)
      : form === "fragment"
        ? textRefusal(answer, SHAPE_TEST_MAX_BYTES)
        : textRefusal(answer, MAX_CATALOG_SELECTOR_LENGTH, true);
  // The text reader that refused nothing read a string, the form of every text slot.
  return refusal === undefined
    ? { kind: "read", answer: answer as FunctionAnswer<Slot> }
    : { kind: "refused", refusal };
}
