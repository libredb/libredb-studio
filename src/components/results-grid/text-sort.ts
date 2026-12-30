import { compareNumericCells, isNumberText, numericCellComparator } from "./numeric-sort";

/**
 * The order of a result column that is not numeric.
 *
 * With no sort function of its own a column was compared by character code: `Zeynep` stood before `ahmet` and `item10`
 * before `item2`, and a NULL beside a text answered "before" both ways, which left a column with NULLs in no order.
 */

/** What the grid shows of a value: a number as itself, everything else as a text. */
export type ShownValue = string | number | bigint;

/**
 * A UUID, a key, a hardware address, a hash or a binary value. Its digits are no numbers, and many such identifiers begin
 * with the time they were made at, an order that `19f` standing before `190` would lose.
 */
const IDENTIFIER = /^(?:[\w:{}\\-]{16,}|(?:#|0x|\\x)[\da-f]+|[\da-f]{6,})$/i;

/** Case and accents decide only between texts that are otherwise the same, and a number in a text counts by its value. */
const natural = new Intl.Collator("en", { numeric: true });

/** Begun only at the first digit of a run: a long run without a point would otherwise be read again from every digit. */
const POINTED_NUMBER = /(?<!\d)\d+(?:\.\d+)+/g;

/**
 * `number` as the collator, which knows whole numbers only, orders it right: with one point its fraction, digit by digit,
 * and with more of them the parts of a version or an address. U+FFFF sorts after every other character (UTS #35), so
 * `5%` stays before `5.5%`.
 */
function collatedParts(number: string): string {
  const [whole, ...parts] = number.split(".");
  return [whole, ...(parts.length === 1 ? parts[0] : parts)].join("\uffff");
}

function byCharacter(a: string, b: string): number {
  return a < b ? -1 : Number(a > b);
}

const withPoint = (text: string) => text.replace(",", ".");

/** What the texts of a column are, its empty ones aside: all numbers, all identifiers of one length, or any others. */
function kindOf(texts: Iterable<ShownValue | undefined>): "numbers" | "identifiers" | "texts" {
  let numbers = true;
  let identifiers = true;
  let length: number | undefined;
  for (const text of texts) {
    if (typeof text !== "string" || text === "") continue;
    numbers &&= isNumberText(withPoint(text));
    identifiers &&= text.length === (length ??= text.length) && IDENTIFIER.test(text);
    if (!numbers && !identifiers) return "texts";
  }
  return numbers ? "numbers" : "identifiers";
}

/**
 * How the cells of one column are ordered: by `key`, which is `undefined` for a cell without a value, and `compare`,
 * which puts such a cell after every other in both directions and so has to know whether the caller turns its answer
 * round. `shown` is asked for every cell that holds a value, so a masked column is ordered by its masks alone.
 */
export function textCellOrder(
  rows: readonly Record<string, unknown>[],
  field: string,
  shown: (value: unknown) => ShownValue,
): {
  key: (value: unknown) => ShownValue | undefined;
  compare: (a: ShownValue | undefined, b: ShownValue | undefined, descending: boolean) => number;
} {
  const shownOrNone = (value: unknown) => (value === null || value === undefined ? undefined : shown(value));
  function* texts() {
    for (const row of rows) yield shownOrNone(Object.hasOwn(row, field) ? row[field] : undefined);
  }
  const { written, compareTexts } = {
    numbers: { written: withPoint, compareTexts: numericCellComparator() },
    identifiers: { written: (text: string) => text, compareTexts: byCharacter },
    texts: { written: (text: string) => text.replace(POINTED_NUMBER, collatedParts), compareTexts: natural.compare },
  }[kindOf(texts())];

  return {
    key(value) {
      const text = shownOrNone(value);
      return typeof text === "string" ? written(text) : text;
    },
    compare(a, b, descending) {
      if (typeof a === "string" && typeof b === "string") {
        const order = a === "" || b === "" ? 0 : compareTexts(a, b, descending);
        // By character for an empty text, which no number is, and for texts that count as equal, such as `7` and `07`,
        // to keep each together.
        return order || byCharacter(a, b);
      }
      if (typeof a === "string" && b !== undefined) return 1;
      if (typeof b === "string" && a !== undefined) return -1;
      return compareNumericCells(a, b, descending);
    },
  };
}
