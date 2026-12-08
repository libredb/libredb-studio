/**
 * The SQL writing row of an engine a catalog entry serves (docs/providers/CONTRACT.md, clause M-79), composed from two
 * sources:
 *
 * - the SQL writing the engine's catalog entry serves, its whole `sqlWriting` segment, from its package's manifest: its
 *   own facts, or the word `standard`, which takes Studio's standard SQL writing, the no-connection row
 *   (`NO_CONNECTION_SQL_WRITING`), by identity, and names no function of the package;
 * - Studio's shared SQL writing functions, `SQL_WRITING_FUNCTIONS`, which bind each function name the entry gives by its
 *   vocabulary name, the SDK's `SHARED_SQL_WRITING_FUNCTIONS`, for any engine alike (docs/providers/CONTRACT.md, clause
 *   S-16). Studio holds no function of any one engine's.
 *
 * Each type name list becomes a set in its declared order, each type pattern is compiled once, here, and a function a
 * declaration states as null or leaves out is left out of the row, or is the row's null where the row's member takes
 * one (`placeholder`); a temporal literal is stated as templates and written from them, no function named
 * (`temporalLiteralOf`), or null. `composeSharedSqlWriting` composes
 * an engine's row from the shared functions alone, reading no table keyed by engine id; an engine's composite cells are
 * written from the composite literal forms its declaration states (`compositeLiteralWriter`, ./composite-literals),
 * which name no function. Studio holds no row by type id: the browser reads an engine's row from its catalog entry with
 * `sqlWritingOf`, and `sqlWritingFor` answers only the no-connection row.
 *
 * At the slots a provider package's engine may name a function of its own at (the SDK's `PACKAGE_SQL_WRITING_SLOTS`:
 * the typed literal, the type read from a sample, the bound edit and the CREATE TABLE key clause), a name that is no
 * shared one is the package's function, which runs on Studio's server only: the browser's composition binds it to
 * `writtenOnServer`'s function, which refuses with `SqlWrittenOnServerError`, so the row's other members serve the
 * browser and no SQL of that slot is ever written there by another function. Which of an engine's forms are written on
 * the server is `sqlWrittenOnServer`, and Studio's server composes the row with `composeSqlWriting`, handed the
 * package's functions to bind in their place (src/lib/provider-host/server-sql-writing.ts).
 */
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import type { SqlWritingFacts } from "@libredb/provider-sdk/manifest";
import {
  PACKAGE_SQL_WRITING_SLOTS,
  type PackageSqlWritingSlot,
  SHARED_SQL_WRITING_FUNCTIONS,
  type SharedSqlWritingFunction,
  type SqlWritingSlot,
} from "@libredb/provider-sdk/sql";
import type { SqlWritingEntry } from "@/lib/db/engine-catalog/projection";
import { UnknownProviderError } from "@/lib/db/errors";
import { typeIdRefusal } from "@/lib/db/type-id";
import {
  binaryBinaryHex,
  binaryHexToRaw,
  binaryPgBytea,
  binaryStandardHex,
  binaryTextBackslash,
  binaryUnhex,
  binaryZeroX,
} from "./export-shared";
import { compositeLiteralWriter } from "./composite-literals";
import { NO_CONNECTION_SQL_WRITING } from "./no-connection";
import {
  identifierBacktickBackslash,
  identifierBacktickDoubled,
  identifierBracket,
  identifierDoubleQuoted,
  literalBackslash,
  literalDoubleAndBackslash,
  literalStandard,
  literalUnicode,
  NO_TYPE_WRAPPER,
  placeholderAtP,
  placeholderColon,
  placeholderDollar,
  placeholderQuestion,
  unquoteBackslash,
  unquoteDoubleAndBackslash,
  unquoteStandard,
  unquoteUnicode,
} from "./shared";
import type { ExportSpec, ExportTypeVocabulary, InferredKind, InlineEditSpec, SqlWritingSpec } from "./types";

