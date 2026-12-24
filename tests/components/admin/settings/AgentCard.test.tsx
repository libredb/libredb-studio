/**
 * The card of the agent on Admin, Settings (src/components/admin/settings/AgentCard.tsx) with its fields: whether the
 * agent works or the one thing in its way, what a switch does before it is saved, and what holds the agent off.
 */
import "../../../setup-dom";

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { SettingsDraftsProvider } from "@/components/admin/settings/SettingsDrafts";
import { SettingsTab } from "@/components/admin/tabs/SettingsTab";
import { customConnectionsAllowed } from "@/lib/config/custom-connections";
import { ownConnectionsAvailability } from "@/lib/own-connections/availability";
import {
  ACCESS_REVIEW_HOLD_SENTENCE,
  GOVERNANCE_HOLD_SENTENCE,
  SIGN_IN_MODE_HOLD_SENTENCE,
} from "@/lib/own-connections/sentences";
import type { SettingRow, SettingsAnswer, SettingsSave } from "@/lib/settings/answer";
import { SETTINGS } from "@/lib/settings/definitions";
import { settingsAnswer as answerOfServer } from "@/lib/settings/screen";
import { createStoredSettings, installStoredSettings } from "@/lib/settings/stored";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import * as factory from "@/lib/storage/factory";
import type { SealedStorageProvider } from "@/lib/storage/types";
import { FakeSettingsStore } from "../../../helpers/fake-settings-store";
import { type MockFetchResponse, mockGlobalFetch, restoreGlobalFetch } from "../../../helpers/mock-fetch";
import {
  agentRows,
  type Limits,
  limitRows,
  modelRows,
  SETTINGS_PATH,
  settingRow,
  settingsAnswer,
  settingsRecord,
} from "../../../helpers/settings-answer";
import { changedOutsideStudio, settingsRecord as storedRecord } from "../../../helpers/settings-record";

const AGENT = "LIBREDB_AGENT_ENABLED";
const OWN = "LIBREDB_AI_ON_USER_CONNECTIONS";
const TIMEOUT = "AGENT_MODEL_TURN_TIMEOUT_MS";
const LABELS = ["Agent", "AI on users' connections", "Conversation context", "Model call timeout"] as const;
const READY = { on: true, sentence: null };
const SEEN_LATER = "People who have Studio open see the change to the agent after they load the page again.";

const over = (agent: Limits | readonly SettingRow[] = {}, more: Partial<SettingsAnswer> = {}) =>
  settingsAnswer({
    settings: [...("map" in agent ? agent : agentRows(agent)), ...modelRows(), ...limitRows()],
    ...more,
  });
const off = (sentence: string | null, ai: SettingsAnswer["states"]["ai"] = READY) => ({
  states: { ai, agent: { on: false, sentence }, mcp: { on: false, sentence: null } },
});
const version = (number: number) => ({ record: settingsRecord({ version: number }) });

let sent: SettingsSave[];
let reply: MockFetchResponse;

async function card(answer: SettingsAnswer) {
  mockGlobalFetch({
    [SETTINGS_PATH]: async (request) => {
      if (request.method !== "POST") return { json: answer };
      sent.push((await request.json()) as SettingsSave);
      return reply;
    },
  });
  const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
  const form = await view.findByRole("form", { name: "Agent" });
  const inside = within(form);
  const field = (label: string) => inside.getByLabelText(label) as HTMLInputElement;
  const choose = async (label: string, option: string) => {
    fireEvent.keyDown(field(label), { key: "ArrowDown" });
    fireEvent.click(await view.findByRole("option", { name: option }));
    await waitFor(() => expect(view.queryByRole("option")).toBeNull());
  };
  const submit = async () => {
    const before = sent.length;
    fireEvent.submit(form);
    await waitFor(() => expect(sent).toHaveLength(before + 1));
    await waitFor(() => expect(form.querySelector(".animate-spin")).toBeNull());
  };
  const state = () => form.querySelector("p")?.textContent;
  return { view, form, inside, field, choose, submit, state };
}

