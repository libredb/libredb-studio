/**
 * Readers of one capture directory of vector fixtures (vector-family spec 7.3): the expected `VectorFieldInfo[]` per
 * seeded collection and the expected cells in Studio's cell form, as tests/live/vector-evidence.ts writes them from
 * a seed's manifest. Each reader takes the capture directory; an engine's own helper names its directory and the
 * bounds its provider declares, and an engine's own tests read its captures. A missing or malformed file fails the
 * suite that reads it; nothing here falls back.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TaggedJson } from "@/lib/db/console/tagged-json";
import { taggedNumber } from "@/lib/db/console/tagged-json";
import type { VectorTarget } from "@/lib/db/vector/dense";
import type { ExpectedCells, ExpectedVectorField } from "../live/vector-evidence-derive";

function readJson<T>(directory: string, file: string): T {
  return JSON.parse(readFileSync(join(directory, file), "utf8")) as T;
}

/** Every seeded collection's expected vector fields, keyed by the collection name the capture writes. */
function expectedFields(directory: string): Readonly<Record<string, readonly ExpectedVectorField[]>> {
  const file = readJson<{ fields?: Record<string, ExpectedVectorField[]> }>(directory, "expected-fields.json");
  if (file.fields === undefined || Object.keys(file.fields).length === 0) {
    throw new Error(`${join(directory, "expected-fields.json")} holds no fields`);
  }
  return file.fields;
}

/** Every expected field of a capture directory, with the collection it belongs to. */
export function allFields(
  directory: string,
): readonly { readonly collection: string; readonly field: ExpectedVectorField }[] {
  return Object.entries(expectedFields(directory)).flatMap(([collection, fields]) =>
    fields.map((field) => ({ collection, field })),
  );
}

export function expectedCells(directory: string): ExpectedCells {
  const file = readJson<ExpectedCells>(directory, "expected-cells.json");
  if (!Array.isArray(file.cells) || file.cells.length === 0) {
    throw new Error(`${join(directory, "expected-cells.json")} holds no cells`);
  }
  return file;
}

/** The target a cell of `collection`'s `field` is checked against: the field's expected facts. */
export function targetOf(directory: string, collection: string, field: string): VectorTarget {
  const found = expectedFields(directory)[collection]?.find((entry) => entry.name === field);
  if (found === undefined) throw new Error(`${directory}: ${collection} has no expected field ${field}`);
  return { name: found.name, kind: found.kind, dtype: found.dtype, dimension: found.dimension };
}

/**
 * A plain JSON value as the console reads it: every number a tagged literal, every object on no prototype. A number
 * is written as JavaScript writes it, which a JSON number literal also reads, so `3.4e+38` stays a float literal.
 */
export function tagged(value: unknown): TaggedJson {
  if (typeof value === "number") return taggedNumber(String(value));
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return Object.freeze(value.map(tagged));
  const object: Record<string, TaggedJson> = Object.create(null);
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) object[key] = tagged(entry);
  return Object.freeze(object);
}
