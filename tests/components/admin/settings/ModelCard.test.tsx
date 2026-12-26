/**
 * The card of the AI model on Admin, Settings (src/components/admin/settings/ModelCard.tsx) with its fields: a setup typed
 * and saved in one go, what another provider or address does to the rest, the sign-in it needs, and that a typed key
 * is in its field and nowhere else. The rules between the fields are tests/unit/components/model-drafts.test.ts.
 */
import "../../../setup-dom";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { SettingsDraftsProvider } from "@/components/admin/settings/SettingsDrafts";
import { SettingsTab } from "@/components/admin/tabs/SettingsTab";
import type { SettingRow, SettingsAnswer, SettingsSave } from "@/lib/settings/answer";
import { type MockFetchResponse, mockGlobalFetch, restoreGlobalFetch } from "../../../helpers/mock-fetch";
import {
  limitRows,
  type Model,
  modelRows,
  SETTINGS_PATH,
  settingsAnswer,
  settingsRecord,
} from "../../../helpers/settings-answer";

const SIGN_IN = "Changing the key, the provider or the address needs a sign-in from the last 10 minutes.";
const OPENAI: Model = { saved: { LLM_PROVIDER: "openai", LLM_MODEL: "model-a" }, key: true };

const over = (model: Model = {}, more: Partial<SettingsAnswer> = {}) =>
  settingsAnswer({ settings: [...modelRows(model), ...limitRows()], ...more });
const THREE = ["Model provider", "API address", "API key"];
const version = (number: number) => ({ record: settingsRecord({ version: number }) });

let sent: SettingsSave[];
let gets: MockFetchResponse[];
let posts: (MockFetchResponse | Promise<MockFetchResponse>)[];
let signOut: MockFetchResponse;

const next = <Reply,>(replies: Reply[]) => (replies.length > 1 ? replies.shift()! : replies[0]!);

async function card(answer: SettingsAnswer) {
  gets = [{ json: answer }];
  const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
  const form = await view.findByRole("form", { name: "AI model" });
  const inside = within(form);
  const field = (label: string) => inside.getByLabelText(label) as HTMLInputElement;
  const type = (label: string, text: string) => fireEvent.change(field(label), { target: { value: text } });
  const choose = async (label: string, option: string) => {
    fireEvent.keyDown(field(label), { key: "ArrowDown" });
    fireEvent.click(await view.findByRole("option", { name: option }));
    await waitFor(() => expect(view.queryByRole("option")).toBeNull());
  };
  const save = inside.getByRole("button", { name: "Save AI model" });
  const submit = async () => {
    const before = sent.length;
    fireEvent.submit(form);
    await waitFor(() => expect(sent).toHaveLength(before + 1));
    await waitFor(() => expect(form.querySelector(".animate-spin")).toBeNull());
  };
  return { view, form, inside, field, type, choose, save, submit };
}

/** What a screen reader reads after the name of the field. */
function described(field: HTMLElement): string {
  const ids = field.getAttribute("aria-describedby")?.split(" ") ?? [];
  return ids.map((id) => document.getElementById(id)?.textContent ?? `(no element ${id})`).join("\n");
}

beforeEach(() => {
  sent = [];
  posts = [];
  signOut = { json: { success: true } };
  mockGlobalFetch({
    [SETTINGS_PATH]: async (request) => {
      if (request.method !== "POST") return next(gets);
      sent.push((await request.json()) as SettingsSave);
      return next(posts);
    },
    "/api/auth/logout": async () => signOut,
    "/api/auth/me": { json: { authenticated: true, user: { username: "admin", role: "admin" } } },
    "/api/storage/config": { json: { provider: "local", serverMode: false } },
  });
});

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
  localStorage.clear();
  window.sessionStorage.clear();
});

/** MCP is off on every server of these cases. */
const mcp = { on: false, sentence: null };