type CreateTableKeyClause = NonNullable<ExportSpec["createTableKey"]>["clause"];

/** The function each slot of the shared vocabulary (`SqlWritingSlot`) binds a name to. */
interface SlotFunctions {
  readonly escapeLiteral: SqlWritingSpec["escapeLiteral"];
  readonly unescapeLiteral: SqlWritingSpec["unescapeLiteral"];
  readonly quoteIdentifier: SqlWritingSpec["quoteIdentifier"];
  readonly placeholder: NonNullable<SqlWritingSpec["placeholder"]>;
  readonly boundEdit: NonNullable<InlineEditSpec["boundEdit"]>;
  readonly binaryLiteral: ExportSpec["binaryLiteral"];
  readonly declareFromSample: NonNullable<ExportSpec["declareFromSample"]>;
  readonly typedLiteral: NonNullable<ExportSpec["typedLiteral"]>;
  readonly createTableKeyClause: CreateTableKeyClause;
}

/** The function slot `S` binds; a slot the SDK adds does not compile until `SlotFunctions` states it. */
type SlotFunction<S extends SqlWritingSlot> = SlotFunctions[S];

/**
 * Studio's shared SQL writing functions by slot and vocabulary name, exactly the SDK's `SHARED_SQL_WRITING_FUNCTIONS`:
 * a vocabulary name with no function, or a function under a name the vocabulary lacks, does not compile.
 */
export type SharedSqlWritingFunctions = {
  readonly [S in SqlWritingSlot]: Readonly<Record<SharedSqlWritingFunction<S>, SlotFunction<S>>>;
};

/**
 * A provider package's own functions at the SQL writing slots it may name one at (the SDK's
 * `PACKAGE_SQL_WRITING_SLOTS`), each bound where the engine's entry names a function that is no shared one. Studio's
 * server hands them to `composeSqlWriting` per composition (src/lib/provider-host/server-sql-writing.ts); Studio holds
 * none of its own.
 */
export type PackageSqlWritingFunctions = { readonly [S in PackageSqlWritingSlot]?: SlotFunction<S> };

/** `table` and each of its slots frozen, so no importer changes a binding for another. */
function frozenSlots<T extends object>(table: T): T {
  for (const slot of Object.values(table)) Object.freeze(slot);
  return Object.freeze(table);
}

/**
 * Studio's shared SQL writing functions: the building blocks of ./shared.ts and ./export-shared.ts, each under its
 * export name, which is its vocabulary name and binds with no engine, at its own slot alone, so a typed literal writer
 * is never run as a bound edit. tests/unit/db/sql-writing/compose.test.ts holds the table to the SDK's vocabulary.
 *
 * SQL writing runs in the browser and on the server, so only Studio's own functions are bound here (clause S-16): a
 * package's engine names shared functions only, which admission holds it to, but at the slots of
 * `PACKAGE_SQL_WRITING_SLOTS`, where a name of its own is its package's function, and any other name this table does
 * not hold is refused when the row is composed.
 */
export const SQL_WRITING_FUNCTIONS: SharedSqlWritingFunctions = frozenSlots({
  escapeLiteral: { literalBackslash, literalDoubleAndBackslash, literalStandard, literalUnicode },
  unescapeLiteral: { unquoteBackslash, unquoteDoubleAndBackslash, unquoteStandard, unquoteUnicode },
  quoteIdentifier: {
    identifierBacktickBackslash,
    identifierBacktickDoubled,
    identifierBracket,
    identifierDoubleQuoted,
  },
  placeholder: { placeholderAtP, placeholderColon, placeholderDollar, placeholderQuestion },
  boundEdit: {},
  binaryLiteral: {
    binaryBinaryHex,
    binaryHexToRaw,
    binaryPgBytea,
    binaryStandardHex,
    binaryTextBackslash,
    binaryUnhex,
    binaryZeroX,
  },
  declareFromSample: {},
  typedLiteral: {},
  createTableKeyClause: {},
} satisfies SharedSqlWritingFunctions);

