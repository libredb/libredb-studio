/**
 * DuckDB's typed literal for the SQL INSERT export (`duckdbLiteral`, which the manifest names at
 * `sqlWriting.export.typedLiteral` and the record's function table serves): an INTERVAL cell, which DuckDB refuses as
 * the JSON the generic writer would write. Studio calls it on its server only, handed a cell, its column's declared type
 * or null, and Studio's generic writer, and asks it first for each element inside a LIST, MAP or STRUCT too, which the
 * manifest's composite literal forms write; an answer of null leaves the value to those forms or the generic writer.
 * Ported from the INTERVAL arm of Studio's legacy writer (`duckdbLiteral` in
 * src/lib/db/providers/sql/duckdb/typed-literals.ts at 1689df5c3), its containers now the manifest's forms.
 */
import type { TypedLiteralFunction } from "@libredb/provider-sdk/calls";

function isByte(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255;
}

/** Whether `value` is binary: a `Uint8Array`, or the JSON a `Buffer` serializes to. */
function isBytes(value: unknown): boolean {
  if (value instanceof Uint8Array) return true;
  if (value === null || typeof value !== "object") return false;
  const candidate = value as { type?: unknown; data?: unknown };
  return candidate.type === "Buffer" && Array.isArray(candidate.data) && candidate.data.every(isByte);
}

/** A plain object: what JSON makes of a record, and not an array or a byte container. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !isBytes(value);
}

const NUMERIC_TEXT = /^-?\d+(\.\d+)?$/;

/** A number, or the text of one (how a JSON result keeps a wide integer's digits), written bare. */
function bareNumber(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" && NUMERIC_TEXT.test(value) ? value : undefined;
}

/** A declared type's name before its argument list, as DuckDB spells it: `INTERVAL`, `DECIMAL(9, 2)`. */
function typeName(declared: string): string {
  const text = declared.trim();
  const at = text.indexOf("(");
  return at > 0 && text.endsWith(")") && /^[A-Za-z0-9_ ]+$/.test(text.slice(0, at)) ? text.slice(0, at).trim() : text;
}

/** `@duckdb/node-api`'s JSON form of an INTERVAL, `{months, days, micros}`, as interval text. */
function duckdbIntervalText(value: Record<string, unknown>): string | undefined {
  const { months, days, micros } = value;
  if (Object.keys(value).length !== 3 || !Number.isInteger(months) || !Number.isInteger(days)) return undefined;
  const microseconds = bareNumber(micros);
  if (microseconds === undefined || microseconds.includes(".")) return undefined;
  return `${months} months ${days} days ${microseconds} microseconds`;
}

/**
 * DuckDB's typed literal: an object in an INTERVAL column as `INTERVAL '<months> months <days> days <micros>
 * microseconds'`, and an object there that is not those three parts as a skipped row; null for every other value.
 *
 * `@duckdb/node-api` answers an INTERVAL as `{months, days, micros}`. Measured on DuckDB 1.5.5, that INTERVAL written
 * as JSON is `Conversion Error`, while `INTERVAL '14 months 3 days 14706000001 microseconds'` replays.
 */
export const duckdbLiteral: TypedLiteralFunction = (value, declared) => {
  if (declared === null || !isRecord(value) || typeName(declared).toUpperCase() !== "INTERVAL") return null;
  const interval = duckdbIntervalText(value);
  if (interval === undefined) return { unwritable: "an INTERVAL that is not months, days and microseconds" };
  return `INTERVAL '${interval}'`;
};
