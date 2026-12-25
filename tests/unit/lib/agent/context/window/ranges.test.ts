import { describe, expect, test } from "bun:test";
import { ASSUMED_WINDOW_TOKENS, type ModelWindow } from "@/lib/agent/context/window/model-window";
import {
  AGENT_MINIMUM_WINDOW,
  AGENT_TESTED_WINDOW,
  windowFix,
  windowRange,
  windowRangeSentence,
} from "@/lib/agent/context/window/ranges";

/** The three ranges of a served window (#3884): tested, works with a standing line, does not start. */

const served = (total: number): ModelWindow => ({ total, basis: "served", overflow: "error" });
const set = (total: number): ModelWindow => ({ total, basis: "setting", overflow: "error" });

describe("the ranges", () => {
  test("start at 16,384 and are tested from 32,768, which is also what an unstated window is taken for", () => {
    expect([AGENT_MINIMUM_WINDOW, AGENT_TESTED_WINDOW]).toEqual([16_384, 32_768]);
    expect(ASSUMED_WINDOW_TOKENS).toBe(AGENT_TESTED_WINDOW);
  });

  test.each([
    [1, "too-small"],
    [16_383, "too-small"],
    [16_384, "untested"],
    [32_767, "untested"],
    [32_768, "tested"],
    [1_000_000, "tested"],
  ] as const)("%p tokens are %s", (tokens, range) => {
    expect(windowRange(tokens)).toBe(range);
  });
});

describe("the sentence of a range", () => {
  test("nothing is said of a tested window, and of an assumed one", () => {
    expect(windowRangeSentence(served(32_768))).toBeNull();
    expect(windowRangeSentence({ total: ASSUMED_WINDOW_TOKENS, basis: "assumed" })).toBeNull();
  });

  test.each([16_384, 32_767])("%p tokens work, and the line says from where it is tested", (tokens) => {
    const n = tokens.toLocaleString("en-US");
    expect(windowRangeSentence(served(tokens))).toBe(`This model is served with ${n} tokens. We test from 32,768.`);
    expect(windowRangeSentence(set(tokens))).toBe(`LLM_CONTEXT_WINDOW is set to ${n} tokens. We test from 32,768.`);
  });

  test("under the minimum it says what is given, what is needed and what can go wrong", () => {
    expect(windowRangeSentence(served(4_096))).toBe(
      "The model server gives this model 4,096 tokens. The agent starts at 16,384 and is tested from 32,768. With 4,096, part of your question can be lost without an error.",
    );
    expect(windowRangeSentence(set(4_096))).toBe(
      "LLM_CONTEXT_WINDOW is set to 4,096 tokens. The agent starts at 16,384 and is tested from 32,768. With 4,096, part of your question can be lost without an error.",
    );
  });
});

describe("how to fix it", () => {
  const admin = { isAdministrator: true, settingInEnvironment: true };

  test("nothing is to be fixed from 32,768 on", () => {
    expect(windowFix(served(32_768), { ...admin, server: "ollama" })).toBeUndefined();
    expect(windowFix(served(32_767), { ...admin, server: "ollama" })).toBeDefined();
  });

  test("a person who is no administrator is sent to one, whatever decided the window", () => {
    for (const window of [served(4_096), set(4_096)]) {
      expect(windowFix(window, { ...admin, isAdministrator: false, server: "ollama" })).toBe(
        "Ask your administrator to raise it.",
      );
    }
  });

  test("the setting is named where it decided, and not the server behind it", () => {
    expect(windowFix(set(16_384), { ...admin, server: "ollama" })).toBe(
      "Raise LLM_CONTEXT_WINDOW or remove it, and restart Studio.",
    );
  });

  test("a setting that is not in the environment was saved on the page, and is raised there without a restart", () => {
    expect(windowFix(set(16_384), { ...admin, settingInEnvironment: false, server: "ollama" })).toBe(
      "Raise the context window on Admin, Settings, or clear it there.",
    );
  });

  test("an Ollama and a llama.cpp are told in their own words, and any other server in general ones", () => {
    expect(windowFix(served(4_096), { ...admin, server: "ollama" })).toBe(
      "Set OLLAMA_CONTEXT_LENGTH=32768 on the Ollama server and restart it.",
    );
    expect(windowFix(served(4_096), { ...admin, server: "llama.cpp" })).toBe(
      "Start llama.cpp with -c 32768, or with 32768 for each slot where you set -np.",
    );
    expect(windowFix(served(4_096), admin)).toBe(
      "Start the model server with a context window of at least 32,768 tokens.",
    );
  });
});
