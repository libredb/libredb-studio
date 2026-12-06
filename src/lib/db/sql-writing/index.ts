/**
 * Every engine's SQL writing row, one per type id, composed when this module loads (docs/providers/CONTRACT.md, clause
 * M-79) from two sources:
 *
 * - the SQL writing each engine's declaration authors, its whole `sqlWriting` segment, projected into
 *   src/lib/db/engine-catalog/sql-writing.generated.ts as `BUNDLED_SQL_WRITING`;
 * - Studio's SQL writing function table, `SQL_WRITING_FUNCTIONS`, which binds each function name a declaration gives:
 *   a shared function by its vocabulary name, the SDK's `SHARED_SQL_WRITING_FUNCTIONS`, for any engine, and an engine's
 *   own function by its slot's own name under that engine (docs/providers/CONTRACT.md, clause S-16).
 *
 * Each type name list becomes a set in its declared order, each type pattern is compiled once, here, and a function a
 * declaration states as null is left out of the row, or is the row's null where the row's member takes one
 * (`placeholder` and `temporalLiteral`); a temporal literal stated as templates is written from them, no function named
 * (`temporalLiteralOf`). A declaration's SQL writing facts and the names of its functions are therefore
 * edited in its file under src/lib/db/engine-declarations and regenerated with `bun run engines:generate`; a function
 * an engine needs of its own is added to `SQL_WRITING_FUNCTIONS` under its engine. `composeSharedSqlWriting` composes
 * the row of an engine Studio holds no function of its own for, a package's engine among them, from the shared
 * functions alone, reading no table keyed by engine id; such an engine's composite cells are written from the composite
 * literal forms its declaration states (`compositeLiteralWriter`, ./composite-literals), which name no function. The
 * browser reads an engine's row from its catalog entry with `sqlWritingOf`, never by its type.
 *
 * At the slots a provider package's engine may name a function of its own at (the SDK's `PACKAGE_SQL_WRITING_SLOTS`:
 * the typed literal, the type read from a sample, the bound edit and the CREATE TABLE key clause), a name that is no shared one and that Studio's
 * table holds no function of the engine's own under is the package's function, which runs on Studio's server only: both
 * compositions bind it to `writtenOnServer`'s function, which refuses with `SqlWrittenOnServerError`, so the row's other
 * members serve the browser and no SQL of that slot is ever written there by another function. Which of an engine's
 * forms are written on the server is `sqlWrittenOnServer`, and Studio's server composes the row with the package's
 * functions bound in their place (src/lib/provider-host/server-sql-writing.ts).
 */
import {
  PACKAGE_SQL_WRITING_SLOTS,
  type PackageSqlWritingSlot,
  SHARED_SQL_WRITING_FUNCTIONS,
  type SharedSqlWritingFunction,
  type SqlWritingSlot,
} from "@libredb/provider-sdk/sql";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { BUNDLED_SQL_WRITING } from "@/lib/db/engine-catalog/sql-writing.generated";
import type { SqlWritingEntry } from "@/lib/db/engine-catalog/projection";
import { boundFunction, type FunctionTable, holdsFunction, slotFunctionTable } from "@/lib/db/function-table";
import { typeIdRow } from "@/lib/db/type-id";
import type { DatabaseType } from "@/lib/types";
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
  readonly temporalLiteral: NonNullable<SqlWritingSpec["temporalLiteral"]>;
  readonly insertDocuments: NonNullable<SqlWritingSpec["insertDocuments"]>;
  readonly boundEdit: NonNullable<InlineEditSpec["boundEdit"]>;
  readonly binaryLiteral: ExportSpec["binaryLiteral"];
  readonly rewriteDeclared: NonNullable<ExportSpec["rewriteDeclared"]>;
  readonly declareFromSample: NonNullable<ExportSpec["declareFromSample"]>;
  readonly typedLiteral: NonNullable<ExportSpec["typedLiteral"]>;
  readonly columnWriters: NonNullable<ExportSpec["columnWriters"]>;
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
 * Studio's SQL writing function table: the shared functions by slot and vocabulary name, which bind with no engine, and
 * for each slot kind a declaration names a function at, the functions an engine's own source holds, per engine and
 * name. A name is bound only at its own slot, so a typed literal writer is never run as a bound edit.
 */