describe("the state of the model", () => {
  test("the first card of the page says what is missing", async () => {
    const sentence = "Gemini API key is required.";
    const off = { on: false, sentence };
    const { view, form } = await card(over({}, { states: { ai: off, agent: off, mcp } }));
    expect(view.getAllByRole("form")[0]).toBe(form);
    expect(within(form).getAllByText(sentence)).toHaveLength(1);
    expect(within(form).queryByText(/^Set up/)).toBeNull();
  });

  test("a saved value without a default behind it is cleared, not put on a default", async () => {
    const saved = { LLM_PROVIDER: "custom", LLM_API_URL: "https://models.test/v1", LLM_MODEL: "model-a" };
    const { inside, field } = await card(over({ saved }));
    expect(inside.getByRole("button", { name: "Use default for Model" })).not.toBeNull();
    expect(inside.queryByRole("button", { name: "Use default for API address" })).toBeNull();
    fireEvent.click(inside.getByRole("button", { name: "Clear API address" }));
    expect(field("API address").value).toBe("");
  });

  test("a choice that stands on its default names it once", async () => {
    const { field, choose } = await card(over());
    expect(field("Model provider").textContent).toBe("Default: Google Gemini (gemini)");
    expect(described(field("Model provider"))).not.toContain("Default:");
    await choose("Model provider", "OpenAI (openai)");
    expect(described(field("Model provider"))).toContain("Default: Google Gemini (gemini)");
  });

  test("a model that is set up is named", async () => {
    const { inside, view } = await card(over(OPENAI));
    expect(inside.getByText("Set up. Studio asks model-a at OpenAI.")).not.toBeNull();
    view.unmount();
    const own = await card(over({ saved: { LLM_PROVIDER: "custom", LLM_MODEL: "m" } }));
    expect(own.inside.getByText("Set up. Studio asks m at an OpenAI-compatible server.")).not.toBeNull();
    own.view.unmount();
    // A name that may hold a password is not shown.
    const hidden = modelRows(OPENAI).map((row) => (row.name === "LLM_MODEL" ? { ...row, value: null } : row));
    const third = await card(settingsAnswer({ settings: hidden }));
    expect(third.inside.getByText("Set up. Studio asks OpenAI.")).not.toBeNull();
  });
});

describe("a page that cannot be changed", () => {
  test("says what the card is for, and gives no advice for fields that are closed", async () => {
    const readOnly = { reason: "settings-local-storage", sentence: "Settings are read-only here." } as const;
    const { inside, field, form } = await card(over({}, { readOnly, signedInRecently: false }));
    expect(inside.getByText("The model the agent and the AI features ask.")).not.toBeNull();
    expect(form.textContent).not.toMatch(/Choose a provider|Needed\.|Leave it empty/);
    expect(described(field("API address"))).not.toContain("Studio does not check");
    expect(inside.queryByText(SIGN_IN)).toBeNull();
    expect(inside.queryByRole("button", { name: "Sign in again" })).toBeNull();
  });
});

