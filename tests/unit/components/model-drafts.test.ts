/**
 * What one edit of the AI model's card leaves of the other texts typed on it, what of them a save sends, and whether it
 * takes the saved key with it (src/components/admin/settings/model-drafts.ts, `changesOf` in src/hooks/use-admin-settings.ts).
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  modelDraftsAfter,
  modelProvider,
  removingTakesKey,
  savingRemovesKey,
} from "@/components/admin/settings/model-drafts";
import { changesOf } from "@/hooks/use-admin-settings";
import type { SettingTexts } from "@/components/admin/settings/setting-texts";
import type { SettingRow } from "@/lib/settings/answer";
import { type Model, modelRows, storedValue } from "../../helpers/settings-answer";

const PROVIDER = "LLM_PROVIDER";
const KEY = "LLM_API_KEY";
const MODEL = "LLM_MODEL";
const ADDRESS = "LLM_API_URL";
const EFFORT = "LLM_MODEL_EFFORT";
const WINDOW = "LLM_CONTEXT_WINDOW";
const GUARD = "DB_HTTP_BLOCK_PRIVATE_HOSTS";

const typedKey = randomUUID();

/** The drafts after an edit while no request runs. */
const edited = (edit: { name: string; text: string | null }, drafts: SettingTexts, rows: readonly SettingRow[]) =>
  modelDraftsAfter(edit, drafts, rows, false);

const WHOLE: Model = {
  saved: {
    [PROVIDER]: "openai",
    [MODEL]: "model-a",
    [ADDRESS]: "https://proxy.test/v1",
    [EFFORT]: "low",
    [WINDOW]: "9000",
  },
  key: true,
};

describe("another provider", () => {
  test("empties what belongs to the one before, and a save clears what was saved of it", () => {
    const rows = modelRows(WHOLE);
    const drafts = edited({ name: PROVIDER, text: "gemini" }, { [KEY]: typedKey, [MODEL]: "typed" }, rows);
    expect(drafts).toEqual({ [PROVIDER]: "gemini", [MODEL]: "", [ADDRESS]: "", [EFFORT]: "", [WINDOW]: "" });
    expect(changesOf(drafts, rows)).toEqual({
      set: { [PROVIDER]: "gemini" },
      unset: [MODEL, ADDRESS, EFFORT, WINDOW],
    });
  });

  test("sends what was typed after it, and clears nothing that was never saved", () => {
    const rows = modelRows({ saved: { [MODEL]: "model-a" } });
    let drafts = edited({ name: PROVIDER, text: "openai" }, {}, rows);
    expect(drafts).toEqual({ [PROVIDER]: "openai", [MODEL]: "" });
    drafts = edited({ name: MODEL, text: "model-b" }, drafts, rows);
    drafts = edited({ name: KEY, text: typedKey }, drafts, rows);
    expect(changesOf(drafts, rows)).toEqual({
      set: { [PROVIDER]: "openai", [KEY]: typedKey, [MODEL]: "model-b" },
      unset: [],
      keyFor: { provider: "openai", address: "" },
    });
  });

  test("the saved one again brings the saved values back and keeps no text typed for the other", () => {
    const rows = modelRows(WHOLE);
    const other = edited({ name: PROVIDER, text: "gemini" }, {}, rows);
    const typed = { ...other, [MODEL]: "gemini-x", [KEY]: typedKey };
    expect(edited({ name: PROVIDER, text: "openai" }, typed, rows)).toEqual({});
  });

  test("the default by its name, and its name for the default, is no other provider", () => {
    const typed = { [MODEL]: "typed", [KEY]: typedKey };
    expect(edited({ name: PROVIDER, text: "gemini" }, typed, modelRows())).toEqual({
      ...typed,
      [PROVIDER]: "gemini",
    });
    const rows = modelRows({ saved: { [PROVIDER]: "gemini", [MODEL]: "model-a" }, key: true });
    const drafts = edited({ name: PROVIDER, text: "" }, {}, rows);
    expect(drafts).toEqual({ [PROVIDER]: "" });
    expect(changesOf(drafts, rows)).toEqual({ set: {}, unset: [PROVIDER] });
    expect(savingRemovesKey(drafts, rows)).toBe(false);
  });

  test("a locked field is neither emptied nor sent", () => {
    const rows = modelRows({ ...WHOLE, environment: { [ADDRESS]: "https://other.test/v1" } });
    const drafts = edited({ name: PROVIDER, text: "gemini" }, {}, rows);
    expect(drafts).not.toHaveProperty(ADDRESS);
    expect(changesOf({ ...drafts, [ADDRESS]: "https://typed.test/v1" }, rows)).toEqual({
      set: { [PROVIDER]: "gemini" },
      unset: [MODEL, EFFORT, WINDOW],
    });
  });
});

