/** The words the page has for the value of a setting, the same wherever it shows one. */
import type { LLMProviderType } from "@/lib/llm/types";
import type { SettingRow } from "@/lib/settings/answer";
import { meaning, SWITCH } from "./SettingField";

export const PROVIDER_LABELS: Readonly<Record<LLMProviderType, string>> = {
  gemini: "Google Gemini (gemini)",
  openai: "OpenAI (openai)",
  ollama: "Ollama (ollama)",
  custom: "OpenAI-compatible server (custom)",
};

/** `text`, a value of the setting, in the words of its field, or as it is where the field has none for it. */
export function inFieldWords({ name, control }: Pick<SettingRow, "name" | "control">, text: string): string {
  if (control === null) return text;
  let words: Readonly<Record<string, string>> = {};
  if (control.kind === "switch") words = SWITCH;
  if (name === "LLM_PROVIDER") words = PROVIDER_LABELS;
  return Object.hasOwn(words, text) ? words[text] : (meaning(control, text) ?? text);
}
