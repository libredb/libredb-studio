import { describe, expect, test } from "bun:test";
import { writesInCircles } from "@/lib/agent/repetition";

const PASSAGE =
  "But without a history table, I cannot determine this. Let me try to run a query to see if there is any table that tracks segment changes. " +
  "I will search for tables with that word in the name before I answer the question. ";

describe("a reply that writes in circles", () => {
  test("is seen when its end stands in it three times before", () => {
    expect(writesInCircles(PASSAGE.repeat(3))).toBe(false);
    expect(writesInCircles(PASSAGE.repeat(4))).toBe(true);
  });

  test("is seen where other sentences stand between, and where the end is the middle of a sentence", () => {
    const circles = [1, 2, 3, 4].map((turn) => `Try number ${turn}. ${PASSAGE}`).join("");
    expect(writesInCircles(circles)).toBe(true);
    expect(writesInCircles(circles.slice(0, -7))).toBe(true);
  });

  test("is not a text whose lines are alike, and not a short or an empty one", () => {
    const rows = Array.from({ length: 200 }, (_, day) => `| 2026-11-${day} | delivered | 0 | 0 | 0 | 0 |`).join("\n");
    expect(writesInCircles(rows)).toBe(false);
    expect(writesInCircles(`${"-".repeat(100)}\n`)).toBe(false);
    expect(writesInCircles("")).toBe(false);
  });
});