/**
 * A provider package's own function at an SQL writing slot was called in a composition that does not hold it: the
 * package's function runs on Studio's server only, so the SQL of that slot is written there. A host defect: every
 * caller asks `sqlWrittenOnServer` first and fetches that SQL from the server.
 */
export class SqlWrittenOnServerError extends Error {
  constructor(engine: string, path: string) {
    super(
      `${engine} names its provider package's own function at ${path}, which Studio calls on its server only, so this SQL is written there.`,
    );
    this.name = "SqlWrittenOnServerError";
  }
}

/** Whether `slot` is one a package's engine may name a function of its own at. */
function isPackageSlot(slot: SqlWritingSlot): slot is PackageSqlWritingSlot {
  const slots: readonly string[] = PACKAGE_SQL_WRITING_SLOTS;
  return slots.includes(slot);
}

/** Whether `name` is a shared function's name at `slot`. */
function isSharedName(slot: SqlWritingSlot, name: string): boolean {
  const names: readonly string[] = SHARED_SQL_WRITING_FUNCTIONS[slot];
  return names.includes(name);
}

/**
 * The function bound at `slot` of `engine` where the name there is its provider package's own: it refuses every call
 * with `SqlWrittenOnServerError`, whatever it is handed.
 */
function writtenOnServer<S extends SqlWritingSlot>(engine: string, slot: S): SlotFunction<S> {
  return ((): never => {
    throw new SqlWrittenOnServerError(engine, SLOT_PATHS[slot]);
  }) as unknown as SlotFunction<S>;
}

/** How a composition binds the name a declaration gives at a slot to a function, or refuses it by name (`binder`). */
type Binder = <S extends SqlWritingSlot>(slot: S, name: string) => SlotFunction<S>;

/** Each slot's path in an engine declaration, the one a refusal names. */
const SLOT_PATHS: Readonly<Record<SqlWritingSlot, string>> = {
  escapeLiteral: "sqlWriting.escapeLiteral",
  unescapeLiteral: "sqlWriting.unescapeLiteral",
  quoteIdentifier: "sqlWriting.quoteIdentifier",
  placeholder: "sqlWriting.placeholder",
  boundEdit: "sqlWriting.inlineEdit.boundEdit",
  binaryLiteral: "sqlWriting.export.binaryLiteral",
  declareFromSample: "sqlWriting.export.declareFromSample",
  typedLiteral: "sqlWriting.export.typedLiteral",
  createTableKeyClause: "sqlWriting.export.createTableKey.clause",
};

/**
 * The shared function held under `name` at `slot`, or undefined: an own property of the slot's table, so a name
 * `Object.prototype` holds, such as `toString`, binds nothing.
 */
function sharedFunction<S extends SqlWritingSlot>(slot: S, name: string): SlotFunction<S> | undefined {
  const table = SQL_WRITING_FUNCTIONS[slot] as Readonly<Record<string, SlotFunction<S>>>;
  return Object.hasOwn(table, name) ? table[name] : undefined;
}

/**
 * The binder of `engine`, handed `own`, its package's own functions where Studio's server composes its row: the shared
 * function of the vocabulary name; at a slot a package's engine may name its own function at, any other name to the
 * function `own` holds there, else to `writtenOnServer`'s function; and any other name refused naming the engine, the
 * name and the slot.
 */
function binder(engine: string, own: PackageSqlWritingFunctions): Binder {
  return <S extends SqlWritingSlot>(slot: S, name: string): SlotFunction<S> => {
    const shared = sharedFunction(slot, name);
    if (shared !== undefined) return shared;
    if (isPackageSlot(slot)) return (own[slot] as SlotFunction<S> | undefined) ?? writtenOnServer(engine, slot);
    throw new Error(
      `${engine} names the SQL writing function ${JSON.stringify(name)} at ${SLOT_PATHS[slot]}, which is none of Studio's shared SQL writing functions.`,
    );
  };
}

