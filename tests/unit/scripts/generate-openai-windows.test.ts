import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { OPENAI_WINDOWS_FILE, openaiWindowsFrom, renderOpenAIWindows } from "../../../scripts/generate-openai-windows";

/** The part of https://models.dev/api.json the generator reads. */
const catalogue = (models: Record<string, unknown>) => ({ openai: { id: "openai", models }, other: { models: {} } });

describe("the vendored list of OpenAI windows", () => {
  test("keeps the window and the input limit where there is one, sorted by id", () => {
    const windows = openaiWindowsFrom(
      catalogue({
        "gpt-b": { limit: { context: 1_050_000, input: 922_000, output: 128_000 } },
        "gpt-a": { limit: { context: 128_000, output: 16_384 } },
      }),
    );

    expect(windows).toEqual({ "gpt-a": { context: 128_000 }, "gpt-b": { context: 1_050_000, input: 922_000 } });
    expect(Object.keys(windows)).toEqual(["gpt-a", "gpt-b"]);
  });

  test("leaves out a model that has no text window, which the catalogue writes as zero", () => {
    expect(openaiWindowsFrom(catalogue({ "gpt-image": { limit: { context: 0, input: 0, output: 0 } } }))).toEqual({});
  });

  test.each([{}, { limit: {} }, { limit: { context: "128000" } }])("refuses an entry without a limit: %p", (entry) => {
    expect(() => openaiWindowsFrom(catalogue({ "gpt-a": entry }))).toThrow('"gpt-a" states no context limit');
  });

  test("refuses a document that holds no OpenAI models", () => {
    expect(() => openaiWindowsFrom({})).toThrow("no OpenAI models");
    expect(() => openaiWindowsFrom(catalogue({}))).toThrow("no OpenAI models");
  });

  test("the committed file is what the generator writes for its own content, with the licence notice", () => {
    const text = readFileSync(path.resolve(import.meta.dir, "../../..", OPENAI_WINDOWS_FILE), "utf8");
    const file = JSON.parse(text) as { models: Record<string, { context: number; input?: number }> };

    expect(renderOpenAIWindows(file.models)).toBe(text);
    expect(text).toContain("MIT License");
    expect(text).toContain("Copyright (c) 2025 models.dev");
    expect(Object.keys(file.models).length).toBeGreaterThan(20);
  });
});
