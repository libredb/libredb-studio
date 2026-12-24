/**
 * Test connection on the card of the AI model (src/components/admin/settings/ModelTest.tsx), on the whole page: what it
 * sends, what a person reads for each answer, and when a result or a running test goes. The route is
 * tests/api/admin/settings-model-test.test.ts.
 */
import "../../../setup-dom";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { SettingsDraftsProvider } from "@/components/admin/settings/SettingsDrafts";
import { SettingsTab } from "@/components/admin/tabs/SettingsTab";
import type { ModelTestAnswer, SettingsAnswer, SettingsModelTest, SettingsSave } from "@/lib/settings/answer";
import { type MockFetchResponse, mockGlobalFetch, restoreGlobalFetch } from "../../../helpers/mock-fetch";
import {
  limitRows,
  type Model,
  modelRows,
  SETTINGS_PATH,
  settingsAnswer,
  settingsRecord,
} from "../../../helpers/settings-answer";

const OPENAI: Model = { saved: { LLM_PROVIDER: "openai", LLM_MODEL: "model-a" }, key: true };
const TESTING = "Testing. A model that has to be loaded first can take a minute.";
const CHANGED = "The test was cancelled, because the settings changed.";
const NOTHING_SENT: SettingsModelTest = { baseVersion: 3, set: {}, unset: [] };

const over = (model: Model = {}, more: Partial<SettingsAnswer> = {}) =>
  settingsAnswer({ settings: [...modelRows(model), ...limitRows()], ...more });
const version = (number: number) => ({ record: settingsRecord({ version: number }) });
const found = (result: ModelTestAnswer["result"], sentence: string): MockFetchResponse => ({
  json: { result, sentence } satisfies ModelTestAnswer,
});
const refusal = (status: number, reason: string, error: string, more: object = {}): MockFetchResponse => ({
  status,
  json: { error, reason, ...more },
});

type Reply = MockFetchResponse | Error | Promise<MockFetchResponse>;
/** What reading the settings answers: the page's settings, or that they could not be read. */
let page: SettingsAnswer | MockFetchResponse;
let saveReply: MockFetchResponse;
let saves: SettingsSave[];
let replies: Reply[];
let tests: { readonly body: unknown; readonly signal: AbortSignal }[];

beforeEach(() => {
  saves = [];
  tests = [];
  replies = [];
  mockGlobalFetch({
    [`${SETTINGS_PATH}/model-test`]: async (request) => {
      tests.push({ body: await request.json(), signal: request.signal });
      const reply = await replies.shift();
      if (reply === undefined) throw new Error("The test gave no answer for this request.");
      if (reply instanceof Error) throw reply;
      return reply;
    },
    [SETTINGS_PATH]: async (request) => {
      if (request.method !== "POST") return "record" in page ? { json: page } : page;
      saves.push((await request.json()) as SettingsSave);
      return saveReply;
    },
  });
});

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
  localStorage.clear();
  window.sessionStorage.clear();
});

async function card(answer: SettingsAnswer = over(OPENAI)) {
  page = answer;
  const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
  const form = await view.findByRole("form", { name: "AI model" });
  const inside = within(form);
  const field = (label: string) => inside.getByLabelText(label) as HTMLInputElement;
  const type = (label: string, text: string) => fireEvent.change(field(label), { target: { value: text } });
  const button = inside.getByRole("button", { name: "Test connection" });
  const region = button.parentElement!.nextElementSibling as HTMLElement;
  /** Presses the button, and waits for the answer. */
  const press = async (reply: Reply) => {
    replies.push(reply);
    fireEvent.click(button);
    await waitFor(() => expect(region.textContent).not.toBe(TESTING));
  };
  /** Presses the button and leaves the test running; the returned function answers it. */
  const start = async () => {
    const { promise, resolve } = Promise.withResolvers<MockFetchResponse>();
    replies.push(promise);
    const before = tests.length;
    fireEvent.click(button);
    await waitFor(() => expect(tests).toHaveLength(before + 1));
    return async (reply: MockFetchResponse) => {
      await act(async () => {
        resolve(reply);
        await Bun.sleep(5);
      });
    };
  };
  const choose = async (label: string, option: string) => {
    fireEvent.click(field(label));
    fireEvent.click(await view.findByRole("option", { name: option }));
  };
  return { view, form, inside, field, type, choose, button, region, press, start };
}