describe("a setup", () => {
  test("that still lacks a part is not told as a success", async () => {
    const missing = "OpenAI API key is required.";
    const ai = { on: false, sentence: missing };
    const { choose, submit, inside, view } = await card(over());
    await choose("Model provider", "OpenAI (openai)");
    const states = { ai, agent: ai, mcp };
    posts = [{ json: over({ saved: { LLM_PROVIDER: "openai" } }, { ...version(4), states }) }];
    await submit();
    const told = inside.getByText(`The model cannot be asked yet: ${missing}`);
    expect(told.closest("[aria-live]")?.textContent).toStartWith("Saved. Version 4 is in force.");
    expect(inside.queryByText(/^People who have Studio open/)).toBeNull();
    view.unmount();

    const second = await card(over(OPENAI));
    posts = [{ json: over({ saved: OPENAI.saved }, { ...version(4), states }) }];
    fireEvent.click(second.inside.getByRole("button", { name: "Remove it: the saved API key" }));
    expect(await second.inside.findByText(`The model cannot be asked yet: ${missing}`)).not.toBeNull();
  });

  test("says who sees the change later only where the agent runs", async () => {
    const seenLater = "People who have Studio open see the change to the agent after they load the page again.";
    const { type, submit, inside, view } = await card(over(OPENAI));
    posts = [{ json: over({ saved: { ...OPENAI.saved, LLM_MODEL: "model-b" } }, version(4)) }];
    type("Model", "model-b");
    await submit();
    expect(inside.getByText(seenLater)).not.toBeNull();
    view.unmount();

    const second = await card(over(OPENAI));
    const states = { ai: { on: true, sentence: null }, agent: { on: false, sentence: null }, mcp };
    posts = [{ json: over({ saved: { ...OPENAI.saved, LLM_MODEL: "model-b" } }, { ...version(4), states }) }];
    second.type("Model", "model-b");
    await second.submit();
    expect(second.inside.getByText(/^Saved\. Version 4 is in force\./)).not.toBeNull();
    expect(second.inside.queryByText(seenLater)).toBeNull();
  });

  test("the address has no source where the chosen provider has none of its own", async () => {
    const { choose, field } = await card(over());
    const badge = () => field("API address").closest(".space-y-2")?.querySelector("code + *")?.textContent;
    expect(badge()).toBe("Default");
    await choose("Model provider", "OpenAI-compatible server (custom)");
    expect(badge()).toBeUndefined();
  });

  test("one save carries the whole of it", async () => {
    const key = randomUUID();
    const { choose, type, submit, inside, field } = await card(over());
    await choose("Model provider", "OpenAI-compatible server (custom)");
    type("API address", "http://model.test/v1");
    type("Model", "model-b");
    type("API key", key);
    const saved = { LLM_PROVIDER: "custom", LLM_API_URL: "http://model.test/v1", LLM_MODEL: "model-b" };
    posts = [{ json: over({ saved, key: true }, version(4)) }];
    await submit();
    const keyFor = { provider: "custom", address: "http://model.test/v1" };
    expect(sent).toEqual([{ baseVersion: 3, set: { ...saved, LLM_API_KEY: key }, unset: [], keyFor }]);
    expect(inside.getByText("Saved. Version 4 is in force.")).not.toBeNull();
    expect(
      inside.getByText("People who have Studio open see the change to the agent after they load the page again."),
    ).not.toBeNull();
    expect(field("API key").value).toBe("");
    expect(described(field("API key"))).toContain("A key is saved.");
  });

  test("the defaults and the hints follow the provider that is chosen", async () => {
    const { choose, field } = await card(over());
    expect(field("Model provider").textContent).toBe("Default: Google Gemini (gemini)");
    expect(field("Model").placeholder).toBe("gemini-2.5-flash");
    expect(described(field("API key"))).toContain("Needed.");
    await choose("Model provider", "Ollama (ollama)");
    expect(field("Model").placeholder).toBe("llama3.2");
    expect(field("API address").placeholder).toBe("http://localhost:11434/v1");
    expect(described(field("API key"))).toContain("Ollama Cloud needs one");
    expect(described(field("API key"))).toContain("An Ollama of your own needs none");
    expect(described(field("API address"))).toContain("https://ollama.com/v1 for Ollama Cloud");
    expect(described(field("API address"))).toContain("localhost is that container");
    await choose("Model provider", "OpenAI-compatible server (custom)");
    expect(field("API address").placeholder).toBe("");
    expect(described(field("API address"))).toContain("Needed.");
    expect(described(field("API address"))).toContain("Studio does not check where a host name leads.");
  });

  test("the effort can be chosen for the one provider that takes it, and a saved one can be cleared elsewhere", async () => {
    const { choose, field, view } = await card(over());
    expect(field("Reasoning effort").disabled).toBe(true);
    expect(described(field("Reasoning effort"))).toContain("Only OpenAI models take an effort.");
    await choose("Model provider", "OpenAI (openai)");
    expect(field("Reasoning effort").disabled).toBe(false);
    await choose("Reasoning effort", "low");
    await choose("Reasoning effort", "Not set");
    expect(field("Reasoning effort").textContent).toBe("Not set");
    view.unmount();
    const second = await card(over({ saved: { LLM_MODEL_EFFORT: "low" } }));
    expect(second.field("Reasoning effort").disabled).toBe(false);
  });

  test("a refused choice is named also where a variable holds the field", async () => {
    const problem = "LLM_MODEL_EFFORT applies to LLM_PROVIDER=openai only.";
    const { type, submit, field } = await card(over({ environment: { LLM_MODEL_EFFORT: "low" } }));
    type("Model", "m");
    posts = [
      {
        status: 400,
        json: { error: "Nothing was saved.", reason: "settings-invalid", problems: { LLM_MODEL_EFFORT: problem } },
      },
    ];
    await submit();
    expect(described(field("Reasoning effort"))).toContain(problem);
  });

  test("a stored choice this version does not know is shown as it is", async () => {
    const { field } = await card(over({ saved: { LLM_PROVIDER: "newer" } }));
    expect(field("Model provider").textContent).toBe("newer");
  });

  test("a variable is shown as the server reads it, spaces and all", async () => {
    const { field } = await card(over({ environment: { LLM_PROVIDER: " openai " } }));
    expect(field("Model provider").textContent).toBe(" openai ");
    expect(field("Model").placeholder).toBe("gemini-2.5-flash");
  });
});