/** The function `bind` binds `name` to at `slot`, or null where the declaration states none. */
function boundOrNull<S extends SqlWritingSlot>(bind: Binder, slot: S, name: string | null): SlotFunction<S> | null {
  return name === null ? null : bind(slot, name);
}

/**
 * The ISO shape of the text each kind's temporal literal template is filled with: digits, hyphens, a space and colons
 * alone, so the text written in place of `{text}` can never close the quotes the template writes around it.
 */
const TEMPORAL_TEXT_SHAPES = Object.freeze({
  date: /^\d{4}-\d{2}-\d{2}$/,
  timestamp: /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,
});

/**
 * The temporal literal `declared` states: for templates stated as data (`temporalLiteralForms`), a writer that fills
 * its kind's template with a text of the kind's ISO shape (`TEMPORAL_TEXT_SHAPES`), written in place of `{text}`, and
 * answers none, so the caller quotes the text, for a kind stating no template or a text of any other shape; null where
 * it states none.
 */
function temporalLiteralOf(declared: SqlWritingFacts["temporalLiteral"]): SqlWritingSpec["temporalLiteral"] {
  if (declared === null) return null;
  const templates = Object.freeze({ date: declared.date, timestamp: declared.timestamp });
  return (text, kind) => {
    const template = templates[kind];
    if (template === null || !TEMPORAL_TEXT_SHAPES[kind].test(text)) return undefined;
    return template.replace("{text}", () => text);
  };
}

/**
 * A declared type name list as the set the inline edit reads, in its declared order. The Set object is frozen, which
 * does not stop `Set.prototype.add`: the set is read-only by its `ReadonlySet` type, and no reader writes to it.
 */
function typeNameSet(names: readonly string[]): ReadonlySet<string> {
  return Object.freeze(new Set(names));
}

/** The inline edit `edit` declares: each type name list a set, `all` kept as itself, and the bound edit bound. */
function inlineEditOf(edit: SqlWritingFacts["inlineEdit"], bind: Binder) {
  const { float64TypeNames, boundEdit } = edit;
  return Object.freeze({
    instantTypeNames: typeNameSet(edit.instantTypeNames),
    exactDecimalTypeNames: typeNameSet(edit.exactDecimalTypeNames),
    float64TypeNames: float64TypeNames === "all" ? float64TypeNames : typeNameSet(float64TypeNames),
    ...(boundEdit === null ? {} : { boundEdit: bind("boundEdit", boundEdit) }),
  }) satisfies InlineEditSpec;
}

/**
 * The type vocabulary `vocabulary` declares: the bare type families as one record of each name to its kind, built kind
 * by kind in the declared kind order, the integer, boolean, timestamp and binary families a declaration leaves out composed as no name (`absentReading`), and each pattern
 * compiled once, here, from its source and flags, a numeric wrapper it leaves out (`absentReading`) from `NO_TYPE_WRAPPER`'s,
 * which matches no type, so every declared type is read as it stands. The record is frozen and the patterns are not, since a RegExp's
 * `lastIndex` is the engine's to write.
 */
