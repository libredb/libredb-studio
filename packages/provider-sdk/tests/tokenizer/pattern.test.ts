/**
 * The pattern subset of the tokenizer entry: what a declared rule's pattern may write, and the reason each construct
 * outside it is refused by. The subset is JavaScript's pattern syntax without the unicode flag, cut to constructs a
 * matcher that never backtracks runs exactly as RegExp does; the reasons are the entry's own words, which the manifest
 * validator maps to its rules. Text only, so every platform reaches the same step.
 */
import { describe, expect, test } from "bun:test";
import { parseTokenizerPattern, type TokenizerPatternReason } from "../../src/tokenizer/pattern";

/** The reason `source` is refused for, or null where it parses. */
function reasonOf(source: string): TokenizerPatternReason | null {
  const parsed = parseTokenizerPattern(source);
  return parsed.ok ? null : parsed.reason;
}

describe("the tokenizer's pattern subset", () => {
  test("a pattern of the subset parses, and each construct outside it is refused by its reason", () => {
    // The patterns of the command-words fixture, which keep the constructs a line grammar of commands uses.
    const admitted = [
      "^\\s*#.*$",
      '"',
      "'",
      "-?\\b\\d+(\\.\\d+)?\\b",
      "[a-zA-Z_][\\w:.*/-]*",
      "[*:][\\w:.*/-]*",
      '[^"\\\\]+',
      "\\\\.",
      "(?:ab|cd)+",
      "a{2}",
      "a{2,}",
      "a{0,64}b",
      "[\\x41-\\x5A]\\t",
      "\\Bx\\D\\W\\S",
      "[-a]|[a-]|[\\]\\\\^]",
      "((((((((a))))))))",
      "a|b$",
    ];
    expect(admitted.map((source) => [source, reasonOf(source)])).toEqual(admitted.map((source) => [source, null]));

    const refused: [string, TokenizerPatternReason][] = [
      ["(?=a)b", "lookaround"],
      ["(?!a)b", "lookaround"],
      ["(?<=a)b", "lookaround"],
      ["(?<!a)b", "lookaround"],
      ["(a)\\1", "backreference"],
      ["\\k<a>a", "backreference"],
      ["(?<name>a)", "named-group"],
      ["a+?", "lazy-quantifier"],
      ["a{2,3}?", "lazy-quantifier"],
      ["(?i:a)", "group-modifier"],
      ["\\p{L}", "escape"],
      ["\\u0041", "escape"],
      ["\\cJ", "escape"],
      ["\\0a", "escape"],
      ["\\na", "escape"],
      ["\\ra", "escape"],
      ["\\fa", "escape"],
      ["\\va", "escape"],
      ["\\x80", "escape"],
      ["[\\b]", "escape"],
      [`a${String.fromCharCode(0x00e9)}`, "character"],
      ["a\tb", "character"],
      ["a]", "bracket"],
      ["a{", "brace"],
      ["a}", "brace"],
      ["[]a", "empty-class"],
      ["[^]", "empty-class"],
      ["[z-a]", "class-range"],
      ["[\\w-z]", "class-range"],
      ["*a", "quantifier"],
      ["\\b+a", "quantifier"],
      ["a{2,1}", "count"],
      ["a{0,65}", "count"],
      ["a{65}", "count"],
      ["((((((((( a )))))))))", "depth"],
      ["(a", "unbalanced"],
      ["a)", "unbalanced"],
      ["[ab", "unbalanced"],
      ["a^b", "anchor"],
      ["a$b", "anchor"],
      ["x*", "empty-match"],
      ["(a|)", "empty-match"],
      ["\\b", "empty-match"],
      ["^", "empty-match"],
      ["(a?)*b", "repeated-empty"],
      ["(a|)+b", "repeated-empty"],
      ["a".repeat(161), "length"],
      ["", "length"],
      ["(((a{64}){64}){64})", "too-large"],
      ["(a{64}){17}", "too-large"],
    ];
    expect(refused.map(([source]) => [source, reasonOf(source)])).toEqual(refused);
  });

  test("a counted repetition at the instruction bound parses, and one instruction more is refused", () => {
    // a{1023} is 1,023 character instructions and one match: exactly the bound of 1,024.
    expect(reasonOf("a{64}".repeat(15) + "a{63}")).toBe(null);
    expect(reasonOf("a{64}".repeat(16))).toBe("too-large");
  });

  test("a leading caret marks the pattern as tried only at the start of a line", () => {
    const anchored = parseTokenizerPattern("^ab");
    const free = parseTokenizerPattern("ab");
    expect([anchored.ok && anchored.pattern.atLineStart, free.ok && free.pattern.atLineStart]).toEqual([true, false]);
  });
});