/** What a screen reader reads after the name of the field. */
function described(field: HTMLElement): string {
  const ids = field.getAttribute("aria-describedby")?.split(" ") ?? [];
  return ids.map((id) => document.getElementById(id)?.textContent ?? `(no element ${id})`).join("\n");
}

const environment = { ...process.env };
const ledger = fs.mkdtempSync(path.join(os.tmpdir(), "libredb-agent-card-"));
const opened = spyOn(factory, "getStorageProvider");
const MODEL = { LLM_PROVIDER: "ollama" };

/** What the server itself answers with these variables, and with `saved` as its stored settings. */
async function served(
  variables: Readonly<Record<string, string>>,
  saved: Readonly<Record<string, string>> = {},
  refused = false,
): Promise<SettingsAnswer> {
  for (const { name } of SETTINGS) delete process.env[name];
  Object.assign(process.env, { STORAGE_PROVIDER: "sqlite", WORKFLOW_LOCAL_DATA_DIR: ledger }, variables);
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  resetStorageEncryptionKey();
  const store = new FakeSettingsStore();
  const row = storedRecord(1, { values: { ...MODEL, ...saved } });
  store.rows = [refused ? changedOutsideStudio(row, "ollama", "custom") : row];
  opened.mockImplementation(async () => store as unknown as SealedStorageProvider);
  installStoredSettings(
    process.env.STORAGE_PROVIDER === "local" ? null : createStoredSettings({ open: async () => store }),
  );
  return answerOfServer({ role: "admin", username: "admin" });
}

beforeEach(() => {
  sent = [];
  reply = { json: over({}, version(4)) };
});

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
  installStoredSettings(null);
  opened.mockReset();
  process.env = { ...environment };
  resetStorageEncryptionKey();
});

describe("the card", () => {
  test("stands behind the AI model with its four fields in the order the keyboard takes", async () => {
    const { view, form, inside } = await card(over());
    expect(view.getAllByRole("form").map((one) => one.getAttribute("aria-labelledby"))).toEqual([
      "settings-card-ai",
      "settings-card-agent",
      "settings-card-file-limits",
    ]);
    expect([...form.querySelectorAll("label")].map((label) => label.textContent)).toEqual([...LABELS]);
    const stops = [...form.querySelectorAll<HTMLElement>("button, input, a")].filter((one) => one.tabIndex >= 0);
    expect(stops.map((stop) => stop.id || stop.getAttribute("aria-label"))).toEqual([
      ...[AGENT, OWN, "LIBREDB_AGENT_THREAD_CONTEXT", TIMEOUT].map((name) => `setting-${name}`),
      "Save Agent",
    ]);
    expect(inside.queryByRole("switch")).toBeNull();
  });

  test("leaves the other settings of its group to the table", async () => {
    const other = settingRow({ name: "AGENT_MODEL_TUNING_PATH", group: "agent", label: "Model tuning file" });
    const { view, inside } = await card(over([...agentRows(), other]));
    expect(inside.queryByText("Model tuning file")).toBeNull();
    const table = within(view.getByRole("table", { name: "Agent" }));
    expect(table.getByText("Model tuning file").closest("tr")?.querySelector("a")).toBeNull();
    expect(table.getAllByRole("link", { name: "Change it under Agent" })).toHaveLength(4);
  });

  test("a switch says its default, On and Off", async () => {
    const { view, field } = await card(over({ saved: { LIBREDB_AGENT_THREAD_CONTEXT: "false" } }));
    expect(LABELS.slice(0, 3).map((label) => field(label).textContent)).toEqual(["Default: On", "Default: Off", "Off"]);
    fireEvent.keyDown(field("Agent"), { key: "ArrowDown" });
    expect((await view.findAllByRole("option")).map((option) => option.textContent)).toEqual([
      "Default: On",
      "On",
      "Off",
    ]);
  });

  test("the wait says its unit and its bounds in words", async () => {
    const { field } = await card(over({ saved: { [TIMEOUT]: "150000" } }));
    const words = described(field("Model call timeout"));
    expect(words).toContain("150000 milliseconds, 2 minutes 30 seconds");
    expect(words).toContain("Default: 90000 milliseconds, 1 minute 30 seconds");
    expect(words).toContain(
      "From 1 to 179999 milliseconds. A model on a machine of your own can need more than the default.",
    );
  });
});