describe("another provider while a save runs, whose outcome nobody knows yet", () => {
  test("back to the saved one keeps the saved texts as the last word, and never a key", () => {
    const { [PROVIDER]: provider, ...saved } = WHOLE.saved ?? {};
    const sentNow = { [PROVIDER]: "gemini", [MODEL]: "", [ADDRESS]: "", [EFFORT]: "", [WINDOW]: "", [KEY]: typedKey };
    const drafts = modelDraftsAfter({ name: PROVIDER, text: "openai" }, sentNow, modelRows(WHOLE), true);
    expect(drafts).toEqual({ [PROVIDER]: provider!, ...saved });
  });

  test("on to a third one empties also what only the running save stores", () => {
    const sentNow = { [PROVIDER]: "openai", [MODEL]: "model-b", [KEY]: typedKey };
    const drafts = modelDraftsAfter({ name: PROVIDER, text: "ollama" }, sentNow, modelRows(), true);
    expect(drafts).toEqual({ [PROVIDER]: "ollama", [MODEL]: "", [ADDRESS]: "", [EFFORT]: "", [WINDOW]: "" });
  });
});

test("a saved text the page does not show is no text of the field, so emptying the field clears it", () => {
  const rows = modelRows({ saved: { [MODEL]: "model-a" } }).map((row) =>
    row.stored === null ? row : { ...row, stored: { ...row.stored, value: null, held: null, inForce: false } },
  );
  const drafts = edited({ name: MODEL, text: "" }, {}, rows);
  expect(drafts).toEqual({ [MODEL]: "" });
  expect(changesOf(drafts, rows)).toEqual({ set: {}, unset: [MODEL] });
});

describe("whom a typed key is for", () => {
  const typed = { [KEY]: typedKey };
  const addressRow = (rows: SettingRow[], change: Partial<SettingRow>) =>
    rows.map((row) => (row.name === ADDRESS ? { ...row, ...change } : row));
  const HIDDEN = {
    ...storedValue({ inForce: false }),
    heldLeftOut: "its value cannot be used, and is not shown here.",
  };
  const saved = modelRows(WHOLE);
  const none = modelRows({ saved: { [PROVIDER]: "openai" } });
  const PROXY = "https://proxy.test/v1";
  const cases: [string, SettingTexts, SettingRow[], string | null][] = [
    ["the saved address", {}, saved, PROXY],
    [
      "a typed one, in the one form that is compared",
      { [ADDRESS]: " HTTPS://B.test:443/v1/ " },
      saved,
      "https://b.test/v1",
    ],
    ["none once the field is emptied", { [ADDRESS]: "" }, saved, ""],
    ["none where the provider's own is typed", { [ADDRESS]: "https://api.openai.com/v1/" }, saved, ""],
    [
      "a variable's",
      { [ADDRESS]: "https://b.test" },
      modelRows({ ...WHOLE, environment: { [ADDRESS]: PROXY } }),
      PROXY,
    ],
    ["a variable's that is not shown", {}, addressRow(none, { lockedBy: ADDRESS, value: null, isSet: true }), null],
    ["a saved one that is not shown", {}, addressRow(none, { stored: HIDDEN }), null],
    ["another typed over that", { [ADDRESS]: PROXY }, addressRow(none, { stored: HIDDEN }), PROXY],
    ["none once that is cleared", { [ADDRESS]: "" }, addressRow(none, { stored: HIDDEN }), ""],
    ["the saved one behind the private network guard", {}, addressRow(saved, { lockedBy: GUARD, value: null }), PROXY],
  ];

  test.each(cases)("%s", (_title, drafts, rows, address) => {
    expect(changesOf({ ...typed, ...drafts }, rows).keyFor).toEqual({ provider: "openai", address });
  });

  test("is said of nothing but a key that is sent", () => {
    const others: SettingTexts[] = [{}, { [MODEL]: "b" }, { [KEY]: "  " }];
    for (const drafts of others) {
      expect(changesOf(drafts, saved)).not.toHaveProperty("keyFor");
    }
  });
});

