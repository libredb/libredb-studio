/**
 * The census helpers the tests of what the browser reads of an engine share: its client facts
 * (tests/unit/db/client-engine-facts.test.ts) and the client catalog `GET /api/engines` serves
 * (tests/api/engines.test.ts), each over a planted language whose texts carry a generated marker.
 */

/** A marker generated at run time by `randomUUID`. */
export const MARKER = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

/** Every string leaf of `value`. */
export function stringsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap((inner) => stringsOf(inner));
}