describe("what is tested", () => {
  test("is what a save would send, a typed key and a cleared field included", async () => {
    const key = randomUUID();
    const { type, press, form } = await card(over({ saved: { ...OPENAI.saved, LLM_CONTEXT_WINDOW: "40000" } }));
    type("Model", "model-b");
    type("Context window", "");
    type("API key", key);
    await press(found("ready", "It works."));
    const set = { LLM_MODEL: "model-b", LLM_API_KEY: key };
    const keyFor = { provider: "openai", address: "" };
    expect(tests[0].body).toEqual({ baseVersion: 3, set, unset: ["LLM_CONTEXT_WINDOW"], keyFor });
    saveReply = { json: over(OPENAI, version(4)) };
    fireEvent.submit(form);
    await waitFor(() => expect<unknown[]>(saves).toEqual([tests[0].body]));
  });

  test("another provider goes with what it clears, as in a save", async () => {
    const { choose, press, form } = await card();
    await choose("Model provider", "Ollama (ollama)");
    await press(found("ready", "It works."));
    expect(tests[0].body).toEqual({ baseVersion: 3, set: { LLM_PROVIDER: "ollama" }, unset: ["LLM_MODEL"] });
    saveReply = { json: over({ saved: { LLM_PROVIDER: "ollama" } }, version(4)) };
    fireEvent.submit(form);
    await waitFor(() => expect<unknown[]>(saves).toEqual([tests[0].body]));
  });

  test("names the version the page shows, and after a conflict the one it read then", async () => {
    const { press, type, inside, region, field } = await card();
    type("Model", "model-b");
    await press(refusal(409, "settings-conflict", "Nothing was tested: the stored settings are at version 4 now."));
    page = over(OPENAI, version(4));
    fireEvent.click(inside.getByRole("button", { name: "Load again" }));
    await waitFor(() => expect(region.textContent).toStartWith("Version 4"));
    expect(field("Model").value).toBe("model-b");
    await press(found("ready", "It works."));
    const change = { set: { LLM_MODEL: "model-b" }, unset: [] };
    expect(tests.map(({ body }) => body)).toEqual([
      { baseVersion: 3, ...change },
      { baseVersion: 4, ...change },
    ]);
  });

  test("is what is in force where nothing is typed", async () => {
    const { press, region } = await card();
    await press(found("ready", "It works."));
    expect(tests[0].body).toEqual(NOTHING_SENT);
    expect(region.textContent).toBe("Works: It works.");
  });

  test("is what is in force where the page cannot be changed", async () => {
    const readOnly = { reason: "settings-local-storage", sentence: "Settings are read-only here." } as const;
    const { press, button, region } = await card(over({}, { readOnly }));
    expect((button as HTMLButtonElement).disabled).toBe(false);
    await press(found("ready", "It works."));
    expect(tests[0].body).toEqual(NOTHING_SENT);
    expect(region.textContent).toBe("Works: It works.");
  });

  test("over a record that is not in force it is not what was typed before, and says so", async () => {
    const { type, press, region, inside } = await card();
    type("Model", "model-b");
    page = over(OPENAI, { record: settingsRecord({ state: "refused", reason: "changed", sentence: "Not in force." }) });
    await press(refusal(409, "settings-record-refused", "Nothing was tested: the stored settings are not in force."));
    fireEvent.click(inside.getByRole("button", { name: "Load again" }));
    await waitFor(() => expect(region.textContent).toBe("Not in force."));
    await press(found("ready", "It works."));
    expect(tests[1].body).toEqual(NOTHING_SENT);
    expect(region.textContent).toBe(
      "Works: It works. This is the model Studio uses now, without what you typed on the page.",
    );
  });
});