describe("the saved key", () => {
  const GONE = "Saving removes the saved key.";

  test("what a field says about the others appears in a region that is there before it", async () => {
    const { form } = await card(over(OPENAI));
    const regions = [...form.querySelectorAll(".space-y-2 > [aria-live]")];
    expect(regions.length).toBeGreaterThan(0);
    // A region that is not displayed is not known to a screen reader, which then misses its first sentence.
    for (const region of regions) expect(region.className).not.toContain("hidden");
  });

  test("another address says that the key was typed for the old one, until a key is typed", async () => {
    const { type, field, submit } = await card(over(OPENAI));
    expect(described(field("API key"))).not.toContain(GONE);
    type("API address", "https://API.openai.com/v1/");
    expect(described(field("API key"))).not.toContain(GONE);
    type("API address", "https://b.test/v1");
    expect(described(field("API key"))).toContain(
      `The saved key was typed for another address. Type it again. ${GONE}`,
    );
    const key = randomUUID();
    type("API key", key);
    expect(described(field("API key"))).not.toContain(GONE);
    type("API address", "https://c.test/v1");
    expect(field("API key").value).toBe(key);
    posts = [{ json: over(OPENAI, version(4)) }];
    await submit();
    expect(sent[0]?.set).toEqual({ LLM_API_URL: "https://c.test/v1", LLM_API_KEY: key });
  });

  test("another provider says what a save clears, and takes a typed key out with a word", async () => {
    const { type, field, choose, submit, inside } = await card(over(OPENAI));
    type("API key", randomUUID());
    await choose("Model provider", "Google Gemini (gemini)");
    expect(field("API key").value).toBe("");
    expect(described(field("API key"))).toContain(
      "The key you typed was taken out, because the provider or the address changed. Type it again.",
    );
    expect(described(field("API key"))).toContain(`The saved key was typed for another provider. ${GONE}`);
    expect(described(field("Model provider"))).toContain(
      "Saving also clears what was saved for the other provider: Model.",
    );
    expect(field("Model").value).toBe("");
    // The note above says it of this field.
    expect(described(field("Model"))).toContain("Saved now: model-a");
    expect(described(field("Model"))).not.toContain("Not saved yet.");
    expect(described(field("Model provider"))).toContain("Not saved yet.");
    posts = [{ json: over({ saved: { LLM_PROVIDER: "gemini" } }, version(4)) }];
    await submit();
    expect(sent).toEqual([{ baseVersion: 3, set: { LLM_PROVIDER: "gemini" }, unset: ["LLM_MODEL"] }]);
    expect(inside.getByText("Saved. Version 4 is in force. Removed with it: API key.")).not.toBeNull();
    expect(described(field("API key"))).not.toContain("taken out");
  });

  test("the saved provider chosen again while the other one is saved is the last word", async () => {
    const { field, choose, form, save } = await card(over(OPENAI));
    await choose("Model provider", "Google Gemini (gemini)");
    let answer: (response: MockFetchResponse) => void = () => {};
    posts = [new Promise((resolve) => (answer = resolve))];
    fireEvent.submit(form);
    await waitFor(() => expect(sent).toHaveLength(1));
    await choose("Model provider", "OpenAI (openai)");
    expect(field("Model").value).toBe("model-a");
    await act(async () => answer({ json: over({ saved: { LLM_PROVIDER: "gemini" } }, version(4)) }));
    await waitFor(() => expect(save.getAttribute("aria-disabled")).toBe("false"));
    expect(field("Model provider").textContent).toBe("OpenAI (openai)");
    expect(field("Model").value).toBe("model-a");
    posts = [{ json: over({ saved: OPENAI.saved }, version(5)) }];
    fireEvent.submit(form);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({ baseVersion: 4, set: { LLM_PROVIDER: "openai", LLM_MODEL: "model-a" }, unset: [] });
  });

  test("the word about the key that was taken out goes with the next one typed", async () => {
    const { type, field, choose } = await card(over(OPENAI));
    type("API key", randomUUID());
    await choose("Model provider", "Google Gemini (gemini)");
    expect(described(field("API key"))).toContain("was taken out");
    type("API key", randomUUID());
    expect(described(field("API key"))).not.toContain("was taken out");
  });

  test("spaces are no new key, and a key that goes is not offered for replacement", async () => {
    const { type, field, choose, inside } = await card(over(OPENAI));
    expect(described(field("API key"))).toContain("Type another one to replace it.");
    await choose("Model provider", "Ollama (ollama)");
    type("API key", "  ");
    expect(described(field("API key"))).toContain(GONE);
    expect(described(field("API key"))).toContain("A key is saved. It is never shown.");
    expect(described(field("API key"))).not.toContain("Type another one to replace it.");
    expect(inside.queryByRole("button", { name: "Show the typed API key" })).toBeNull();
  });

  test("a key that does not open here may come back with the address it was typed for", async () => {
    const problem = "The saved key was typed for another provider or address, so Studio does not send it.";
    const rows = modelRows(OPENAI).map((row): SettingRow =>
      row.name === "LLM_API_KEY"
        ? { ...row, source: "unknown", isSet: false, problem, stored: { ...row.stored!, inForce: false } }
        : row,
    );
    const { type, field, form } = await card(settingsAnswer({ settings: rows }));
    expect(described(field("API key"))).toContain(problem);
    expect(within(form).getByText("Not used")).not.toBeNull();
    type("API address", "https://b.test/v1");
    expect(described(field("API key"))).toContain(
      "Saving removes the saved key, unless it was typed for this provider and address.",
    );
  });

  test("Remove it clears the key alone and gives the keyboard to its field", async () => {
    const { inside, field } = await card(over(OPENAI));
    posts = [{ json: over({ saved: OPENAI.saved }, version(4)) }];
    const button = inside.getByRole("button", { name: "Remove it: the saved API key" });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(sent).toEqual([{ baseVersion: 3, set: {}, unset: ["LLM_API_KEY"] }]));
    await waitFor(() => expect(document.activeElement).toBe(field("API key")));
    expect(inside.queryByText("A key is saved.")).toBeNull();
  });

  test("using a default changes the field and waits for the save, which can take the key with it", async () => {
    const { inside, field, submit } = await card(
      over({ saved: { ...OPENAI.saved, LLM_API_URL: "https://b.test/v1" }, key: true }),
    );
    fireEvent.click(inside.getByRole("button", { name: "Use default for API address" }));
    expect(sent).toEqual([]);
    expect(field("API address").value).toBe("");
    expect(document.activeElement).toBe(field("API address"));
    expect(described(field("API key"))).toContain(GONE);
    expect(inside.queryByRole("button", { name: "Use default for API address" })).toBeNull();
    posts = [{ json: over({ saved: OPENAI.saved }, version(4)) }];
    await submit();
    expect(sent).toEqual([{ baseVersion: 3, set: {}, unset: ["LLM_API_URL"] }]);
  });
});

