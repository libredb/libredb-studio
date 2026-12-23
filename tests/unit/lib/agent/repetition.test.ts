import { describe, expect, test } from "bun:test";
import { circlesReader, writesInCircles } from "@/lib/agent/repetition";

const PASSAGE =
  "But without a history table, I cannot determine this. Let me try to run a query to see if there is any table that tracks segment changes. " +
  "I will search for tables with that word in the name before I answer the question. ";
/** 4,000 characters that repeat nothing. */
const LONG = Array.from({ length: 200 }, (_, at) => `Customer ${1000 + at} is new.`)
  .join(" ")
  .padEnd(4_000, "!?");

describe("a reply that writes in circles", () => {
  test("is a long one whose end stands in it three times before", () => {
    expect(writesInCircles(LONG + PASSAGE.repeat(3))).toBe(false);
    expect(writesInCircles(LONG + PASSAGE.repeat(4))).toBe(true);
  });

  test("is seen where other sentences stand between, and where the end is the middle of a sentence", () => {
    const circles = LONG + [1, 2, 3, 4].map((turn) => `Try number ${turn}. ${PASSAGE}`).join("");
    expect(writesInCircles(circles)).toBe(true);
    expect(writesInCircles(circles.slice(0, -7))).toBe(true);
  });

  test("is not a short one, however much of it is alike", () => {
    expect(writesInCircles("x".repeat(3_999))).toBe(false);
    expect(writesInCircles("x".repeat(4_000))).toBe(true);
    expect(writesInCircles("")).toBe(false);
  });

  test("is not a long one whose lines differ in one value", () => {
    const rows = Array.from({ length: 400 }, (_, day) => `| 2026-11-${day} | delivered | 0 | 0 | 0 | 0 |`).join("\n");
    expect(writesInCircles(rows)).toBe(false);
  });

  test("is seen piece by piece soon after it began", () => {
    const pieces = (LONG + PASSAGE.repeat(60)).match(/[^ ]* /g) ?? [];
    const inCircles = circlesReader();
    const at = pieces.findIndex((piece) => inCircles(piece));
    const read = pieces.slice(0, at + 1).join("").length;
    expect(read).toBeGreaterThan(LONG.length);
    expect(read).toBeLessThan(LONG.length + 6 * PASSAGE.length);
  });
});
