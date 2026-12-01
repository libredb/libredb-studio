/**
 * Studio's one entry into a provider package's function table (docs/providers/CONTRACT.md, clause M-32).
 *
 * `callPackageFunction(engine, slot, args)` takes a slot Studio binds (`BOUND_FUNCTION_SLOTS` in ./bound-function-slots),
 * never a name: it reads the name the admitted manifest states at that slot for the engine, and the function Studio's
 * own copy of the package's table holds under it (`AdmittedProviderRecord.functions`, built at admission's step 13 from
 * the descriptors it read, null-prototype and frozen, so a name an object inherits and a later write to the package's
 * table are never reached). It runs on Studio's server only, in process.
 *
 * The call is synchronous, with `this` undefined, and hands frozen copies: a plain record argument (a selector) as a
 * frozen shallow copy, a list argument (a statistics read's rows) as a frozen list of frozen shallow copies of its plain
 * records, a map argument (a capture's rows by kind) as a new map of such lists, and anything else (a text, a number,
 * Studio's literal writer) as it is. So a function that writes into what it was handed fails or writes into its own
 * copy, and the run's own values are left as they were. A map's copy is not frozen, so a write into it succeeds in the
 * function's own copy; the answer's bound is read from Studio's own arguments, which that write never reaches.
 *
 * The answer is held to its slot's form and bound by the SDK's `checkFunctionAnswer`, after a Proxy answer is refused
 * before anything reads it, and the value answered is the check's: a statistics read's estimates and a catalog
 * capture's tables are Studio's own copy.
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
 * A slot the engine states no name at, an engine no package serves, or a function admission did not copy is a host
 * defect, thrown as a `TypeError` before anything is called. A synchronous function that never returns blocks the
 * process, as any in-process package code can (clause C-37).
 */
import { types } from "node:util";
import {
  AGENT_COMPOSED_SQL_DENY_CODES,
  type AgentCatalogSelector,
  type AgentComposedSqlDenyCode,
  AgentComposedSqlError,
  type CapturedTable,
  type CatalogRows,
  type ComposedKindResolver,
} from "@libredb/provider-sdk/agent";
import {
  type AnsweredFunctionSlot,
  checkFunctionAnswer,
  type FunctionAnswer,
  type FunctionAnswerRefusal,
  readFunctionSlots,
} from "@libredb/provider-sdk/calls";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { BOUND_FUNCTION_SLOTS } from "./bound-function-slots";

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
}

/** How a package's function failed: it threw, or its answer was refused. */
export type PackageFunctionFailure = "threw" | FunctionAnswerRefusal;

/** What each bound slot is for, in Studio's words. */
const SLOT_WORDS: Readonly<Record<AnsweredFunctionSlot, string>> = Object.freeze({
  "/agent/overlay/dialect/catalogRead/compose/columns": "its catalog read of columns",
  "/agent/overlay/dialect/catalogRead/compose/relations": "its catalog read of relations",
  "/agent/overlay/dialect/catalogRead/compose/indexes": "its catalog read of indexes",
  "/agent/overlay/dialect/catalogRead/compose/statistics": "its catalog read of statistics",
  "/agent/overlay/dialect/catalogRead/declaredSchema": "its schema fold",
  "/agent/overlay/dialect/profileComposition/shapeTests/email": "its email shape test",
  "/agent/overlay/dialect/profileComposition/shapeTests/digitRun": "its digit run shape test",
  "/agent/overlay/dialect/statistics/build": "its statistics builder",
  "/agent/overlay/dialect/catalogCapture/build": "its catalog capture",
});

/** How a function failed, in Studio's words. */
const FAILURE_WORDS: Readonly<Record<PackageFunctionFailure, string>> = Object.freeze({
  threw: "threw",
  thenable: "answered a promise where it answers at once",
  "wrong-form": "answered a value of another form than its slot's",
  empty: "answered an empty text",
  "over-bound": "answered past its slot's bound",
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
    readonly slot: AnsweredFunctionSlot,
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

/** The failure of the function at `slot` of `engine`, logged once by engine, slot and kind and nothing it wrote. */
function failure(engine: string, slot: AnsweredFunctionSlot, kind: PackageFunctionFailure): Error {
  const named = { engine, slot, kind };
  logger.error("[agent] A provider package's function failed, so Studio composed nothing from it.", named);
  return new PackageFunctionError(engine, slot, kind);
}

/**
 * Gives a native promise a rejection handler that does nothing, so its rejection is never an unhandled one; Studio
 * refuses the promise as an answer and never awaits it. A promise of another kind is left as it is, since attaching a
 * handler would run its own code.
 */
function settleIgnored(answer: unknown): void {
  if (!(answer instanceof Promise)) return;
  if (Object.getPrototypeOf(answer) !== Promise.prototype || Object.hasOwn(answer, "constructor")) return;
  Reflect.apply(Promise.prototype.then, answer, [undefined, () => undefined]);
}

/**
 * Calls the function the package serving `engine` exports for `slot`, by the name its admitted manifest states there,
 * with frozen copies of `args`, and answers its answer held to the slot's form and bound.
 *
 * @throws {AgentComposedSqlError} Of the code a function threw as its own `reasonCode`, in Studio's words.
 * @throws {PackageFunctionError} For any other throw, and for an answer the check refuses.
 * @throws {TypeError} A host defect: `engine` is served by no package, `slot` is not one Studio binds, the engine
 * states no name at it, or admission copied no function under that name.
 */
export function callPackageFunction<Slot extends AnsweredFunctionSlot>(
  engine: EngineRecord,
  slot: Slot,
  args: PackageFunctionArguments[Slot],
): FunctionAnswer<Slot> {
  const served = engine.source.package;
  if (served === null) {
    throw new TypeError(`callPackageFunction: the engine ${engine.id} is served by no provider package`);
  }
  if (!BOUND_FUNCTION_SLOTS.includes(slot)) {
    throw new TypeError(`callPackageFunction: Studio binds no function at ${slot}`);
  }
  const declaration = served.record.manifest.engines.find((candidate) => candidate.id === engine.id);
  const name = declaration && readFunctionSlots(declaration).names.find((item) => item.slot === slot)?.name;
  if (name === undefined) {
    throw new TypeError(`callPackageFunction: the engine ${engine.id} states no function at ${slot}`);
  }
  const fn = served.record.functions[engine.id]?.[name];
  if (fn === undefined) {
    throw new TypeError(`callPackageFunction: admission copied no function ${name} of the engine ${engine.id}`);
  }
  const handed = Object.freeze(args.map((arg) => handedCopy(arg)));
  let answer: unknown;
  try {
    answer = Reflect.apply(fn, undefined, handed);
  } catch (thrown) {
    const code = thrownReasonCode(thrown);
    if (code === undefined) throw failure(engine.id, slot, "threw");
    throw new AgentComposedSqlError(`The engine "${engine.id}" ${REFUSAL_WORDS[code]} (${SLOT_WORDS[slot]}).`, code);
  }
  if (typeof answer === "object" && answer !== null && types.isProxy(answer)) {
    throw failure(engine.id, slot, "wrong-form");
  }
  settleIgnored(answer);
  let check: ReturnType<typeof checkFunctionAnswer<Slot>>;
  try {
    // The bound is read from Studio's own arguments, never from the copies handed: a function can write into a map.
    check = checkFunctionAnswer(slot, answer, args);
  } catch {
    // The check throws only where a Proxy inside the answer runs the package's own trap.
    throw failure(engine.id, slot, "threw");
  }
  if (check.kind === "refused") throw failure(engine.id, slot, check.refusal);
  return check.answer;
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
