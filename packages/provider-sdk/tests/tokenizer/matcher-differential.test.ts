/**
 * The tokenizer's matcher against JavaScript's RegExp: for every pattern of the subset, the length of the prefix the
 * matcher takes from the start of a text is the length RegExp's `^(?:pattern)` takes, a miss for a miss, with and
 * without ignoreCase.
 *
 * The patterns are written by a seeded generator from the subset's grammar, at most three groups deep, and only those
 * the subset admits are compared; the seed is fixed, so every run compares the same pairs. The inputs are at most 12
 * characters, so RegExp stays cheap even on a pattern it backtracks through exponentially. The alphabet holds the six
 * characters outside ASCII whose case JavaScript folds onto, or near, an ASCII letter, or which `\s` and `.` read as
 * special, each built from its code. Text only, so every platform reaches the same step.
 */
import { describe, expect, test } from "bun:test";
import { compilePattern, createMatchScratch, matchPrefix, NO_MATCH } from "../../src/tokenizer/matcher";
import { parseTokenizerPattern } from "../../src/tokenizer/pattern";

/** A small seeded generator (mulberry32), so the cases are the same on every run. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The six characters outside ASCII, built from their codes so the source holds none of them: the formatter would write
// an escape in a string literal back as the character itself.
/** LATIN SMALL LETTER LONG S, whose upper case is S. */
const LONG_S = String.fromCharCode(0x017f);
/** KELVIN SIGN, whose lower case is k. */
const KELVIN = String.fromCharCode(0x212a);
/** LATIN SMALL LETTER DOTLESS I, whose upper case is I. */
const DOTLESS_I = String.fromCharCode(0x0131);
/** LATIN CAPITAL LETTER I WITH DOT ABOVE, whose lower case is i and a combining dot. */
const DOTTED_I = String.fromCharCode(0x0130);
/** NO-BREAK SPACE, which \s reads as a space. */
const NO_BREAK_SPACE = String.fromCharCode(0x00a0);
/** LINE SEPARATOR, which . does not read. */
const LINE_SEPARATOR = String.fromCharCode(0x2028);

const ALPHABET = [...'aAbBkKsSzZ09_ \t.-"\\', LONG_S, KELVIN, DOTLESS_I, DOTTED_I, NO_BREAK_SPACE, LINE_SEPARATOR];

const ATOMS = [
  "a",
  "b",
  "k",
  "s",
  "Z",
  "0",
  "_",
  " ",
  "-",
  '"',
  "\\.",
  "\\-",
  "\\\\",
  '\\"',
  ".",
  "\\d",
  "\\D",
  "\\w",
  "\\W",
  "\\s",
  "\\S",
  "\\t",
  "\\x41",
  "\\x6b",
  "[a-z]",
  "[^a-c]",
  "[\\w-]",
  "[A-Z0-9]",
  "[^\\s]",
  "[^k]",
  "[Z-a]",
  "[s\\d]",
  "[^\\W_]",
];

const QUANTIFIERS = ["", "", "", "?", "*", "+", "{2}", "{1,}", "{0,2}", "{1,3}"];

/** One pattern of the subset's grammar, `depth` groups deep at most. */
function pattern(random: () => number, depth: number): string {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
  const term = (level: number): string => {
    const roll = random();
    if (roll < 0.08) return pick(["\\b", "\\B"]);
    const atom = level < depth && roll < 0.3 ? `(${random() < 0.5 ? "?:" : ""}${alternation(level + 1)})` : pick(ATOMS);
    return atom + pick(QUANTIFIERS);
  };
  const sequence = (level: number): string =>
    Array.from({ length: 1 + Math.floor(random() * 3) }, () => term(level)).join("");
  const alternation = (level: number): string =>
    Array.from({ length: random() < 0.7 ? 1 : 2 + Math.floor(random() * 2) }, () => sequence(level)).join("|");
  return (random() < 0.15 ? "^" : "") + alternation(0) + (random() < 0.15 ? "$" : "");
}

/** One input of at most 12 characters of the alphabet. */
function input(random: () => number): string {
  return Array.from(
    { length: Math.floor(random() * 13) },
    () => ALPHABET[Math.floor(random() * ALPHABET.length)] as string,
  ).join("");
}

/** The length RegExp's `^(?:source)` takes from the start of `text`, or null for a miss. */
function nativeLength(source: string, text: string, ignoreCase: boolean): number | null {
  return new RegExp(`^(?:${source})`, ignoreCase ? "i" : "").exec(text)?.[0].length ?? null;
}

describe("the tokenizer's matcher against RegExp", () => {
  test("the matcher's prefix match equals RegExp's for generated patterns and inputs, with and without ignoreCase", () => {
    const random = seeded(0x2926);
    let compared = 0;
    const differences: unknown[] = [];
    for (let attempt = 0; compared < 2000 && attempt < 20_000; attempt++) {
      const source = pattern(random, 3);
      const parsed = parseTokenizerPattern(source);
      if (!parsed.ok) continue;
      compared++;
      const texts = Array.from({ length: 20 }, () => input(random));
      for (const ignoreCase of [false, true]) {
        const program = compilePattern(parsed.pattern, ignoreCase);
        const scratch = createMatchScratch(program.length, Number.MAX_SAFE_INTEGER);
        for (const text of texts) {
          const found = matchPrefix(program, text, 0, scratch);
          const ours = found === NO_MATCH ? null : found;
          const native = nativeLength(source, text, ignoreCase);
          if (ours !== native) differences.push({ source, text, ignoreCase, ours, native });
        }
      }
    }
    expect(compared).toBe(2000);
    expect(differences.slice(0, 10)).toEqual([]);
  });

  test("ignoreCase folds ASCII letters only, as RegExp's non-unicode case folding does", () => {
    const fold = (source: string, text: string): [number | null, number | null] => {
      const parsed = parseTokenizerPattern(source);
      if (!parsed.ok) throw new Error(`The subset refuses ${source}`);
      const program = compilePattern(parsed.pattern, true);
      const found = matchPrefix(program, text, 0, createMatchScratch(program.length, Number.MAX_SAFE_INTEGER));
      return [found === NO_MATCH ? null : found, nativeLength(source, text, true)];
    };
    expect(fold("s", LONG_S)).toEqual([null, null]);
    expect(fold("k", KELVIN)).toEqual([null, null]);
    expect(fold("[^k]", KELVIN)).toEqual([1, 1]);
    expect(fold("[Z-a]", "z")).toEqual([1, 1]);
    expect(fold("\\W", LONG_S)).toEqual([1, 1]);
    expect(fold("I", DOTLESS_I)).toEqual([null, null]);
  });
});
