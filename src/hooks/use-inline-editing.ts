"use client";

import { useCallback, useMemo, useState } from "react";
import type { DatabaseConnection, QueryResult, QueryTab, ResultSource } from "@/lib/types";
import type { CellChange } from "@/components/ResultsGrid";
import { useToast } from "@/hooks/use-toast";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { resolveUpdateTarget, selectsPlainColumn } from "@/lib/sql/update-target";
import { appFetch } from "@/lib/config/base-path";
import { buildConnectionPayload, connectionReadKey } from "@/hooks/use-connection-payload";
import { asBytes } from "@/lib/export/binary";
import { sqlWritingOf, sqlWrittenOnServer } from "@/lib/db/sql-writing";
import type { SqlWritingAnswerOf } from "@/lib/db/types";
import { httpSqlWriter } from "@/hooks/server-request";
import type { SqlWritingSpec } from "@/lib/db/sql-writing/types";
import { firstWord, unwrappedType } from "@/lib/db/sql-writing/shared";
import { generatedFieldNames } from "@/components/results-grid/utils";
import { declaredFieldNames, servedEngine } from "@/lib/catalog/client-catalog";
import { otherConnectionRefusal, reachSource, sameSource } from "@/lib/results/result-source";
import { keyColumnOf, sameEditedRow, sameKeyedRow } from "@/lib/results/same-row";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { sqlTextOf } from "@/lib/db/sql-grammar";

interface UseInlineEditingParams {
  activeConnection: DatabaseConnection | null;
  currentTab: QueryTab;
  /**
   * Whether a transaction is open on this connection.
   *
   * The UPDATEs already follow it: `executeQuery` sends them to `/api/db/transaction`,
   * which holds the one reserved connection the transaction lives on. The key check has to
   * follow it too, or it asks a different pooled connection and cannot see anything the
   * transaction has not committed. Measured: a row INSERTed inside an open transaction is
   * on screen, invisible to the check, and the apply refuses for ever with "no longer in
   * the table" - a sentence that is false, about rows the user is looking at.
   */
  transactionActive?: boolean;
  /**
   * A server-level connection's active database (#1530), which `executeQuery` runs in where it is told no other. The
   * edited rows may have been read in another one, which `currentTab.resultSource` names.
   */
  activeCatalog?: string;
  /**
   * `useQueryExecution`'s `executeQuery`. `handleApplyChanges` awaits it between
   * rows and passes its execution options, so the signature carries both.
   *
   * It resolves to whether the statement landed. Only an explicit `false` is read as
   * a failure here: an implementation that reports nothing keeps the behaviour it had
   * before the outcome existed, so a caller passing a void-returning function is not
   * silently told every row failed.
   */
  executeQuery: (
    sql: string,
    tabId?: string,
    isExplain?: boolean,
    options?: { skipSafety?: boolean; params?: unknown[]; catalog?: string | null },
  ) => void | Promise<boolean | void>;
}

/** One cell edit, with what the row it was made on was read with: what it may be written to, whatever is open later. */
interface PendingEdit {
  readonly change: CellChange;
  readonly statement: string;
  readonly source: ResultSource | undefined;
}

/** What ends an edit whose rows no run can bring back. */
const DISCARD_AND_RUN_AGAIN = "Discard the edits and run the query again.";

/** The statement a tab's rows were read by: `resultQuery` stands beside every result, and no result means no rows. */
const statementOf = (tab: QueryTab) => tab.resultQuery ?? tab.query;

/** `1 row` / `2 rows`, because a count the user reads should read like one. */
const rows = (count: number) => `${count} row${count === 1 ? "" : "s"}`;

/** The same, for the statements a run is made of. */
const updates = (count: number) => `${count} UPDATE statement${count === 1 ? "" : "s"}`;

/**
 * What the ENGINE said this key column is, in the one distinction that decides whether a
 * value read out of it can be sent back as the row that holds it.
 *
 * - `date-time`: a column declared as a date or a timestamp.
 * - `float64`: a column declared as a 64-bit IEEE float, the one width a JavaScript number
 *   is. A value read out of such a column IS the value the row holds, exactly.
 * - `decimal`: a column declared as an EXACT DECIMAL - a `NUMBER`, `decimal`, `numeric` or
 *   `money` column, as the engine's writing row lists them - which holds more digits than a double carries. A
 *   number read out of one is a ROUNDING of the value the row holds, not that value.
 * - `declared`: a column declared as something else. Its values are what they look like.
 * - `undeclared`: the result carried no type for this column at all.
 */
type KeyColumnKind = "date-time" | "float64" | "decimal" | "declared" | "undeclared";

/**
 * Reads one declared type down to its first word, and that word down to a kind.
 *
 * The ENGINE is read alongside the word, because one word is two widths across engines:
 * `REAL` is 64 bits on one shipped engine and 32 on another, and the same declaration therefore
 * settles the question on one and settles nothing on the other. The engine's SQL writing,
 * the row its catalog entry composes, answers which words mean what (`inlineEdit`), with the
 * measurements behind each.
 */
function keyColumnKind(declaredType: string | undefined, writing: SqlWritingSpec): KeyColumnKind {
  if (declaredType === undefined) return "undeclared";
  const { instantTypeNames, float64TypeNames, exactDecimalTypeNames } = writing.inlineEdit;
  const name = unwrappedType(declaredType, writing.export.typeVocabulary.numericWrapper);
  const first = firstWord(name);
  if (instantTypeNames.has(first)) return "date-time";
  if (float64TypeNames === "all" || float64TypeNames.has(first)) return "float64";
  if (exactDecimalTypeNames.has(first)) {
    // `float64` and not `declared`: the kind means "the declaration settles it", and a
    // declared width a double carries settles it as surely as the word `double` does. Left
    // as `declared` the value would fall to the 32-bit-float length rule below and a
    // `Decimal(9, 2)` would be refused for maybe being a float it is declared not to be.
    return declaredPrecision(name) <= DOUBLE_EXACT_DIGITS ? "float64" : "decimal";
  }
  return "declared";
}

/**
 * The one refused kind whose reason is not that the value is mangled on the way out.
 *
 * Every other kind here — binary data, a date, a document — is measurably a different value
 * by the time `String()` has had it. A fractional number is not: its decimal is exact, and
 * what is missing is any statement of the WIDTH the engine will read it back at. Saying it
 * "does not reach the table as the row holds it" was false about it - measured on one
 * shipped engine, 0.30000000000000004 in a `double precision` column reaches the table
 * exactly, and `WHERE f_id = 0.30000000000000004` found the row — so it gets its own reason.
 */
