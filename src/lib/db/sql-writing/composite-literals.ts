/**
 * The SQL INSERT export's writer of an engine's composite cells from the forms its declaration states
 * (`sqlWriting.export.compositeLiterals`, the SDK's `CompositeLiterals`): its array, map and row containers, each
 * recognised by its declared type and written with the text the forms state, and the element types whose number is
 * written bare. `optionalHooksOf` in ./index binds this writer as the row's typed literal, and the export path reads it
 * as it reads any engine's. Where the engine's package also names a typed literal of its own beside the forms, which
 * only Studio's server calls, that typed literal is asked first for the cell and for each element inside a container,
 * whatever its type, and the forms write a container it answers none for. Engine-neutral: no engine's container name,
 * text or type is written here, every one is the forms'.
 */
import type { CompositeLiterals } from "@libredb/provider-sdk/manifest";
import type { NonFiniteWord } from "@/lib/non-finite";
import {
  asBytes,
  bareNumber,
  floatWord,
  isRecord,
  namedField,
  parseTypeCall,
  UnwritableValue,
  unwrappedNumericType,
} from "./export-shared";
import type { ExportTypeVocabulary, ScalarLiteral, TypedWriter } from "./types";

type ArrayForm = NonNullable<CompositeLiterals["array"]>;
type MapForm = NonNullable<CompositeLiterals["map"]>;
type RowForm = NonNullable<CompositeLiterals["row"]>;

/** A declared type read as one of the stated containers, with the declared types of its parts. */
type Container =
  | { readonly kind: "array"; readonly form: ArrayForm; readonly element: string }
  | { readonly kind: "map"; readonly form: MapForm; readonly key: string; readonly value: string }
  | { readonly kind: "row"; readonly form: RowForm; readonly fields: readonly string[] };

/** What the writer reads besides the forms: the engine's type vocabulary, compiled, and its non-finite literals. */
interface CompositeContext {
  readonly forms: CompositeLiterals;
  readonly vocabulary: ExportTypeVocabulary;
  readonly nonFinite: Readonly<Record<NonFiniteWord, string>>;
  readonly numberType: RegExp;
  readonly scalar: ScalarLiteral;
  /** The package's own typed literal stated beside the forms, asked first for every element; undefined where none. */
  readonly typed: TypedWriter | undefined;
}

/** An array declared by suffix: its element type before a final `[]` or `[<digits>]`. */
const ARRAY_SUFFIX = /^(.*)\[\d*\]$/;

/** Two call names equal without regard to ASCII case, as the forms state their names. */
function sameName(declared: string, stated: string): boolean {
  return declared.toLowerCase() === stated.toLowerCase();
}

/**
 * The container `declared` is, read through the vocabulary's numeric wrapper: an array by its suffix where the array
 * is declared by suffix, else a call whose name is a container's name, with one argument for an array, two for a map
 * and at least one for a row; undefined for any other type.
 */
function containerOf(declared: string, context: CompositeContext): Container | undefined {
  const type = unwrappedNumericType(declared, context.vocabulary.numericWrapper).trim();
  const { array, map, row } = context.forms;
  if (array?.declared === "suffix") {
    const suffixed = ARRAY_SUFFIX.exec(type);
    if (suffixed !== null) return { kind: "array", form: array, element: suffixed[1] };
  }
  const call = parseTypeCall(type);
  if (array?.declared === "call" && sameName(call.name, array.name) && call.args.length === 1) {
    return { kind: "array", form: array, element: call.args[0] };
  }
  if (map !== null && sameName(call.name, map.name) && call.args.length === 2) {
    return { kind: "map", form: map, key: call.args[0], value: call.args[1] };
  }
  if (row !== null && sameName(call.name, row.name) && call.args.length > 0) {
    return { kind: "row", form: row, fields: call.args };
  }
  return undefined;
}

/** A shape refusal naming the container's kind, never its declared name. */
function unwritable(kind: Container["kind"]): UnwritableValue {
  return new UnwritableValue(`a${kind === "array" ? "n" : ""} ${kind} that does not have its declared shape`);
}

/** `items` written between the open and close text of `form`, joined by a comma and a space. */
function enclosed(form: { readonly open: string; readonly close: string }, items: readonly string[]): string {
  return `${form.open}${items.join(", ")}${form.close}`;
}

/** An array cell: a list, each element written by the element type. */
function arrayText(cell: unknown, element: string, form: ArrayForm, context: CompositeContext): string {
  if (!Array.isArray(cell)) throw unwritable("array");
  return enclosed(
    form,
    cell.map((item) => elementText(item, element, context)),
  );
}

/** A map cell's entries as `[key, value]` pairs, from the record or the list of entries the form says it arrives as. */
function mapEntries(cell: unknown, form: MapForm): (readonly [unknown, unknown])[] {
  if (form.cell === "record") {
    if (!isRecord(cell)) throw unwritable("map");
    return Object.entries(cell);
  }
  if (
    !Array.isArray(cell) ||
    !cell.every((entry) => isRecord(entry) && Object.hasOwn(entry, "key") && Object.hasOwn(entry, "value"))
  ) {
    throw unwritable("map");
  }
  return (cell as Record<string, unknown>[]).map((entry) => [entry.key, entry.value] as const);
}

