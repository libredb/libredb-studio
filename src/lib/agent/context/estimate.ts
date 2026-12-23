/**
 * How many tokens a text costs, without knowing the tokenizer of the model that will read it (#3884).
 *
 * The served model can be any model, so there is no tokenizer to ask, and characters divided by four is wrong in both
 * directions: digits and characters outside ASCII cost about a token each, and prose costs less.
 * Four classes of character carry that difference. The sum is rounded up once, at the end.
 *
 * The weights are kept as whole eighteenths, because 1/4.5 has no exact floating point value and a sum of many would
 * round up one token too far.
 */
const EIGHTEENTHS = 18;
/** An ASCII digit: 1 token. */
const DIGIT = 18;
/** Any character outside ASCII: 1 token. */
const OUTSIDE_ASCII = 18;
/** ASCII punctuation: 0.5 of a token. */
const PUNCTUATION = 9;
/** ASCII letters, spaces and control characters: 1/4.5 of a token. */
const OTHER = 4;

const ASCII_DIGIT = /[0-9]/;
const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;

/** The weight of each ASCII character, by its code. */
const ASCII_WEIGHTS: readonly number[] = Array.from({ length: 128 }, (_, code) => {
  const character = String.fromCharCode(code);
  if (ASCII_DIGIT.test(character)) return DIGIT;
  return ASCII_PUNCTUATION.test(character) ? PUNCTUATION : OTHER;
});

/** The plain estimate, with no margin added. A character that takes two code units counts once. */
export function estimateTokens(text: string): number {
  let sum = 0;
  for (const character of text) sum += ASCII_WEIGHTS[character.codePointAt(0)!] ?? OUTSIDE_ASCII;
  return Math.ceil(sum / EIGHTEENTHS);
}