const FRACTIONAL = "a fractional number";

/**
 * The fractional key that was mangled on the way out after all.
 *
 * `FRACTIONAL` is about a WIDTH nothing states: the decimal is the row's own and what is
 * missing is any statement of how the engine will read it back. This one is the opposite
 * fact — the column says exactly what it is, an exact decimal, and says at the same time
 * that the number in front of the user is a rounding of digits it can hold and a double
 * cannot. Two different reasons, so two different sentences: see `EXACT_DECIMAL_TYPE_NAMES` in
 * `@/lib/db/sql-writing/shared` for what each engine hands over.
 */
const ROUNDED_DECIMAL = "a fractional number the driver rounded to fit";

/**
 * The most significant decimal digits a 64-bit IEEE double carries exactly — fifteen.
 *
 * Beyond it two decimals that differ can land on one double, and a key that lands on
 * another row's double addresses that row.
 */
const DOUBLE_EXACT_DIGITS = 15;

/**
 * The PRECISION an exact-decimal declaration names, or `Infinity` when it names none.
 *
 * `decimal` alone is the dangerous case and the one `ROUNDED_DECIMAL` was written for: an
 * exact decimal may carry 38 digits and say so nowhere the driver passes on, so nothing in front
 * of the editor tells a decimal that is its own row's from one the driver rounded.
 *
 * A declaration that NAMES its precision answers that question outright, and one shipped engine
 * declares it. MEASURED 2026-09-19 on that engine, two rows one unit apart in the
 * last place, read back over JSON as `JSON.parse` leaves them:
 *
 *  - `Decimal(15, 6)`: 123456789.012345 and ...346 stay two doubles, `WHERE k = ...345` matched
 *    ONE row, its own, and the grouped guard saw two groups of one.
 *  - `Decimal(18, 6)`: 123456789012.345678 and ...679 both become 123456789012.34567, and that
 *    value matched BOTH rows. Refusing it is right.
 *  - `Decimal(38, 10)`: the same, at 26 digits.
 *
 * So the width the column declares settles it, and fifteen or fewer cannot round. Scale is not
 * read: it moves the point, not the number of digits. A precision this cannot parse reads as
 * `Infinity` and stays refused, which is the closed side.
 */
function declaredPrecision(name: string): number {
  const parameters = /\(\s*(\d+)\s*(?:,\s*\d+\s*)?\)\s*$/.exec(name);
  return parameters === null ? Number.POSITIVE_INFINITY : Number(parameters[1]);
}

/**
 * The most significant decimal digits any 32-bit IEEE float needs to round-trip — nine.
 *
 * So a decimal spelling LONGER than this cannot be the printed form of a 32-bit float, and
 * the value in front of us can only have come from a 64-bit one. That is the whole of the
 * inference below, and it is a bound rather than a guess: `String()` of a JavaScript number
 * is the SHORTEST decimal that parses back to it, and every 32-bit float has a shortest
 * form of nine digits or fewer.
 */
const FLOAT32_MAX_DIGITS = 9;

/** How many significant digits `String(value)` spends — `0.1` one, `100.5` four. */
function significantDigits(value: number): number {
  const mantissa = Math.abs(value).toString().split("e")[0];
  return mantissa.replace(".", "").replace(/^0+/, "").length;
}

/**
 * Why a fractional number cannot be sent back as the row that holds it — or `null` when it
 * can.
 *
 * The decimal `String()` writes always parses back to the same double — that is what
 * "shortest round-trip" means — so the only question is at what precision the ENGINE reads
 * it. Where it reads at 64 bits the answer is the same number and the row is found; where
 * the column is narrower, the number we hold is a rendering of a value the engine will not
 * agree with, and asking about it matches nothing.
 *
 * MEASURED 2026-09-18, and both halves are needed:
 *  - The declaration settles it where there is one. The 64-bit float columns of two shipped
 *    engines (`double precision`, `DOUBLE`) matched every fractional key put to them, 1.5 and
 *    0.30000000000000004 alike.
 *  - Where there is none, the LENGTH of the decimal still settles half of it. One engine's
 *    binary protocol hands a `FLOAT` over as the 17-digit 0.10000000149011612, and sending
 *    that back matched; its text protocol hands the same column over as 0.1, and sending
 *    THAT back matched nothing. Nine digits or fewer is a spelling a 32-bit column can
 *    produce, so it is refused; more than nine is one no 32-bit column can produce.
 *
 * Fail closed, in other words: allowed only where the value is provably the one the row
 * holds. A `numeric`/`DECIMAL` over either measured driver never reaches here at all - both hand
 * those back as STRINGS, exactly so nothing rounds them - and a driver that hands one back
 * as a NUMBER, which two shipped drivers do, is the first case below.
 */
function describeFraction(value: number, column: KeyColumnKind): string | null {
  // An exact decimal is settled by the DECLARATION and by nothing else. The digits printed
  // here are the driver's rounding of the row's, and one row's rounding is another row's
  // key: one shipped driver handed .10000000000000000001 over as the one-digit 0.1 and
  // 1234567890123456.7891 over as the seventeen-digit 1234567890123456.8, and wrote to the
  // neighbour both times. No length rule separates those two from a decimal that is its
  // own, which is why this asks the column and not the number.
  if (column === "decimal") return ROUNDED_DECIMAL;
  return column === "float64" || significantDigits(value) > FLOAT32_MAX_DIGITS ? null : FRACTIONAL;
}

/**
 * Whether a string is EXACTLY what a `Date` turns into on its way through JSON.
 *
 * `JSON.stringify` calls `Date.prototype.toJSON`, which is `toISOString`, which always
 * writes four-to-six year digits, always three fractional digits and always a literal `Z`
 * — so `2026-01-01T07:00:00.123Z` is that and `2024-01-15T10:30:00Z` (no fraction) is not,
 * nor is `2024-01-15`, nor `2024-01-15 10:30:00`. The re-serialisation is what makes it
 * exact rather than approximate: a string in the right shape that no `Date` would ever
 * produce, `2026-02-30T00:00:00.000Z`, comes back as `2026-03-02T...` and is let through.
 *
 * This is the LAST resort and not the rule. It runs only where the result declared no type
 * for the key column at all, because a shape is evidence about a value and a declaration is
 * a fact about the column: a `text` column really holding `2026-01-01T07:00:00.123Z` is
 * settled by its declaration and never reaches this.
 */
