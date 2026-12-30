/**
 * The rows of a provider package's pumped page, in Studio's row form, the form rows of the same data held in process
 * when Studio served engines itself, so every reader of a result (the grid, the row detail, the exports, copy, the
 * inline edit, the VS Code results
 * view, the agent's row text, the artifact route, MCP and the library) reads a package's result with the
 * code it already has, and no reader learns a second cell form.
 *
 * A package answers each cell as a value of the value codec's domain, which the host's pump measured
 * (@libredb/provider-sdk/values); each is answered here as:
 *
 * | the package's cell                             | in the answered row                                         |
 * |------------------------------------------------|-------------------------------------------------------------|
 * | a string, a boolean, null, a finite number     | itself                                                      |
 * | NaN, Infinity, -Infinity                       | itself, written as its word at each JSON boundary           |
 * | a `bigint`                                     | its decimal digits, a string                                |
 * | a `Uint8Array`                                 | a `Buffer` over its bytes, never a copy                     |
 * | a `Buffer`                                     | itself                                                      |
 * | a valid `Date`                                 | itself                                                      |
 * | an array                                       | a new array, each element answered the same way             |
 * | a plain object, one keyed `$` and `v` too      | a new object, each member answered the same way             |
 *
 * An object's `undefined` member is left out, as `JSON.stringify` leaves it out.
 *
 * A page whose first result stated sparse rows (`ResultSource.sparseRows`, carried on the host's page record) may hold
 * a cell whose value is `undefined`, or a row that ends before a column a later row brought: a member the row lacks,
 * whose key is left out of the answered row; a `null` cell stays a null member. Every reader then reads the row as one
 * that lacks the member: the grid and CSV export show it as they show null, and each JSON boundary, MCP and the agent's
 * row text write nothing for it.
 *
 * A JSON boundary then writes the text Studio's row form is written as: a blob as `Buffer`'s JSON
 * (`{"type":"Buffer","data":[...]}`), an instant as what `toISOString` writes, a 64-bit integer as its digits, and a
 * non-finite number as its word where the boundary writes rows through `rowsWithNonFiniteWords`
 * (src/lib/non-finite.ts).
 * That is the form rows hold where a driver answers a blob as a `Buffer` and a 64-bit integer as
 * its digits; the value codec's own tags are written only where a reader encodes the rows itself, as MCP does, once.
 *
 * The bytes are the package's own, as the contract's pump clause already states for the rows it hands on; arrays and
 * objects are rebuilt, so no reader of an answer writes into a package's object. Objects are built through the SDK's
 * `compactRecord`, so a `__proto__` key stays a key and one that is a number takes no more memory than in the parsed
 * document. The module uses `Buffer`, so it is the server's only.
 *
 * A value outside the domain, an `undefined` cell of a page not stated sparse included, or nested inside
 * `MAX_VALUE_DEPTH` arrays and objects, is one the pump refuses, so meeting one here is a defect of the host, or of a
 * package that changed a row after the pump measured it; it is refused by an `Error` naming its kind, never its value. The guard is looser than the codec's exact domain in two
 * ways, each a value the pump refuses first: it counts nesting from the cell, where the pump encodes the whole row, so
 * it admits a cell nested one level deeper; and it reads neither an array's holes nor a `bigint`'s width, so an array
 * hole stays a hole and a `bigint` past 64 bits becomes its digits.
 */
import { encodedRowBytes } from "@libredb/provider-sdk/calls";
import { compactRecord, MAX_VALUE_DEPTH } from "@libredb/provider-sdk/values";

/** Whether `value`'s prototype is `Object.prototype` or `null`, the objects the value codec reads as data. */
export function isDataObject(value: object): value is Record<string, unknown> {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** The kind of a value outside the codec's domain, by its type and never by its contents. */
function kindOf(value: unknown): string {
  if (typeof value !== "object" || value === null) return `a value of type ${typeof value}`;
  if (value instanceof Date) return "an invalid Date";
  const name = (value.constructor as { name?: unknown } | undefined)?.name;
  return typeof name === "string" && name !== "" ? `an instance of ${name}` : "an instance of a class";
}

function refuse(kind: string): never {
  throw new Error(
    `Studio cannot answer ${kind} in a provider package's result cell: the host's pump admits only the value codec's domain, so meeting one is a defect of the host, or of a package that changed a row after the pump measured it.`,
  );
}

/**
 * The cell `value` in Studio's row form, inside `depth` arrays and objects.
 *
 * @throws {Error} For a value outside the codec's domain, or nested past `MAX_VALUE_DEPTH`.
 */
export function packageCell(value: unknown, depth = 0): unknown {
  switch (typeof value) {
    case "string":
    case "boolean":
    case "number":
      return value;
    case "bigint":
      return value.toString();
    case "object":
      break;
    default:
      return refuse(kindOf(value));
  }
  if (value === null) return null;
  if (value instanceof Uint8Array) {
    return Buffer.isBuffer(value) ? value : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? refuse(kindOf(value)) : value;
  if (depth >= MAX_VALUE_DEPTH) refuse(`a value nested deeper than ${MAX_VALUE_DEPTH} arrays and objects`);
  if (Array.isArray(value)) return value.map((item: unknown) => packageCell(item, depth + 1));
  if (!isDataObject(value)) return refuse(kindOf(value));
  return compactRecord(
    Object.entries(value)
      .filter(([, member]) => member !== undefined)
      .map(([key, member]) => [key, packageCell(member, depth + 1)] as const),
  );
}

/**
 * The rows of a provider package's page, `rows`, as records keyed by `fields`, the names of the page's columns, each
 * cell in Studio's row form. With `sparseRows`, the page's record stating that its first result stated
 * sparse rows, a cell whose value is `undefined`, or which the row ends before, has its key left out of the row.
 *
 * @throws {Error} For a cell outside the value codec's domain, an `undefined` cell of a page not stated sparse, or a
 *   cell nested past `MAX_VALUE_DEPTH`: a defect, never a package's ordinary answer, since the pump refuses each.
 */
export function packageRows(
  fields: readonly string[],
  rows: readonly (readonly unknown[])[],
  options: { readonly sparseRows?: boolean } = {},
): Record<string, unknown>[] {
  const sparse = options.sparseRows === true;
  return rows.map((row) =>
    compactRecord(
      fields.flatMap((field, index) =>
        sparse && row[index] === undefined ? [] : [[field, packageCell(row[index])] as const],
      ),
    ),
  );
}

/** What `cells`, a row of a page, takes of the page's bytes as the pump counts them: a member a sparse row lacks as null. */
export function packageRowBytes(cells: readonly unknown[]): number {
  return encodedRowBytes(cells.map((cell) => cell ?? null));
}