function vocabularyOf(vocabulary: SqlWritingFacts["export"]["typeVocabulary"]): ExportTypeVocabulary {
  const declared = vocabulary.bareTypeFamily;
  const families: Readonly<Record<InferredKind, readonly string[]>> = {
    ...declared,
    integer: declared.integer ?? absentReading("engines[].sqlWriting.export.typeVocabulary.bareTypeFamily.integer"),
    boolean: declared.boolean ?? absentReading("engines[].sqlWriting.export.typeVocabulary.bareTypeFamily.boolean"),
    timestamp:
      declared.timestamp ?? absentReading("engines[].sqlWriting.export.typeVocabulary.bareTypeFamily.timestamp"),
    binary: declared.binary ?? absentReading("engines[].sqlWriting.export.typeVocabulary.bareTypeFamily.binary"),
  };
  const bareTypeFamily: Record<string, InferredKind> = Object.fromEntries(
    (Object.entries(families) as [InferredKind, readonly string[]][]).flatMap(([kind, names]) =>
      names.map((name) => [name, kind]),
    ),
  );
  const { floatType, exactNumericType } = vocabulary;
  const numericWrapper =
    vocabulary.numericWrapper ??
    absentReading("engines[].sqlWriting.export.typeVocabulary.numericWrapper") ??
    NO_TYPE_WRAPPER;
  return Object.freeze({
    bareTypeFamily: Object.freeze(bareTypeFamily),
    floatType: new RegExp(floatType.source, floatType.flags),
    exactNumericType: new RegExp(exactNumericType.source, exactNumericType.flags),
    numericWrapper: new RegExp(numericWrapper.source, numericWrapper.flags),
  });
}

/**
 * The typed literal `facts` declares: its named function bound through `bind`; where it states composite literal forms,
 * the writer `compositeLiteralWriter` builds from them, the compiled `vocabulary` and its non-finite literals, with the
 * named function beside them asked first for a cell and for each element; none where it states neither.
 */
function typedLiteralOf(facts: SqlWritingFacts["export"], vocabulary: ExportTypeVocabulary, bind: Binder) {
  const { typedLiteral, compositeLiterals } = facts;
  const named = typedLiteral === null ? undefined : bind("typedLiteral", typedLiteral);
  if (compositeLiterals === undefined) return named === undefined ? {} : { typedLiteral: named };
  const nonFinite = Object.freeze({ ...facts.nonFinite });
  return { typedLiteral: compositeLiteralWriter(compositeLiterals, vocabulary, nonFinite, named) };
}

/**
 * The export hooks `facts` declares, each bound through `bind`, a hook stated as null left out, and the type read from
 * a sample and the CREATE TABLE key a declaration leaves out composed as none (`absentReading`).
 */
function optionalHooksOf(facts: SqlWritingFacts["export"], vocabulary: ExportTypeVocabulary, bind: Binder) {
  const declareFromSample = facts.declareFromSample ?? absentReading("engines[].sqlWriting.export.declareFromSample");
  const createTableKey = facts.createTableKey ?? absentReading("engines[].sqlWriting.export.createTableKey");
  return {
    ...(declareFromSample === null ? {} : { declareFromSample: bind("declareFromSample", declareFromSample) }),
    ...typedLiteralOf(facts, vocabulary, bind),
    ...(createTableKey === null
      ? {}
      : {
          createTableKey: Object.freeze({
            note: createTableKey.note,
            clause: bind("createTableKeyClause", createTableKey.clause),
          }),
        }),
  } satisfies Partial<ExportSpec>;
}

/**
 * The export `facts` declares: its data as frozen copies in the declared member order, its functions bound, and its
 * composite literal forms, where it states them, as its typed literal.
 */
function exportOf(facts: SqlWritingFacts["export"], bind: Binder): ExportSpec {
  const typeVocabulary = vocabularyOf(facts.typeVocabulary);
  return Object.freeze({
    ddlTypes: Object.freeze({ ...facts.ddlTypes }),
    standsAlone: Object.freeze([...facts.standsAlone]),
    bareSpelling: Object.freeze(Object.fromEntries(facts.bareSpelling.map(({ name, spelling }) => [name, spelling]))),
    typeVocabulary,
    binaryLiteral: bind("binaryLiteral", facts.binaryLiteral),
    nonFinite: Object.freeze({ ...facts.nonFinite }),
    insertForm: facts.insertForm,
    ...optionalHooksOf(facts, typeVocabulary, bind),
  });
}

/**
 * The SQL writing row `entry` declares for engine `engine`: the no-connection row itself for the standard word, which
 * names no function, so no binder is built and `own` binds nothing; otherwise its facts' row, each function bound
 * through `binder(engine, own)`.
 */