function isSerializedDate(value: string): boolean {
  if (!/^[+-]?\d{4,6}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString() === value;
}

/**
 * Why this key value cannot be sent back to the engine as the row that holds it — or
 * `null` when it can.
 *
 * Everything downstream of here spells a key ONE way: `typeof key === "number" ? key :
 * String(key)`. That is faithful for text, for a bigint's digits, for `true`/`false` and
 * for an integer a double can hold exactly, and for nothing else.
 *
 * MEASURED, and the reason this exists. A binary column on two shipped engines (a `bytea`, a
 * `BINARY(16)`) reaches the grid as a Buffer over the library path and as
 * `{"type":"Buffer","data":[…]}` over the HTTP one, since the response is JSON.
 * `String()` turns the first into its bytes read as text and the second into
 * "[object Object]", and the check below then asked the engine about that:
 * one engine refused the parameter as an invalid byte sequence, the other accepted it and
 * matched nothing - so the apply answered "some of the rows you
 * edited are no longer in the table. Run the query again" about a row that `SELECT
 * count(*)` put at one. The advice is a loop: the same query produces the same Buffer and
 * the same refusal for ever. A `timestamptz` is the same defect with a different value:
 * `pg` hands back a Date, which has no microseconds to hand back, and `String(date)` has
 * no fractional seconds at all.
 *
 * So the question is asked HERE, before the engine is asked anything, and the sentence
 * the user gets is about the value in front of them rather than about rows that never
 * moved.
 *
 * An allowlist and not a list of bad shapes: a driver may hand back anything, and a kind
 * nobody anticipated has to fail closed. The kinds are named individually anyway, because
 * "binary data" tells the reader which column to stop keying on and "a value" does not.
 *
 * AND THE VALUE IS NOT THE ONLY WITNESS. A `Date` is only ever a `Date` where this hook
 * runs in-process; the browser reads its rows from `/api/db/query`, which is JSON, and
 * `JSON.stringify(date)` is a STRING. MEASURED 2026-09-18 against two shipped engines
 * through this hook, with the rows put through `JSON.parse(JSON.stringify())`
 * exactly as the route delivers them: a `timestamp`, a `timestamptz` and a `DATETIME(6)`
 * key all arrive as `"2026-01-01T10:00:00.123Z"` - the microseconds gone, and a `Z` on a
 * value the first engine stores with no zone at all - the string was waved through as its own
 * text, the engine WAS asked, it matched nothing, and the user was told "some of the rows
 * you edited are no longer in the table. Run the query again" while `SELECT count(*)`
 * answered 2. So the check reads the column's DECLARED type, which those same results
 * carry beside the rows (`QueryResult.columnTypes`) and which says `timestamp without time
 * zone` / `timestamp with time zone` / `datetime` no matter what shape the value took to
 * get here.
 */
function describeUncarriableKey(value: unknown, column: KeyColumnKind): string | null {
  // `String()` is these values themselves, and a safe integer goes to the driver as the
  // number it is — unless the engine declared the column an instant, in which case what
  // the driver handed over is a rendering of one and not the value the table holds.
  if (typeof value === "string") {
    if (column === "date-time") return "a date and time";
    // No declaration to go on. The shape a `Date` takes through JSON is the one thing left
    // to read, and it is asked exactly, so a text column holding `2024-01-15T10:30:00Z` —
    // or a date, or a timestamp anybody typed — is untouched by it.
    return column === "undeclared" && isSerializedDate(value) ? "a date and time" : null;
  }
  if (typeof value === "bigint" || typeof value === "boolean") return column === "date-time" ? "a date and time" : null;
  if (typeof value === "number") {
    if (column === "date-time") return "a date and time";
    if (Number.isSafeInteger(value)) return null;
    if (!Number.isFinite(value)) return "not a number";
    if (!Number.isInteger(value)) return describeFraction(value, column);
    // Whole, and past the range a double spells every integer in. WHAT THE COLUMN IS
    // decides this one, not how big the number is, and the two halves were measured
    // 2026-09-18 on two shipped engines through this hook's own path:
    //
    //  - A column the result declares 64 bits wide is exactly as wide as the number in
    //    front of us, so 1e21 read out of a `double precision` / `DOUBLE` column IS the
    //    value the row holds, and `String()` of it is the shortest decimal that parses
    //    back to that same double. Both engines answered ONE row for 1e21 and for 1e300
    //    sent back as a bound parameter, and the UPDATE that followed changed that one
    //    row. Refusing it took away work the engine does perfectly — and said something
    //    untrue about the data while doing it: nothing is out of range about a double a
    //    `double precision` column holds exactly.
    //  - An INTEGER column is the opposite: one shipped driver rounds a BIGINT past 2^53, so
    //    9007199254740993 arrives as ...992 — the key of the NEIGHBOURING row, which the
    //    engine would answer about perfectly. Measured on `zz43_big(b_id bigint)` holding
    //    both keys: `WHERE b_id = 9007199254740992` matched one row, the neighbour's.
    //
    // Everything else stays refused, declared or not, because only the declaration says
    // the number was read at a width that holds it: a bigint's digits are past what a
    // double spells, and where no type came with the result there is nothing to read.
    return column === "float64" ? null : "a whole number past the range this editor carries exactly";
  }
  // Both shapes a binary cell arrives in, read by the same function the grid renders it
  // with, so the refusal names what the reader is looking at.
  if (asBytes(value) !== undefined) return "binary data";
  // Not `instanceof`: a Date built in another realm — which is every Date a host
  // application hands the embeddable shell — is still a Date to this.
  if (Object.prototype.toString.call(value) === "[object Date]") return "a date and time";
  return "a value with no text form the engine could match";
}

/** How many of `keys` are unusable in the same way, and which way that is. */
function uncarriableKeys(
  keys: readonly unknown[],
  numbers: boolean,
  column: KeyColumnKind,
): { readonly count: number; readonly what: string } | null {
  const described = keys
    .filter((key) => (typeof key === "number") === numbers)
    .map((key) => describeUncarriableKey(key, column))
    .filter((what): what is string => what !== null);
  const what = described[0];
  // Only the rows carrying the SAME kind are counted: a Buffer and a Date in one apply are
  // two facts, and "2 rows carry binary data" would be false about one of them.
  return what === undefined ? null : { count: described.filter((other) => other === what).length, what };
}

/** What the user is told about such a key: what it is, and what to put in the query instead. */
const uncarriableReason = (keyColumn: string, found: { readonly count: number; readonly what: string }) =>
  `This editor cannot address a row by ${keyColumn} here: in ${rows(found.count)} you edited it is ${found.what}, ` +
  (found.what === FRACTIONAL
    ? "and nothing here says the column holds it as a 64-bit float, so the engine may read that decimal back as a " +
      "different number"
    : found.what === ROUNDED_DECIMAL
      ? "and the column it came out of holds more digits than a 64-bit float carries, so this decimal may be a " +
        "rounding of the row's own — and a rounding matches another row as readily as yours"
      : "which does not reach the table as the row holds it") +
  ". Put a column that identifies a row as text or a whole number in the query and run it again, or edit the SQL " +
  "by hand";

/**
 * Whether the column this editor found actually addresses ONE row per value.
 *
 * The key is a GUESS: the first field called `id` or ending in `_id`. On a result that
 * carries a foreign key and not the table's own key — `SELECT category_id, product_name
 * FROM products` — the guess lands on `category_id`, and the `UPDATE ... WHERE
 * category_id = 5` that follows rewrites every product in that category. Measured on one
 * shipped engine against the sample data: editing one cell changed FIFTEEN rows, and the
 * apply reported one statement accepted, so nothing on screen said otherwise. Resolving
 * the right TABLE (#881) does not help here; this is the right table and the wrong rows.
 *
 * One grouped count over the DISTINCT keys about to be written answers it for the whole
 * apply: every group has to come back holding exactly one row, and there have to be as
 * many groups as there are distinct keys.
 *
 * Distinct is the first word that matters. Counting the keys per ROW lets the defect
 * straight back through: editing three rows that share `order_id` 87 sends `IN (87, 87,
 * 87)`, the engine counts the three rows behind that one value, three equals three, and
 * all three UPDATEs write to all three rows. Measured on the sample data — `order_items`
 * has a composite key and the guess takes `order_id` — and editing a whole order's lines
 * is the ordinary thing to do, so this needed no coincidence at all.
 *
 * GROUPED is the second, and a plain total would not have caught it: the engine decides
 * what counts as the same key, not JavaScript. Under a case-insensitive default collation
 * two rows keyed `abc` and `ABC` are two distinct keys here and one key there. Measured on
 * one shipped engine with such a collation: `IN ('abc', 'ABC')` counts two rows, two equals two,
 * and `WHERE k = 'abc'` then writes to BOTH. Grouped, the engine answers one group of two
 * and the apply refuses. The same argument covers trailing spaces on CHAR columns and
 * every other collation the engine applies and this side cannot see.
 *
 * A row that has gone missing is a different fact and gets a different sentence: fewer
 * rows than keys says nothing about whether the column tells them apart.
 *
 * And the rows ON SCREEN have to answer as many keys as there are of them. Two grid rows
 * that collapse to one key are not told apart by that column either, and this side cannot
 * always see it: one embedded driver hands back the text `'1'` and the integer `1` from the same
 * dynamically typed column, and another driver rounds a BIGINT past 2^53, so `9007199254740993`
 * arrives as `...992` - the same number as its neighbour. Measured on both. In each case
 * the engine was asked about ONE key, answered one group holding one row, and two UPDATEs
 * then went out carrying the raw values the grid still held: a row the user never edited
 * was overwritten and the apply reported success. So the dedup key carries the type as
 * well as the text, and the number of edited rows has to equal the number of distinct keys.
 *
 * Refusing is what a failed check does: this exists to stop a write nobody asked for.
 */
async function keyAddressesOneRow(
  connection: DatabaseConnection,
  /** The engine's SQL writing, the row its catalog entry composes, which spells the check's names and values. */
  writing: SqlWritingSpec,
  table: string,
  keyColumn: string,
  keys: readonly unknown[],
  inTransaction: boolean,
  /** What the result said this key column is — `undefined` where it said nothing. */
  declaredKeyType: string | undefined,
  /** The database the edited rows were read from, on a server-level connection (#1530). */
  catalog?: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  // The engine's SQL writing is in hand, the same row the check below is spelled by, so the
  // width a declared float means is read from the engine that declared it.
  const column = keyColumnKind(declaredKeyType, writing);
  // A key with no value cannot be addressed by `=` at all, and `String(null)` would send
  // the text "null" — which an integer column rejects, so the whole apply would fail on a
  // driver error rather than on the reason.
  if (keys.some((key) => key === null || key === undefined)) {
    return { ok: false, reason: `a row you edited has no ${keyColumn}, so it cannot be addressed` };
  }
  // A value whose TEXT is not its identity is refused BEFORE the dedup below, which reads
  // keys as text: two different `bytea` values are "[object Object]" to `String()` and the
  // dedup would collapse them, refusing with "2 rows on screen carry one value between
  // them" — false, because the grid renders each one's own hex and the reader can see two.
  const unspellable = uncarriableKeys(keys, false, column);
  if (unspellable !== null) return { ok: false, reason: uncarriableReason(keyColumn, unspellable) };

  // Safe to read as text: the caller has already refused any key this would throw on, and
  // every key still here is one whose text is itself.
  const distinct = [...new Map(keys.map((key) => [`${typeof key}:${String(key)}`, key])).values()];
  if (distinct.length !== keys.length) {
    return {
      ok: false,
      reason:
        `This editor cannot tell these rows apart by ${keyColumn}: ${rows(keys.length)} on screen carry ` +
        `${distinct.length === 1 ? "one value" : `only ${distinct.length} values`} between them. ` +
        `Put a key that identifies a row in the query and run it again`,
    };
  }

  // A number is the one kind whose text IS its identity even when the number itself is
  // not exact, so it is asked about AFTER the dedup: two BIGINTs the driver rounded to the
  // same double really do arrive identical and are shown identical, and "2 rows on screen
  // carry one value between them" is the truer sentence for that. What is left here is a
  // number that is alone in its inexactness, where nothing else would say anything.
  const inexact = uncarriableKeys(keys, true, column);
  if (inexact !== null) return { ok: false, reason: uncarriableReason(keyColumn, inexact) };

  const params: unknown[] = [];
  const placeholders = distinct.map((key) => {
    const placeholder = writing.placeholder?.(params.length + 1) ?? null;
    if (placeholder !== null) {
      params.push(typeof key === "number" ? key : String(key));
      return placeholder;
    }
    return typeof key === "number" ? String(key) : writing.escapeLiteral(String(key));
  });
  const key = writing.quoteIdentifier(keyColumn);
  // The count gets a name of its own, quoted so its case survives an engine that folds an
  // unquoted one (an engine may upper-case it), and is read back by that name below. The key
  // is `id` or ends in `_id` (`handleApplyChanges` picks no other), so it is never this name.
  const countName = "key_rows";
  const count = writing.quoteIdentifier(countName);
  const sql = `SELECT ${key}, COUNT(*) AS ${count} FROM ${table} WHERE ${key} IN (${placeholders.join(", ")}) GROUP BY ${key}`;

  let data: { rows?: Record<string, unknown>[]; error?: string };
  try {
    const res = await appFetch(inTransaction ? "/api/db/transaction" : "/api/db/query", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...buildConnectionPayload(connection),
        ...(catalog === undefined ? {} : { catalog }),
        ...(inTransaction && { action: "query" }),
        sql,
        // A limit the answer cannot reach: one group per distinct key, and the keys are the
        // rows a person edited by hand. Left to the default the answer would be cut at 500
        // and the missing groups would read as missing ROWS, which is a refusal with a false
        // reason attached.
        options: { limit: distinct.length + 1 },
        ...(params.length > 0 && { params }),
      }),
    });
    // A proxy answering HTML rather than JSON would throw here, and the catch below is
    // what turns that into a refusal instead of an unhandled rejection.
    data = await res.json();
    if (!res.ok) return { ok: false, reason: data.error ?? "the check could not be run" };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }

  // `/api/db/query` answers rows as objects, so the count is read by the name the statement
  // gave it. Not by position: a bare `COUNT(*)` is named by the engine, and one engine names it by
  // its position, `2`, which a JavaScript object lists BEFORE the key, so `{"2":1,"ID":2}`
  // read the key as the count. Another returns the count as a STRING, which is
  // why it goes through `Number`. A row without it is `NaN`, refused just below.
  const groups = data.rows ?? [];
  const counts = groups.map((row) => Number(Object.hasOwn(row, countName) ? row[countName] : undefined));
  if (counts.some((count) => !Number.isFinite(count))) {
    return { ok: false, reason: "the check returned no count" };
  }
  const matched = counts.reduce((total, count) => total + count, 0);
  if (groups.length === distinct.length && counts.every((count) => count === 1)) return { ok: true };

  // Two independent things can be wrong with the same answer, and a refusal that reports
  // one of them hides the other. MEASURED on one shipped engine: a grid read while `zz_dup_keys`
  // held k_id 1 twice and k_id 2 once, with the k_id 2 row deleted afterwards, comes back
  // as ONE group of two rows — so the totals read two-into-two, "the 2 rows you edited
  // would write to 2 rows" sounds like a rounding error, and the row that has gone is
  // never mentioned. Both facts are counted separately and both are said.
  const crowded = counts.filter((count) => count > 1).length;
  const unanswered = distinct.length - groups.length;

  // No key addresses more than one row, so the column may be perfectly unique and saying
  // it is not would be false. Fewer rows than keys can only mean rows have gone: a key the
  // engine folds into another (a case-insensitive collation) still answers for the rows
  // behind it, so its group would hold more than one and would not be here.
  if (crowded === 0 && matched < distinct.length) {
    return { ok: false, reason: "some of the rows you edited are no longer in the table. Run the query again" };
  }

  // What the engine LITERALLY answered, in both halves. The second one is deliberately not
  // read as "these rows are gone": an engine that reads two of the keys as one - a
  // case-insensitive default collation does - answers with fewer groups than it was asked about while every
  // row is still there, and "a row is missing" would be false about exactly that case.
  const short =
    unanswered > 0
      ? `, and the engine answered for only ${groups.length} of those ${distinct.length} keys — a row gone since ` +
        "you read it, or two keys this engine reads as one"
      : "";
  return {
    ok: false,
    reason:
      `${keyColumn} does not tell these rows apart in this table: the ${rows(distinct.length)} you edited ` +
      `would write to ${rows(matched)}${short}. Put the table's own key in the query and run it again`,
  };
}

