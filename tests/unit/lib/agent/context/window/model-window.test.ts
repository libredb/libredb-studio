import { describe, expect, test } from "bun:test";
import {
  ASSUMED_WINDOW_TOKENS,
  decideWindow,
  type ModelWindow,
  type StatedWindow,
  WINDOW_NOT_LOADED_SENTENCE,
  windowSentence,
} from "@/lib/agent/context/window/model-window";

/**
 * The order of #3883 as a table: what the server or a catalogue stated, what `LLM_CONTEXT_WINDOW` says, the record that
 * follows, and the sentence the panel shows for it.
 */
interface Row {
  readonly name: string;
  readonly stated?: StatedWindow;
  readonly setting?: number;
  readonly window: Omit<ModelWindow, "overflow">;
  readonly sentence: string;
}

const served = (tokens: number): StatedWindow => ({ tokens, basis: "served" });
const declared = (tokens: number): StatedWindow => ({ tokens, basis: "declared" });

const ROWS: readonly Row[] = [
  {
    name: "served",
    stated: served(32_768),
    window: { total: 32_768, basis: "served" },
    sentence: "Context window: 32,768 tokens, read from the model server.",
  },
  {
    name: "served, lowered by the setting",
    stated: served(32_768),
    setting: 16_384,
    window: { total: 16_384, basis: "setting", stated: 32_768, statedBasis: "served" },
    sentence: "Context window: 16,384 tokens, set by LLM_CONTEXT_WINDOW. The server serves 32,768.",
  },
  {
    name: "served, with a setting that would raise it",
    stated: served(32_768),
    setting: 65_536,
    window: { total: 32_768, basis: "served", setting: 65_536 },
    sentence: "LLM_CONTEXT_WINDOW is 65,536 but the server serves 32,768. Using 32,768.",
  },
  {
    name: "served, with a setting that says the same",
    stated: served(32_768),
    setting: 32_768,
    window: { total: 32_768, basis: "served" },
    sentence: "Context window: 32,768 tokens, read from the model server.",
  },
  {
    name: "declared",
    stated: declared(1_000_000),
    window: { total: 1_000_000, basis: "declared" },
    sentence: "Context window: 1,000,000 tokens, as stated for this model.",
  },
  {
    name: "declared, with a smaller setting",
    stated: declared(1_000_000),
    setting: 200_000,
    window: { total: 200_000, basis: "setting", stated: 1_000_000, statedBasis: "declared" },
    sentence: "Context window: 200,000 tokens, set by LLM_CONTEXT_WINDOW.",
  },
  {
    name: "declared, with a larger setting",
    stated: declared(1_000_000),
    setting: 2_000_000,
    window: { total: 2_000_000, basis: "setting", stated: 1_000_000, statedBasis: "declared" },
    sentence: "Context window: 2,000,000 tokens, set by LLM_CONTEXT_WINDOW.",
  },
  {
    name: "nothing but the setting",
    setting: 65_536,
    window: { total: 65_536, basis: "setting" },
    sentence: "Context window: 65,536 tokens, set by LLM_CONTEXT_WINDOW.",
  },
  {
    name: "nothing at all",
    window: { total: 32_768, basis: "assumed" },
    sentence: "The model server does not state its window. Studio works with 32,768 tokens.",
  },
];

describe("what decides the window, and what the panel says about it", () => {
  test.each(ROWS.map((row) => [row.name, row] as const))("%s", (_name, row) => {
    const window = decideWindow(row.stated, "error", row.setting);

    expect(window).toEqual({ ...row.window, overflow: "error" });
    expect(windowSentence(window)).toBe(row.sentence);
  });

  test("how the server overflows is carried whatever decided the size", () => {
    expect(decideWindow(served(4_096), "silent").overflow).toBe("silent");
    expect(decideWindow(undefined, "silent", 16_384).overflow).toBe("silent");
    expect(decideWindow(undefined, "silent").overflow).toBe("silent");
  });

  test("a separate input limit is kept beside the total, whoever decided the total", () => {
    const stated: StatedWindow = { tokens: 1_050_000, basis: "declared", input: 922_000 };

    expect(decideWindow(stated, "error")).toEqual({
      total: 1_050_000,
      basis: "declared",
      input: 922_000,
      overflow: "error",
    });
    expect(decideWindow(stated, "error", 200_000).input).toBe(922_000);
  });

  test("the assumed size is the one the agent is tested from", () => {
    expect(ASSUMED_WINDOW_TOKENS).toBe(32_768);
  });

  test("a model that is not in memory has a sentence of its own", () => {
    expect(WINDOW_NOT_LOADED_SENTENCE).toBe("The window is read when the first question starts.");
  });
});