describe("the first line", () => {
  const OPERATORS = "On. People can ask the agent about the operator's connections.";
  const AND_OWN = "On. People can ask the agent about the operator's connections and about their own.";

  test.each<[Record<string, string>, Record<string, string>]>([
    [{}, {}],
    [{}, { [OWN]: "true" }],
    [{ [OWN]: " YES " }, {}],
    [{ [OWN]: "maybe" }, {}],
    [{ [OWN]: "false" }, { [OWN]: "true" }],
    [{ ALLOW_CUSTOM_CONNECTIONS: "false" }, { [OWN]: "true" }],
    [{ STORAGE_PROVIDER: "local", LLM_PROVIDER: "ollama", [OWN]: "true" }, {}],
  ])("the agent works, and says about whose connections: %j, saved %j", async (variables, saved) => {
    const answer = await served(variables, saved);
    const isOwn = ownConnectionsAvailability().available;
    const { state, form } = await card(answer);
    expect(state()).toBe(isOwn ? AND_OWN : OPERATORS);
    expect(form.querySelector("p")?.className).toContain("text-success");
  });

  test("a missing model leads to its card, whose sentence is not repeated", async () => {
    const lacks = "Gemini API key is required.";
    const { view, form, state } = await card(
      over({}, off(`${lacks} An administrator sets it on Admin, Settings.`, { on: false, sentence: lacks })),
    );
    expect(state()).toBe("The agent does not run, because the AI model is not ready. Go to AI model");
    const link = within(form).getByRole("link", { name: "Go to AI model" });
    expect(view.container.querySelector(link.getAttribute("href") ?? "")?.textContent).toBe("AI model");
    expect(view.getAllByText(new RegExp(lacks))).toHaveLength(1);
  });

  test("the switch is off: saved here, in the environment, and on a page that cannot be changed", async () => {
    const saved = await card(over({ saved: { [AGENT]: "false" } }, off(null)));
    expect(saved.state()).toBe("The agent is off. Choose On and save to turn it on.");
    saved.view.unmount();
    const variable = await card(over({ environment: { [AGENT]: "false" } }, off(null)));
    expect(variable.state()).toBe("The agent is off: the environment of the server switches it off.");
    expect(variable.field("Agent").disabled).toBe(true);
    expect(described(variable.field("Agent"))).toContain(`Set by ${AGENT} in the environment.`);
    variable.view.unmount();
    const record = settingsRecord({ state: "refused", version: 4, heldVersion: 3 });
    const closed = await card(over({ saved: { [AGENT]: "false" } }, { ...off(null), record }));
    expect(closed.state()).toBe("The agent is off.");
  });

  test("a switch that is off does not promise that the switch is enough where the model is not ready", async () => {
    const needs = "It also needs the AI model, which is not ready. Go to AI model";
    const saved = await card(await served({}, { [AGENT]: "false", LLM_PROVIDER: "openai" }));
    expect(saved.state()).toBe(`The agent is off. Choose On and save to turn it on. ${needs}`);
    expect(saved.inside.getByRole("link", { name: "Go to AI model" })).not.toBeNull();
    saved.view.unmount();
    const variable = await card(await served({ [AGENT]: "false" }, { LLM_PROVIDER: "openai" }));
    expect(variable.state()).toBe(`The agent is off: the environment of the server switches it off. ${needs}`);
  });

  test("a context window that is too small is said with the way to it", async () => {
    const small = "LLM_CONTEXT_WINDOW is set to 16,383 tokens. The agent starts at 16,384.";
    const { state } = await card(over({}, off(small)));
    expect(state()).toBe(`The agent does not run: ${small} Go to AI model`);
  });

  test("a context window whose field says what is wrong is only named", async () => {
    const problem = 'LLM_CONTEXT_WINDOW is "32k". It has to be a whole number.';
    const rows = modelRows().map((row) => (row.name === "LLM_CONTEXT_WINDOW" ? { ...row, problem } : row));
    const { state } = await card(settingsAnswer({ settings: [...rows, ...agentRows()], ...off(problem) }));
    expect(state()).toBe("The agent does not run, because of the value of Context window. Go to AI model");
  });

  test("anything else is said as the server says it, as a sentence", async () => {
    const { state } = await card(over({}, off("the agent's durable ledger cannot be written at /x")));
    expect(state()).toBe("The agent does not run: the agent's durable ledger cannot be written at /x.");
  });

  test("a setting of another card's group is no reason to go to the AI model", async () => {
    const { state, inside } = await card(await served({ WORKFLOW_TARGET_WORLD: "elsewhere" }));
    expect(state()).toStartWith("The agent does not run: ");
    expect(state()).toContain("WORKFLOW_TARGET_WORLD");
    expect(inside.queryByRole("link", { name: "Go to AI model" })).toBeNull();
  });

  test("a switch whose stored value cannot be used says it at its field alone", async () => {
    const { state, field, form, choose, submit } = await card(await served({}, { [AGENT]: "maybe" }));
    expect(state()).toBe("The agent does not run. Its switch below says why.");
    const problem = "Studio cannot use the stored value, and does not show it. Choose true or false.";
    expect(described(field("Agent"))).toContain(problem);
    expect(form.textContent?.match(/stored value/g)).toHaveLength(1);
    expect(form.textContent).not.toContain("An administrator can change it");
    expect(field("Agent").disabled).toBe(false);
    await choose("Agent", "On");
    await submit();
    expect(sent).toEqual([{ baseVersion: 1, set: { [AGENT]: "true" }, unset: [] }]);
  });

  test("a record that is not in force is said at the switch, also while the model is not ready for it", async () => {
    const answer = await served({}, { [AGENT]: "true" }, true);
    expect(answer.states.ai.on).toBe(false);
    expect((await card(answer)).state()).toBe("The agent does not run. Its switch below says why.");
  });
});