export interface SqlWritingFunctions {
  /** Studio's shared functions, each bound by its vocabulary name at its slot for every engine alike. */
  readonly shared: SharedSqlWritingFunctions;
  /** `escapeLiteral`: a text as the engine's whole quoted literal. */
  readonly escapeLiterals: FunctionTable<SqlWritingSpec["escapeLiteral"]>;
  /** `unescapeLiteral`: a whole literal read back to its text. */
  readonly unescapeLiterals: FunctionTable<SqlWritingSpec["unescapeLiteral"]>;
  /** `quoteIdentifier`: a name quoted so its closing quote cannot end it. */
  readonly quoteIdentifiers: FunctionTable<SqlWritingSpec["quoteIdentifier"]>;
  /** `placeholder`: the bind placeholder for a 1-based position. */
  readonly placeholders: FunctionTable<NonNullable<SqlWritingSpec["placeholder"]>>;
  /** `temporalLiteral`: a date or timestamp text as the engine's literal of that kind. */
  readonly temporalLiterals: FunctionTable<NonNullable<SqlWritingSpec["temporalLiteral"]>>;
  /** `insertDocuments`: the request inserting documents at an address. */
  readonly insertDocuments: FunctionTable<NonNullable<SqlWritingSpec["insertDocuments"]>>;
  /** `inlineEdit.boundEdit`: the SET right-hand side of one edit. */
  readonly boundEdits: FunctionTable<NonNullable<InlineEditSpec["boundEdit"]>>;
  /** `export.binaryLiteral`: bytes as a literal the engine accepts. */
  readonly binaryLiterals: FunctionTable<ExportSpec["binaryLiteral"]>;
  /** `export.rewriteDeclared`: a declared type rewritten before a CREATE TABLE takes it. */
  readonly rewriteDeclareds: FunctionTable<NonNullable<ExportSpec["rewriteDeclared"]>>;
  /** `export.declareFromSample`: a column type read from its first value. */
  readonly declareFromSamples: FunctionTable<NonNullable<ExportSpec["declareFromSample"]>>;
  /** `export.typedLiteral`: a cell written from its column's declared type. */
  readonly typedLiterals: FunctionTable<NonNullable<ExportSpec["typedLiteral"]>>;
  /** `export.columnWriters`: one literal writer per column, prepared from the declared types. */
  readonly columnWriters: FunctionTable<NonNullable<ExportSpec["columnWriters"]>>;
  /** `export.createTableKey.clause`: the key's definition from the quoted column names. */
  readonly createTableKeyClauses: FunctionTable<CreateTableKeyClause>;
}

/** `table` and each of its slots frozen, so no importer changes a binding for another. */
function frozenSlots<T extends object>(table: T): T {
  for (const slot of Object.values(table)) Object.freeze(slot);
  return Object.freeze(table);
}

/**
 * The functions the committed declarations name: in `shared`, the building blocks of ./shared.ts and ./export-shared.ts,
 * each under its export name, which is its vocabulary name and binds with no engine; and in each slot kind, the
 * functions an engine holds of its own, from the module beside its provider, each named by its slot's own name under
 * its engine (clause M-31), so each kind is built by `slotFunctionTable` and a kind no engine fills of its own is
 * empty. tests/unit/db/sql-writing/compose.test.ts holds the shared table to the SDK's vocabulary and the engine tables
 * to exactly the names the committed declarations give that are no vocabulary name.
 *
 * SQL writing runs in the browser and on the server, so only Studio's own functions are bound here (clause S-16): a
 * package's engine names shared functions only, which admission holds it to, but at the slots of
 * `PACKAGE_SQL_WRITING_SLOTS`, where a name of its own binds `writtenOnServer`'s refusal, and any other name this table
 * does not hold is refused when the row is composed.
 */
