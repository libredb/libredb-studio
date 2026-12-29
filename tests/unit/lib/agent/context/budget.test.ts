import { describe, expect, test } from "bun:test";
import { contextBudget } from "@/lib/agent/context/budget";

/** The table of #3877 as literal numbers: W, R, I, K, S, N, D, H, and what is left for the question. */
const SHARES: readonly (readonly number[])[] = [
  [16_384, 2_457, 13_415, 10_732, 3_276, 1_638, 819, 1_638, 2_118],
  [32_768, 4_915, 27_341, 21_872, 6_553, 3_276, 1_638, 3_276, 8_343],
  [50_000, 7_500, 41_988, 33_590, 10_000, 5_000, 2_500, 5_000, 14_890],
  [100_000, 15_000, 84_488, 67_590, 20_000, 10_000, 5_000, 10_000, 33_890],
  [128_000, 16_384, 111_104, 88_883, 24_000, 12_000, 6_400, 12_800, 48_383],
  [300_000, 16_384, 283_104, 128_000, 24_000, 12_000, 8_000, 16_000, 84_300],
  [1_000_000, 16_384, 983_104, 128_000, 24_000, 12_000, 8_000, 16_000, 84_300],
];

/** What the instructions and the tool definitions take, as the table of #3877 counts them. */
const INSTRUCTIONS_AND_TOOLS = 3_700;

describe("contextBudget", () => {
  test.each(SHARES.map((row) => [row[0], row] as const))("the shares of a window of %d", (window, row) => {
    const budget = contextBudget(window);
    const left = budget.shortenAt - INSTRUCTIONS_AND_TOOLS - budget.schema - budget.history;
    expect([
      budget.window,
      budget.reply,
      budget.input,
      budget.shortenAt,
      budget.schema,
      budget.names,
      budget.result,
      budget.history,
      left,
    ]).toEqual([...row]);
  });

  test("no share shrinks when the window grows", () => {
    let previous = contextBudget(16_384);
    for (let window = 16_384 + 97; window <= 2_000_000; window += 97) {
      const budget = contextBudget(window);
      for (const share of Object.keys(budget) as (keyof typeof budget)[]) {
        if (budget[share] < previous[share]) throw new Error(`${share} shrinks at a window of ${window}`);
      }
      previous = budget;
    }
    expect(previous.window).toBeGreaterThan(1_999_900);
  });

  test("the provider's own input limit counts where it is the smaller one", () => {
    expect(contextBudget(400_000, 272_000).input).toBe(271_488);
    expect(contextBudget(400_000, 272_000).schema).toBe(contextBudget(400_000).schema);
    expect(contextBudget(32_768, 1_000_000).input).toBe(27_341);
    expect(contextBudget(100_000, 50_000).shortenAt).toBe(39_590);
  });

  test.each([0, -1, 32_768.5, Number.NaN, Number.POSITIVE_INFINITY])("a limit of %d is refused", (limit) => {
    expect(() => contextBudget(limit)).toThrow(`not ${limit}`);
    expect(() => contextBudget(32_768, limit)).toThrow(`not ${limit}`);
  });
});