/** A map cell, each key written by the key type and each value by the value type, spelled as the form states. */
function mapText(cell: unknown, container: Extract<Container, { kind: "map" }>, context: CompositeContext): string {
  const { form } = container;
  const entries = mapEntries(cell, form).map(
    ([key, value]) => [elementText(key, container.key, context), elementText(value, container.value, context)] as const,
  );
  if (form.spelled === "interleaved") return enclosed(form, entries.flat());
  if (form.spelled === "pairs")
    return enclosed(
      form,
      entries.map(([key, value]) => `${key}${form.separator}${value}`),
    );
  const array = context.forms.array;
  // The validator holds a map of two arrays beside an array container; its absence here is a host defect.
  if (array === null) throw new Error("A map spelled as two arrays was composed with no array container.");
  if (entries.length === 0) return enclosed(form, []);
  return enclosed(form, [
    enclosed(
      array,
      entries.map(([key]) => key),
    ),
    enclosed(
      array,
      entries.map(([, value]) => value),
    ),
  ]);
}

/**
 * A row cell's values in the declared order: by position from a list of the declared length, or from an object keyed
 * by every declared field name; a named row only from such an object.
 */
function rowText(cell: unknown, container: Extract<Container, { kind: "row" }>, context: CompositeContext): string {
  const { form } = container;
  const fields = container.fields.map((field) => namedField(field) ?? { name: undefined, type: field });
  const keyed =
    isRecord(cell) && fields.every((field) => field.name !== undefined && Object.hasOwn(cell, field.name))
      ? fields.map((field) => cell[field.name as string])
      : undefined;
  if (form.spelled === "named") {
    if (keyed === undefined) throw unwritable("row");
    return enclosed(
      form,
      fields.map(
        (field, index) =>
          `${context.scalar(field.name)}${form.separator}${elementText(keyed[index], field.type, context)}`,
      ),
    );
  }
  const values = Array.isArray(cell) ? cell : keyed;
  if (values === undefined || values.length !== fields.length) throw unwritable("row");
  return enclosed(
    form,
    values.map((value, index) => elementText(value, fields[index].type, context)),
  );
}

/** A container cell written by its form. */
function containerText(cell: unknown, container: Container, context: CompositeContext): string {
  if (container.kind === "array") return arrayText(cell, container.element, container.form, context);
  if (container.kind === "map") return mapText(cell, container, context);
  return rowText(cell, container, context);
}

/**
 * One value inside a container, by its declared type read through the vocabulary's numeric wrapper: NULL for null, the
 * typed literal stated beside the forms where it answers one, a container as its form, a non-finite in a float element
 * as the engine's non-finite literal, a number or numeric text in a `numberType` element bare, and anything else as the
 * generic writer writes it.
 */
function elementText(value: unknown, declared: string, context: CompositeContext): string {
  if (value === null || value === undefined) return "NULL";
  const typed = context.typed?.(value, declared, context.scalar);
  if (typed !== undefined) return typed;
  const container = containerOf(declared, context);
  if (container !== undefined) return containerText(value, container, context);
  const type = unwrappedNumericType(declared, context.vocabulary.numericWrapper).trim();
  const word = context.vocabulary.floatType.test(type) ? floatWord(value) : undefined;
  if (word !== undefined) return context.nonFinite[word];
  const bare = context.numberType.test(type) ? bareNumber(value) : undefined;
  return bare ?? context.scalar(value);
}

/**
 * The typed literal writer of an engine whose declaration states `forms`, reading its compiled type `vocabulary` and
 * its `nonFinite` literals: where `typed`, the package's own typed literal stated beside the forms, answers a cell, its
 * answer, and it is asked again for each element inside a container; else a cell of a column whose declared type is
 * one of the stated containers is written by its form; a non-finite in a column that is a float under the vocabulary's
 * numeric wrapper is the engine's non-finite literal, as an element of that type is, where the generic writer reads the
 * declared type unwrapped and quotes the word; and every other cell is left to the generic writer, a cell that is not
 * an object or is binary included.
 *
 * @throws {UnwritableValue} Naming the container's kind, for a cell that does not have its container's shape, or with
 * the sentence `typed` answers for a value it cannot write.
 */
export function compositeLiteralWriter(
  forms: CompositeLiterals,
  vocabulary: ExportTypeVocabulary,
  nonFinite: Readonly<Record<NonFiniteWord, string>>,
  typed?: TypedWriter,
): TypedWriter {
  const numberType = new RegExp(forms.numberType.source, forms.numberType.flags);
  return (value, declared, scalar) => {
    const answered = typed?.(value, declared, scalar);
    if (answered !== undefined) return answered;
    if (declared === undefined) return undefined;
    const unwrapped = unwrappedNumericType(declared, vocabulary.numericWrapper).trim();
    const word = vocabulary.floatType.test(unwrapped) ? floatWord(value) : undefined;
    if (word !== undefined) return nonFinite[word];
    if (value === null || typeof value !== "object" || asBytes(value) !== undefined) return undefined;
    const context: CompositeContext = { forms, vocabulary, nonFinite, numberType, scalar, typed };
    const container = containerOf(declared, context);
    return container === undefined ? undefined : containerText(value, container, context);
  };
}
