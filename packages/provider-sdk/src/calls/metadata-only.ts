/**
 * The metadata-only answer mode's projection helpers, shared by every provider that declares
 * `ProviderCapabilities.metadataOnly`: a store whose answers carry stored values (objects, vectors, payloads, message
 * bodies, document fields) that its machine surfaces must not pass on.
 *
 * It is a value transformer, not a column blacklist. A provider declares, per metadata operation it permits, a
 * projection: the answer's columns in order, each with the kind of fact it holds and where in the server's answer it
 * sits. `projectMetadata` builds rows from those reads alone, so a column's name always comes from the declaration and
 * never from a key the store holds, and nothing the declaration does not name reaches a row. Each cell is checked
 * against its kind, and a cell that does not fit refuses the whole answer, naming the column and never the value,
 * because a value that does not fit its kind is exactly what a stored value smuggled into a metadata field looks like.
 *
 * Name masking is a different mode, `ProviderCapabilities.machineRedaction`; a provider may declare both.
 *
 * The host holds a provider package's read-only answer to the same kind rules (clause M-62): where the engine's
 * declaration states `safeguards.metadataOnly`, `checkMetadataOnlyColumns` reads the answer's first result's column
 * names, which `checkExecuteAnswer` already admitted, and answers the first stated operation, in declaration order,
 * whose columns are those names in order, so two operations with one column list hold an answer to the earlier one's
 * kinds; `checkMetadataOnlyRows` then reads each cell of the pumped page by its own data descriptor, once, never
 * descending into it, and answers fresh frozen rows of the cells it read. Null is admitted in every column, since a
 * declared column states no nullability and null holds no stored value; any other cell that does not fit its column's
 * kind, an accessor, whose getter is never called, or a hole refuses the whole answer as
 * `metadata-only-answer-unreadable`, naming the declared column and never the value. Neither throws.
 *
 * Provider-neutral: it names no engine and no statement language, and a new provider adds a kind here only with the
 * check that kind needs. Browser-safe: it imports types only.
 */
import type { MetadataOnlyOperation } from "../manifest/manifest-types.generated";
import type { AnswerCheck } from "./answers";
import type { CallRefusal } from "./refusals";

/**
 * What one column may hold. `name`: a name the store keeps for an object of its own (a collection, a property, a
 * shard, a node, a status or a version), printable, 1 to 512 characters. `count`: a non-negative safe integer.
 * `flag`: true or false.
 */
export type MetadataKind = "name" | "count" | "flag";

/** One column as a capability states it: its name in the answer and the kind of fact it holds. */
export interface MetadataColumn {
  readonly column: string;
  readonly kind: MetadataKind;
}

/** One column as a provider reads it: the declaration, and where in one source the fact sits. */
export interface MetadataField<Source> extends MetadataColumn {
  readonly read: (source: Source) => unknown;
  /** The column may be absent from a source, read as undefined or null; it is answered as null. */
  readonly optional?: true;
}

/** A metadata operation's typed output projection: its columns, in the order the answer gives them. */
export type MetadataProjection<Source> = readonly MetadataField<Source>[];

/** What `ProviderCapabilities.metadataOnly` states: per permitted operation, its columns and their kinds. */
export type MetadataOnlyDeclaration = Readonly<Record<string, readonly MetadataColumn[]>>;

/** A projected cell: never anything but a name, a count, a flag or null. */
export type MetadataCell = string | number | boolean | null;

export interface MetadataRows {
  readonly fields: string[];
  readonly rows: Record<string, MetadataCell>[];
}

/** A cell that does not fit its declared kind; the message names the column and the kind, never the value. */
export class MetadataProjectionError extends Error {
  constructor(
    readonly column: string,
    readonly kind: MetadataKind,
  ) {
    super(
      `The answer's ${JSON.stringify(column)} is not ${KIND_WORDS[kind]}, so the answer was withheld: a metadata-only read answers names, counts and flags, never a stored value.`,
    );
    this.name = "MetadataProjectionError";
    Object.setPrototypeOf(this, MetadataProjectionError.prototype);
  }
}

const KIND_WORDS: Readonly<Record<MetadataKind, string>> = Object.freeze({
  name: "a name of 1 to 512 printable characters",
  count: "a whole number from 0",
  flag: "true or false",
});

const MAX_NAME_LENGTH = 512;

/** Whether `text` holds a control character (C0, DEL or C1) or a line or paragraph separator. */
function holdsControl(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) return true;
  }
  return false;
}

function fits(kind: MetadataKind, value: unknown): value is MetadataCell {
  switch (kind) {
    case "name":
      return typeof value === "string" && value.length > 0 && value.length <= MAX_NAME_LENGTH && !holdsControl(value);
    case "count":
      return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
    case "flag":
      return typeof value === "boolean";
  }
}