export const SQL_WRITING_FUNCTIONS: SqlWritingFunctions = Object.freeze({
  shared: frozenSlots({
    escapeLiteral: { literalBackslash, literalDoubleAndBackslash, literalStandard, literalUnicode },
    unescapeLiteral: { unquoteBackslash, unquoteDoubleAndBackslash, unquoteStandard, unquoteUnicode },
    quoteIdentifier: {
      identifierBacktickBackslash,
      identifierBacktickDoubled,
      identifierBracket,
      identifierDoubleQuoted,
    },
    placeholder: { placeholderAtP, placeholderColon, placeholderDollar, placeholderQuestion },
    temporalLiteral: {},
    insertDocuments: {},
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
    rewriteDeclared: {},
    declareFromSample: {},
    typedLiteral: {},
    columnWriters: {},
    createTableKeyClause: {},
  } satisfies SharedSqlWritingFunctions),
  escapeLiterals: slotFunctionTable<SqlWritingSpec["escapeLiteral"]>("escapeLiteral", {}),
  unescapeLiterals: slotFunctionTable<SqlWritingSpec["unescapeLiteral"]>("unescapeLiteral", {}),
  quoteIdentifiers: slotFunctionTable<SqlWritingSpec["quoteIdentifier"]>("quoteIdentifier", {}),
  placeholders: slotFunctionTable<NonNullable<SqlWritingSpec["placeholder"]>>("placeholder", {}),
  temporalLiterals: slotFunctionTable<NonNullable<SqlWritingSpec["temporalLiteral"]>>("temporalLiteral", {}),
  insertDocuments: slotFunctionTable<NonNullable<SqlWritingSpec["insertDocuments"]>>("insertDocuments", {}),
  boundEdits: slotFunctionTable<NonNullable<InlineEditSpec["boundEdit"]>>("boundEdit", {}),
  binaryLiterals: slotFunctionTable<ExportSpec["binaryLiteral"]>("binaryLiteral", {}),
  rewriteDeclareds: slotFunctionTable<NonNullable<ExportSpec["rewriteDeclared"]>>("rewriteDeclared", {}),
  declareFromSamples: slotFunctionTable<NonNullable<ExportSpec["declareFromSample"]>>("declareFromSample", {}),
  typedLiterals: slotFunctionTable<NonNullable<ExportSpec["typedLiteral"]>>("typedLiteral", {}),
  columnWriters: slotFunctionTable<NonNullable<ExportSpec["columnWriters"]>>("columnWriters", {}),
  createTableKeyClauses: slotFunctionTable<CreateTableKeyClause>("createTableKeyClause", {}),
});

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

/**
 * How a composition binds the name a declaration gives at a slot to a function, or refuses it by name: an engine's
 * binder (`composeSqlWriting`) or the shared functions' alone (`composeSharedSqlWriting`).
 */
type Binder = <S extends SqlWritingSlot>(slot: S, name: string) => SlotFunction<S>;

/** The table of an engine's own functions each slot binds a name in. */
const OWN_TABLES: {
  readonly [S in SqlWritingSlot]: (functions: SqlWritingFunctions) => FunctionTable<SlotFunction<S>>;
} = {
  escapeLiteral: (functions) => functions.escapeLiterals,
  unescapeLiteral: (functions) => functions.unescapeLiterals,
  quoteIdentifier: (functions) => functions.quoteIdentifiers,
  placeholder: (functions) => functions.placeholders,
  temporalLiteral: (functions) => functions.temporalLiterals,
  insertDocuments: (functions) => functions.insertDocuments,
  boundEdit: (functions) => functions.boundEdits,
  binaryLiteral: (functions) => functions.binaryLiterals,
  rewriteDeclared: (functions) => functions.rewriteDeclareds,
  declareFromSample: (functions) => functions.declareFromSamples,
  typedLiteral: (functions) => functions.typedLiterals,
  columnWriters: (functions) => functions.columnWriters,
  createTableKeyClause: (functions) => functions.createTableKeyClauses,
};

/** Each slot's path in an engine declaration, the one a refusal names. */
const SLOT_PATHS: Readonly<Record<SqlWritingSlot, string>> = {
  escapeLiteral: "sqlWriting.escapeLiteral",
  unescapeLiteral: "sqlWriting.unescapeLiteral",
  quoteIdentifier: "sqlWriting.quoteIdentifier",
  placeholder: "sqlWriting.placeholder",
  temporalLiteral: "sqlWriting.temporalLiteral",
  insertDocuments: "sqlWriting.insertDocuments",
  boundEdit: "sqlWriting.inlineEdit.boundEdit",
  binaryLiteral: "sqlWriting.export.binaryLiteral",
  rewriteDeclared: "sqlWriting.export.rewriteDeclared",
  declareFromSample: "sqlWriting.export.declareFromSample",
  typedLiteral: "sqlWriting.export.typedLiteral",
  columnWriters: "sqlWriting.export.columnWriters",
  createTableKeyClause: "sqlWriting.export.createTableKey.clause",
};