describe("what a person reads", () => {
  test.each([
    ["ready", "Works: ", "lucide-circle-check", " Nothing is saved yet."],
    ["no-tools", "Works with a limit: ", "lucide-triangle-alert", " Nothing is saved yet."],
    ["unsuitable", "Failed: ", "lucide-circle-x", ""],
    ["request-refused", "Failed: ", "lucide-circle-x", ""],
    ["key-refused", "Failed: ", "lucide-circle-x", ""],
    ["redirected", "Failed: ", "lucide-circle-x", ""],
    ["not-found", "Failed: ", "lucide-circle-x", ""],
    ["rate-limited", "Failed: ", "lucide-circle-x", ""],
    ["timeout", "Failed: ", "lucide-circle-x", ""],
    ["configuration", "Failed: ", "lucide-circle-x", ""],
    ["unreachable", "Failed: ", "lucide-circle-x", ""],
  ] as const)("%s", async (result, word, sign, more) => {
    const { type, press, region } = await card();
    // There before its first sentence, or a screen reader does not read it out.
    expect([region.getAttribute("aria-live"), region.textContent]).toEqual(["polite", ""]);
    type("Model", "model-b");
    await press(found(result, "What the server found."));
    expect(region.textContent).toBe(`${word}What the server found.${more}`);
    // The word is for a screen reader; the sign is for the eye.
    expect(region.querySelector(".sr-only")?.textContent).toBe(word);
    const drawn = region.querySelector("svg")!;
    expect([drawn.getAttribute("aria-hidden"), drawn.classList.contains(sign)]).toEqual(["true", true]);
  });

  test("a value that cannot be used is named at its field, as a save names it", async () => {
    const { type, press, region, field } = await card();
    type("API address", "models");
    const problem = "Type an address that begins with http:// or https://.";
    const error = "Nothing was tested: some values cannot be used.";
    const problems = { LLM_API_URL: problem };
    await press(refusal(400, "settings-invalid", error, { problems }));
    expect(region.textContent).toBe(`Failed: ${error}`);
    expect(field("API address").getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById("setting-LLM_API_URL-refused")?.textContent).toBe(problem);
    type("API address", "http://models.test/v1");
    expect(region.textContent).toBe("");
    expect(field("API address").getAttribute("aria-invalid")).toBe("false");
  });

  test("a refused value leaves the mark at the field of another card, and a second refusal replaces its own", async () => {
    const { view, type, press, field } = await card();
    const other = view.getByRole("form", { name: "File limits" });
    const upload = within(other).getByLabelText("Largest upload");
    fireEvent.change(upload, { target: { value: "x" } });
    const problems = { OBJECT_UPLOAD_MAX_BYTES: "Type a whole number." };
    saveReply = refusal(400, "settings-invalid", "Nothing was saved: some values cannot be used.", { problems });
    fireEvent.submit(other);
    await waitFor(() => expect(upload.getAttribute("aria-invalid")).toBe("true"));
    type("API address", "models");
    const refused = (name: string) =>
      refusal(400, "settings-invalid", "Nothing was tested.", { problems: { [name]: "Not this one." } });
    const marked = () => [upload, field("API address"), field("Model")].map((at) => at.getAttribute("aria-invalid"));
    await press(refused("LLM_API_URL"));
    expect(marked()).toEqual(["true", "true", "false"]);
    await press(refused("LLM_MODEL"));
    expect(marked()).toEqual(["true", "false", "true"]);
  });

  test("a sign-in that is too old is asked for on the card, and the typed key stays", async () => {
    const key = randomUUID();
    const { type, press, region, field, inside } = await card();
    type("API key", key);
    const error = "Nothing was tested: this needs a sign-in from the last 10 minutes.";
    await press(refusal(403, "settings-sign-in-again", error));
    expect(region.textContent).toBe(`Failed: ${error}`);
    expect(inside.getByRole("button", { name: "Sign in again" })).not.toBeNull();
    // Reading the settings again would not help.
    expect(inside.queryByRole("button", { name: "Load again" })).toBeNull();
    expect([field("API key").value, field("API key").disabled]).toEqual([key, false]);
  });

  test("an ended session is told as after a save, once", async () => {
    const { type, press, region, inside, field } = await card();
    type("Model", "model-b");
    await press({ status: 401, json: { error: "Authentication required", code: "AUTH_REQUIRED" } });
    expect(region.textContent).toBe("");
    expect(inside.getByText(/^Your session has ended\. Your text is still here/)).not.toBeNull();
    expect(inside.getAllByRole("link", { name: "Sign in again in a new tab" })).toHaveLength(1);
    expect(field("Model").value).toBe("model-b");
  });

  test("a refusal because of what the page does not show yet offers to read the settings again", async () => {
    const { type, press, region, inside, field } = await card();
    type("Model", "model-b");
    await press(refusal(409, "settings-locked", "Nothing was tested: LLM_MODEL is set.", { names: ["LLM_MODEL"] }));
    page = over({ ...OPENAI, environment: { LLM_MODEL: "model-e" } });
    fireEvent.click(inside.getByRole("button", { name: "Load again" }));
    await waitFor(() => expect(field("Model").value).toBe("model-e"));
  });

  test.each<[string, Reply, string]>([
    ["a limit", { status: 429, json: { error: "Too many requests." } }, "Too many requests."],
    ["a server in front that is busy", { status: 503, text: "" }, "HTTP 503 came from something in front of Studio"],
    ["a proxy's page", { status: 504, text: "<html>" }, "HTTP 504 came from something in front of Studio"],
    ["an answer of another kind", { json: { result: "ready" } }, "Studio's server did not answer as expected."],
    ["no way to Studio", new Error("down"), "Studio could not be reached (down)."],
  ])("%s", async (_which, reply, sentence) => {
    const { press, region, inside } = await card();
    await press(reply);
    expect(region.textContent).toStartWith(`Failed: ${sentence}`);
    expect(inside.queryByRole("button", { name: "Load again" })).toBeNull();
  });
});