/**
 * The type the engine declared for one column of this result, or `undefined`.
 *
 * `Object.hasOwn` and a `typeof` guard, the way `ResultsGridView` reads the same map: a column
 * name is arbitrary SQL output, `SELECT 1 AS constructor` is legal, and the map arrives
 * here through `JSON.parse`, so a plain property read would answer `Object.prototype`'s
 * own `constructor` — a function — for a column nothing declared.
 */
function declaredTypeOf(result: QueryResult, field: string): string | undefined {
  const types = result.columnTypes;
  if (types === undefined || !Object.hasOwn(types, field)) return undefined;
  const declared = types[field];
  return typeof declared === "string" ? declared : undefined;
}

export function useInlineEditing({
  activeConnection,
  currentTab,
  executeQuery,
  transactionActive = false,
  activeCatalog,
}: UseInlineEditingParams) {
  const [editingEnabled, setEditingEnabled] = useState(false);
  const [pendingEdits, setPendingEdits] = useState<PendingEdit[]>([]);
  const pendingChanges = useMemo(() => pendingEdits.map(({ change }) => change), [pendingEdits]);
  const { toast } = useToast();
  // The active connection's engine as the page's catalog serves it, whose SQL text the edited result's statement is read
  // under.
  const engineCatalog = useEngineCatalog();
  /** What rows read now are bound to, which an edit's rows have to be bound to as well. */
  const openConnection = useMemo(
    () =>
      activeConnection === null
        ? undefined
        : connectionReadKey(activeConnection, declaredFieldNames(engineCatalog, activeConnection.type)),
    [activeConnection, engineCatalog],
  );
  /** Why no row on screen can be edited, whatever is typed: they were read through another connection than the open one. */
  const rowsEditRefusal =
    openConnection === undefined || currentTab.result === null
      ? undefined
      : otherConnectionRefusal(currentTab.resultSource, openConnection);

  /** Whether two statements read the same one table, under the active connection's engine's SQL text. */
  const readSameTable = (a: string, b: string): boolean => {
    if (a === b) return true;
    if (!activeConnection) return false;
    const sqlText = sqlTextOf(servedEngine(engineCatalog, activeConnection.type));
    const [first, second] = [resolveUpdateTarget(a, sqlText), resolveUpdateTarget(b, sqlText)];
    return first.kind !== "refused" && second.kind !== "refused" && first.table === second.table;
  };

  /**
   * Records one edit, bound to its row and to what the tab's rows were read with. A change that names no row is about
   * the row the tab shows at its place now.
   */
  const handleCellChange = useStableCallback((made: CellChange) => {
    const row = made.row ?? currentTab.result?.rows[made.rowIndex];
    const change: CellChange = { ...made, row };
    const edit: PendingEdit = { change, statement: statementOf(currentTab), source: currentTab.resultSource };
    // The cell this one edits again, whatever value another writer gave it since. Another row or another table at the
    // same place is another cell, so an edit made there stays beside this one and is refused by name when the edits are
    // applied.
    const sameEditedCell = (other: PendingEdit) =>
      other.change.rowIndex === change.rowIndex &&
      other.change.columnId === change.columnId &&
      readSameTable(other.statement, edit.statement) &&
      sameSource(other.source, edit.source) &&
      (other.change.row === row ||
        (other.change.row !== undefined &&
          row !== undefined &&
          sameKeyedRow(other.change.row, row, currentTab.result?.fields ?? [])));
    const reverted = String(change.originalValue ?? "") === change.newValue;
    setPendingEdits((prev) => {
      const existing = prev.findIndex(sameEditedCell);
      if (existing < 0) return reverted ? prev : [...prev, edit];
      return reverted ? prev.filter((_, i) => i !== existing) : prev.map((other, i) => (i === existing ? edit : other));
    });
  });

  // One identity for the memoized BottomPanel (X5): the apply reads `currentTab`, which the
  // shell hands in anew on every keystroke, so a `useCallback` over it re-rendered the panel
  // once per keystroke. It is only ever called from a click, never during a render.
  const handleApplyChanges = useStableCallback(async () => {
    if (!activeConnection || openConnection === undefined || pendingChanges.length === 0) return;

    /**
     * Refuses the apply for `stale`, the edits whose rows are not the ones on screen. All edits are KEPT, the way every
     * other refusal in this hook keeps them: the check runs again on the next click, and Discard is how a user throws
     * work away on purpose.
     */
    const refuseStale = (stale: readonly PendingEdit[]) => {
      // Rows of another connection, or of no named database once one is active, are out of a new run's reach.
      const readable = stale.every(
        ({ source }) =>
          source?.connection === openConnection && (source.catalog !== undefined || activeCatalog === undefined),
      );
      const elsewhere = stale.find(({ source }) => source?.catalog !== undefined && source.catalog !== activeCatalog);
      const which =
        stale.length === pendingEdits.length
          ? "The rows these edits were made on are"
          : `${stale.length} of your ${pendingEdits.length} edits ${stale.length === 1 ? "was" : "were"} made on rows that are`;
      toast({
        title: "Cannot Apply Changes",
        description:
          `${which} no longer on screen as they were. ` +
          (readable
            ? "Run the statement they were made on again" +
              `${elsewhere === undefined ? "" : ` in ${elsewhere.source?.catalog}`}, or discard the edits.`
            : DISCARD_AND_RUN_AGAIN),
        variant: "destructive",
      });
    };

    // A pending change addresses its row BY POSITION, so it only means anything against
    // the rows it was made on, and those are gone after a run, a tab switch or a failed
    // apply, which keeps the changes (#882). Measured before any check: an edit typed into
    // the row whose key was 1 was written to the row whose key was 77, and reported as
    // applied. Comparing the edited CELL alone let the same write through wherever the
    // other row held an equal value there, so the columns that say which row it is are compared
    // with it, and beside them the connection and the database it was read from. Its table is
    // compared below, once this tab's is known.
    const shown = currentTab.result;
    const moved = pendingEdits.filter(({ change, source }) => {
      const row = shown?.rows[change.rowIndex];
      return (
        row === undefined ||
        change.row === undefined ||
        !sameEditedRow(change.row, row, change.columnId, shown?.fields ?? []) ||
        !sameSource(source, currentTab.resultSource)
      );
    });
    if (!currentTab.result || moved.length > 0) {
      refuseStale(moved);
      return;
    }

    // Everything below is sent to where these rows were read, not to what is open now.
    // The rows on screen are the edits' own, so running the query again would leave the edits behind.
    const reach = reachSource(
      currentTab.resultSource,
      { connection: openConnection, catalog: activeCatalog, transactionActive },
      DISCARD_AND_RUN_AGAIN,
    );
    if (reach.refused !== undefined) {
      toast({ title: "Cannot Apply Changes", description: reach.refused, variant: "destructive" });
      return;
    }

    // The grid opens no editor on a column the result named itself (`id (2)`, `(No column
    // name)`), since no table has that column; this keeps the SET clause below from ever
    // naming one, whatever hands the change in.
    const generated = generatedFieldNames(currentTab.result.fields);
    const generatedChange = pendingChanges.find((change) => generated.has(change.columnId));
    if (generatedChange) {
      toast({
        title: "Cannot Apply Changes",
        description: `"${generatedChange.columnId}" is a name the result gave, not a column of the table. Edit the SQL manually.`,
        variant: "destructive",
      });
      return;
    }

    // Detect primary key column
    const pkColumn = keyColumnOf(currentTab.result.fields);

    if (!pkColumn) {
      toast({
        title: "Cannot Apply Changes",
        description: "No primary key column detected (id or *_id). Edit the SQL manually.",
        variant: "destructive",
      });
      return;
    }

    // Group changes by row
    const changesByRow = new Map<number, CellChange[]>();
    for (const change of pendingChanges) {
      const existing = changesByRow.get(change.rowIndex) || [];
      existing.push(change);
      changesByRow.set(change.rowIndex, existing);
    }

    // The rows on screen came from this tab's query, so the query is the only thing in
    // the tab that names the table they may be written back to. The tab's TITLE named it
    // until #881, and a title is free text: it outlives the query it was created for, and
    // renaming a tab is not a way anyone expects to pick a write target. Where the title
    // happened to name another real table carrying the same key column, the UPDATE landed
    // on that table and said nothing.
    //
    // `resolveUpdateTarget` reads the query instead, and refuses every shape whose rows
    // have no single base table — joins, subqueries, CTEs, set operations. Refusing is
    // the honest answer there: the user edits the SQL by hand, which is what the old code
    // asked for only when its guess failed to parse. It reads the statement under the
    // grammar row the connection's engine's catalog entry composes (`sqlTextOf`), refuses
    // by name where the entry serves none, and hands back the table reference exactly as
    // the query spells it, so a name the engine only accepts quoted stays quoted and a bare one is
    // validated as an identifier rather than quoted — quoting a hand-typed lowercase name
    // would break an engine that upper-cases a bare name, where the real table is upper-cased.
    // `resultQuery` and not `query`: the buffer is rewritten on every keystroke and a run
    // may have executed only a selection of it, so the buffer can name a different table
    // than the one on screen — the same wrong-table write as #881, reached by typing
    // instead of by renaming.
    //
    // `statementOf` never falls through to the buffer here. Every commit that writes a non-null
    // `result` writes `resultQuery` beside it (`rowsRead`), and a tab restored from storage
    // comes back with `result: null`, which returns above.
    const engine = servedEngine(engineCatalog, activeConnection.type);
    // Every name, value and bind of the statements below is written under the engine's SQL writing from its catalog
    // entry; an entry that states none gets no statement at all.
    const writing = sqlWritingOf(engine);
    if (writing === null) {
      toast({
        title: "Cannot Apply Changes",
        description:
          "Studio writes no UPDATE for this engine: its provider states no SQL writing. Edit the SQL manually.",
        variant: "destructive",
      });
      return;
    }
    const sqlText = sqlTextOf(engine);
    const statement = statementOf(currentTab);
    const target = resolveUpdateTarget(statement, sqlText);
    if (target.kind === "refused") {
      toast({
        title: "Cannot Apply Changes",
        description: `${target.reason}. Edit the SQL manually.`,
        variant: "destructive",
      });
      return;
    }
    const tableName = target.table;
    // Two tables can hold rows that are equal in every column, so an edit's own statement has to name this table too.
    const ofAnotherTable = pendingEdits.filter((edit) => !readSameTable(edit.statement, statement));
    if (ofAnotherTable.length > 0) {
      refuseStale(ofAnotherTable);
      return;
    }

    const quote = (identifier: string) => writing.quoteIdentifier(identifier);

    // Every key has to survive being read as text before anything is built from it. A value
    // with a null prototype has no `toString`, and `String()` throws on it - which happened
    // where the statement is assembled, so the apply died as an unhandled rejection with no
    // write and no toast either. Asked here, it is a refusal like any other.
    const keysByRow = new Map<number, unknown>();
    for (const rowIndex of changesByRow.keys()) {
      const value = currentTab.result.rows[rowIndex]?.[pkColumn];
      try {
        void String(value);
      } catch {
        toast({
          title: "Cannot Apply Changes",
          description: `This editor cannot read the ${pkColumn} of every row it would write to. Edit the SQL manually.`,
          variant: "destructive",
        });
        return;
      }
      keysByRow.set(rowIndex, value);
    }

    // Generate UPDATE statements
    const result = currentTab.result;
    // An engine whose provider package names its own bound edit has each row's bound values written by Studio's server
    // (`sqlWrittenOnServer`): one ask per row, of its edits that are not NULL in their order, answered as each edit's
    // right-hand side and the values those bind, numbered from one, so they are bound first and the key after them.
    const serverBoundEdits = sqlWrittenOnServer(engine).boundEdit;
    const statements: Array<{ sql: string; params: unknown[]; rowIndex: number }> = [];
    for (const [rowIndex, changes] of changesByRow) {
      const row = currentTab.result.rows[rowIndex];
      const pkValue = row[pkColumn];
      const params: unknown[] = [];
      const isNullEdit = (change: CellChange) => change.newValue === "" || change.newValue.toUpperCase() === "NULL";
      let serverValues: readonly string[] | undefined;
      if (serverBoundEdits) {
        const written = changes.filter((change) => !isNullEdit(change));
        let answer: SqlWritingAnswerOf<"bound-edit">;
        try {
          // oxlint-disable-next-line no-await-in-loop -- each row's values are asked after the row before, in order.
          answer = await httpSqlWriter(activeConnection).write({
            form: "bound-edit",
            edits: written.map((change) => ({
              text: change.newValue,
              declaredType: declaredTypeOf(result, change.columnId) ?? null,
            })),
          });
        } catch (error) {
          toast({
            title: "Cannot Apply Changes",
            description: `${error instanceof Error ? error.message : String(error)} Edit the SQL manually.`,
            variant: "destructive",
          });
          return;
        }
        if (answer.values.length !== written.length) {
          toast({
            title: "Cannot Apply Changes",
            description: "Studio's server answered values that do not match these edits. Edit the SQL manually.",
            variant: "destructive",
          });
          return;
        }
        params.push(...answer.binds);
        serverValues = answer.values;
      }
      let served = 0;
      // A value is arbitrary text — pasted, imported, or read back from the table —
      // so it is bound rather than written into the statement. Interpolating it and
      // doubling the quote is only enough where a backslash is data: an engine that reads
      // `\'` as an escaped quote lets a value close its own literal and have
      // the rest read as SQL, and applying edits skips the dangerous-query dialog
      // that would otherwise show the user that statement (#290). Where the dialect
      // has no positional bind form, a dialect-aware quoted literal is the fallback.
      const emit = (value: string | number): string => {
        const placeholder = writing.placeholder?.(params.length + 1) ?? null;
        if (placeholder !== null) {
          params.push(value);
          return placeholder;
        }
        return typeof value === "number" ? String(value) : writing.escapeLiteral(value);
      };
      const setClauses = changes.map((c) => {
        const isNull = isNullEdit(c);
        // Column names come from the result's own field list, so they are exactly
        // what the engine reports and can be quoted: that keeps a name holding a
        // space or a reserved word legal, and keeps one that spells SQL inert.
        // NULL stays a keyword: it is not a value, so it takes no parameter.
        const value = isNull
          ? "NULL"
          : serverValues !== undefined
            ? (serverValues[served++] as string)
            : (writing.inlineEdit.boundEdit?.(c.newValue, declaredTypeOf(result, c.columnId), emit) ??
              emit(c.newValue));
        return `${quote(c.columnId)} = ${value}`;
      });
      // The key keeps the number/text split it always had — a number goes to the
      // driver as a number — but neither form is written into the statement now.
      const pkVal = emit(typeof pkValue === "number" ? pkValue : String(pkValue));
      // No trailing semicolon: it only ever served to join the statements, and each
      // one now goes to /api/db/query verbatim rather than through
      // `splitStatements`, which used to strip it. oracledb rejects a plain
      // statement that carries one (ORA-00933).
      statements.push({
        sql: `UPDATE ${tableName} SET ${setClauses.join(", ")} WHERE ${quote(pkColumn)} = ${pkVal}`,
        params,
        rowIndex,
      });
    }

    // Before anything is written: is that key column the TABLE's, and does it address one
    // row per value? The first question comes first because it decides whether the second
    // one is even being asked about the right thing: a key that is an expression or a
    // rename sends the check to a real column the grid never showed, and every answer it
    // gives is about rows nobody is looking at.
    if (!selectsPlainColumn(statement, pkColumn, sqlText)) {
      toast({
        title: "Cannot Apply Changes",
        description: `${pkColumn} is not read straight from the table here, so it cannot identify a row to write to. Edit the SQL manually.`,
        variant: "destructive",
      });
      return;
    }

    // And then: does that key column address one row per value?
    // `pkColumn` is a guess off the field list, and on a result carrying a foreign key
    // rather than the table's own key it aims at the foreign key — one cell edit then
    // rewrote fifteen rows, reported as one statement accepted.
    const uniqueness = await keyAddressesOneRow(
      activeConnection,
      writing,
      tableName,
      pkColumn,
      // The RAW cell values. Converting here would turn a missing key into the text
      // "null" before the check could see it was missing.
      statements.map((update) => keysByRow.get(update.rowIndex)),
      transactionActive,
      // What the engine itself called this column, carried beside the rows by the same
      // response that carried them. It is the only witness that survives the trip through
      // JSON, which is what turns a `Date` into a string indistinguishable from text.
      declaredTypeOf(currentTab.result, pkColumn),
      // Read where the rows were read (#1530).
      currentTab.resultSource?.catalog,
    );
    if (!uniqueness.ok) {
      toast({
        title: "Cannot Apply Changes",
        description: `${uniqueness.reason}.`,
        variant: "destructive",
      });
      return;
    }

    // One request per row (issue #269), sequentially and with the safety dialog
    // skipped. Each part matters:
    //  - per row, because a joined payload reaches the engine as ONE string whenever
    //    a transaction or sandbox run is active, and because a failure is only
    //    attributable to a row when the row is its own request. (On the default path
    //    `/api/db/multi-query` did split it, so this is about the other path and
    //    about error attribution, not about every engine rejecting the join.)
    //  - sequentially, because executeQuery mutates the active tab's result and
    //    isExecuting, so concurrent calls would race on that state (the tab ends up
    //    showing the last row's result);
    //  - skipSafety, because isDangerousQuery matches every `UPDATE ... SET` and the
    //    gate returns WITHOUT executing while remembering only the last query it was
    //    handed — so an unflagged loop would apply nothing but the row the user then
    //    confirms, silently dropping the rest. Apply is the confirmation here: these
    //    statements are generated rather than typed, each carries a WHERE on the
    //    detected key, and the pending changes were reviewed in the grid first.
    //    On a connection whose environment is production, the server still asks for
    //    the connection's name for each row (FND-5 slice 6c): `executeQuery` opens the
    //    safety dialog with that ask and waits for it, so this loop goes on to the next
    //    row only once the row before was answered, and a row whose dialog was closed
    //    counts as failed.
    const failedRows = new Set<number>();
    for (const update of statements) {
      const outcome = await executeQuery(update.sql, currentTab.id, false, {
        skipSafety: true,
        ...reach,
        ...(update.params.length > 0 && { params: update.params }),
      });
      // Only an explicit refusal counts. `executeQuery` reports the failure to the
      // user itself; what it could not do before was tell THIS loop, which went on to
      // clear the pending changes and claim success whatever happened (#882).
      if (outcome === false) failedRows.add(update.rowIndex);
    }

    if (failedRows.size === statements.length) {
      // Nothing was written, so nothing on screen was overwritten either: a run that
      // never reached the engine leaves the tab's result alone. The grid the edits
      // belong to is still there, the edits are still lined up with it, and the user
      // can correct and retry without retyping anything.
      toast({
        title: "Changes Not Applied",
        // "confirmed as saved" rather than "updated": a run the user superseded by pressing
        // Run again reports failure here without the engine having refused it, so the
        // strongest true claim is that none of them came back confirmed.
        description: `${rows(statements.length)} could not be confirmed as saved. Your edits are still here.`,
        variant: "destructive",
      });
      return;
    }

    // At least one UPDATE ran, and each one wrote its own result into the tab as it went,
    // so the rows the edits came from are no longer on screen (#883). Re-running the
    // tab's own query puts them back AND shows them as the engine now holds them, which
    // is the confirmation a toast can only assert. It goes to the tab the edits came
    // from, not to whichever tab is active by the time the last row answers.
    const refreshed = await (reach.catalog === undefined
      ? executeQuery(statement, currentTab.id)
      : executeQuery(statement, currentTab.id, false, reach));

    // Pending changes address rows BY POSITION, and the refresh has just replaced the
    // rows they were positions into. Keeping the ones that failed would mean carrying an
    // index forward onto a result this hook cannot see from here — and a retry would then
    // read its key from whatever row now sits at that index, which is the wrong-row write
    // #881 is about. They are dropped instead, and the toast says so: the refreshed grid
    // shows exactly which rows still hold their old values.
    setPendingEdits([]);
    setEditingEnabled(failedRows.size > 0);

    if (failedRows.size > 0) {
      toast({
        title: "Some Changes Not Applied",
        description:
          `${failedRows.size} of ${statements.length} rows could not be confirmed as saved, and your edits have ` +
          "been cleared. " +
          (refreshed === false ? "Run the query again to see what was saved." : "The results are up to date."),
        variant: "destructive",
      });
      return;
    }

    // "accepted", not "updated": a statement the engine accepts may still have matched no
    // row, and this loop cannot tell those apart. The re-read grid is what actually shows
    // the user what changed, so the toast points at it rather than claiming a count.
    toast({
      title: "Changes Applied",
      description:
        // Read the same way a row's outcome is: only an explicit refusal is a failure, so
        // a caller that reports nothing keeps the behaviour it had before the outcome
        // existed.
        refreshed === false
          ? `${updates(statements.length)} accepted. Run the query again to see the saved rows.`
          : `${updates(statements.length)} accepted. The results are up to date.`,
    });
  });

  const handleDiscardChanges = useCallback(() => {
    setPendingEdits([]);
  }, []);

  return {
    editingEnabled,
    setEditingEnabled,
    rowsEditRefusal,
    pendingChanges,
    handleCellChange,
    handleApplyChanges,
    handleDiscardChanges,
  };
}
