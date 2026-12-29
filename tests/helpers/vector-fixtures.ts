/**
 * The console's reading of a plain JSON value, for the shared vector layer's tests over crafted cells: every number a
 * tagged literal and every object on no prototype. The readers of a capture directory moved with the last engine's
 * vector fixtures into its provider package (libredb-studio-plugins/providers/milvus/tests/unit/vector-fixture-cells.test.ts).
 */
import type { TaggedJson } from "@libredb/provider-sdk/console";
import { taggedNumber } from "@libredb/provider-sdk/console";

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