describe("Load again", () => {
  const CONFLICT = refusal(409, "settings-conflict", "Nothing was tested: the stored settings are at version 7 now.");

  /** Has a test refused and reads the settings again with the keyboard; `answer` is what they are then. */
  async function loadAgain(answer: typeof page) {
    const shown = await card();
    await shown.press(CONFLICT);
    page = answer;
    const load = shown.inside.getByRole("button", { name: "Load again" });
    load.focus();
    fireEvent.click(load);
    await waitFor(() => expect(shown.button.getAttribute("aria-disabled")).toBe("false"));
    return shown;
  }

  test.each<[string, Partial<SettingsAnswer>, string]>([
    ["who saved it", version(7), "Version 7, saved by admin@example.com, is shown now."],
    ["no name where there is none", { record: settingsRecord({ version: 7, by: null }) }, "Version 7 is shown now."],
    [
      "that nothing is saved",
      { record: settingsRecord({ state: "empty", version: 0, by: null, at: null }) },
      "The settings were read again.",
    ],
    [
      "what is wrong with the store",
      { record: settingsRecord({ version: 7, sentence: "These are the last values Studio read." }) },
      "These are the last values Studio read.",
    ],
  ])("says what was read: %s", async (_which, more, sentence) => {
    const { region } = await loadAgain(over(OPENAI, more));
    await waitFor(() => expect(region.textContent).toBe(sentence));
  });

  test("keeps the keyboard in the card, on Test connection", async () => {
    const { button, region } = await loadAgain(over(OPENAI, version(7)));
    await waitFor(() => expect(region.textContent).toStartWith("Version 7"));
    expect(document.activeElement).toBe(button);
  });

  test("its sentence goes with a changed field, and with the next test", async () => {
    const { region, type, start } = await loadAgain(over(OPENAI, version(7)));
    await waitFor(() => expect(region.textContent).toStartWith("Version 7"));
    const answer = await start();
    expect(region.textContent).toBe(TESTING);
    await answer(CONFLICT);
    fireEvent.click(within(region.parentElement!).getByRole("button", { name: "Load again" }));
    await waitFor(() => expect(region.textContent).toStartWith("Version 7"));
    type("Model", "model-b");
    expect(region.textContent).toBe("");
  });

  test("says in the card that the settings could not be read, and offers it there again", async () => {
    const { region, inside } = await loadAgain({ status: 500, json: { error: "Down." } });
    expect(await inside.findByText("The settings could not be read. Down.")).not.toBeNull();
    expect(region.textContent).toBe("");
    page = over(OPENAI, version(7));
    fireEvent.click(inside.getByRole("button", { name: "Load again" }));
    await waitFor(() => expect(inside.queryByText(/could not be read/)).toBeNull());
  });

  test("says in the card that the session has ended", async () => {
    const { region, inside } = await loadAgain({ status: 401, json: { error: "Authentication required" } });
    expect(await inside.findByText(/^Your session has ended\./)).not.toBeNull();
    expect(region.textContent).toBe("");
  });
});