/**
 * The shared function `functions` holds under `name` at `slot`, or undefined: an own property of the slot's table, so
 * a name `Object.prototype` holds, such as `toString`, binds nothing.
 */
function sharedFunction<S extends SqlWritingSlot>(
  functions: SqlWritingFunctions,
  slot: S,
  name: string,
): SlotFunction<S> | undefined {
  const table = functions.shared[slot] as Readonly<Record<string, SlotFunction<S>>>;
  return Object.hasOwn(table, name) ? table[name] : undefined;
}

/**
 * Engine `id`'s binder over `functions`: a shared function by its vocabulary name, else the engine's own function under
 * the name, else, at a slot a package's engine may name its own function at, `writtenOnServer`'s function, and
 * otherwise the name refused by `boundFunction`. No vocabulary name is a slot's own name
 * (tests/unit/db/sql-writing/compose.test.ts), so an engine's own name is never read as a shared one.
 */
function engineBinder(id: string, functions: SqlWritingFunctions): Binder {
  return (slot, name) => {
    const shared = sharedFunction(functions, slot, name);
    if (shared !== undefined) return shared;
    const own = OWN_TABLES[slot](functions);
    if (isPackageSlot(slot) && !holdsFunction(own, id, name)) return writtenOnServer(id, slot);
    return boundFunction(id, own, name);
  };
}

/**
 * The binder of `engine`, an engine Studio holds no functions of its own for: the shared function of the vocabulary
 * name, at a slot a package's engine may name its own function at any other name to `writtenOnServer`'s function, and
 * any other name refused naming the engine, the name and the slot.
 */