describe("a typed key", () => {
  /** Every place a browser keeps a text for longer than the page is open. */
  const kept = () =>
    [
      JSON.stringify({ ...localStorage }),
      JSON.stringify({ ...window.sessionStorage }),
      document.cookie,
      location.href,
      JSON.stringify(history.state),
    ].join("\n");

  test("is hidden until it is asked for, and is no text of the page", async () => {
    const key = randomUUID();
    const { field, type, inside, form } = await card(over());
    expect(field("API key").type).toBe("password");
    expect(field("API key").autocomplete).toBe("new-password");
    expect(inside.queryByRole("button", { name: "Show the typed API key" })).toBeNull();
    type("API key", key);
    fireEvent.click(inside.getByRole("button", { name: "Show the typed API key" }));
    expect(field("API key").type).toBe("text");
    fireEvent.click(inside.getByRole("button", { name: "Hide the typed API key" }));
    expect(field("API key").type).toBe("password");
    expect(form.textContent).not.toContain(key);
  });

  test("the next one is hidden again, whatever became of the one that was shown", async () => {
    const { field, type, inside, submit, choose } = await card(over());
    const show = () => {
      type("API key", randomUUID());
      expect(field("API key").type).toBe("password");
      fireEvent.click(inside.getByRole("button", { name: "Show the typed API key" }));
      expect(field("API key").type).toBe("text");
    };
    show();
    type("API key", "");
    show();
    await choose("Model provider", "OpenAI (openai)");
    show();
    posts = [{ json: over(OPENAI, version(4)) }];
    await submit();
    show();
  });

  const refusals: [string, MockFetchResponse][] = [
    ["a refused value", { status: 400, json: { error: "No.", reason: "settings-invalid", problems: {} } }],
    ["a conflict", { status: 409, json: { error: "No.", reason: "settings-conflict", version: 8 } }],
    ["an old sign-in", { status: 403, json: { error: "No.", reason: "settings-sign-in-again" } }],
    ["an ended session", { status: 401, json: { error: "No.", code: "AUTH_REQUIRED" } }],
    ["a store that does not answer", { status: 503, json: { error: "No.", reason: "settings-store-unavailable" } }],
    ["a proxy's page", { status: 504, text: "<html></html>" }],
  ];
  for (const [title, refusal] of refusals) {
    test(`stays in its field and nowhere else after ${title}`, async () => {
      const key = randomUUID();
      const { type, submit, field } = await card(over());
      type("API key", key);
      posts = [refusal];
      await submit();
      expect(field("API key").value).toBe(key);
      expect(kept()).not.toContain(key);
    });
  }

  test("waits in its open field over a visit of another section, also when the sign-in is old by then", async () => {
    const key = randomUUID();
    const { view, type } = await card(over());
    type("API key", key);
    view.rerender(<p>Accounts</p>);
    expect(kept()).not.toContain(key);
    gets = [{ json: over({}, { signedInRecently: false }) }];
    view.rerender(<SettingsTab />);
    const field = (await view.findByLabelText("API key")) as HTMLInputElement;
    expect(field.value).toBe(key);
    expect(field.type).toBe("password");
    expect(THREE.map((label) => (view.getByLabelText(label) as HTMLInputElement).disabled)).toEqual([
      false,
      false,
      false,
    ]);
  });

  test("behind a variable that turned up meanwhile it is not written out", async () => {
    const key = randomUUID();
    const { type, submit, inside, form } = await card(over());
    type("API key", key);
    posts = [{ status: 409, json: { error: "Nothing was saved.", reason: "settings-locked" } }];
    gets = [{ json: over({ environment: { LLM_API_KEY: "" } }) }];
    await submit();
    expect(inside.getByText("You typed a key. It was not saved.")).not.toBeNull();
    expect(form.textContent).not.toContain(key);
    fireEvent.click(inside.getByRole("button", { name: "Remove it: what you typed for API key" }));
    expect(inside.queryByText("You typed a key. It was not saved.")).toBeNull();
  });
});