describe("any other field", () => {
  test("another address leaves the typed key and every other text", () => {
    const rows = modelRows(WHOLE);
    const drafts = edited({ name: ADDRESS, text: "https://b.test" }, { [KEY]: typedKey }, rows);
    const keyFor = { provider: "openai", address: "https://b.test" };
    expect(changesOf(drafts, rows)).toEqual({
      set: { [KEY]: typedKey, [ADDRESS]: "https://b.test" },
      unset: [],
      keyFor,
    });
  });

  test("an emptied field clears a saved value, and sends nothing where none is saved", () => {
    const rows = modelRows({ saved: { [MODEL]: "model-a" }, key: true });
    expect(changesOf({ [MODEL]: " ", [ADDRESS]: " ", [KEY]: "  " }, rows)).toEqual({ set: {}, unset: [MODEL] });
  });

  test("the saved text again, and none, is no change", () => {
    const rows = modelRows(WHOLE);
    expect(edited({ name: MODEL, text: "model-a" }, { [MODEL]: "x" }, rows)).toEqual({});
    expect(edited({ name: MODEL, text: null }, { [MODEL]: "x" }, rows)).toEqual({});
  });
});

test("the provider of the card is the chosen one, else the saved one, else the default, and a variable before all", () => {
  expect(modelProvider({}, modelRows())).toBe("gemini");
  expect(modelProvider({}, modelRows(WHOLE))).toBe("openai");
  expect(modelProvider({ [PROVIDER]: "" }, modelRows(WHOLE))).toBe("gemini");
  expect(modelProvider({ [PROVIDER]: "ollama" }, modelRows(WHOLE))).toBe("ollama");
  const locked = modelRows({ ...WHOLE, environment: { [PROVIDER]: "Custom" } });
  expect(modelProvider({ [PROVIDER]: "ollama" }, locked)).toBe("custom");
  // The server does not take the spaces off a variable, so this one names no provider.
  expect(modelProvider({}, modelRows({ environment: { [PROVIDER]: " openai " } }))).toBe("gemini");
});

describe("whether saving removes the saved key", () => {
  const own = { saved: { [PROVIDER]: "openai" }, key: true };
  const cases: [string, Record<string, string>, Model, boolean][] = [
    ["another provider", { [PROVIDER]: "ollama" }, own, true],
    ["another address", { [ADDRESS]: "https://b.test/v1" }, own, true],
    ["the provider's own address, typed", { [ADDRESS]: "https://API.openai.com/v1/" }, own, false],
    ["another spelling of the address", { [ADDRESS]: "https://PROXY.test:443/v1/" }, WHOLE, false],
    ["the address emptied", { [ADDRESS]: "" }, WHOLE, true],
    ["another model", { [MODEL]: "b" }, WHOLE, false],
    ["a new key with it", { [ADDRESS]: "https://b.test/v1", [KEY]: typedKey }, WHOLE, false],
    ["spaces for a key", { [PROVIDER]: "ollama", [KEY]: " " }, own, true],
    ["no key saved", { [ADDRESS]: "https://b.test/v1" }, { ...WHOLE, key: false }, false],
    [
      "an address a variable holds",
      { [ADDRESS]: "https://b.test/v1" },
      { ...WHOLE, environment: { [ADDRESS]: "https://c.test" } },
      false,
    ],
  ];
  for (const [title, drafts, model, removed] of cases) {
    test(title, () => expect(savingRemovesKey(drafts, modelRows(model))).toBe(removed));
  }
});

describe("whether removing a value behind the key's variable takes the saved key", () => {
  const behind = (saved: Record<string, string>, environment: Record<string, string> = {}, key = true) =>
    modelRows({ saved, key, environment: { [KEY]: "", ...environment } });

  test("a provider and an address other than the defaults do", () => {
    const rows = behind({ [PROVIDER]: "openai", [ADDRESS]: "https://b.test/v1" });
    expect([PROVIDER, ADDRESS].map((name) => removingTakesKey(name, rows))).toEqual([true, true]);
  });

  test("what the key was typed for without them does not, and without a saved key nothing does", () => {
    expect(removingTakesKey(PROVIDER, behind({ [PROVIDER]: "gemini" }))).toBe(false);
    expect(removingTakesKey(PROVIDER, behind({ [PROVIDER]: "openai" }, {}, false))).toBe(false);
  });

  test("a variable of the setting itself decides whom the key was typed for, in any letter case", () => {
    const rows = behind({ [ADDRESS]: "https://API.openai.com/v1/" }, { [PROVIDER]: "OpenAI" });
    expect(removingTakesKey(ADDRESS, rows)).toBe(false);
    const both = behind({ [ADDRESS]: "https://b.test/v1" }, { [ADDRESS]: "https://c.test/v1" });
    expect(removingTakesKey(ADDRESS, both)).toBe(false);
  });
});