describe("what holds the agent off", () => {
  const REVIEW = { KUBERNETES_ACCESS_REVIEW: "on" };
  const HELD_BY_REVIEW = "Without effect while KUBERNETES_ACCESS_REVIEW holds the agent off.";
  const REMOVE_OWN = "Remove it: the saved value of AI on users' connections";

  test.each<[string, Record<string, string>, boolean]>([
    // Governance makes the whole page read-only.
    [GOVERNANCE_HOLD_SENTENCE, { GOVERNANCE_SOURCE: "postgres" }, true],
    [ACCESS_REVIEW_HOLD_SENTENCE, REVIEW, false],
    [SIGN_IN_MODE_HOLD_SENTENCE, { NEXT_PUBLIC_AUTH_PROVIDER: "openshift", KUBERNETES_ACCESS_REVIEW: "off" }, false],
  ])("closes both switches and is said once: %s", async (hold, variables, isReadOnly) => {
    const { form, state, field, inside } = await card(await served(variables));
    const [variable] = Object.keys(variables);
    expect(state()).toBe("The agent does not run. Its switch below says why.");
    expect(described(field("Agent"))).toContain(`${hold}.`);
    expect(described(field("AI on users' connections"))).toContain(
      `Without effect while ${variable} holds the agent off.`,
    );
    expect(LABELS.map((label) => field(label).disabled)).toEqual([true, true, isReadOnly, isReadOnly]);
    expect(inside.queryByRole("button", { name: /^Remove it/ })).toBeNull();
    expect(form.textContent?.split(hold)).toHaveLength(2);
    expect(form.textContent).not.toContain("Set by");
    expect(field("Agent").textContent).toBe("Default: On");
    expect(field("AI on users' connections").textContent).toBe("Default: Off");
  });

  test("closes both switches also beside the variable of either", async () => {
    const agent = await card(await served({ ...REVIEW, [AGENT]: "false" }));
    expect(LABELS.map((label) => agent.field(label).disabled)).toEqual([true, true, false, false]);
    expect(described(agent.field("AI on users' connections"))).toContain(HELD_BY_REVIEW);
    agent.view.unmount();
    const { field } = await card(await served({ ...REVIEW, [OWN]: "true" }));
    const words = described(field("AI on users' connections"));
    expect(words).toContain(HELD_BY_REVIEW);
    expect(words).toContain(`Set by ${OWN} in the environment.`);
  });

  test("leaves the switch for people's connections open where the agent is only off by its variable", async () => {
    const { field, choose } = await card(await served({ [AGENT]: "false" }));
    expect(LABELS.map((label) => field(label).disabled)).toEqual([true, false, false, false]);
    await choose("AI on users' connections", "On");
    expect(described(field("AI on users' connections"))).toContain("Once saved, the agent may use");
  });

  test.each([
    ["Agent", AGENT, "false", "Off"],
    ["AI on users' connections", OWN, "true", "On"],
  ])("a value saved behind it for %s can be removed, which changes nothing for people", async (...saved) => {
    const [label, name, value, word] = saved;
    const { inside, field } = await card(await served(REVIEW, { [name]: value }));
    expect(field(label).textContent).toBe(word);
    expect(
      inside.getByText(`"${word}" is saved here. It is used once KUBERNETES_ACCESS_REVIEW is off.`),
    ).not.toBeNull();
    expect(inside.getAllByRole("button", { name: /^Remove it/ })).toHaveLength(1);
    reply = { json: await served(REVIEW) };
    const button = inside.getByRole("button", { name: `Remove it: the saved value of ${label}` });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(sent).toEqual([{ baseVersion: 1, set: {}, unset: [name] }]));
    // The field is closed, so the heading of the card takes the keyboard.
    await waitFor(() => expect(document.activeElement?.id).toBe("settings-card-agent"));
    expect(inside.getByText(/^Saved\./)).not.toBeNull();
    expect(inside.queryByText(SEEN_LATER)).toBeNull();
  });

  test("a value saved behind it and behind the variable of its own is used once both are gone", async () => {
    const { inside } = await card(await served({ ...REVIEW, [OWN]: "true" }, { [OWN]: "false" }));
    expect(
      inside.getByText(
        `"Off" is saved here. It is used once ${OWN} is gone from the environment and KUBERNETES_ACCESS_REVIEW is off.`,
      ),
    ).not.toBeNull();
  });

  test("a saved value stays where the page cannot be changed", async () => {
    const readOnly = { reason: "settings-switched-off", sentence: "Settings are read-only here." } as const;
    const { inside } = await card({ ...(await served(REVIEW, { [OWN]: "true" })), readOnly });
    expect((inside.getByRole("button", { name: REMOVE_OWN }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("what was chosen before it came is refused, said to be not saved, and not sent again", async () => {
    const { inside, field, choose, submit } = await card(await served({}));
    await choose("AI on users' connections", "On");
    const held = await served(REVIEW);
    const refusal = { error: "Nothing was saved.", reason: "settings-locked" };
    mockGlobalFetch({
      [SETTINGS_PATH]: async (request) => {
        if (request.method !== "POST") return { json: held };
        sent.push((await request.json()) as SettingsSave);
        return { status: 409, json: refusal };
      },
    });
    await submit();
    expect(inside.getByText('You typed "On". It was not saved.')).not.toBeNull();
    const own = field("AI on users' connections");
    expect(own.textContent).toBe("Default: Off");
    expect(described(own)).not.toContain("Not saved yet.");
    expect(described(own)).not.toContain("Once saved");
    expect(inside.getByRole("button", { name: "Save Agent" }).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(inside.getByRole("button", { name: /^Remove it: what you typed/ }));
    expect(inside.queryByText(/It was not saved/)).toBeNull();
    expect(sent).toHaveLength(1);
  });
});

describe("a switch before it is saved", () => {
  test("the agent off says what becomes of a question, in a region that was there before", async () => {
    const { field, choose, submit, inside } = await card(over());
    const region = inside.getByLabelText("Agent").closest(".p-4")?.querySelector("[aria-live]");
    expect(region?.textContent).toBe("");
    await choose("Agent", "Off");
    expect(region?.textContent).toBe(
      "Once saved, a question under way ends before its next request to the model or its next session on the database. What was answered stays. Everybody has the agent back when it is on again.",
    );
    expect(described(field("Agent"))).toContain("Once saved, a question under way ends");
    reply = { json: over({ saved: { [AGENT]: "false" } }, { ...version(4), ...off(null) }) };
    await submit();
    expect(sent).toEqual([{ baseVersion: 3, set: { [AGENT]: "false" }, unset: [] }]);
    expect(region?.textContent).toBe("");
    expect(inside.getByText(SEEN_LATER).closest("[aria-live]")?.textContent).toStartWith("Saved. Version 4");
  });

  test("the agent on, and a choice that changes nothing, say nothing", async () => {
    const first = await card(over());
    await first.choose("Agent", "On");
    expect(described(first.field("Agent"))).not.toContain("Once saved");
    first.view.unmount();
    const { choose, field, submit } = await card(over({ saved: { [AGENT]: "false" } }, off(null)));
    await choose("Agent", "Default: On");
    expect(described(field("Agent"))).not.toContain("Once saved");
    await submit();
    expect(sent).toEqual([{ baseVersion: 3, set: {}, unset: [AGENT] }]);
  });

  test("AI on people's connections says what it opens and what goes to the model", async () => {
    const { choose, field } = await card(over());
    await choose("AI on users' connections", "On");
    const words = described(field("AI on users' connections"));
    expect(words).toContain(
      "Once saved, the agent may use the connections people keep on the server. MCP may use those of them that people ticked for it. Both use a connection for its owner alone.",
    );
    expect(words).toContain(
      "such as names from the schema and, where the question may read them, rows and what the server reports about its activity.",
    );
  });

  test.each(["Off", "Default: Off"])("AI on people's connections says what it ends: %s", async (option) => {
    const { choose, field } = await card(over({ saved: { [OWN]: "true" } }));
    await choose("AI on users' connections", option);
    expect(described(field("AI on users' connections"))).toContain(
      "Once saved, the agent and MCP leave these connections alone",
    );
  });

  test("AI on people's connections says nothing where the choice changes nothing", async () => {
    const { choose, field } = await card(over({ saved: { [OWN]: "false" } }));
    await choose("AI on users' connections", "Default: Off");
    expect(described(field("AI on users' connections"))).not.toContain("Once saved");
  });
});

describe("connections of people's own that this server does not open", () => {
  test("is said at the switch with storage in the browsers", async () => {
    const { field } = await card(await served({ STORAGE_PROVIDER: "local", [OWN]: "true" }));
    expect(ownConnectionsAvailability().unmet).toEqual(["STORAGE_LOCAL"]);
    expect(described(field("AI on users' connections"))).toContain(
      "Without effect while STORAGE_PROVIDER is local, because people's connections then stay in their browsers.",
    );
  });

  const NAME = "ALLOW_CUSTOM_CONNECTIONS";
  const HINT =
    "Without effect while ALLOW_CUSTOM_CONNECTIONS is off, because nobody can use a connection of their own.";
  const saved = process.env[NAME];
  afterEach(() => {
    if (saved === undefined) delete process.env[NAME];
    else process.env[NAME] = saved;
  });
  const allow = (value: string | null, isSet = value !== null) =>
    over([...agentRows(), settingRow({ name: NAME, group: "policy", label: "Connections of users", value, isSet })]);

  test.each([null, "false", " OFF ", "'no'", "0", "maybe", "true", "On", '""'])(
    "is said at the switch where the reader of the variable says off: %p",
    async (value) => {
      if (value === null) delete process.env[NAME];
      else process.env[NAME] = value;
      const { field, choose } = await card(allow(value));
      const own = () => described(field("AI on users' connections"));
      expect(own().includes(HINT)).toBe(!customConnectionsAllowed());
      await choose("AI on users' connections", "On");
      expect(own().includes("Once saved, the agent may use")).toBe(customConnectionsAllowed());
    },
  );

  test("is said for a value that is not shown, which no reader takes for on", async () => {
    const { field } = await card(allow(null, true));
    expect(described(field("AI on users' connections"))).toContain(HINT);
  });
});

describe("a save", () => {
  test("of the switch for people's connections says who sees the change later, only where it has an effect", async () => {
    const first = await card(await served({}));
    await first.choose("AI on users' connections", "On");
    reply = { json: await served({}, { [OWN]: "true" }) };
    await first.submit();
    expect(first.inside.getByText(SEEN_LATER)).not.toBeNull();
    first.view.unmount();
    const off = { ALLOW_CUSTOM_CONNECTIONS: "false" };
    const { choose, submit, inside } = await card(await served(off));
    await choose("AI on users' connections", "On");
    reply = { json: await served(off, { [OWN]: "true" }) };
    await submit();
    expect(inside.getByText(/^Saved\./)).not.toBeNull();
    expect(inside.queryByText(SEEN_LATER)).toBeNull();
  });

  test("that removes a value behind the switch's own variable says nothing of a change", async () => {
    const { inside } = await card(await served({ [AGENT]: "true" }, { [AGENT]: "false" }));
    reply = { json: await served({ [AGENT]: "true" }) };
    fireEvent.click(inside.getByRole("button", { name: "Remove it: the saved value of Agent" }));
    await waitFor(() => expect(inside.getByText(/^Saved\./)).not.toBeNull());
    expect(inside.queryByText(SEEN_LATER)).toBeNull();
  });

  test("of the wait alone says nothing about people who have Studio open", async () => {
    const { field, submit, inside } = await card(over());
    fireEvent.change(field("Model call timeout"), { target: { value: "120000" } });
    reply = { json: over({ saved: { [TIMEOUT]: "120000" } }, version(4)) };
    await submit();
    expect(inside.getByText("Saved. Version 4 is in force.")).not.toBeNull();
    expect(inside.queryByText(SEEN_LATER)).toBeNull();
  });

  test("that is refused keeps the text and gives the keyboard to its field", async () => {
    const { field, submit } = await card(over());
    const problem = "Type a whole number of milliseconds from 1 to 179999.";
    fireEvent.change(field("Model call timeout"), { target: { value: "180000" } });
    reply = {
      status: 400,
      json: { error: "Nothing was saved.", reason: "settings-invalid", problems: { [TIMEOUT]: problem } },
    };
    field("Model call timeout").focus();
    await submit();
    expect(described(field("Model call timeout"))).toStartWith(`What Model call timeout does.\n${problem}`);
    expect(field("Model call timeout").value).toBe("180000");
    expect(document.activeElement).toBe(field("Model call timeout"));
  });

  test("using the default empties the field and waits for Save", async () => {
    const { field, inside, submit } = await card(over({ saved: { [TIMEOUT]: "150000" } }));
    fireEvent.click(inside.getByRole("button", { name: "Use default for Model call timeout" }));
    expect(sent).toEqual([]);
    expect(document.activeElement).toBe(field("Model call timeout"));
    await submit();
    expect(sent).toEqual([{ baseVersion: 3, set: {}, unset: [TIMEOUT] }]);
  });

  test("is not possible on a read-only page, whose fields are closed", async () => {
    const readOnly = { reason: "settings-local-storage", sentence: "Settings are read-only here." } as const;
    const { field, inside } = await card(over({}, { readOnly }));
    expect(LABELS.map((label) => field(label).disabled)).toEqual([true, true, true, true]);
    expect((inside.getByRole("button", { name: "Save Agent" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