function composeWith(engine: string, entry: SqlWritingEntry, own: PackageSqlWritingFunctions): SqlWritingSpec {
  if (entry === "standard") return NO_CONNECTION_SQL_WRITING;
  const bind = binder(engine, own);
  return Object.freeze({
    escapeLiteral: bind("escapeLiteral", entry.escapeLiteral),
    unescapeLiteral: bind("unescapeLiteral", entry.unescapeLiteral),
    quoteIdentifier: bind("quoteIdentifier", entry.quoteIdentifier),
    placeholder: boundOrNull(bind, "placeholder", entry.placeholder),
    temporalLiteral: temporalLiteralOf(entry.temporalLiteral),
    inlineEdit: inlineEditOf(entry.inlineEdit, bind),
    export: exportOf(entry.export, bind),
  });
}

/**
 * Engine `id`'s SQL writing row, composed from `entry`, its projected SQL writing, and `own`, its package's own
 * functions, as Studio's server composes it: the no-connection row for the standard word, which binds nothing of `own`;
 * otherwise each function bound by `binder`, a shared function by its vocabulary name
 * for any engine and a package's own function at its slot from `own`, `placeholder` bound or null, `temporalLiteral`
 * written from its templates (`temporalLiteralOf`) or null, the inline edit by `inlineEditOf` and the export by `exportOf`. The row and every record in it are frozen, a type pattern apart; a
 * type name set is read-only by its `ReadonlySet` type, since freezing a Set does not stop its `add`.
 *
 * @throws {Error} Naming the engine, the name and the slot's path, for a name that is none of Studio's shared SQL
 * writing functions at a slot no package may name its own function at.
 */
export function composeSqlWriting(id: string, entry: SqlWritingEntry, own: PackageSqlWritingFunctions): SqlWritingSpec {
  return composeWith(id, entry, own);
}

/**
 * The SQL writing row of `engine` as the browser composes it (docs/providers/CONTRACT.md, clause S-16), composed from
 * `entry` as `composeSqlWriting` composes one with no package function handed: the no-connection row for the standard
 * word, and otherwise each function bound by its vocabulary name from Studio's shared functions alone. It reads no table keyed by engine id, so `engine` is any text and is only
 * named in a refusal.
 *
 * @throws {Error} Naming the engine, the name and the slot's path, for a name that is none of Studio's shared SQL
 * writing functions at its slot: a slot's own name, another slot's vocabulary name and an inherited member of an object
 * among them.
 */
export function composeSharedSqlWriting(engine: string, entry: SqlWritingEntry): SqlWritingSpec {
  return composeWith(engine, entry, {});
}

/**
 * The rules of a call that names no engine, `NO_CONNECTION_SQL_WRITING`. Studio holds no SQL writing row by type id, so
 * every defined value, a type id of a served engine included, is refused by name: a reader holding an engine reads its
 * row from the engine's catalog entry with `sqlWritingOf`.
 *
 * @throws {UnknownProviderError} When `type` is defined: a string, `""`, `null`, or a value that is not text.
 */
export function sqlWritingFor(type: string | undefined): SqlWritingSpec {
  if (type === undefined) return NO_CONNECTION_SQL_WRITING;
  throw new UnknownProviderError(typeIdRefusal(type));
}

/**
 * What `sqlWritingOf` reads of an engine: its id and its catalog entry's SQL writing, the standard word or its facts with
 * each function as its name, null where it states none. A served engine of the browser's catalog (`ClientEngine`, src/lib/catalog/client-catalog.ts)
 * is one. Declared here rather than in ./types, a leaf that imports nothing but Studio's own types
 * (tests/unit/db/sql-writing/seam.test.ts).
 */
export interface SqlWritingEngine {
  readonly id: string;
  readonly client: { readonly sqlWriting: SqlWritingEntry | null };
}

