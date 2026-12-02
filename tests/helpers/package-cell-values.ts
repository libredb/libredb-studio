/**
 * The values of a provider package's result cells of every kind outside plain JSON, as data: the live row a package
 * answers (`taggedRow`, under `TAGGED_COLUMNS`), the row a legacy provider returns for the same data (`legacyRow`: a
 * `Buffer`, the digits, the `Date`, the numbers), and the text the query route answers for a page of `taggedRow`
 * (`PACKAGE_BODY_ROWS_TEXT`), which the route's own case holds against the real body. The module imports no module of
 * Studio, so the VS Code extension's webview leg reads the same values as the repository's tests without loading a
 * server module; ./package-cells adds the body builder.
 *
 * The bytes are the fixed four `de ad be ef`, so a case can assert the hex text every reader writes; the object whose
 * keys are exactly `$` and `v` is a value a database may hold, never a tag. The module imports nothing of Bun.
 */
import type { Column } from "@libredb/provider-sdk/calls";

/** The four bytes of every blob cell, written `\xdeadbeef` by each reader of a legacy blob. */
export const CELL_BYTES_HEX = "\\xdeadbeef";

/** The instant of every instant cell, and the text `toISOString` writes for it. */
export const CELL_INSTANT_TEXT = "2026-11-30T12:00:00.000Z";

/** The 64-bit integer of every 64-bit cell, past 2^53, as its digits. */
export const CELL_BIG_DIGITS = "9223372036854775807";

/** The columns of `taggedRow`, in its order. */
export const TAGGED_COLUMNS: readonly Column[] = Object.freeze(
  ["blob", "nan", "inf", "ninf", "big", "at", "doc", "nested"].map((name) => Object.freeze({ name })),
);

/** The JSON text of a blob cell's four bytes, as `Buffer`'s JSON writes them. */
const BLOB_TEXT = '{"type":"Buffer","data":[222,173,190,239]}';

/**
 * The text the query route answers as `rows` for a page of `taggedRow`, the text a legacy provider's rows of the same
 * data are answered as: a blob as the `Buffer`'s JSON, a non-finite number as its word, a 64-bit integer as its digits,
 * an instant as its ISO text, and an object whose keys are exactly `$` and `v` as itself, never read as bytes and never
 * wrapped.
 */
export const PACKAGE_BODY_ROWS_TEXT = `[{"blob":${BLOB_TEXT},"nan":"NaN","inf":"Infinity","ninf":"-Infinity","big":"${CELL_BIG_DIGITS}","at":"${CELL_INSTANT_TEXT}","doc":{"$":"bytes","v":"3q2+7w=="},"nested":{"a":${BLOB_TEXT},"b":["NaN","7"],"c":"${CELL_INSTANT_TEXT}"}}]`;

/** The four bytes, a fresh array per call, so no reader can write into another case's cell. */
function cellBytes(): Uint8Array {
  return Uint8Array.of(0xde, 0xad, 0xbe, 0xef);
}

/**
 * One row a provider package answers under `TAGGED_COLUMNS`, every cell a value of the value codec's domain outside
 * plain JSON: bytes, NaN, both infinities, a `bigint` past 2^53, a `Date`, an object whose keys are exactly `$` and
 * `v`, and an object nesting bytes, NaN, a `bigint` and a `Date`.
 */
export function taggedRow(): unknown[] {
  return [
    cellBytes(),
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    BigInt(CELL_BIG_DIGITS),
    new Date(CELL_INSTANT_TEXT),
    { $: "bytes", v: "3q2+7w==" },
    { a: cellBytes(), b: [Number.NaN, BigInt(7)], c: new Date(CELL_INSTANT_TEXT) },
  ];
}

/** The row a legacy provider returns for `taggedRow`'s data: a `Buffer`, the numbers, the digits, the `Date`. */
export function legacyRow(): Record<string, unknown> {
  return {
    blob: Buffer.from(cellBytes()),
    nan: Number.NaN,
    inf: Number.POSITIVE_INFINITY,
    ninf: Number.NEGATIVE_INFINITY,
    big: CELL_BIG_DIGITS,
    at: new Date(CELL_INSTANT_TEXT),
    doc: { $: "bytes", v: "3q2+7w==" },
    nested: { a: Buffer.from(cellBytes()), b: [Number.NaN, "7"], c: new Date(CELL_INSTANT_TEXT) },
  };
}