/** The rows of `sources` under `projection`: the declared columns only, each cell checked against its kind. */
export function projectMetadata<Source>(
  projection: MetadataProjection<Source>,
  sources: readonly Source[],
): MetadataRows {
  const fields: string[] = [];
  for (const field of projection) {
    if (fields.includes(field.column)) {
      throw new Error(`A metadata projection declares the column ${JSON.stringify(field.column)} twice.`);
    }
    fields.push(field.column);
  }
  const rows = sources.map((source) => {
    const row: Record<string, MetadataCell> = {};
    for (const field of projection) {
      const value = field.read(source);
      if (field.optional === true && (value === undefined || value === null)) {
        row[field.column] = null;
      } else if (fits(field.kind, value)) {
        row[field.column] = value;
      } else {
        throw new MetadataProjectionError(field.column, field.kind);
      }
    }
    return row;
  });
  return { fields, rows };
}

/** The capability's statement of `projections`: every operation's columns and kinds, without the readers. */
export function declareMetadataOnly(
  projections: Readonly<Record<string, MetadataProjection<never>>>,
): MetadataOnlyDeclaration {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(projections).map(([operation, fields]) => [
        operation,
        Object.freeze(fields.map(({ column, kind }) => Object.freeze({ column, kind }))),
      ]),
    ),
  );
}

/** The refusal of a metadata-only answer at `pointer`, naming the declared column `name` where one is given. */
function unreadable(pointer: string, name?: string): AnswerCheck<never> {
  const refusal: CallRefusal =
    name === undefined
      ? { rule: "metadata-only-answer-unreadable", pointer }
      : { rule: "metadata-only-answer-unreadable", pointer, name };
  return { kind: "refused", refusals: [refusal] };
}

/** How one own property reads: its data value, or nothing for an absent property, an accessor or a reading that throws. */
type DataRead = { readonly value: unknown } | undefined;

/** The own data property `key` of `target`, read by its descriptor once, so a getter is never called. */
function ownData(target: unknown, key: string | number): DataRead {
  if (typeof target !== "object" || target === null) return undefined;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    return descriptor !== undefined && "value" in descriptor ? { value: descriptor.value } : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `value` is a count: a non-negative safe integer. */
function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * The names of the first result's `length` columns, `columns` read by own data descriptor, or undefined where a column
 * or its name is not own data text.
 */
function columnNames(columns: unknown, length: number): readonly string[] | undefined {
  const names: string[] = [];
  for (let index = 0; index < length; index += 1) {
    const name = ownData(ownData(columns, index)?.value, "name");
    if (name === undefined || typeof name.value !== "string") return undefined;
    names.push(name.value);
  }
  return names;
}

/**
 * The stated operation `results`, an execute answer's result list that `checkExecuteAnswer` admitted, answers: the
 * first of `operations`, in declaration order, whose columns are the first result's column names, same count and same
 * order. A list with no first result is refused at `/results`, and a first result whose columns are no stated
 * operation's at `/results/0/columns`, never naming a column the answer wrote. Every member is read by its own data
 * descriptor, and a column name only when some operation states as many columns as the result has, so at most the
 * longest operation's column count of names is read. Never throws.
 */
export function checkMetadataOnlyColumns(
  operations: readonly MetadataOnlyOperation[],
  results: readonly unknown[],
): AnswerCheck<MetadataOnlyOperation> {
  const resultCount = ownData(results, "length")?.value;
  const first = isCount(resultCount) && resultCount > 0 ? ownData(results, 0) : undefined;
  if (first === undefined || typeof first.value !== "object" || first.value === null) return unreadable("/results");
  const columns = ownData(first.value, "columns")?.value;
  const length = ownData(columns, "length")?.value;
  if (!Array.isArray(columns) || !isCount(length) || length === 0) return unreadable("/results/0/columns");
  if (!operations.some((operation) => operation.columns.length === length)) return unreadable("/results/0/columns");
  const names = columnNames(columns, length);
  const operation =
    names === undefined
      ? undefined
      : operations.find(
          (stated) =>
            stated.columns.length === length && stated.columns.every((column, index) => column.column === names[index]),
        );
  if (operation === undefined) return unreadable("/results/0/columns");
  return { kind: "read", answer: operation };
}

/**
 * `rows`, a pumped page of an answer held to `operation` (`checkMetadataOnlyColumns`), read cell by cell: each of the
 * operation's columns of each row read once by its own data descriptor, never through a `get` and never descending
 * into the cell, so rows that share one array cost what distinct rows cost. The first cell that is a hole, an
 * accessor, or neither null nor of its column's kind refuses the whole page at `/rows/<row>/<column>`, naming the
 * declared column; otherwise the page is answered as fresh frozen rows of the cells read. Never throws.
 */
export function checkMetadataOnlyRows(
  operation: MetadataOnlyOperation,
  rows: readonly (readonly unknown[])[],
): AnswerCheck<readonly (readonly MetadataCell[])[]> {
  const checked: (readonly MetadataCell[])[] = [];
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    const cells: MetadataCell[] = [];
    for (let columnIndex = 0; columnIndex < operation.columns.length; columnIndex += 1) {
      const { column, kind } = operation.columns[columnIndex] as MetadataOnlyOperation["columns"][number];
      const cell = ownData(row, columnIndex);
      if (cell === undefined || (cell.value !== null && !fits(kind, cell.value))) {
        return unreadable(`/rows/${rowIndex}/${columnIndex}`, column);
      }
      cells.push(cell.value as MetadataCell);
    }
    checked.push(Object.freeze(cells));
  }
  return { kind: "read", answer: Object.freeze(checked) };
}
