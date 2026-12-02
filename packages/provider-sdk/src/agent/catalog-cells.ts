/**
 * The cell readers a catalog read's rows are read back with, each tolerating what a driver answers for a column: a
 * number or a boolean where text was meant, a numeric column as text. Pure and engine-neutral.
 */

/** A row value as text. Engine drivers return numbers and booleans for some columns. */
export function text(value: unknown): string {
  return typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);
}

/** A boolean as drivers answer one: `true`, `"t"`, `"true"` or `1`. */
export function truthy(value: unknown): boolean {
  return value === true || value === "t" || value === "true" || value === 1;
}

/** `<schema>.<table>`, each read as text. */
export const qualified = (schema: unknown, table: unknown): string => `${text(schema)}.${text(table)}`;

/**
 * A number an engine reported, or `null` when it reported nothing readable. Drivers disagree about the JavaScript type
 * of a numeric column, some answering text, so the text form is accepted, and anything that does not read as a finite
 * number becomes absence rather than a `NaN` that would later print as a row count.
 */
export function numeric(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
