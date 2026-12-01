/**
 * SQLite's 64-bit integer boundary, as the package's driver reads and binds it: the package's own copy of the rule
 * Studio's SQLite driver stated (decision D4 of the libSQL move, which the SQLite move keeps: duplication with a
 * reason).
 *
 * An integer past 2^53 cannot be held exactly by a JavaScript number, so the driver reads one out as its decimal STRING
 * and hands the caller every digit. The bind side must then convert exactly those strings back to a 64-bit integer and
 * nothing else, because a column with no type affinity never compares a string equal to an integer: bound as text,
 * `UPDATE ... WHERE id = ?` matches no row, reports 0 rows changed, and the editor tells the user nothing happened.
 *
 * Why a copy and not an import: the rule is one engine family's read and bind symmetry, the SDK names no engine, and a
 * package imports nothing from Studio or from another package. The copy is held to the same table of inputs by
 * tests/unit/int64.test.ts, ported by title from Studio's suite, as libSQL's copy is by its own.
 *
 * Nothing here knows a value's form on the way to the driver: `node:sqlite` takes a `bigint`, and only the QUESTION is
 * stated here.
 */

/** The widest integer a JavaScript number holds exactly; past it a read prints digits. */
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);

/** SQLite's own INTEGER: signed 64-bit, and nothing wider can be stored in a row. */
const MAX_INT64_BIGINT = BigInt("9223372036854775807");
const MIN_INT64_BIGINT = BigInt("-9223372036854775808");

/**
 * The exact shape a 64-bit read prints: an optional minus, a non-zero first digit, at
 * most 19 digits in all (INT64's own width). Leading zeros, a leading `+`, surrounding
 * space, a decimal point, exponent form and the empty string all fall outside it.
 */
const SQLITE_INT64_DIGITS = /^-?[1-9][0-9]{0,18}$/;

/**
 * Whether this integer survives the trip through a JavaScript number unchanged.
 *
 * The read side's own switch: inside this range a provider hands the value back AS a
 * number, outside it as digits. The bind predicate below asks the same question from
 * the other end, which is why the bound is stated here once rather than in each.
 */
export function fitsJavaScriptNumber(value: bigint): boolean {
  return value >= MIN_SAFE_BIGINT && value <= MAX_SAFE_BIGINT;
}

/**
 * Whether these digits are ones a 64-bit read could itself have handed out, and so
 * must be bound back as the integer they came from.
 *
 * True for exactly one class of string: a 64-bit integer outside the safe range. That
 * makes the conversion the exact inverse of the read, and leaves every other string
 * alone - inside the safe range (`'1'`, `'9007199254740991'`) the read hands out a
 * NUMBER so such a string is the caller's own text; `'007'`, `'+7'`, `''`, `' 7'`,
 * `'7.0'`, `'9e15'` are shapes it cannot emit at all; and wider than 64 bits
 * (`'99999999999999999999'`) is not a value SQLite's INTEGER can hold, so no row could
 * match it as a number either.
 */
export function isSQLiteInt64Digits(param: string): boolean {
  if (!SQLITE_INT64_DIGITS.test(param)) return false;
  const parsed = BigInt(param);
  // Inside the safe range the read hands out a number, so digits are the caller's text.
  if (fitsJavaScriptNumber(parsed)) return false;
  return parsed >= MIN_INT64_BIGINT && parsed <= MAX_INT64_BIGINT;
}