function sharedBinder(engine: string): Binder {
  return (slot, name) => {
    const bound = sharedFunction(SQL_WRITING_FUNCTIONS, slot, name);
    if (bound === undefined && isPackageSlot(slot)) return writtenOnServer(engine, slot);
    if (bound === undefined) {
      throw new Error(
        `${engine} names the SQL writing function ${JSON.stringify(name)} at ${SLOT_PATHS[slot]}, which is none of Studio's shared SQL writing functions.`,
      );
    }
    return bound;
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
 * The temporal literal `declared` states: a named function bound through `bind`; for templates stated as data
 * (`temporalLiteralForms`), a writer that fills its kind's template with a text of the kind's ISO shape
 * (`TEMPORAL_TEXT_SHAPES`), written in place of `{text}`, and answers none, so the caller quotes the text, for a kind
 * stating no template or a text of any other shape; null where it states none.
 */
function temporalLiteralOf(
  declared: SqlWritingEntry["temporalLiteral"],
  bind: Binder,
): SqlWritingSpec["temporalLiteral"] {
  if (declared === null) return null;
  if (typeof declared === "string") return bind("temporalLiteral", declared);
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
function inlineEditOf(edit: SqlWritingEntry["inlineEdit"], bind: Binder) {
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
 * by kind in the declared kind order, and each pattern compiled once, here, from its source and flags. The record is
 * frozen and the patterns are not, since a RegExp's `lastIndex` is the engine's to write.
 */
function vocabularyOf(vocabulary: SqlWritingEntry["export"]["typeVocabulary"]): ExportTypeVocabulary {
  const bareTypeFamily: Record<string, InferredKind> = Object.fromEntries(
    (Object.entries(vocabulary.bareTypeFamily) as [InferredKind, readonly string[]][]).flatMap(([kind, names]) =>
      names.map((name) => [name, kind]),
    ),
  );
  const { floatType, exactNumericType, numericWrapper } = vocabulary;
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
function typedLiteralOf(facts: SqlWritingEntry["export"], vocabulary: ExportTypeVocabulary, bind: Binder) {
  const { typedLiteral, compositeLiterals } = facts;
  const named = typedLiteral === null ? undefined : bind("typedLiteral", typedLiteral);
  if (compositeLiterals === undefined) return named === undefined ? {} : { typedLiteral: named };
  const nonFinite = Object.freeze({ ...facts.nonFinite });
  return { typedLiteral: compositeLiteralWriter(compositeLiterals, vocabulary, nonFinite, named) };
}

/** The export hooks `facts` declares, each bound through `bind`, a hook stated as null left out. */
function optionalHooksOf(facts: SqlWritingEntry["export"], vocabulary: ExportTypeVocabulary, bind: Binder) {
  const { rewriteDeclared, declareFromSample, columnWriters, createTableKey } = facts;
  return {
    ...(rewriteDeclared === null ? {} : { rewriteDeclared: bind("rewriteDeclared", rewriteDeclared) }),
    ...(declareFromSample === null ? {} : { declareFromSample: bind("declareFromSample", declareFromSample) }),
    ...typedLiteralOf(facts, vocabulary, bind),
    ...(columnWriters === null ? {} : { columnWriters: bind("columnWriters", columnWriters) }),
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
function exportOf(facts: SqlWritingEntry["export"], bind: Binder): ExportSpec {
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

/** The SQL writing row `entry` declares, each function bound through `bind`. */
function composeWith(entry: SqlWritingEntry, bind: Binder): SqlWritingSpec {
  const { insertDocuments } = entry;
  return Object.freeze({
    escapeLiteral: bind("escapeLiteral", entry.escapeLiteral),
    unescapeLiteral: bind("unescapeLiteral", entry.unescapeLiteral),
    quoteIdentifier: bind("quoteIdentifier", entry.quoteIdentifier),
    placeholder: boundOrNull(bind, "placeholder", entry.placeholder),
    temporalLiteral: temporalLiteralOf(entry.temporalLiteral, bind),
    inlineEdit: inlineEditOf(entry.inlineEdit, bind),
    export: exportOf(entry.export, bind),
    ...(insertDocuments === null ? {} : { insertDocuments: bind("insertDocuments", insertDocuments) }),
  });
}

/**
 * Engine `id`'s SQL writing row, composed from `entry`, its projected SQL writing, and `functions`: each function
 * bound through `functions`, a shared function by its vocabulary name for any engine and an engine's own function under
 * its engine, `placeholder` bound or null, `temporalLiteral` bound, written from its templates (`temporalLiteralOf`) or
 * null, `insertDocuments` bound or left out, the inline edit by
 * `inlineEditOf` and the export by `exportOf`. The row and every record in it are frozen, a type pattern apart; a type
 * name set is read-only by its `ReadonlySet` type, since freezing a Set does not stop its `add`.
 *
 * @throws {Error} Naming the engine and the name, for a function name `functions` holds none for at its slot, a name it
 * holds only at another slot included.
 */
export function composeSqlWriting(id: string, entry: SqlWritingEntry, functions: SqlWritingFunctions): SqlWritingSpec {
  return composeWith(entry, engineBinder(id, functions));
}

/**
 * The SQL writing row of `engine`, an engine Studio holds no functions of its own for, a package's engine among them
 * (docs/providers/CONTRACT.md, clause S-16), composed from `entry` as `composeSqlWriting` composes one, each function
 * bound by its vocabulary name from Studio's shared functions alone. It reads no table keyed by engine id, so `engine`
 * is any text and is only named in a refusal.
 *
 * @throws {Error} Naming the engine, the name and the slot's path, for a name that is none of Studio's shared SQL
 * writing functions at its slot: a slot's own name, another slot's vocabulary name and an inherited member of an object
 * among them.
 */
export function composeSharedSqlWriting(engine: string, entry: SqlWritingEntry): SqlWritingSpec {
  return composeWith(entry, sharedBinder(engine));
}

/**
 * Every engine's SQL writing row, composed when this module loads from `BUNDLED_SQL_WRITING` and Studio's SQL writing
 * function table, so a committed module naming a function Studio holds none for fails every importer by that sentence.
 * Keyed in the projection's ascending id order, and total over the bundled ids, `BundledEngineId`, since the generated
 * record is typed over them: a provider cannot be bundled without an answer here, because the silent wrong answer is exactly the defect the
 * literal rules exist to close (issue #290).
 */
export const SQL_WRITING: Readonly<Record<BundledEngineId, SqlWritingSpec>> = Object.freeze(
  Object.fromEntries(
    (Object.keys(BUNDLED_SQL_WRITING) as BundledEngineId[]).map((id) => [
      id,
      composeSqlWriting(id, BUNDLED_SQL_WRITING[id], SQL_WRITING_FUNCTIONS),
    ]),
  ) as Record<BundledEngineId, SqlWritingSpec>,
);

/**
 * The rules for `type`: the no-connection spec for `undefined`, and its row for a type id, read through `typeIdRow`,
 * so any other value is refused by name and `"constructor"` or `"__proto__"` is never read off the prototype as if it
 * were a row.
 *
 * @throws {UnknownProviderError} When `type` is defined and not a type id: a string that names no provider, `""`,
 * `null`, or a value that is not text.
 */
export function sqlWritingFor(type: string | undefined): SqlWritingSpec {
  if (type === undefined) return NO_CONNECTION_SQL_WRITING;
  return typeIdRow(SQL_WRITING, type);
}

/**
 * What `sqlWritingOf` reads of an engine: its id and its catalog entry's SQL writing, each function as its name, null
 * where it states none. A served engine of the browser's catalog (`ClientEngine`, src/lib/catalog/client-catalog.ts)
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
 * Whether `engine`'s catalog entry names, at `slot`, a function that is no shared one and that Studio's own table holds
 * none of under the engine's id: its provider package's own function, which Studio calls on its server only.
 */
function namesPackageFunction(engine: SqlWritingEngine, slot: PackageSqlWritingSlot, name: string | null): boolean {
  if (name === null || isSharedName(slot, name)) return false;
  return !holdsFunction(OWN_TABLES[slot](SQL_WRITING_FUNCTIONS), engine.id, name);
}

/**
 * Which forms of `engine`'s SQL Studio's server writes (`SqlWrittenOnServer`), read from its catalog entry: the export
 * where its entry names its provider package's own typed literal, type read from a sample or CREATE TABLE key clause,
 * and the bound edit where
 * it names its own bound edit; neither where it states no SQL writing. The browser asks the server for those forms,
 * since its own row binds `writtenOnServer`'s refusal at those slots.
 */
export function sqlWrittenOnServer(engine: SqlWritingEngine | undefined): SqlWrittenOnServer {
  const entry = engine?.client.sqlWriting ?? null;
  if (engine === undefined || entry === null) return Object.freeze({ export: false, boundEdit: false });
  return Object.freeze({
    export:
      namesPackageFunction(engine, "typedLiteral", entry.export.typedLiteral) ||
      namesPackageFunction(engine, "declareFromSample", entry.export.declareFromSample) ||
      namesPackageFunction(engine, "createTableKeyClause", entry.export.createTableKey?.clause ?? null),
    boundEdit: namesPackageFunction(engine, "boundEdit", entry.inlineEdit.boundEdit),
  });
}

/**
 * Each entry's composed SQL writing row, keyed by the frozen SQL writing object its catalog entry holds and then by the
 * engine's id, so an engine's row is composed once per entry, and a later catalog holding other writing for the same id
 * never reads a row composed from earlier names.
 */
const COMPOSED_WRITING = new WeakMap<object, Map<string, SqlWritingSpec>>();

/**
 * `engine`'s SQL writing row: Studio's no-connection row for undefined, null where its catalog entry states none, and
 * otherwise its row composed by `composeSqlWriting` from its entry under its id and Studio's SQL writing function
 * table, once per entry. A package's entry names only shared functions (docs/providers/CONTRACT.md, clause S-16), so it
 * composes as a bundled engine stating the same names does, but at the slots of `PACKAGE_SQL_WRITING_SLOTS`, where a
 * name of the package's own binds `writtenOnServer`'s refusal, since that SQL is written on Studio's server.
 *
 * @throws {Error} `composeSqlWriting`'s sentence naming the engine and the name, for a name Studio holds no function for
 * under the engine's id: a host defect, since the server's admission refuses it first.
 */
export function sqlWritingOf(engine: SqlWritingEngine | undefined): SqlWritingSpec | null {
  if (engine === undefined) return NO_CONNECTION_SQL_WRITING;
  const entry = engine.client.sqlWriting;
  if (entry === null) return null;
  const composed = COMPOSED_WRITING.get(entry) ?? new Map<string, SqlWritingSpec>();
  const known = composed.get(engine.id);
  if (known !== undefined) return known;
  const row = composeSqlWriting(engine.id, entry, SQL_WRITING_FUNCTIONS);
  composed.set(engine.id, row);
  COMPOSED_WRITING.set(entry, composed);
  return row;
}
