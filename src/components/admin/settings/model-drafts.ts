/**
 * How the fields of the AI model hang together: the address, the model, the effort and the context window describe one
 * model of one provider, and the key was typed for one provider and one address. The server decides what becomes of a
 * saved key (src/lib/settings/model-key.ts); this only says it before the save.
 */
import { addressIdentity, DEFAULT_PROVIDER, providerOf } from "@/lib/llm/model-defaults";
import type { SettingRow, ShownKeyPlace } from "@/lib/settings/answer";
import { comparedText, savedText, type SettingTexts, withText } from "./setting-texts";

export const MODEL_KEY = "LLM_API_KEY";

/** What describes a model of one provider, and so goes with the provider. */
const OF_ONE_PROVIDER = ["LLM_API_URL", "LLM_MODEL", "LLM_MODEL_EFFORT", "LLM_CONTEXT_WINDOW"];

const rowOf = (rows: readonly SettingRow[], name: string) => rows.find((row) => row.name === name);

/** The text of a field as the card shows it, a locked one as the server has it. */
function shownText(name: string, drafts: SettingTexts, rows: readonly SettingRow[]): string {
  const row = rowOf(rows, name);
  return row !== undefined && row.lockedBy !== null ? (row.value ?? "") : (drafts[name] ?? savedText(row));
}

/** The provider the card is about: the variable's, else the chosen one, else the saved one, else the default. */
export function modelProvider(drafts: SettingTexts, rows: readonly SettingRow[]): string {
  const row = rowOf(rows, "LLM_PROVIDER");
  const text = shownText("LLM_PROVIDER", drafts, rows);
  // The server reads a variable as it stands, so spaces around a name make it another one.
  if (row !== undefined && row.lockedBy !== null) return providerOf(text);
  return text.trim() === "" ? DEFAULT_PROVIDER : text.trim();
}

/**
 * The address a key is for, null where the card says that it is not shown. A variable counts only for its own setting:
 * behind any other the server keeps a key for the saved address.
 */
function shownAddress(drafts: SettingTexts, rows: readonly SettingRow[]): string | null {
  const row = rowOf(rows, "LLM_API_URL");
  if (row?.lockedBy === "LLM_API_URL") return row.value;
  const draft = row === undefined || row.lockedBy === null ? drafts.LLM_API_URL : undefined;
  return draft ?? comparedText(row);
}

/**
 * Whom a key typed or saved over these drafts goes to: the provider and the address the card shows. The page sends it
 * with a key and compares by it, so that a key goes to nobody else.
 */
export function shownDestination(drafts: SettingTexts, rows: readonly SettingRow[]): ShownKeyPlace {
  const provider = modelProvider(drafts, rows);
  const address = shownAddress(drafts, rows);
  return { provider, address: address === null ? null : addressIdentity(address, provider) };
}

function isSameDestination(one: ShownKeyPlace, other: ShownKeyPlace): boolean {
  return one.provider === other.provider && one.address === other.address;
}

/** Whether a key is typed; spaces are none. */
const isKeyTyped = (drafts: SettingTexts): boolean => (drafts[MODEL_KEY] ?? "").trim() !== "";

/**
 * The drafts once an answer with the rows `after` takes the place of the one with `before`: without a typed key that
 * would now go to another provider or address than the card showed. The same drafts where nothing has to go.
 */
export function withoutKeyForAnother(
  drafts: SettingTexts,
  before: readonly SettingRow[],
  after: readonly SettingRow[],
): SettingTexts {
  if (!isKeyTyped(drafts)) return drafts;
  if (isSameDestination(shownDestination(drafts, before), shownDestination(drafts, after))) return drafts;
  const { [MODEL_KEY]: _key, ...others } = drafts;
  return others;
}

/** Whether a save of these drafts would leave the saved key without the provider or the address it was typed for. */
export function savingRemovesKey(drafts: SettingTexts, rows: readonly SettingRow[]): boolean {
  if ((rowOf(rows, MODEL_KEY)?.stored ?? null) === null || isKeyTyped(drafts)) return false;
  return !isSameDestination(shownDestination({}, rows), shownDestination(drafts, rows));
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
  drafts: SettingTexts,
  rows: readonly SettingRow[],
  isRunning: boolean,
): SettingTexts {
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

/** Whether a typed key would go to another provider or address once `saved` are the saved texts of the settings in it. */
export function savedTextsMoveTypedKey(
  drafts: SettingTexts,
  rows: readonly SettingRow[],
  saved: SettingTexts,
): boolean {
  if (!isKeyTyped(drafts)) return false;
  return !isSameDestination(shownDestination(drafts, rows), shownDestination({ ...saved, ...drafts }, rows));
}
