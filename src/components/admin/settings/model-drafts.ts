/**
 * How the fields of the AI model hang together: the address, the model, the effort and the context window describe one
 * model of one provider, and the key was typed for one provider and one address. The server decides what becomes of a
 * saved key (src/lib/settings/model-key.ts); this only says it before the save.
 */
import { comparedText, savedText, withText } from "@/hooks/use-admin-settings";
import { addressIdentity, DEFAULT_PROVIDER, providerOf } from "@/lib/llm/model-defaults";
import type { SettingRow } from "@/lib/settings/answer";

export type Drafts = Readonly<Record<string, string>>;

/** What describes a model of one provider, and so goes with the provider. */
const OF_ONE_PROVIDER = ["LLM_API_URL", "LLM_MODEL", "LLM_MODEL_EFFORT", "LLM_CONTEXT_WINDOW"];

const rowOf = (rows: readonly SettingRow[], name: string) => rows.find((row) => row.name === name);

/** The text of a field as the card shows it, a locked one as the server has it. */
function shownText(name: string, drafts: Drafts, rows: readonly SettingRow[]): string {
  const row = rowOf(rows, name);
  return row !== undefined && row.lockedBy !== null ? (row.value ?? "") : (drafts[name] ?? savedText(row));
}

/** The provider the card is about: the variable's, else the chosen one, else the saved one, else the default. */
export function modelProvider(drafts: Drafts, rows: readonly SettingRow[]): string {
  const row = rowOf(rows, "LLM_PROVIDER");
  const text = shownText("LLM_PROVIDER", drafts, rows);
  // The server reads a variable as it stands, so spaces around a name make it another one.
  if (row !== undefined && row.lockedBy !== null) return providerOf(text);
  return text.trim() === "" ? DEFAULT_PROVIDER : text.trim();
}

/** Whether a save of these drafts would leave the saved key without the provider or the address it was typed for. */
export function savingRemovesKey(drafts: Drafts, rows: readonly SettingRow[]): boolean {
  const isKeyTyped = (drafts.LLM_API_KEY ?? "").trim() !== "";
  if ((rowOf(rows, "LLM_API_KEY")?.stored ?? null) === null || isKeyTyped) return false;
  const [now, after] = [{}, drafts].map((typed) => {
    const provider = modelProvider(typed, rows);
    return `${provider} ${addressIdentity(shownText("LLM_API_URL", typed, rows), provider)}`;
  });
  return now !== after;
}

/** Whom a saved key was typed for, by what is saved without `gone`: a variable counts only for its own setting. */
function savedDestination(rows: readonly SettingRow[], gone?: string): string {
  const textOf = (name: string) => {
    const row = rowOf(rows, name);
    if (row !== undefined && row.lockedBy === name) return row.value ?? "";
    return name === gone ? "" : (row?.stored?.held ?? "");
  };
  const named = textOf("LLM_PROVIDER");
  const provider =
    rowOf(rows, "LLM_PROVIDER")?.lockedBy === "LLM_PROVIDER" ? providerOf(named) : named || DEFAULT_PROVIDER;
  return `${provider} ${addressIdentity(textOf("LLM_API_URL"), provider)}`;
}

/** Whether removing what is saved for `name` behind another variable takes the saved key with it. */
export function removingTakesKey(name: string, rows: readonly SettingRow[]): boolean {
  const isKeySaved = (rowOf(rows, "LLM_API_KEY")?.stored ?? null) !== null;
  return isKeySaved && savedDestination(rows) !== savedDestination(rows, name);
}

/**
 * The drafts after one edit of the card; null for a text that is dropped. Another provider empties what belongs to the
 * one before, a typed key with it, and the saved provider brings the saved values back. While a request runs, what it
 * leaves in the store is not known, so every text the edit decided stays a draft until the answer.
 */
export function modelDraftsAfter(
  edit: { readonly name: string; readonly text: string | null },
  drafts: Drafts,
  rows: readonly SettingRow[],
  isRunning: boolean,
): Drafts {
  const after = withText(drafts, { ...edit, saved: comparedText(rowOf(rows, edit.name)), isRunning });
  const provider = modelProvider(after, rows);
  if (provider === modelProvider(drafts, rows)) return after;
  const isOpen = (name: string) => rowOf(rows, name)?.lockedBy === null;
  const gone = new Set(["LLM_API_KEY", ...OF_ONE_PROVIDER].filter(isOpen));
  const left = Object.fromEntries(Object.entries(after).filter(([name]) => !gone.has(name)));
  const isSaved = provider === modelProvider({}, rows);
  const decided = OF_ONE_PROVIDER.filter(isOpen).flatMap((name) => {
    const row = rowOf(rows, name);
    const saved = comparedText(row);
    if (isSaved) return isRunning && saved !== null ? [[name, saved]] : [];
    return isRunning || (row?.stored ?? null) !== null ? [[name, ""]] : [];
  });
  return { ...left, ...Object.fromEntries(decided) };
}