/** The forms of an engine's SQL that Studio's server writes with its provider package's own functions. */
export interface SqlWrittenOnServer {
  /**
   * The result export's SQL forms, where its package names its own typed literal, type read from a sample or CREATE
   * TABLE key clause.
   */
  readonly export: boolean;
  /** The inline edit's bound values, where its package names its own bound edit. */
  readonly boundEdit: boolean;
}

/**
 * Whether an engine's catalog entry names, at `slot`, a function that is no shared one: its provider package's own
 * function, which Studio calls on its server only.
 */
function namesPackageFunction(slot: PackageSqlWritingSlot, name: string | null): boolean {
  return name !== null && !isSharedName(slot, name);
}

/**
 * Which forms of `engine`'s SQL Studio's server writes (`SqlWrittenOnServer`), read from its catalog entry: the export
 * where its entry names its provider package's own typed literal, type read from a sample or CREATE TABLE key clause,
 * and the bound edit where it names its own bound edit; neither where it states no SQL writing or takes the standard by
 * name, which names no function. A hook the entry leaves out names none (`absentReading`). The browser asks the server for those forms, since its own row binds
 * `writtenOnServer`'s refusal at those slots.
 */
export function sqlWrittenOnServer(engine: SqlWritingEngine | undefined): SqlWrittenOnServer {
  const entry = engine?.client.sqlWriting ?? null;
  if (engine === undefined || entry === null || entry === "standard") {
    return Object.freeze({ export: false, boundEdit: false });
  }
  const declareFromSample =
    entry.export.declareFromSample ?? absentReading("engines[].sqlWriting.export.declareFromSample");
  const createTableKey = entry.export.createTableKey ?? absentReading("engines[].sqlWriting.export.createTableKey");
  return Object.freeze({
    export:
      namesPackageFunction("typedLiteral", entry.export.typedLiteral) ||
      namesPackageFunction("declareFromSample", declareFromSample) ||
      namesPackageFunction("createTableKeyClause", createTableKey === null ? null : createTableKey.clause),
    boundEdit: namesPackageFunction("boundEdit", entry.inlineEdit.boundEdit),
  });
}

/**
 * Each entry's composed SQL writing row, keyed by the frozen SQL writing object its catalog entry holds and then by the
 * engine's id, so an engine's row is composed once per entry, and a later catalog holding other writing for the same id
 * never reads a row composed from earlier names.
 */
const COMPOSED_WRITING = new WeakMap<object, Map<string, SqlWritingSpec>>();

/**
 * `engine`'s SQL writing row: Studio's no-connection row for undefined and for an entry that takes the standard by
 * name, null where its catalog entry states none, and otherwise its row composed by `composeSharedSqlWriting` from its
 * entry under its id, once per entry. A package's entry
 * names only shared functions (docs/providers/CONTRACT.md, clause S-16), so it composes from Studio's shared functions,
 * but at the slots of `PACKAGE_SQL_WRITING_SLOTS`, where a name of the package's own binds `writtenOnServer`'s refusal,
 * since that SQL is written on Studio's server.
 *
 * @throws {Error} `composeSharedSqlWriting`'s sentence naming the engine, the name and the slot's path, for a name that
 * is none of Studio's shared SQL writing functions: a host defect, since the server's admission refuses it first.
 */
export function sqlWritingOf(engine: SqlWritingEngine | undefined): SqlWritingSpec | null {
  if (engine === undefined) return NO_CONNECTION_SQL_WRITING;
  const entry = engine.client.sqlWriting;
  if (entry === null) return null;
  if (entry === "standard") return NO_CONNECTION_SQL_WRITING;
  const composed = COMPOSED_WRITING.get(entry) ?? new Map<string, SqlWritingSpec>();
  const known = composed.get(engine.id);
  if (known !== undefined) return known;
  const row = composeSharedSqlWriting(engine.id, entry);
  composed.set(engine.id, row);
  COMPOSED_WRITING.set(entry, composed);
  return row;
}
