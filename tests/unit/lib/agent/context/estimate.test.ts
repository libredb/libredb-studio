import { describe, expect, test } from "bun:test";
import { cutAtCharacter, budgetTokens, estimateTokens, tokenWeight, weightWithin } from "@/lib/agent/context/estimate";

/** The rule of the estimate: a digit 1, a character outside ASCII 1, ASCII punctuation 0.5, anything else 1/4.5. */
describe("estimateTokens", () => {
  test("nothing costs nothing", () => {
    expect(estimateTokens("")).toBe(0);
  });

  test("each class of character has its own weight, and the sum is rounded up once", () => {
    expect(estimateTokens("7")).toBe(1);
    expect(estimateTokens("ş")).toBe(1);
    expect(estimateTokens("(")).toBe(1);
    expect(estimateTokens("()")).toBe(1);
    expect(estimateTokens("(),")).toBe(2);
    expect(estimateTokens("a")).toBe(1);
    // Nine letters are exactly two tokens, without a remainder of floating point that rounds up to three.
    expect(estimateTokens("abcdefghi")).toBe(2);
    expect(estimateTokens("abcdefghij")).toBe(3);
    // Spaces and line ends weigh as letters do.
    expect(estimateTokens("ab cd\nef ")).toBe(2);
  });

  test("every ASCII punctuation mark weighs a half", () => {
    const marks = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";
    expect(marks).toHaveLength(32);
    for (const mark of marks) expect(estimateTokens(mark.repeat(4))).toBe(2);
  });

  test("digits: a number costs one token for each digit", () => {
    expect(estimateTokens("1234567890")).toBe(10);
  });

  test("English", () => {
    // 44 letters and spaces and one question mark: 44/4.5 + 0.5 = 10.3.
    expect(estimateTokens("Which projects have the most open issues now?")).toBe(11);
  });

  test("Turkish: each letter outside ASCII counts whole", () => {
    // Five letters outside ASCII, 23 other characters, one question mark: 5 + 23/4.5 + 0.5 = 10.6.
    expect(estimateTokens("Kaç kullanıcı iş kaydı girdi?")).toBe(11);
    expect(estimateTokens("Kac kullanici is kaydi girdi?")).toBe(7);
    expect(estimateTokens("şğıİçöü")).toBe(7);
  });

  test("Japanese: one token for each character", () => {
    expect(estimateTokens("未解決の課題が最も多い")).toBe(11);
  });

  test("a character that takes two code units counts once", () => {
    expect(estimateTokens("𠮷野家")).toBe(3);
  });

  test("SQL", () => {
    const sql = "select p.name, count(*) from projects p join issues i on i.project_id = p.id limit 10;";
    const marks = sql.match(/[.,()*_=;]/g)!.length;
    const digits = sql.match(/\d/g)!.length;
    expect([sql.length, marks, digits]).toEqual([86, 10, 2]);
    // 74/4.5 + 10/2 + 2 = 23.4
    expect(estimateTokens(sql)).toBe(24);
  });
});

describe("the margin on an estimate that has to stay inside a share", () => {
  test("is a fifth of the estimate, rounded up", () => {
    expect(budgetTokens("")).toBe(0);
    expect(budgetTokens("1")).toBe(2);
    // 15 * 1.2 is exactly 18.
    expect(budgetTokens("1".repeat(15))).toBe(18);
    expect(budgetTokens("1".repeat(100))).toBe(120);
  });

  test("the weights of the parts are the weight of the whole", () => {
    const parts = ["select ", "count(*) ", "from işler ", "where id = 42"];
    expect(parts.reduce((sum, part) => sum + tokenWeight(part), 0)).toBe(tokenWeight(parts.join("")));
  });

  test("a text of the weight a share allows fits it, and one character more does not", () => {
    for (const share of [819, 1_638, 3_276, 6_553, 24_000]) {
      const digits = weightWithin(share) / tokenWeight("1");
      expect(budgetTokens("1".repeat(digits))).toBeLessThanOrEqual(share);
      expect(budgetTokens("1".repeat(digits + 1))).toBeGreaterThan(share);
    }
  });
});

test("a text is cut at a character, not inside one", () => {
  expect(cutAtCharacter("ab🙂cd", 3)).toBe("ab");
  expect(cutAtCharacter("ab🙂cd", 4)).toBe("ab🙂");
  expect(cutAtCharacter("ab🙂", 10)).toBe("ab🙂");
  // A half that stands alone in the text is not made worse.
  expect(cutAtCharacter("ab\ud83dcd", 3)).toBe("ab\ud83d");
});
