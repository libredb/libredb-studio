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

/**
 * What a text weighs, in eighteenths of a token. Weights add up exactly, so a text that is put together from parts is
 * measured part by part and not again for each part. A character that takes two code units counts once.
 */
export function tokenWeight(text: string): number {
  let sum = 0;
  for (const character of text) sum += ASCII_WEIGHTS[character.codePointAt(0)!] ?? OUTSIDE_ASCII;
  return sum;
}

/** The plain estimate, with no margin added. */
export function estimateTokens(text: string): number {
  return Math.ceil(tokenWeight(text) / EIGHTEENTHS);
}

/** At most the first `units` code units of a text. A character that takes two is kept whole or left out. */
export function cutAtCharacter(text: string, units: number): string {
  const splits = /[\uD800-\uDBFF]/.test(text.charAt(units - 1)) && /[\uDC00-\uDFFF]/.test(text.charAt(units));
  return text.slice(0, splits ? units - 1 : units);
}

/**
 * The factor on an estimate that has to stay inside a share of the window (#3885), in percent.
 *
 * The estimate was between 0.83 and 1.35 of the real count on the tokenizers it was compared with, and 1 / 0.83 is 1.2.
 * In percent, because 1.2 has no exact floating point value.
 */
const ESTIMATE_MARGIN_PERCENT = 120;

/** An estimate as it is counted against a share: with the margin on it. */
export function withMargin(estimated: number): number {
  return Math.ceil((estimated * ESTIMATE_MARGIN_PERCENT) / 100);
}

/** The tokens a text is counted with against a share: the estimate with the margin on it. */
export function budgetTokens(text: string): number {
  return withMargin(estimateTokens(text));
}

/** The most a text may weigh so that `budgetTokens` of it is at most `tokens`. */
export function weightWithin(tokens: number): number {
  return Math.floor((tokens * 100) / ESTIMATE_MARGIN_PERCENT) * EIGHTEENTHS;
}
