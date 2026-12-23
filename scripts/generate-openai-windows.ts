#!/usr/bin/env bun
/**
 * Writes src/lib/agent/context/window/openai-windows.generated.json: the context window and the input limit of each
 * model OpenAI serves, by exact id, from https://models.dev/api.json (MIT, https://github.com/anomalyco/models.dev).
 *
 * OpenAI's own model list states no window, so the agent reads this one when the configured host is api.openai.com
 * (`readOpenAIWindow` in src/lib/agent/context/window/readers.ts). In the models.dev repository most OpenAI entries take
 * their limits from a base entry; the published document has them resolved, and an entry without a limit stops the
 * script. Run it when OpenAI releases a model, and commit the result.
 *
 * Run: bun run openai:windows
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { isRecord } from "@/lib/is-record";

export const OPENAI_WINDOWS_FILE = "src/lib/agent/context/window/openai-windows.generated.json";

const SOURCE = "https://models.dev/api.json";

/** The licence of models.dev, whole, as it asks of every copy. */
const NOTICE = [
  "MIT License",
  "",
  "Copyright (c) 2025 models.dev",
  "",
  'Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:',
  "",
  "The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.",
  "",
  'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.',
];

type Windows = Record<string, { context: number; input?: number }>;

/** The windows of the document's OpenAI models, sorted by id. A model without a text window has the limit zero. */
export function openaiWindowsFrom(catalogue: unknown): Windows {
  const provider = isRecord(catalogue) ? catalogue.openai : undefined;
  const models = isRecord(provider) && isRecord(provider.models) ? provider.models : {};
  const ids = Object.keys(models).sort();
  if (ids.length === 0) throw new Error(`${SOURCE} holds no OpenAI models; its shape may have changed`);

  const windows: Windows = {};
  for (const id of ids) {
    const entry = models[id];
    const limit = isRecord(entry) && isRecord(entry.limit) ? entry.limit : {};
    if (typeof limit.context !== "number") throw new Error(`"${id}" states no context limit in ${SOURCE}`);
    if (limit.context === 0) continue;
    windows[id] = { context: limit.context, ...(typeof limit.input === "number" ? { input: limit.input } : {}) };
  }
  return windows;
}

export function renderOpenAIWindows(models: Windows): string {
  const file = {
    generated: "GENERATED FILE - do not edit. Run: bun run openai:windows",
    source: SOURCE,
    notice: NOTICE,
    models,
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

if (import.meta.main) {
  const response = await fetch(SOURCE);
  if (!response.ok) throw new Error(`${SOURCE} answered ${response.status}`);
  const windows = openaiWindowsFrom(await response.json());
  writeFileSync(path.resolve(import.meta.dir, "..", OPENAI_WINDOWS_FILE), renderOpenAIWindows(windows));
  console.log(`${OPENAI_WINDOWS_FILE}: ${Object.keys(windows).length} models`);
}