describe("a sign-in that is too old", () => {
  test("is said before anything is typed, and only the fields that need it are closed", async () => {
    const { inside, field, type, save, view } = await card(over(OPENAI, { signedInRecently: false }));
    expect(inside.getByText(SIGN_IN)).not.toBeNull();
    expect(THREE.map((label) => field(label).disabled)).toEqual([true, true, true]);
    expect((inside.getByRole("button", { name: /^Remove it/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(field("Model").disabled).toBe(false);
    type("Model", "model-c");
    expect(save.getAttribute("aria-disabled")).toBe("false");
    // With nothing typed it leads to the sign-in in this tab.
    type("Model", "model-a");
    const locationOf = Object.getOwnPropertyDescriptor(window, "location")!;
    const visited = { href: "", pathname: "/admin/settings", search: "" };
    Object.defineProperty(window, "location", { value: visited, writable: true, configurable: true });
    try {
      fireEvent.click(inside.getByRole("button", { name: "Sign in again" }));
      await waitFor(() => expect(visited.href).toBe("/login?next=%2Fadmin%2Fsettings"));
    } finally {
      Object.defineProperty(window, "location", locationOf);
    }
    expect(view.queryByRole("link", { name: /new tab/ })).toBeNull();
  });

  test("found at the save it keeps the key in its open field while the person signs in in another tab", async () => {
    const key = randomUUID();
    const { view, type, submit, field, inside, save } = await card(over());
    type("API key", key);
    const error = "Nothing was saved: this needs a sign-in from the last 10 minutes.";
    posts = [{ status: 403, json: { error, reason: "settings-sign-in-again" } }];
    await submit();
    expect(inside.getByText(`${error} Your text is still here.`)).not.toBeNull();
    expect(field("API key").disabled).toBe(false);

    const again = inside.getByRole("button", { name: "Sign in again" });
    again.focus();
    fireEvent.click(again);
    const link = await view.findByRole("link", { name: "Sign in again in a new tab" });
    expect(document.activeElement).toBe(link);
    expect(inside.queryByText(SIGN_IN)).toBeNull();
    expect(field("API key").value).toBe(key);

    // Back from the other tab.
    gets = [{ json: over({}, version(3)) }];
    // What has just been drawn listens only once its effects have run.
    await act(async () => {});
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(view.queryByRole("link", { name: "Sign in again in a new tab" })).toBeNull());
    expect(field("API key").value).toBe(key);
    expect(save.getAttribute("aria-disabled")).toBe("false");
    posts = [{ json: over({ key: true }, version(4)) }];
    await submit();
    expect(sent.at(-1)?.set).toEqual({ LLM_API_KEY: key });
  });

  test("the three fields open once the page knows of the new sign-in, and stay open when it grows old", async () => {
    const { field, type, inside } = await card(over(OPENAI, { signedInRecently: false }));
    type("Model", "model-c");
    posts = [{ status: 409, json: { error: "No.", reason: "settings-conflict", version: 4 } }];
    gets = [{ json: over(OPENAI, version(4)) }];
    fireEvent.submit(field("Model").closest("form")!);
    await waitFor(() => expect(THREE.map((label) => field(label).disabled)).toEqual([false, false, false]));
    expect(field("Model").value).toBe("model-c");

    posts = [{ status: 409, json: { error: "No.", reason: "settings-conflict", version: 5 } }];
    gets = [{ json: over(OPENAI, { ...version(5), signedInRecently: false }) }];
    fireEvent.submit(field("Model").closest("form")!);
    expect(await inside.findByText(SIGN_IN)).not.toBeNull();
    expect(THREE.map((label) => field(label).disabled)).toEqual([false, false, false]);
  });

  test("is not asked for where variables hold all three and nothing is saved behind them", async () => {
    const environment = { LLM_PROVIDER: "openai", LLM_API_KEY: "" };
    const first = await card(over({ environment }, { signedInRecently: false }));
    expect(first.inside.queryByText(SIGN_IN)).toBeNull();
    first.view.unmount();
    const second = await card(over({ saved: { LLM_PROVIDER: "ollama" }, environment }, { signedInRecently: false }));
    expect(second.inside.getByText(SIGN_IN)).not.toBeNull();
  });

  test("a sign-out that failed says so and keeps the key", async () => {
    const key = randomUUID();
    const { type, submit, field, inside } = await card(over());
    type("API key", key);
    posts = [{ status: 403, json: { error: "No.", reason: "settings-sign-in-again" } }];
    await submit();
    signOut = { status: 500, json: { error: "x" } };
    fireEvent.click(inside.getByRole("button", { name: "Sign in again" }));
    await inside.findByText(/could not sign you out/);
    expect(field("API key").value).toBe(key);
  });
});

describe("the context window", () => {
  const HINT = "The agent needs at least 16,384 tokens.";

  test("says what the agent needs, unless the variable closes the field", async () => {
    const open = await card(over(OPENAI));
    expect(described(open.field("Context window"))).toContain(HINT);
    open.view.unmount();
    const { field } = await card(over({ ...OPENAI, environment: { LLM_CONTEXT_WINDOW: "12" } }));
    expect(described(field("Context window"))).not.toContain(HINT);
  });
});

describe("a variable in the environment", () => {
  test("the key's leaves a saved provider and address unused, and the fields say what is used", async () => {
    const { field, inside } = await card(over({ ...OPENAI, environment: { LLM_API_KEY: "" } }));
    expect(inside.getByText("Set up. Studio asks model-a at Google Gemini.")).not.toBeNull();
    expect(field("Model provider").disabled).toBe(true);
    expect(described(field("Model provider"))).toContain(
      "LLM_API_KEY is set in the environment, so a provider saved here is not used. Studio uses Google Gemini. Set LLM_PROVIDER there for another one.",
    );
    expect(field("API address").disabled).toBe(true);
    expect(described(field("API address"))).toContain(
      "LLM_API_KEY is set in the environment, so an address saved here is not used. Studio uses https://generativelanguage.googleapis.com/v1beta. Set LLM_API_URL there for another one.",
    );
    expect(described(field("API key"))).toContain("Set by LLM_API_KEY in the environment.");
    expect(field("Model").disabled).toBe(false);
  });

  test("the key's leaves the default in the closed field of an address that is not set", async () => {
    const answer = over({ environment: { LLM_API_KEY: "" } });
    const byDefault = answer.settings.find(({ name }) => name === "LLM_API_URL")?.default;
    const { field } = await card(answer);
    expect(field("API address").disabled).toBe(true);
    expect(byDefault).toStartWith("https://");
    expect(field("API address").value).toBe(byDefault as string);
  });

  test("with the key's, a provider without an address of its own needs the address there", async () => {
    const { field } = await card(over({ environment: { LLM_PROVIDER: "custom", LLM_API_KEY: "" } }));
    expect(described(field("Model provider"))).toContain("Set by LLM_PROVIDER in the environment.");
    expect(described(field("API address"))).toContain("an address saved here is not used. Set LLM_API_URL there.");
  });

  test("removing what is saved behind the key's says that the saved key goes with it, where it does", async () => {
    const GOES = /It is used once LLM_API_KEY is gone from the environment\. The saved key goes with it\.$/;
    const behind = async (saved: Record<string, string>, key = true) => {
      const { inside, view } = await card(over({ saved, key, environment: { LLM_API_KEY: "" } }));
      const count = inside.queryAllByText(GOES).length;
      view.unmount();
      return count;
    };
    expect(await behind({ LLM_PROVIDER: "openai", LLM_API_URL: "https://b.test/v1" })).toBe(2);
    expect(await behind({ LLM_PROVIDER: "openai", LLM_API_URL: "https://b.test/v1" }, false)).toBe(0);
    // The default by its name is where the key was typed for anyway.
    expect(await behind({ LLM_PROVIDER: "gemini" })).toBe(0);
  });

  test("a saved provider and address behind the key's variable and their own name both", async () => {
    const destination = { LLM_PROVIDER: "custom", LLM_API_URL: "https://b.test/v1" };
    const { inside } = await card(over({ saved: destination, environment: { ...destination, LLM_API_KEY: "" } }));
    for (const [name, saved] of [
      ["LLM_PROVIDER", "OpenAI-compatible server (custom)"],
      ["LLM_API_URL", "https://b.test/v1"],
    ]) {
      const sentence = `"${saved}" is saved here. It is used once LLM_API_KEY and ${name} are gone from the environment.`;
      expect(inside.getByText(sentence), name).not.toBeNull();
    }
  });

  test("the guard of private addresses holds the address, and is named once", async () => {
    const guard = "DB_HTTP_BLOCK_PRIVATE_HOSTS";
    const sentence = `${guard} is on, so the address can only be set in the environment, as LLM_API_URL.`;
    const rows = (problem: string | null) =>
      modelRows().map((row) => (row.name === "LLM_API_URL" ? { ...row, lockedBy: guard, problem } : row));
    const first = await card(settingsAnswer({ settings: rows(null) }));
    expect(described(first.field("API address"))).toContain(sentence);
    first.view.unmount();
    const { field } = await card(settingsAnswer({ settings: rows(`${guard} is on, says the server.`) }));
    expect(described(field("API address"))).not.toContain(sentence);
    expect(described(field("API address"))).toContain("says the server.");
  });
});

test("that the store's key lies beside it is said at the key, and not in the list of the page", async () => {
  const sentence = "The key that opens the store lies in the same directory as the store.";
  const warnings = [{ id: "key-beside-store", sentence }] as const;
  const { field, view } = await card(over({}, { warnings }));
  expect(described(field("API key"))).toContain(sentence);
  expect(view.getAllByText(sentence)).toHaveLength(1);
  expect(view.queryByRole("list", { name: "Warnings about the settings store" })).toBeNull();
});