test.each<[string, Model]>([
  ["address", { saved: { ...OPENAI.saved, LLM_API_URL: "http://models.test/v1" } }],
  ["provider", { saved: { LLM_PROVIDER: "gemini", LLM_MODEL: "model-g" } }],
])("a key typed before somebody saved another %s is in no test of it", async (_which, model) => {
  const key = randomUUID();
  const { type, press, region, field, inside } = await card();
  type("API key", key);
  await press(refusal(409, "settings-conflict", "Nothing was tested: the stored settings are at version 4 now."));
  page = over(model, version(4));
  fireEvent.click(inside.getByRole("button", { name: "Load again" }));
  await waitFor(() => expect(region.textContent).toStartWith("Version 4"));
  expect(field("API key").value).toBe("");
  await press(found("ready", "It works."));
  expect(tests[1].body).toEqual({ ...NOTHING_SENT, baseVersion: 4 });
});

describe("while a test runs", () => {
  test("a second click sends nothing, and Save stays possible", async () => {
    const { button, region, start, type, inside } = await card();
    type("Model", "model-b");
    const answer = await start();
    expect(region.textContent).toBe(TESTING);
    // Dimmed and not disabled, which would take the keyboard away from it.
    expect([button.getAttribute("aria-disabled"), (button as HTMLButtonElement).disabled]).toEqual(["true", false]);
    fireEvent.click(button);
    fireEvent.click(button);
    expect(inside.getByRole("button", { name: "Save AI model" }).getAttribute("aria-disabled")).toBe("false");
    expect(tests.map(({ signal }) => signal.aborted)).toEqual([false]);
    await answer(found("ready", "It works."));
    expect(tests).toHaveLength(1);
    expect(button.getAttribute("aria-disabled")).toBe("false");
  });

  test("Cancel ends the request, and gives the keyboard back to the button", async () => {
    const { button, region, start, inside, press, type } = await card();
    type("Model", "model-b");
    const answer = await start();
    const cancel = inside.getByRole("button", { name: "Cancel" });
    // Not one that submits, which would save what is typed.
    expect(cancel.getAttribute("type")).toBe("button");
    cancel.focus();
    fireEvent.click(cancel);
    expect(saves).toEqual([]);
    expect(tests[0].signal.aborted).toBe(true);
    expect(region.textContent).toBe("The test was cancelled.");
    expect(inside.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(document.activeElement).toBe(button);
    await answer(found("ready", "Too late."));
    expect(region.textContent).toBe("The test was cancelled.");
    await press(found("ready", "It works."));
    expect(region.textContent).toBe("Works: It works. Nothing is saved yet.");
  });

  test("the answer gives the keyboard back only from Cancel, and does not move the page", async () => {
    const { button, start, inside, field } = await card();
    const focused: (FocusOptions | undefined)[] = [];
    const focus = button.focus.bind(button);
    button.focus = (options) => {
      focused.push(options);
      focus(options);
    };
    const first = await start();
    inside.getByRole("button", { name: "Cancel" }).focus();
    await first(found("ready", "It works."));
    expect(document.activeElement).toBe(button);
    expect(focused).toEqual([{ preventScroll: true }]);

    const second = await start();
    field("Model").focus();
    await second(found("ready", "It works."));
    expect(document.activeElement).toBe(field("Model"));

    // A click on an empty place: nothing has the keyboard, and the person reads somewhere else.
    const third = await start();
    field("Model").blur();
    await third(found("ready", "It works."));
    expect(document.activeElement).toBe(document.body);
    expect(focused).toHaveLength(1);
  });

  test("a changed field ends it and says why, until the next change", async () => {
    const { region, start, type } = await card();
    const answer = await start();
    type("Model", "model-b");
    expect(tests[0].signal.aborted).toBe(true);
    expect(region.textContent).toBe(CHANGED);
    // An answer that was on its way changes nothing on the page.
    await answer(refusal(400, "settings-invalid", "No.", { problems: { LLM_MODEL: "Not this one." } }));
    expect(region.textContent).toBe(CHANGED);
    expect(document.getElementById("setting-LLM_MODEL-refused")).toBeNull();
    type("Model", "model-c");
    expect(region.textContent).toBe("");
  });

  test("a field of another card does not", async () => {
    const { region, start, view } = await card();
    const answer = await start();
    fireEvent.change(view.getByLabelText("Largest upload"), { target: { value: "5" } });
    await answer(found("ready", "It works."));
    expect(region.textContent).toBe("Works: It works.");
  });

  test("leaving the section ends the request", async () => {
    const { start, view } = await card();
    await start();
    view.unmount();
    expect(tests[0].signal.aborted).toBe(true);
  });
});

describe("a result", () => {
  test("goes with the values it was made with, and does not come back with them", async () => {
    const { region, press, type } = await card();
    await press(found("ready", "It works."));
    type("Model", "model-b");
    expect(region.textContent).toBe("");
    type("Model", "model-a");
    expect(region.textContent).toBe("");
  });

  test("goes when a saved field is emptied", async () => {
    const { region, press, type } = await card();
    await press(found("ready", "It works."));
    type("Model", "");
    expect(region.textContent).toBe("");
  });

  const inEnvironment = (model: string): Model => ({ ...OPENAI, environment: { LLM_MODEL: model } });
  test.each<[string, Model, Model]>([
    ["another value in the environment", inEnvironment("model-e"), inEnvironment("model-f")],
    ["a lock over the same value", OPENAI, inEnvironment("model-a")],
  ])("goes with %s after a restart, on the same version", async (_which, before, model) => {
    const { region, press } = await card(over(before, { signedInRecently: false }));
    await press(found("ready", "It works."));
    expect(region.textContent).toBe("Works: It works.");
    page = over(model, { signedInRecently: false });
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await waitFor(() => expect(region.textContent).toBe(""));
  });

  test("stays when the same settings are read again", async () => {
    const { region, press, field } = await card(over(OPENAI, { signedInRecently: false }));
    await press(found("ready", "It works."));
    expect(field("API key").disabled).toBe(true);
    page = over(OPENAI);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await waitFor(() => expect(field("API key").disabled).toBe(false));
    expect(region.textContent).toBe("Works: It works.");
  });

  test("goes when the tested values are saved, and no test begins meanwhile", async () => {
    const { region, press, type, form, button, inside } = await card();
    type("Model", "model-b");
    await press(found("ready", "It works."));
    saveReply = { json: over({ saved: { LLM_PROVIDER: "openai", LLM_MODEL: "model-b" }, key: true }, version(4)) };
    fireEvent.submit(form);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    await inside.findByText("Saved. Version 4 is in force.");
    expect(tests).toHaveLength(1);
    expect(region.textContent).toBe("");
    expect(button.getAttribute("aria-disabled")).toBe("false");
  });
});

test("a result goes with a new version of the settings, whoever saved what, and with a new reading of the same", async () => {
  const { region, press, view, inside } = await card();
  await press(found("ready", "It works."));
  const other = view.getByRole("form", { name: "File limits" });
  fireEvent.change(within(other).getByLabelText("Largest upload"), { target: { value: "5" } });
  expect(region.textContent).toBe("Works: It works.");
  saveReply = { json: over(OPENAI, version(4)) };
  page = over(OPENAI, version(4));
  fireEvent.submit(other);
  await waitFor(() => expect(region.textContent).toBe(""));

  await press(refusal(503, "settings-store-unavailable", "Nothing was tested: the settings store did not answer."));
  fireEvent.click(inside.getByRole("button", { name: "Load again" }));
  await waitFor(() => expect(region.textContent).toBe("Version 4, saved by admin@example.com, is shown now."));
});

test("while a save runs, Load again reads nothing and leaves the sentence", async () => {
  const { region, press, view, inside } = await card();
  const error = "Nothing was tested: the settings store did not answer.";
  await press(refusal(503, "settings-store-unavailable", error));
  const load = inside.getByRole("button", { name: "Load again" });
  const other = view.getByRole("form", { name: "File limits" });
  fireEvent.change(within(other).getByLabelText("Largest upload"), { target: { value: "5" } });
  saveReply = { status: 429, json: { error: "Too many requests." } };
  fireEvent.submit(other);
  expect(load.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(load);
  expect(region.textContent).toBe(`Failed: ${error}`);
  await waitFor(() => expect(load.getAttribute("aria-disabled")).toBe("false"));
  expect(region.textContent).toBe(`Failed: ${error}`);
});

test("a tested key is in its field and nowhere else in the page or the browser", async () => {
  const key = randomUUID();
  const { type, press, view } = await card();
  type("API key", key);
  await press(found("key-refused", "The server refused the key (HTTP 401)."));
  expect(view.container.innerHTML.replaceAll(/<input[^>]*>/g, "")).not.toContain(key);
  expect(JSON.stringify({ ...localStorage }) + JSON.stringify({ ...window.sessionStorage })).not.toContain(key);
  expect(window.location.href + JSON.stringify(window.history.state)).not.toContain(key);
});
