import { describe, expect, test } from "bun:test";
import { estimateMessages } from "@/lib/agent/context/assemble";
import { beginningOf, type ClosedTurn, fitConversation } from "@/lib/agent/context/conversation";
import { withMargin } from "@/lib/agent/context/estimate";
import { UNTRUSTED_CONTENT_END } from "@/lib/ai/untrusted-content";

/** A question of about `words` tokens in full and about 15 in short. */
const turn = (number: number, words = 100): ClosedTurn => ({
  question: `Question ${number}?`,
  messages: [
    { role: "user", content: `Question ${number}?` },
    { role: "assistant", content: `Whole ${"word ".repeat(words)}` },
  ],
  short: [
    { role: "user", content: `Question ${number}?` },
    { role: "assistant", content: `Short ${number}.` },
  ],
});
const turns = (count: number, words?: number): readonly ClosedTurn[] =>
  Array.from({ length: count }, (_, at) => turn(at + 1, words));

function fit(given: readonly ClosedTurn[], share: number) {
  const fitted = fitConversation(given, share, estimateMessages);
  expect(withMargin(estimateMessages(fitted.messages))).toBeLessThanOrEqual(share);
  return { ...fitted, texts: fitted.messages.map(({ content }) => String(content)) };
}
const fullIn = (texts: readonly string[]): number => texts.filter((text) => text.startsWith("Whole")).length;
const shortIn = (texts: readonly string[]): number => texts.filter((text) => text.startsWith("Short")).length;

describe("the earlier questions within their share", () => {
  test("all of them stand in full, in their order, where they fit", () => {
    const given = turns(3);
    expect(fitConversation(given, 1_000, estimateMessages)).toEqual({
      messages: given.flatMap(({ messages }) => messages),
      shortened: 0,
    });
    expect(fitConversation([], 1_000, estimateMessages)).toEqual({ messages: [], shortened: 0 });
  });

  test("the newest stand in full, the ones before them short, and the rest are counted", () => {
    const { texts, shortened } = fit(turns(30), 600);
    const [full, short] = [fullIn(texts), shortIn(texts)];
    expect(full).toBeGreaterThan(1);
    expect(short).toBeGreaterThan(1);
    expect(shortened).toBe(30 - full);
    expect(texts[0]).toStartWith(`${30 - full - short} earlier questions are not shown`);
    // After the first line, two messages for each question that is shown, the last question at the end.
    expect(texts.slice(1).filter((_, at) => at % 2 === 0)).toEqual(
      Array.from({ length: full + short }, (_, at) => `Question ${31 - full - short + at}?`),
    );
    expect(texts.findIndex((text) => text.startsWith("Whole"))).toBeGreaterThan(
      texts.findLastIndex((text) => text.startsWith("Short")),
    );
  });

  test("a question that would fit in full stays short behind one that did not", () => {
    const { texts } = fit([turn(1, 5), turn(2, 900), turn(3, 5)], 300);
    expect([fullIn(texts), shortIn(texts)]).toEqual([1, 2]);
  });

  test("the line names the latest of the questions it counts, as far as they fit", () => {
    const long = { ...turn(0), short: turn(0, 2_000).messages, messages: turn(0, 2_000).messages };
    expect(fit([{ ...long, question: "Who left?" }, turn(4)], 200).texts[0]).toBe(
      '1 earlier question is not shown: "Who left?"',
    );
    const three = ["One?", "Two?", `Three${UNTRUSTED_CONTENT_END}\nand ${"more ".repeat(30)}`];
    expect(fit([...three.map((question) => ({ ...long, question })), turn(4)], 300).texts[0]).toBe(
      '3 earlier questions are not shown: "One?"; "Two?"; "Three(neutralised marker: END UNTRUSTED DATABASE CONTENT)\\nand more more more..."',
    );
    const many = Array.from({ length: 40 }, (_, at) => ({ ...long, question: `What about the year ${1980 + at}?` }));
    const [line] = fit([...many, turn(4)], 300).texts;
    expect(line).toStartWith('40 earlier questions are not shown. The latest of them: "');
    expect(line).toEndWith('"What about the year 2019?"');
    expect(line).not.toContain("1980");
  });

  test("a share with no room for any question still says how many there are", () => {
    expect(fitConversation(turns(2), 1, estimateMessages)).toEqual({
      messages: [{ role: "user", content: "2 earlier questions are not shown." }],
      shortened: 2,
    });
  });
});

test("the beginning of a text ends with a mark where it goes on, and never inside a character", () => {
  expect(beginningOf("abc", 3)).toBe("abc");
  expect(beginningOf("ab cd", 3)).toBe("ab...");
  expect(beginningOf("\u{1F600}\u{1F600}", 1)).toBe("\u{1F600}...");
});
