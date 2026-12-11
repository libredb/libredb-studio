/**
 * Generate Test Data's request for a MongoDB collection: the function the manifest names at
 * `editor.dialect.requestFunctions.insert`, which Studio calls on its server with the collection's path, its columns as
 * the session sampled them, the scope (the row count, the unique columns, the read-only mode) and Studio's value writer.
 * It writes the whole request Studio shows and runs as written: an `insertMany` addressed as the tree click is, its
 * documents written as Extended JSON, which the command reader takes (`extended-json.ts`).
 *
 * Ported from the document arm of Studio's test data dialog and its MongoDB writing row at 1.3.0
 * (`inferDocumentFakerType`, `documentFieldValue` and `setNestedValue` in src/components/TestDataGenerator.tsx, and
 * `insertDocuments` in src/lib/db/providers/document/mongodb/sql-writing.ts), its choices kept:
 * - a field whose dotted children are columns too is a parent and is not written: its children are, nested by path;
 * - `_id` is left to the server, the one field it fills in; every other field is written, an `owner_id` or an `id`
 *   among them;
 * - the type the session inferred decides the value's JSON type: an object `{}`, an array `[]`, null, a random boolean,
 *   a date as `$date`, an ObjectId as `$oid`, a UUID as `$uuid`, a 64-bit integer as `$numberLong`, a Decimal128 as
 *   `$numberDecimal` and any other number as a JSON number; a field seen with several types, `mixed(a|b)`, as its first
 *   member that is a value;
 * - every other value is the text Studio's value writer picks for the field's LAST segment and its type (#1468), so
 *   `address.city` is a city rather than a street address because an ancestor is called `address`. A numeric field
 *   keeps that text where it is a number, and otherwise asks again under an empty name, which no name rule reads, for an
 *   integer or a decimal.
 * The writer keeps a unique field distinct, by its whole path. The read-only mode is not read: the request is written
 * as 1.3.0 wrote it, and whether it may run is decided when it runs.
 */
import type { DialectRequestColumn, TestDataRequestFunction, TestDataValueWriter } from "@libredb/provider-sdk/calls";
import { jsonCommandAddress, requestText } from "./generators";

/** A text the writer answered that is a JSON number as written: an optional minus, digits, an optional fraction. */
const NUMBER_TEXT = /^-?\d+(\.\d+)?$/;

/**
 * The type a field is written as, lowercased. The session reports a field seen with several types as `mixed(a|b)`; the
 * first that is a value wins, and one seen only as null or absent is null.
 */
function fieldType(declared: string): string {
  const type = declared.toLowerCase();
  const mixed = /^mixed\((.*)\)$/.exec(type);
  if (mixed === null) return type;
  return mixed[1]?.split("|").find((member) => member !== "null" && member !== "undefined") ?? "null";
}

/** Random hex from `crypto.getRandomValues`, so an identifier is never drawn from `Math.random`. */
function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A version 4 UUID from `crypto.getRandomValues`. */
function randomUuidV4(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A moment within the past year, as the ISO text a `$date` holds. */
function recentDate(): string {
  return new Date(Date.now() - Math.random() * 365 * 86_400_000).toISOString();
}

/** One field's value in row `row`, in the JSON type its inferred type names (see the module's docblock). */
function fieldValue(column: DialectRequestColumn, row: number, value: TestDataValueWriter): unknown {
  const type = fieldType(column.type);
  const leaf = column.name.slice(column.name.lastIndexOf(".") + 1);
  switch (type) {
    case "object":
      return {};
    case "array":
      return [];
    case "null":
    case "undefined":
      return null;
    case "boolean":
      return Math.random() > 0.5;
    case "date":
      return { $date: recentDate() };
    case "objectid":
      return { $oid: randomHex(12) };
    case "uuid":
      return { $uuid: randomUuidV4() };
    case "number":
    case "int":
    case "long":
    case "double":
    case "decimal": {
      const picked = value(column.name, leaf, type, row);
      const text = NUMBER_TEXT.test(picked)
        ? picked
        : value(column.name, "", type === "double" || type === "decimal" ? "decimal" : "int", row);
      if (!NUMBER_TEXT.test(text)) {
        throw new TypeError(`Studio's value writer answered no number for the ${type} field ${column.name}.`);
      }
      if (type === "long") return { $numberLong: String(Math.trunc(Number(text))) };
      if (type === "decimal") return { $numberDecimal: text };
      return Number(text);
    }
    default:
      return value(column.name, leaf, type, row);
  }
}

/** Writes `field` at the dotted `path` of `document`, each ancestor an object of its own, `__proto__` a field like any other. */
function setNested(document: Record<string, unknown>, path: string, field: unknown): void {
  const parts = path.split(".");
  let current = document;
  for (const part of parts.slice(0, -1)) {
    const next = Object.hasOwn(current, part) ? current[part] : undefined;
    if (typeof next !== "object" || next === null) {
      const created = Object.create(null) as Record<string, unknown>;
      current[part] = created;
      current = created;
    } else {
      current = next as Record<string, unknown>;
    }
  }
  current[parts[parts.length - 1] as string] = field;
}

/** Generate Test Data: an `insertMany` of `scope.rows` documents, addressed as the tree click is. */
export const mongodbInsert: TestDataRequestFunction = (path, columns, scope, value) => {
  const address = jsonCommandAddress(path);
  const written = columns.filter(
    (column) =>
      column.name !== "_id" &&
      !columns.some((other) => other.name !== column.name && other.name.startsWith(`${column.name}.`)),
  );
  const documents = Array.from({ length: scope.rows }, (_, row) => {
    const document = Object.create(null) as Record<string, unknown>;
    for (const column of written) setNested(document, column.name, fieldValue(column, row, value));
    return document;
  });
  return requestText({ ...address, operation: "insertMany", documents });
};
